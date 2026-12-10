"""API and worker for Playwright, on port 8001 with a freshly emptied `orderhub_e2e` database."""

import asyncio
import os
import shutil
import subprocess
import sys

import uvicorn
from sqlalchemy import text

from app.adapters.local import create_local_ports
from app.config import BACKEND_DIR, get_settings
from app.container import build_services
from app.db.models import Base
from app.db.session import create_engine, create_session_factory
from app.main import create_app
from app.worker import Worker
from scripts.seed_dev_data import seed_catalogue, seed_configuration, seed_users

PORT = 8001
DATABASE = "orderhub_e2e"


def migrate(url: str) -> None:
    environment = os.environ | {"ALEMBIC_DATABASE_URL": url}
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND_DIR, env=environment, check=True
    )


async def main() -> None:
    base = get_settings()
    url = f"{base.database_url.rsplit('/', 1)[0]}/{DATABASE}"
    var_dir = BACKEND_DIR / "var" / "e2e"
    settings = base.model_copy(
        update={
            "environment": "test",
            "database_url": url,
            "var_dir": var_dir,
            "public_base_url": "http://localhost:5174",
            # Known to frontend/tests/e2e/support.ts. They only open this throwaway database.
            "eshop_api_key": "e2e-eshop-key",
            "payment_webhook_secret": "e2e-payment-secret",
            "carrier_webhook_secret": "e2e-carrier-secret",
            "login_rate_limit": 1000,
            "cod_rate_limit": 1000,
        }
    )
    await asyncio.to_thread(migrate, url)
    shutil.rmtree(var_dir, ignore_errors=True)

    engine = create_engine(url)
    sessions = create_session_factory(engine)
    async with sessions.begin() as session:
        tables = ", ".join(table.name for table in Base.metadata.sorted_tables)
        await session.execute(text(f"TRUNCATE {tables} CASCADE"))
        await seed_configuration(session)
        await seed_catalogue(session)
        await seed_users(session)

    ports = create_local_ports(var_dir)
    stop = asyncio.Event()
    worker = asyncio.create_task(Worker(sessions, build_services(settings, ports)).run_forever(stop))
    await uvicorn.Server(uvicorn.Config(create_app(settings, ports), port=PORT, log_level="warning")).serve()
    stop.set()
    await worker
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
