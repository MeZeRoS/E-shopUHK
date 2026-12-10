from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta

from app.clock import PRAGUE


@dataclass(frozen=True)
class WorkingHours:
    days: frozenset[int] = frozenset({0, 1, 2, 3, 4})
    start: time = time(8)
    end: time = time(17)

    def __post_init__(self) -> None:
        if not self.days or not self.days <= set(range(7)) or self.start >= self.end:
            raise ValueError("Working hours need at least one weekday and a start before the end")

    def add(self, moment: datetime, hours: float) -> datetime:
        """Return `moment` plus the given number of working hours, as UTC."""
        remaining = timedelta(hours=hours)
        current = moment.astimezone(UTC)
        while True:
            day = current.astimezone(PRAGUE).date()
            if day.weekday() in self.days:
                opens = datetime.combine(day, self.start, PRAGUE).astimezone(UTC)
                closes = datetime.combine(day, self.end, PRAGUE).astimezone(UTC)
                current = max(current, opens)
                if current < closes:
                    if remaining <= closes - current:
                        return current + remaining
                    remaining -= closes - current
            current = datetime.combine(day + timedelta(days=1), time(0), PRAGUE).astimezone(UTC)
