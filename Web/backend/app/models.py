"""API schemas and internal records for the metadata-only screening API."""

from __future__ import annotations

from dataclasses import dataclass, field
import re
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator


Modality = Literal["nails", "palm", "fingertip"]
MODALITIES: tuple[str, str, str] = ("nails", "palm", "fingertip")
ANALYSIS_STATUS = "unavailable"
MAX_NAILS_BYTES = 12 * 1024 * 1024
MAX_VIDEO_BYTES = 80 * 1024 * 1024
MAX_DIMENSION = 12_000
MAX_DURATION_SECONDS = 600.0
IMAGE_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
VIDEO_MIMES = frozenset({"video/mp4", "video/webm", "video/quicktime"})


class StrictRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OperationalMetadata(StrictRequestModel):
    sexo: Literal["F", "M", "No especificado"] | None = None
    edad: StrictInt | None = Field(default=None, ge=1, le=120)
    sintomas: list[Literal["fatiga", "palidez", "mareos", "disnea", "ninguno"]] | None = Field(default=None, max_length=5)
    consentimiento_uso_secundario: StrictBool = False

    @field_validator("sintomas")
    @classmethod
    def valid_checklist(cls, values):
        if values and (len(set(values)) != len(values) or ("ninguno" in values and len(values) != 1)):
            raise ValueError("Selecciona síntomas distintos o únicamente ninguno.")
        return values


class LabConfirmation(StrictRequestModel):
    hb_referencia_g_dl: Decimal = Field(gt=0, lt=100, max_digits=4, decimal_places=2)
    metodo_referencia: Literal["Hemograma venoso", "Hemoglobinómetro capilar", "Otro"]
    clasificacion_clinica_ref: Literal["Normal", "Anemia leve", "Anemia moderada", "Anemia severa"]
    fecha_confirmacion_lab: AwareDatetime | None = None
    notas_operativas: str | None = Field(
        default=None, max_length=500, description="Notas operativas sin datos personales identificables."
    )


class EvaluationHistoryFields(OperationalMetadata):
    score_experimental: float | None = None
    alerta_umbral: bool | None = None
    etiqueta_experimental: str | None = None
    modelo_version: str | None = None
    umbral_aplicado: float | None = None
    fecha_inferencia: datetime | None = None
    hb_referencia_g_dl: float | None = None
    metodo_referencia: str | None = None
    clasificacion_clinica_ref: str | None = None
    fecha_confirmacion_lab: datetime | None = None
    notas_operativas: str | None = None


class EvaluationCreate(OperationalMetadata):
    code: str = Field(min_length=3, max_length=24)
    consent: StrictBool

    @field_validator("code")
    @classmethod
    def validate_code(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_-]{3,24}", value):
            raise ValueError("code must contain only letters, numbers, '_' or '-'")
        return value

    @field_validator("consent")
    @classmethod
    def require_consent(cls, value: bool) -> bool:
        if value is not True:
            raise ValueError("consent must be true")
        return value


class CaptureMetadata(StrictRequestModel):
    mime: str = Field(min_length=1, max_length=80)
    bytes: StrictInt = Field(gt=0, le=MAX_VIDEO_BYTES)
    width: StrictInt = Field(gt=0, le=MAX_DIMENSION)
    height: StrictInt = Field(gt=0, le=MAX_DIMENSION)
    duration_seconds: float | None = Field(default=None, ge=0, le=MAX_DURATION_SECONDS)

    @field_validator("mime")
    @classmethod
    def normalize_mime(cls, value: str) -> str:
        return value.strip().lower()


@dataclass(slots=True)
class CaptureRecord:
    modality: str
    mime: str
    bytes: int
    width: int
    height: int
    duration_seconds: float | None = None
    object_key: str | None = None
    created_at: datetime | str | None = None
    updated_at: datetime | str | None = None


@dataclass(slots=True)
class EvaluationRecord:
    id: UUID
    code: str
    token_hash: str | None
    status: str
    analysis_status: str = ANALYSIS_STATUS
    owner_id: UUID | None = None
    captures: dict[str, CaptureRecord] = field(default_factory=dict)
    created_at: datetime | str | None = None
    updated_at: datetime | str | None = None
    completed_at: datetime | str | None = None
    history: EvaluationHistoryFields = field(default_factory=EvaluationHistoryFields)


class CaptureResponse(StrictRequestModel):
    mime: str
    bytes: int
    width: int
    height: int
    duration_seconds: float | None = None


class AnalysisSummary(StrictRequestModel):
    status: Literal["unavailable", "completed"] = ANALYSIS_STATUS
    clinical_values: None = None


class EvaluationResponse(EvaluationHistoryFields):
    id: UUID
    code: str
    status: Literal["draft", "completed"]
    analysis_status: Literal["unavailable", "completed"] = ANALYSIS_STATUS
    created_at: datetime | None = None
    captures: dict[str, CaptureResponse | None]
    analysis: AnalysisSummary = Field(default_factory=AnalysisSummary)


class EvaluationListResponse(StrictRequestModel):
    items: list[EvaluationResponse]
    next_offset: int | None = None


class EvaluationCreatedResponse(OperationalMetadata):
    id: UUID
    status: Literal["draft", "completed"]
    analysis_status: Literal["unavailable"] = ANALYSIS_STATUS


class CapabilitiesResponse(StrictRequestModel):
    schema_version: Literal["1.0"] = "1.0"
    purpose: Literal["screening"] = "screening"
    analysis_status: Literal["available", "unavailable"] = ANALYSIS_STATUS
    modalities: tuple[Literal["nails", "palm", "fingertip"], ...] = MODALITIES
    storage: dict[str, str]


def validate_capture_policy(modality: str, payload: CaptureMetadata) -> str | None:
    """Return a field name when metadata violates modality policy."""

    if modality == "nails":
        if payload.mime not in IMAGE_MIMES:
            return "mime"
        if payload.bytes > MAX_NAILS_BYTES:
            return "bytes"
        if payload.duration_seconds is not None:
            return "duration_seconds"
        return None
    if modality in {"palm", "fingertip"}:
        if payload.duration_seconds is None or payload.duration_seconds <= 0:
            return "duration_seconds"
        if payload.mime not in VIDEO_MIMES:
            return "mime"
        if payload.bytes > MAX_VIDEO_BYTES:
            return "bytes"
        return None
    return "modality"


def public_evaluation(record: EvaluationRecord) -> EvaluationResponse:
    """Build a response without token hashes, owner details, object keys or files."""

    captures: dict[str, CaptureResponse | None] = {}
    for modality in MODALITIES:
        capture = record.captures.get(modality)
        captures[modality] = (
            None
            if capture is None
            else CaptureResponse(
                mime=capture.mime,
                bytes=capture.bytes,
                width=capture.width,
                height=capture.height,
                duration_seconds=capture.duration_seconds,
            )
        )
    status = record.status if record.status in {"draft", "completed"} else "draft"
    analysis_status = "completed" if record.history.score_experimental is not None else ANALYSIS_STATUS
    return EvaluationResponse(
        **record.history.model_dump(),
        id=record.id,
        code=record.code,
        status=status,  # type: ignore[arg-type]
        analysis_status=analysis_status,
        analysis=AnalysisSummary(status=analysis_status),
        created_at=record.created_at,
        captures=captures,
    )


def capture_to_dict(payload: CaptureMetadata) -> dict[str, Any]:
    """Serialize validated metadata for PostgREST or a fake repository."""

    return payload.model_dump(exclude_none=True)
