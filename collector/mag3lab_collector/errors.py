"""Collector error types.

CollectorAuthError is permanent for this token (invalid or revoked): the
service loop stops and asks the operator to pair again. ApiError carries a
retryable flag so the outbox can decide between retry and dead-letter.
"""


class CollectorError(Exception):
    """Base error for the collector."""


class ConfigError(CollectorError):
    """Local configuration is missing or invalid."""


class PairingError(CollectorError):
    """Pairing code exchange failed."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class Mt5Error(CollectorError):
    """MetaTrader 5 terminal or package error."""


class CollectorAuthError(CollectorError):
    """Collector token is invalid or revoked. Permanent until re-pairing."""


class ApiError(CollectorError):
    """Edge Function request failed."""

    def __init__(self, status: int, code: str, message: str, retryable: bool):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retryable = retryable
