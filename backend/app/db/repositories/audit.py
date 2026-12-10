"""Append-only audit trail. Values must never contain customer personal data."""

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession
from structlog.contextvars import get_contextvars

from app.db.models import AuditLog, Json


@dataclass(frozen=True)
class Actor:
    type: str
    user_id: uuid.UUID | None = None

    @classmethod
    def user(cls, user_id: uuid.UUID) -> "Actor":
        return cls("USER", user_id)


SYSTEM = Actor("SYSTEM")


def record(
    session: AsyncSession,
    actor: Actor,
    entity: str,
    entity_id: object,
    action: str,
    old: Json | None = None,
    new: Json | None = None,
) -> None:
    session.add(
        AuditLog(
            actor_type=actor.type,
            actor_user_id=actor.user_id,
            entity_name=entity,
            entity_id=str(entity_id),
            action=action,
            old_value=old,
            new_value=new,
            correlation_id=get_contextvars().get("correlation_id"),
        )
    )
