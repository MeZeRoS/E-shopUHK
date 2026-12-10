from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

PRAGUE = ZoneInfo("Europe/Prague")


def utcnow() -> datetime:
    return datetime.now(UTC)


class _MonotonicClock:
    """Strictly increasing timestamps, because the Windows clock can repeat a value for 15 ms."""

    def __init__(self) -> None:
        self._last = utcnow()

    def __call__(self) -> datetime:
        self._last = max(utcnow(), self._last + timedelta(microseconds=1))
        return self._last


audit_now = _MonotonicClock()
