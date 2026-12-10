import os
import subprocess
import sys
from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.config import BACKEND_DIR, Settings, get_settings
from app.db.models import Base
from app.main import create_app
from app.worker import Worker
from scripts.seed_dev_data import seed_configuration
from tests.support import FakePorts, Hub


@pytest.fixture(scope="session")
def settings() -> Settings:
    base = get_settings()
    url = base.test_database_url
    # Tests truncate every table, so refuse anything that is not clearly the test database.
    assert url.endswith("_test"), "TEST_DATABASE_URL must point to a database ending in _test"
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=BACKEND_DIR,
        env=os.environ | {"ALEMBIC_DATABASE_URL": url},
        check=True,
    )
    return base.model_copy(
        update={
            "database_url": url,
            "environment": "test",
            "cookie_secure": False,
            "public_base_url": "http://shop.example",
            "login_rate_limit": 1000,
            "cod_rate_limit": 1000,
        }
    )


@pytest.fixture
async def hub(settings: Settings) -> AsyncIterator[Hub]:
    ports = FakePorts()
    app = create_app(settings, ports.as_ports())
    context = app.state.context
    async with context.sessions.begin() as session:
        tables = ", ".join(table.name for table in Base.metadata.sorted_tables)
        await session.execute(text(f"TRUNCATE {tables} CASCADE"))
        await seed_configuration(session)
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=transport, base_url="http://test") as client,
    ):
        yield Hub(
            app=app,
            client=client,
            settings=settings,
            sessions=context.sessions,
            worker=Worker(context.sessions, context.services),
            ports=ports,
        )
