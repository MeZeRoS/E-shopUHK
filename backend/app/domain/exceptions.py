"""Domain errors. The API layer maps them to RFC 7807 responses."""


class DomainError(Exception):
    """`code` is stable for clients, `status` is the HTTP mapping."""

    code = "domain_error"
    status = 409

    def __init__(self, detail: str, *, field: str | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        self.field = field


class InvalidOrderStateTransitionError(DomainError):
    code = "invalid_state_transition"


class NotFoundError(DomainError):
    code = "not_found"
    status = 404


class ConflictError(DomainError):
    code = "conflict"


class ValidationFailedError(DomainError):
    code = "validation_failed"
    status = 422


class AuthenticationError(DomainError):
    code = "unauthenticated"
    status = 401


class PermissionDeniedError(DomainError):
    code = "forbidden"
    status = 403


class RateLimitedError(DomainError):
    code = "rate_limited"
    status = 429


class TokenInvalidError(DomainError):
    code = "cod_token_invalid"
    status = 410


class WrongEanError(DomainError):
    code = "wrong_ean"


class QuantityExceededError(DomainError):
    code = "quantity_exceeded"


class WeightDeviationError(DomainError):
    code = "weight_deviation"


class WrongCarrierError(DomainError):
    code = "wrong_carrier"
