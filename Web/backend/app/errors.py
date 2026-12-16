class APIError(Exception):
    """Safe, structured API error."""

    def __init__(self, status_code: int, code: str, message: str, field: str | None = None):
        self.status_code = status_code
        self.code = code
        self.message = message
        self.field = field
        super().__init__(message)


class InputQualityError(ValueError):
    """La captura no supera los controles técnicos del flujo."""


class BundleError(RuntimeError):
    """El manifiesto o alguno de sus artefactos no está listo."""


class InputContractError(ValueError):
    """La solicitud no coincide con el modo de inferencia elegido."""
