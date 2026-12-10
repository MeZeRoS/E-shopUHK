"""RFC 7807 problem responses."""

from collections.abc import Sequence
from http import HTTPStatus
from typing import Any

import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.domain.exceptions import DomainError

log = structlog.get_logger()


class RequestInvalidError(Exception):
    def __init__(self, errors: Sequence[Any]) -> None:
        super().__init__("Request validation failed")
        self.errors = errors


def problem(status: int, code: str, detail: str, errors: list[dict[str, str]] | None = None) -> JSONResponse:
    body: dict[str, Any] = {
        "type": f"urn:orderhub:{code}",
        "title": HTTPStatus(status).phrase,
        "status": status,
        "detail": detail,
        "code": code,
    }
    if errors:
        body["errors"] = errors
    return JSONResponse(body, status, media_type="application/problem+json")


def validation_problem(errors: Sequence[Any]) -> JSONResponse:
    # Input values are left out, because they may contain personal data.
    items = [
        {
            "field": ".".join(str(part) for part in error["loc"] if part not in ("body", "query", "path")),
            "message": str(error["msg"]),
        }
        for error in errors
    ]
    names = ", ".join(item["field"] for item in items if item["field"]) or "body"
    return problem(422, "validation_failed", f"Invalid or missing field: {names}", items)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(DomainError)
    async def domain_error(_: Request, error: DomainError) -> JSONResponse:
        errors = [{"field": error.field, "message": error.detail}] if error.field else None
        return problem(error.status, error.code, error.detail, errors)

    @app.exception_handler(RequestInvalidError)
    async def body_invalid(_: Request, error: RequestInvalidError) -> JSONResponse:
        return validation_problem(error.errors)

    @app.exception_handler(RequestValidationError)
    async def request_invalid(_: Request, error: RequestValidationError) -> JSONResponse:
        return validation_problem(error.errors())

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, error: HTTPException) -> JSONResponse:
        return problem(error.status_code, "http_error", str(error.detail))

    @app.exception_handler(Exception)
    async def unexpected(_: Request, error: Exception) -> JSONResponse:
        log.error("unhandled_error", exc_info=error)
        return problem(500, "internal_error", "Unexpected server error")
