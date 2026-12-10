"""FastAPI application factory."""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, Request, Response
from sqlalchemy import text
from structlog.contextvars import bind_contextvars, clear_contextvars

from app.adapters.local import create_local_ports
from app.api import auth, external, office, warehouse
from app.api.dependencies import AppContext, Context
from app.api.errors import problem, register_error_handlers
from app.api.security import SlidingWindowLimiter
from app.clock import utcnow
from app.config import Settings, get_settings
from app.container import build_services
from app.db.session import create_engine, create_session_factory
from app.logging import configure_logging
from app.ports.interfaces import Ports

log = structlog.get_logger()

MONITOR_SECONDS = 60

SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cache-Control": "no-store",
}


async def monitor_timers(context: AppContext) -> None:
    """Alert administrators about timers that no worker picked up (NFR-13)."""
    while True:
        await asyncio.sleep(MONITOR_SECONDS)
        try:
            await context.services.monitoring.check_overdue_timers(context.sessions, utcnow())
        except Exception:
            log.exception("monitoring_failed")


def create_app(settings: Settings | None = None, ports: Ports | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging()
    engine = create_engine(settings.database_url)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        monitor = asyncio.create_task(monitor_timers(app.state.context))
        yield
        monitor.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await monitor
        await engine.dispose()

    show_docs = settings.environment != "production"
    app = FastAPI(
        title="OrderHub",
        lifespan=lifespan,
        openapi_url="/api/openapi.json" if show_docs else None,
        docs_url=None,
        redoc_url=None,
    )
    app.state.context = AppContext(
        settings=settings,
        sessions=create_session_factory(engine),
        services=build_services(settings, ports or create_local_ports(settings.var_dir)),
        login_limiter=SlidingWindowLimiter(settings.login_rate_limit),
        cod_limiter=SlidingWindowLimiter(settings.cod_rate_limit),
    )
    register_error_handlers(app)

    @app.middleware("http")
    async def request_context(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        clear_contextvars()
        correlation_id = uuid.uuid4().hex
        bind_contextvars(correlation_id=correlation_id)
        response = await call_next(request)
        response.headers.update(SECURITY_HEADERS)
        response.headers["X-Correlation-ID"] = correlation_id
        if settings.environment == "production":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        return response

    @app.get("/api/health/live")
    async def live() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/health/ready", response_model=None)
    async def ready(context: Context) -> dict[str, str] | Response:
        try:
            async with context.sessions() as session:
                await session.execute(text("SELECT 1"))
        except Exception:
            return problem(503, "database_unavailable", "Database is not reachable")
        return {"status": "ok"}

    for module in (auth, external, office, warehouse):
        app.include_router(module.router)
    return app


app = create_app()
