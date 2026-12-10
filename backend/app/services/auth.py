"""Argon2id passwords and signed session tokens (NFR-07)."""

import asyncio
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

import jwt
from pwdlib import PasswordHash
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import User
from app.db.repositories import audit
from app.db.repositories.audit import Actor
from app.domain.exceptions import AuthenticationError

ALGORITHM = "HS256"


@dataclass(frozen=True)
class SessionClaims:
    user_id: uuid.UUID
    csrf_token: str


class AuthService:
    def __init__(self, secret: str, hours: int) -> None:
        self._secret = secret
        self._lifetime = timedelta(hours=hours)
        self._hasher = PasswordHash.recommended()
        # Verified for unknown accounts, so response time does not reveal which emails exist.
        self._dummy_hash = self._hasher.hash(secrets.token_hex(16))

    @property
    def max_age_seconds(self) -> int:
        return int(self._lifetime.total_seconds())

    async def login(self, session: AsyncSession, email: str, password: str) -> User:
        user = await session.scalar(select(User).where(User.email == email.strip().lower()))
        password_hash = user.password_hash if user else self._dummy_hash
        valid = await asyncio.to_thread(self._hasher.verify, password, password_hash)
        if user is None or not valid or not user.is_active:
            raise AuthenticationError("Invalid email or password")
        audit.record(session, Actor.user(user.id), "User", user.id, "LOGIN")
        return user

    def issue(self, user: User, now: datetime) -> tuple[str, str]:
        """Return the session token and its CSRF token."""
        csrf_token = secrets.token_urlsafe(32)
        claims = {"sub": str(user.id), "csrf": csrf_token, "iat": now, "exp": now + self._lifetime}
        return jwt.encode(claims, self._secret, ALGORITHM), csrf_token

    def decode(self, token: str) -> SessionClaims:
        try:
            claims = jwt.decode(token, self._secret, [ALGORITHM], options={"require": ["sub", "csrf", "exp"]})
            return SessionClaims(uuid.UUID(claims["sub"]), str(claims["csrf"]))
        except (jwt.InvalidTokenError, ValueError) as error:
            raise AuthenticationError("Invalid or expired session") from error
