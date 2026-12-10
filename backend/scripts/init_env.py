"""Create backend/.env with random local secrets. Never overwrites an existing file."""

import base64
import secrets
from pathlib import Path

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"


def build_env() -> str:
    password = secrets.token_hex(16)
    base = f"postgresql+asyncpg://orderhub:{password}@127.0.0.1:5433"
    fernet_key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
    values = {
        "ENVIRONMENT": "dev",
        "DATABASE_URL": f"{base}/orderhub_dev",
        "TEST_DATABASE_URL": f"{base}/orderhub_test",
        "SESSION_SECRET": secrets.token_urlsafe(48),
        "ESHOP_API_KEY": secrets.token_urlsafe(32),
        "PAYMENT_WEBHOOK_SECRET": secrets.token_urlsafe(32),
        "CARRIER_WEBHOOK_SECRET": secrets.token_urlsafe(32),
        "OUTBOX_ENCRYPTION_KEY": fernet_key,
        "COOKIE_SECURE": "false",
        "PUBLIC_BASE_URL": "http://localhost:5173",
        "VAR_DIR": "var",
    }
    return "".join(f"{key}={value}\n" for key, value in values.items())


if __name__ == "__main__":
    if ENV_PATH.exists():
        print("backend/.env already exists, leaving it unchanged.")
    else:
        ENV_PATH.write_text(build_env(), encoding="utf-8")
        print("Created backend/.env with random local secrets.")
