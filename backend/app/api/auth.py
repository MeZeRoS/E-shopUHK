"""Session cookie, CSRF and role checks (NFR-07)."""

import hmac
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.api.dependencies import Context, client_ip
from app.clock import utcnow
from app.db.models import User
from app.db.repositories.audit import Actor
from app.domain.enums import Role
from app.domain.exceptions import AuthenticationError, PermissionDeniedError
from app.presenters.view_models import LoginIn, SessionOut, UserOut

COOKIE_NAME = "orderhub_session"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class CsrfError(PermissionDeniedError):
    code = "csrf_failed"


@dataclass(frozen=True)
class CurrentSession:
    user: User
    csrf_token: str

    @property
    def actor(self) -> Actor:
        return Actor.user(self.user.id)


async def current_session(request: Request, context: Context) -> CurrentSession:
    token = request.cookies.get(COOKIE_NAME)
    if token is None:
        raise AuthenticationError("Not signed in")
    claims = context.services.auth.decode(token)
    if request.method not in SAFE_METHODS:
        provided = request.headers.get("X-CSRF-Token", "")
        if not hmac.compare_digest(provided.encode(), claims.csrf_token.encode()):
            raise CsrfError("Missing or invalid CSRF token")
    # Loaded on every request, so a deactivated account or changed role applies at once.
    async with context.sessions() as session:
        user = await session.get(User, claims.user_id)
    if user is None or not user.is_active:
        raise AuthenticationError("Account is not active")
    return CurrentSession(user, claims.csrf_token)


SignedIn = Annotated[CurrentSession, Depends(current_session)]


def require_roles(*roles: Role) -> Callable[[CurrentSession], Awaitable[CurrentSession]]:
    async def check(current: SignedIn) -> CurrentSession:
        if current.user.role not in roles:
            raise PermissionDeniedError("Your role cannot access this")
        return current

    return check


ManagerSession = Annotated[CurrentSession, Depends(require_roles(Role.ORDER_MANAGER))]
OfficeSession = Annotated[CurrentSession, Depends(require_roles(Role.ORDER_MANAGER, Role.ADMIN))]
WarehouseSession = Annotated[CurrentSession, Depends(require_roles(Role.SKLADNIK))]
AdminSession = Annotated[CurrentSession, Depends(require_roles(Role.ADMIN))]

router = APIRouter(prefix="/api/auth")


@router.post("/login")
async def login(data: LoginIn, request: Request, response: Response, context: Context) -> SessionOut:
    context.login_limiter.check(client_ip(request))
    auth = context.services.auth
    async with context.sessions.begin() as session:
        user = await auth.login(session, data.email, data.password)
    token, csrf_token = auth.issue(user, utcnow())
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=auth.max_age_seconds,
        httponly=True,
        samesite="lax",
        secure=context.settings.cookie_secure,
    )
    return SessionOut(user=UserOut.model_validate(user), csrf_token=csrf_token)


@router.get("/me")
async def me(current: SignedIn) -> SessionOut:
    return SessionOut(user=UserOut.model_validate(current.user), csrf_token=current.csrf_token)


@router.post("/logout", status_code=204)
async def logout(_: SignedIn, response: Response, context: Context) -> None:
    response.delete_cookie(COOKIE_NAME, httponly=True, samesite="lax", secure=context.settings.cookie_secure)
