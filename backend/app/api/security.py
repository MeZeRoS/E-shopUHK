"""API key, HMAC signatures and rate limiting for external interfaces."""

import hashlib
import hmac
import time
from collections import defaultdict, deque

from app.domain.exceptions import AuthenticationError, RateLimitedError

REPLAY_WINDOW_SECONDS = 300


def verify_api_key(provided: str | None, expected: str) -> None:
    if provided is None or not hmac.compare_digest(provided.encode(), expected.encode()):
        raise AuthenticationError("Invalid API key")


def sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def verify_signature(body: bytes, signature: str | None, timestamp: str | None, secret: str) -> None:
    """Check the HMAC of the exact raw body, then reject timestamps outside the replay window."""
    if signature is None or not hmac.compare_digest(signature.encode(), sign(body, secret).encode()):
        raise AuthenticationError("Invalid signature")
    if timestamp is None or not (timestamp.isascii() and timestamp.isdigit()):
        raise AuthenticationError("Missing or invalid timestamp")
    if abs(time.time() - int(timestamp)) > REPLAY_WINDOW_SECONDS:
        raise AuthenticationError("Stale timestamp")


class SlidingWindowLimiter:
    """Per-process limiter. Behind several processes, put a shared limit on the reverse proxy."""

    def __init__(self, limit: int, window_seconds: float = 60) -> None:
        self._limit = limit
        self._window = window_seconds
        self._hits: defaultdict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.monotonic()
        if len(self._hits) > 10_000:
            self._hits = defaultdict(
                deque, {k: v for k, v in self._hits.items() if v and v[-1] > now - self._window}
            )
        hits = self._hits[key]
        while hits and hits[0] <= now - self._window:
            hits.popleft()
        if len(hits) >= self._limit:
            raise RateLimitedError("Příliš mnoho požadavků, zkuste to za chvíli")
        hits.append(now)
