from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    environment: Literal["dev", "test", "production"] = "dev"
    database_url: str
    test_database_url: str = ""
    session_secret: str = Field(min_length=32)
    session_hours: int = 12
    eshop_api_key: str = Field(min_length=8)
    payment_webhook_secret: str = Field(min_length=8)
    carrier_webhook_secret: str = Field(min_length=8)
    outbox_encryption_key: str
    cookie_secure: bool = True
    login_rate_limit: int = 10
    cod_rate_limit: int = 20
    public_base_url: str = "http://localhost:5173"
    var_dir: Path = Path("var")

    @model_validator(mode="after")
    def check_consistency(self) -> "Settings":
        if self.environment == "production" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true in production")
        if not self.var_dir.is_absolute():
            self.var_dir = BACKEND_DIR / self.var_dir
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
