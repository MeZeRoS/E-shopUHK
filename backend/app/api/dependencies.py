from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from app.api.security import SlidingWindowLimiter
from app.config import Settings
from app.container import Services
from app.db.session import SessionFactory


@dataclass(frozen=True)
class AppContext:
    settings: Settings
    sessions: SessionFactory
    services: Services
    login_limiter: SlidingWindowLimiter
    cod_limiter: SlidingWindowLimiter


def get_context(request: Request) -> AppContext:
    context = request.app.state.context
    if not isinstance(context, AppContext):
        raise RuntimeError("Application context is not initialized")
    return context


Context = Annotated[AppContext, Depends(get_context)]


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"
