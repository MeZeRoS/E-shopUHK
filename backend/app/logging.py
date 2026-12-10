import logging
import re
from collections.abc import MutableMapping
from typing import Any

import structlog

SENSITIVE = ("password", "token", "secret", "api_key", "email", "phone", "first_name", "last_name", "address")
COD_TOKEN = re.compile(r"(/cod/confirm/)[^/?\s]+")


def redact(_: Any, __: str, event: MutableMapping[str, Any]) -> MutableMapping[str, Any]:  # noqa: ANN401
    def clean(value: Any, key: str = "") -> Any:  # noqa: ANN401
        if any(part in key.lower() for part in SENSITIVE):
            return "[redacted]"
        if isinstance(value, dict):
            return {k: clean(v, str(k)) for k, v in value.items()}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    return {key: clean(value, key) for key, value in event.items()}


def mask_cod_token(record: logging.LogRecord) -> bool:
    """The access log prints whole paths, and this one contains the customer's secret."""
    if isinstance(record.args, tuple):
        record.args = tuple(
            COD_TOKEN.sub(r"\1[redacted]", value) if isinstance(value, str) else value
            for value in record.args
        )
    return True


def configure_logging() -> None:
    logging.getLogger("uvicorn.access").addFilter(mask_cod_token)
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.format_exc_info,
            redact,
            structlog.processors.JSONRenderer(ensure_ascii=False),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(logging.INFO),
    )
