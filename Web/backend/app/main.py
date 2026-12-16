"""Evaluation metadata and authenticated experimental inference."""

from __future__ import annotations

import hashlib
import csv
import io
import json
import logging
import secrets
import re
import time
import asyncio
import tempfile
from pathlib import Path
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import FastAPI, Header, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from .inference import FusionModel
from .errors import APIError, InputQualityError
from .capture_review import ReviewReceipts, inspect_captures, file_digests, pipeline_fingerprint, POLICY_VERSION
from .xlsx_exports import EVALUATION_COLUMNS, XLSX_MEDIA_TYPE, WorkbookExport, monitoring_workbook

from .config import Settings
from .permissions import Permission, check_permission
from .sessions import auth_router
from .models import (
    ANALYSIS_STATUS,
    MODALITIES,
    CapabilitiesResponse,
    CaptureMetadata,
    EvaluationCreate,
    EvaluationCreatedResponse,
    EvaluationListResponse,
    EvaluationResponse,
    LabConfirmation,
    OperationalMetadata,
    public_evaluation,
    validate_capture_policy,
)
from .repository import (
    EvaluationNotFound,
    EvaluationRepository,
    IncompleteCaptures,
    RepositoryConflict,
    RepositoryUnavailable,
    SupabaseRepository,
    UnconfiguredRepository,
)

capture_log = logging.getLogger("uvicorn.error.capture_upload")
monitoring_log = logging.getLogger("uvicorn.error.inference_monitoring")
upload_attempt_pattern = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")

MONITORING_METRICS = {
    "totals": ("evaluations", "completed", "alerts", "lab_confirmed", "attempts", "succeeded", "rejected", "failed", "p50_ms", "p95_ms"),
    "by_version": ("attempts", "succeeded", "rejected", "failed", "p50_ms", "p95_ms"),
    "daily": ("evaluations", "completed", "alerts"),
    "by_age": ("count", "alerts"),
    "by_sex": ("count", "alerts"),
    "by_quality": ("count",),
    "reasons": ("count",),
}

INFERENCE_REASONS = frozenset({
    "INPUT_MISSING_MODALITY", "INPUT_QUALITY", "INPUT_INVALID", "INPUT_CHANGED",
    "BODY_TOO_LARGE", "CAPTURE_REVIEW_REQUIRED", "CAPTURE_REVIEW_EXPIRED",
    "LAB_ALREADY_CONFIRMED", "MODEL_BUSY", "MODEL_UNAVAILABLE", "INFERENCE_FAILED",
    "PERSISTENCE_CONFLICT", "SERVICE_UNAVAILABLE",
})


def _csv_cell(value):
    if isinstance(value, bool):
        return "Sí" if value else "No"
    if isinstance(value, list):
        return ", ".join(value)
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def _xlsx_download(data: bytes, filename: str) -> Response:
    return Response(data, media_type=XLSX_MEDIA_TYPE,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


def _encoder_digest(model: FusionModel) -> str | None:
    try:
        manifest = json.loads((model.directory / "encoder_manifest.json").read_text(encoding="utf-8"))
        digest = manifest.get("sha256") if isinstance(manifest, dict) else None
        return digest if isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) else None
    except (OSError, ValueError):
        return None


def _capture_stage(request: Request, stage: str) -> None:
    attempt = getattr(request.state, "upload_attempt", None)
    if attempt:
        capture_log.info("capture_upload attempt=%s action=%s stage=%s", attempt, request.url.path.rsplit("/", 1)[-1], stage)


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", str(uuid4()))


def _error_body(request: Request, error: APIError) -> dict[str, object]:
    payload: dict[str, object] = {
        "code": error.code,
        "message": error.message,
        "requestId": _request_id(request),
    }
    if error.field:
        payload["field"] = error.field
    return {"error": payload}


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _new_access_token() -> str:
    """Generate a URL-safe token from exactly 256 random bits."""

    return secrets.token_urlsafe(32)


def _parse_bearer(value: str | None) -> str:
    if not value:
        raise APIError(401, "AUTH_INVALID", "A Bearer token is required")
    scheme, separator, token = value.partition(" ")
    if scheme.lower() != "bearer" or not separator or not re.fullmatch(r"[A-Za-z0-9_-]{1,512}={0,2}", token):
        raise APIError(401, "AUTH_INVALID", "A valid Bearer token is required")
    return token


def _repo_for(settings: Settings, repository: EvaluationRepository | None) -> EvaluationRepository:
    if repository is not None:
        return repository
    if not settings.database_configured:
        return UnconfiguredRepository()
    return SupabaseRepository(settings)


def create_app(
    settings: Settings | None = None,
    repository: EvaluationRepository | None = None,
) -> FastAPI:
    settings = settings or Settings.from_env()
    repo = _repo_for(settings, repository)
    model = FusionModel()
    model_trace = {
        "version": model.bundle["version"],
        "encoder_sha256": _encoder_digest(model),
        "fusion_sha256": model.sha,
        "capture_policy": POLICY_VERSION,
    }
    inference_lock = asyncio.Lock()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        close = getattr(app.state.repository, "close", None)
        if close is not None:
            await close()

    app = FastAPI(
        title="Clarea Research API",
        version="0.3.0",
        description=(
            "Experimental DINOv3 fusion inference for anemia research. "
            "It does not diagnose or infer haemoglobin; originals are temporary."
        ),
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.repository = repo
    app.state.model = model
    app.state.capture_inspector = inspect_captures
    app.state.review_receipts = ReviewReceipts(settings.auth_session_key.encode() if settings.auth_session_key else secrets.token_bytes(32))
    app.include_router(auth_router(settings, app))
    creation_times: deque[float] = deque()
    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request.state.request_id = str(uuid4())
        inference_request = request.method == 'POST' and (
            request.url.path.endswith(('/infer','/preview')) or request.url.path == '/api/v1/public-inference'
        )
        if inference_request:
            attempt = request.headers.get("x-upload-attempt", "")
            if upload_attempt_pattern.fullmatch(attempt):
                request.state.upload_attempt = attempt
                _capture_stage(request, "request_received")
            length=request.headers.get('content-length','')
            if not length.isdigit() or int(length)>174*1024*1024:
                _capture_stage(request, "size_rejected")
                return JSONResponse(status_code=413,content={'error':{'code':'BODY_TOO_LARGE','message':'La solicitud supera el límite permitido'}})
            original_receive = request._receive
            received = 0
            async def bounded_receive():
                nonlocal received
                message = await original_receive()
                if message['type'] == 'http.request':
                    received += len(message.get('body', b''))
                    if received > 174*1024*1024:
                        raise HTTPException(413, 'La solicitud supera el límite permitido')
                return message
            request._receive = bounded_receive
        if request.method in {"POST", "PUT", "PATCH"} and not inference_request:
            chunks = []
            size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > 16384:
                    return JSONResponse(status_code=413, content={"error": {"code": "BODY_TOO_LARGE", "message": "Solo se admiten metadatos"}})
                chunks.append(chunk)
            request._body = b"".join(chunks)
        if request.method == "POST" and request.url.path == "/api/v1/evaluations":
            now = time.monotonic()
            while creation_times and creation_times[0] < now - 60:
                creation_times.popleft()
            if len(creation_times) >= 60:
                return JSONResponse(status_code=429, content={"error": {"code": "RATE_LIMITED", "message": "Intenta nuevamente más tarde"}}, headers={"Retry-After": "60"})
            creation_times.append(now)
        response = await call_next(request)
        if inference_request:
            _capture_stage(request, f"response_{response.status_code}")
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["Cache-Control"] = "no-store"
        response.headers["CDN-Cache-Control"] = "no-store"
        response.headers["Netlify-CDN-Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    # Apply CORS to early rejections from the request-size middleware, too.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Capture-Review", "X-Review-Confirmed", "X-Upload-Attempt"],
    )

    @app.exception_handler(APIError)
    async def api_error_handler(request: Request, exc: APIError):
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return JSONResponse(
            status_code=exc.status_code,
            content=_error_body(request, exc),
            headers=headers,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(request: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        location = first.get("loc", ())
        field = str(location[-1]) if location else None
        error = APIError(
            422,
            "REQUEST_SCHEMA_INVALID",
            "The request body or path is invalid",
            field=field,
        )
        return JSONResponse(status_code=422, content=_error_body(request, error))

    @app.exception_handler(RepositoryUnavailable)
    async def unavailable_handler(request: Request, exc: RepositoryUnavailable):
        error = APIError(
            503,
            "SERVICE_UNAVAILABLE",
            "The persistence service is unavailable",
        )
        return JSONResponse(status_code=503, content=_error_body(request, error))

    @app.exception_handler(RepositoryConflict)
    async def conflict_handler(request: Request, exc: RepositoryConflict):
        error = APIError(409, "PERSISTENCE_CONFLICT", "The request conflicts with stored data")
        return JSONResponse(status_code=409, content=_error_body(request, error))

    @app.exception_handler(IncompleteCaptures)
    async def incomplete_handler(request: Request, exc: IncompleteCaptures):
        error = APIError(
            409,
            "INPUT_MISSING_MODALITY",
            "Exactly three captures (nails, palm and fingertip) are required",
        )
        return JSONResponse(status_code=409, content=_error_body(request, error))

    @app.exception_handler(EvaluationNotFound)
    async def not_found_handler(request: Request, exc: EvaluationNotFound):
        error = APIError(404, "EVALUATION_NOT_FOUND", "Evaluation not found")
        return JSONResponse(status_code=404, content=_error_body(request, error))

    async def authorized_evaluation(
        request: Request, evaluation_id: UUID, permission: Permission, *, authorization: str | None = None
    ):
        if authorization:
            token = _parse_bearer(authorization)
            if not await app.state.repository.consume_upload_ticket(evaluation_id,_token_hash(token)):
                raise APIError(401,'AUTH_INVALID','El permiso de análisis terminó. Vuelve a solicitarlo desde tu cuenta.')
            user = await app.state.auth.require_upload(request, token, evaluation_id)
        else:
            user = await app.state.auth.require(request, write=True)
        check_permission(user, permission)
        record = await app.state.repository.get_evaluation(evaluation_id)
        if record is None or str(record.owner_id) != user['id']:
            raise EvaluationNotFound
        return record

    async def account_credentials(request: Request, permission: Permission, *, write: bool = False) -> tuple[str, str]:
        user = await app.state.auth.require(request, write=write)
        check_permission(user, permission)
        return user["id"], request.state.auth_session["tokens"]["access"]

    @app.get("/healthz", tags=["operations"])
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz", tags=["operations"])
    async def readyz() -> dict[str, str]:
        await app.state.repository.healthcheck()
        return {"status": "ready", "database": "ok"}

    @app.get('/api/v1/model', tags=['inference'])
    async def model_info():
        return {'status':'available' if model.ready() else 'unavailable','model':'DINOv3 local + fusión 111',
            **model_trace, 'threshold':model.bundle['threshold'],
            'validation_auroc':0.7540581082804221,'validation_scope':'nested development OOF, n=525; not external test',
            'modalities':list(MODALITIES),'purpose':'research_only','originals':'temporary_deleted_after_request',
            'capture_review_required':True,'partial_capture_preview':True,'capture_review_policy':POLICY_VERSION}

    public_inference_times: dict[str, deque[float]] = {}

    @app.post('/api/v1/public-inference', tags=['inference'])
    async def public_inference(request: Request):
        """Run one anonymous research inference. Uploads and results are never persisted."""
        now = time.monotonic()
        client_ip = request.client.host if request.client else 'unknown'
        attempts = public_inference_times.setdefault(client_ip, deque())
        while attempts and attempts[0] < now - 60:
            attempts.popleft()
        if len(attempts) >= 4:
            raise APIError(429, 'RATE_LIMITED', 'Has alcanzado el límite temporal. Espera un minuto e inténtalo de nuevo.')
        attempts.append(now)
        if not model.ready():
            raise APIError(503, 'MODEL_UNAVAILABLE', 'El modelo experimental no está disponible.')
        if inference_lock.locked():
            raise APIError(429, 'MODEL_BUSY', 'Hay otra prueba en curso. Espera un momento e inténtalo de nuevo.')

        limits = {'nails': 12 * 1024 * 1024, 'palm': 80 * 1024 * 1024, 'fingertip': 80 * 1024 * 1024}
        mime_types = {
            'nails': {'image/jpeg', 'image/png', 'image/webp'},
            'palm': {'video/mp4', 'video/webm', 'video/quicktime'},
            'fingertip': {'video/mp4', 'video/webm', 'video/quicktime'},
        }
        try:
            async with request.form(max_files=3, max_fields=0) as form:
                if set(form) != set(MODALITIES) or len(form.multi_items()) != len(MODALITIES):
                    raise APIError(422, 'INPUT_MISSING_MODALITY', 'Selecciona una foto de uñas y videos de palma y yema.')
                with tempfile.TemporaryDirectory(prefix='clarea-public-') as temp:
                    paths = {}
                    for name in MODALITIES:
                        upload = form[name]
                        if not isinstance(upload, UploadFile) or upload.content_type not in mime_types[name]:
                            raise APIError(422, 'INPUT_INVALID', 'El formato de una captura no coincide con su modalidad.')
                        path = Path(temp) / name
                        total = 0
                        with path.open('wb') as target:
                            while chunk := await upload.read(1024 * 1024):
                                total += len(chunk)
                                if total > limits[name]:
                                    raise APIError(413, 'BODY_TOO_LARGE', 'Uno de los archivos supera el límite permitido.')
                                target.write(chunk)
                        if total == 0:
                            raise APIError(422, 'INPUT_INVALID', 'Una de las capturas está vacía.')
                        paths[name] = path
                    async with inference_lock:
                        result = await run_in_threadpool(model.predict, paths)
                    return {**result, 'retention': 'not_stored'}
        except InputQualityError as exc:
            raise APIError(422, 'INPUT_QUALITY', str(exc)) from exc
        except APIError:
            raise
        except HTTPException as exc:
            code = 'BODY_TOO_LARGE' if exc.status_code == 413 else 'INPUT_INVALID'
            raise APIError(exc.status_code, code, 'No se pudieron procesar los archivos.') from exc
        except Exception as exc:
            raise APIError(503, 'INFERENCE_FAILED', 'No fue posible completar el análisis experimental.') from exc

    async def process_authorized_captures(record, request, *, preview):
        evaluation_id = record.id
        _capture_stage(request, "authorized")
        if record.status!='completed':raise APIError(409,'INPUT_MISSING_MODALITY','Completa las tres capturas primero')
        if not model.ready():raise APIError(503,'MODEL_UNAVAILABLE','El modelo no está disponible')
        review_token=request.headers.get('x-capture-review')
        if not preview and (not review_token or request.headers.get('x-review-confirmed')!='true'):
            raise APIError(409,'CAPTURE_REVIEW_REQUIRED','Genera y confirma la vista previa de los recortes antes de analizar.')
        if not preview and record.history.fecha_confirmacion_lab is not None:
            raise APIError(409, "LAB_ALREADY_CONFIRMED", "La evaluación ya tiene confirmación de laboratorio.")
        if inference_lock.locked():raise APIError(429,'MODEL_BUSY','Hay un análisis en curso; intenta de nuevo')
        async with inference_lock:
            try:
                async with request.form(max_files=3,max_fields=0) as form:
                    names = set(form)
                    if not names or not names.issubset(MODALITIES) or len(form.multi_items()) != len(names):
                        raise APIError(422,'INPUT_INVALID','Envía un archivo por cada modalidad seleccionada.')
                    if not preview and names != set(MODALITIES):
                        raise APIError(422,'INPUT_MISSING_MODALITY','El análisis requiere uñas, palma y yema.')
                    with tempfile.TemporaryDirectory(prefix='anemia-') as temp:
                        paths={}
                        for name in form:
                            upload=form[name]
                            if not isinstance(upload,UploadFile):raise APIError(422,'INPUT_INVALID','Archivo inválido')
                            saved=record.captures.get(name)
                            if saved is None or upload.size!=saved.bytes or upload.content_type!=saved.mime:
                                raise APIError(422,'INPUT_CHANGED','Los archivos difieren de los revisados')
                            path=Path(temp)/name;total=0;limit=(12 if name=='nails' else 80)*1024*1024
                            with path.open('wb') as target:
                                while chunk:=await upload.read(1024*1024):
                                    total+=len(chunk)
                                    if total>limit:raise APIError(413,'BODY_TOO_LARGE','Archivo demasiado grande')
                                    target.write(chunk)
                            paths[name]=path
                        _capture_stage(request, "files_received")
                        digests=await run_in_threadpool(file_digests,paths)
                        fingerprint=pipeline_fingerprint(model)
                        if preview:
                            result=await run_in_threadpool(app.state.capture_inspector,paths,model)
                            result['review_token']=None
                            for name,item in result['modalities'].items():
                                if item['status']=='review_required':
                                    item['review_token'],item['expires_at']=app.state.review_receipts.issue(
                                        evaluation_id,{name:digests[name]},fingerprint)
                            if result['status']=='review_required' and names==set(MODALITIES):
                                token,expires=app.state.review_receipts.issue(evaluation_id,digests,fingerprint)
                                result['review_token']=token;result['expires_at']=expires
                        else:
                            if not app.state.review_receipts.verify_final(review_token,evaluation_id,digests,fingerprint):
                                raise APIError(409,'CAPTURE_REVIEW_EXPIRED','Los archivos cambiaron o la revisión venció. Genera otra vista previa.')
                            result=await run_in_threadpool(model.predict,paths)
                            result['capture_review_policy']=POLICY_VERSION
                        result['evaluation_id']=str(evaluation_id)
            except InputQualityError as exc:
                raise APIError(422,'INPUT_QUALITY',str(exc)) from exc
            except APIError:raise
            except HTTPException as exc:
                code = 'BODY_TOO_LARGE' if exc.status_code == 413 else 'INPUT_INVALID'
                raise APIError(exc.status_code,code,'La solicitud de archivos no es válida') from exc
            except Exception as exc:
                raise APIError(503,'INFERENCE_FAILED','No fue posible completar el análisis técnico') from exc
            if not preview:
                await app.state.repository.save_prediction(record, {
                    "score_experimental": result["score"],
                    "alerta_umbral": bool(result["predicted_class"]),
                    "etiqueta_experimental": result["label"],
                    "modelo_version": result["version"],
                    "umbral_aplicado": result["threshold"],
                    "fecha_inferencia": datetime.now(timezone.utc).isoformat(),
                })
            return result

    async def process_captures(evaluation_id, request, authorization, *, preview):
        start = time.perf_counter()
        permission = Permission.CAPTURES_REVIEW if preview else Permission.INFERENCE_RUN
        record = await authorized_evaluation(request, evaluation_id, permission, authorization=authorization)
        outcome, reason = "succeeded", None
        try:
            result = await process_authorized_captures(record, request, preview=preview)
            if preview and result["status"] == "rejected":
                outcome, reason = "rejected", "INPUT_QUALITY"
            return result
        except APIError as exc:
            outcome = "failed" if exc.status_code >= 500 else "rejected"
            reason = exc.code if exc.code in INFERENCE_REASONS else "INFERENCE_FAILED"
            raise
        except RepositoryConflict:
            outcome, reason = "rejected", "PERSISTENCE_CONFLICT"
            raise
        except RepositoryUnavailable:
            outcome, reason = "failed", "SERVICE_UNAVAILABLE"
            raise
        except (Exception, asyncio.CancelledError):
            outcome, reason = "failed", "INFERENCE_FAILED"
            raise
        finally:
            if record.owner_id is not None:
                event = {
                    **model_trace,
                    "owner_id": str(record.owner_id),
                    "operation": "preview" if preview else "infer",
                    "outcome": outcome,
                    "reason": reason,
                    "latency_ms": round((time.perf_counter() - start) * 1000),
                }
                try:
                    await app.state.repository.record_inference_event(event)
                except (RepositoryUnavailable, RepositoryConflict):
                    monitoring_log.warning("Unable to persist inference telemetry")

    @app.post('/api/v1/evaluations/{evaluation_id}/preview',tags=['inference'])
    async def preview_captures(evaluation_id:UUID,request:Request,authorization:Annotated[str|None,Header()]=None):
        return await process_captures(evaluation_id,request,authorization,preview=True)

    @app.post('/api/v1/evaluations/{evaluation_id}/infer',tags=['inference'])
    async def infer(evaluation_id:UUID,request:Request,authorization:Annotated[str|None,Header()]=None):
        return await process_captures(evaluation_id,request,authorization,preview=False)

    async def monitoring_owner(request: Request, days: int, permission: Permission) -> str:
        user = await app.state.auth.require(request)
        check_permission(user, permission)
        if days not in (7, 30, 90):
            raise APIError(422, "REQUEST_SCHEMA_INVALID", "Selecciona un periodo de 7, 30 o 90 días", "days")
        return user["id"]

    async def get_monitoring_report(request: Request, days: int, permission: Permission, *, simulated: bool = False):
        owner_id = await monitoring_owner(request, days, permission)
        if simulated:
            report = await app.state.repository.monitoring_simulation_report(owner_id, days)
            if report is None:
                raise APIError(404, "SIMULATION_NOT_PROVISIONED", "Esta cuenta aún no tiene una cohorte simulada")
            return report
        return await app.state.repository.monitoring_report(owner_id, days)

    @app.get("/api/v1/monitoring", tags=["operations"])
    async def monitoring(request: Request, days: int = 30):
        owner_id = await monitoring_owner(request, days, Permission.MONITORING_READ)
        repository = app.state.repository
        report, simulation_available = await asyncio.gather(
            repository.monitoring_report(owner_id, days),
            repository.monitoring_simulation_available(owner_id),
        )
        return {**report, "simulation_available": simulation_available}

    def monitoring_csv(report):
        simulated = report.get("source") == "simulated"
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(("seccion", "grupo", "huella_onnx", "huella_fusion", "politica_captura", "metrica", "valor"))
        if simulated:
            writer.writerow(("fuente", "", "", "", "", "origen", "Datos simulados"))
        for field in ("period_days", "from", "to", "minimum_group_size"):
            writer.writerow(("periodo", "", "", "", "", field, _csv_cell(report[field])))
        for section, fields in MONITORING_METRICS.items():
            rows = [report[section]] if section == "totals" else report[section]
            for row in rows:
                group = row.get("group") or row.get("date") or row.get("code") or row.get("version") or ""
                identity = tuple(_csv_cell(row.get(field)) for field in ("encoder_sha256", "fusion_sha256", "capture_policy"))
                for field in fields:
                    writer.writerow((section, _csv_cell(group), *identity, field, _csv_cell(row[field])))
        filename = "clarea-reporte-simulado.csv" if simulated else "clarea-reporte-consolidado.csv"
        return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="{filename}"'})

    @app.get("/api/v1/monitoring/export.csv", tags=["operations"])
    async def export_monitoring(request: Request, days: int = 30):
        return monitoring_csv(await get_monitoring_report(request, days, Permission.MONITORING_EXPORT))

    @app.get("/api/v1/monitoring/export.xlsx", tags=["operations"])
    async def export_monitoring_xlsx(request: Request, days: int = 30) -> Response:
        report = await get_monitoring_report(request, days, Permission.MONITORING_EXPORT)
        data = await run_in_threadpool(monitoring_workbook, report)
        return _xlsx_download(data, "clarea-reporte-consolidado.xlsx")

    @app.get("/api/v1/monitoring/simulation", tags=["operations"])
    async def monitoring_simulation(request: Request, days: int = 30):
        return await get_monitoring_report(request, days, Permission.MONITORING_READ, simulated=True)

    @app.get("/api/v1/monitoring/simulation/export.csv", tags=["operations"])
    async def export_monitoring_simulation(request: Request, days: int = 30):
        return monitoring_csv(await get_monitoring_report(request, days, Permission.MONITORING_EXPORT, simulated=True))

    @app.get("/api/v1/monitoring/simulation/export.xlsx", tags=["operations"])
    async def export_monitoring_simulation_xlsx(request: Request, days: int = 30) -> Response:
        report = await get_monitoring_report(request, days, Permission.MONITORING_EXPORT, simulated=True)
        data = await run_in_threadpool(monitoring_workbook, report)
        return _xlsx_download(data, "clarea-reporte-simulado.xlsx")

    @app.get("/api/v1/capabilities", response_model=CapabilitiesResponse, tags=["capabilities"])
    async def capabilities() -> CapabilitiesResponse:
        return CapabilitiesResponse(
            analysis_status='available' if model.ready() else 'unavailable',
            storage={
                "originals": "temporary_deleted_after_inference",
                "metadata": "supabase",
                "object_storage": "not_implemented",
            }
        )

    @app.post(
        "/api/v1/evaluations",
        response_model=EvaluationCreatedResponse,
        status_code=201,
        tags=["evaluations"],
    )
    async def create_evaluation(payload: EvaluationCreate, request: Request) -> EvaluationCreatedResponse:
        user = await app.state.auth.require(request,write=True)
        check_permission(user, Permission.EVALUATIONS_WRITE)
        token = _new_access_token()
        metadata = OperationalMetadata.model_validate(
            payload.model_dump(include=set(OperationalMetadata.model_fields))
        )
        record = await app.state.repository.create_evaluation(payload.code, _token_hash(token), user["id"], metadata)
        return EvaluationCreatedResponse(
            **metadata.model_dump(),
            id=record.id,
            status="draft",
            analysis_status=ANALYSIS_STATUS,
        )

    @app.get("/api/v1/evaluations", response_model=EvaluationListResponse, tags=["evaluations"])
    async def my_evaluations(
        request: Request,
        limit: Annotated[int, Query(ge=1, le=100)] = 50,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> EvaluationListResponse:
        owner_id, access_token = await account_credentials(request, Permission.EVALUATIONS_READ)
        rows = await app.state.repository.list_evaluations(owner_id, access_token, limit=limit + 1, offset=offset)
        return EvaluationListResponse(
            items=[public_evaluation(row) for row in rows[:limit]],
            next_offset=offset + limit if len(rows) > limit else None,
        )

    async def evaluation_export_rows(owner_id: str, access_token: str):
        as_of = datetime.now(timezone.utc).isoformat()
        after_id = None
        while True:
            rows = await app.state.repository.export_page(
                owner_id, access_token, after_id=after_id, as_of=as_of, limit=250,
            )
            if not rows:
                break
            for row in rows:
                yield {
                    **row.history.model_dump(mode="json"),
                    "code": row.code,
                    "id": str(row.id),
                    "created_at": row.created_at,
                    "status": "Capturas completas" if row.status == "completed" else "Borrador",
                }
            after_id = rows[-1].id

    @app.get("/api/v1/evaluations/export.csv", tags=["evaluations"])
    async def export_evaluations(request: Request) -> Response:
        owner_id, access_token = await account_credentials(request, Permission.EVALUATIONS_EXPORT)
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(column.label for column in EVALUATION_COLUMNS)
        async for values in evaluation_export_rows(owner_id, access_token):
            writer.writerow(_csv_cell(values[column.key]) for column in EVALUATION_COLUMNS)
        return Response(
            output.getvalue().encode("utf-8-sig"),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="clarea-evaluaciones.csv"'},
        )

    @app.get("/api/v1/evaluations/export.xlsx", tags=["evaluations"])
    async def export_evaluations_xlsx(request: Request) -> Response:
        owner_id, access_token = await account_credentials(request, Permission.EVALUATIONS_EXPORT)
        export = WorkbookExport()
        table = export.table("Evaluaciones", EVALUATION_COLUMNS)
        async for values in evaluation_export_rows(owner_id, access_token):
            table.append(values)
        table.set_filter()
        data = await run_in_threadpool(export.finish)
        return _xlsx_download(data, "clarea-evaluaciones.xlsx")

    @app.patch(
        "/api/v1/evaluations/{evaluation_id}/lab-confirmation",
        response_model=EvaluationResponse,
        tags=["evaluations"],
    )
    async def confirm_lab(
        evaluation_id: UUID, payload: LabConfirmation, request: Request
    ) -> EvaluationResponse:
        owner_id, access_token = await account_credentials(request, Permission.LABORATORY_WRITE, write=True)
        values = payload.model_dump(mode="json", exclude_unset=True)
        if payload.fecha_confirmacion_lab is None:
            values.pop("fecha_confirmacion_lab", None)
        # The database fills the initial confirmation date when omitted.
        record = await app.state.repository.confirm_lab(evaluation_id, owner_id, access_token, values)
        return public_evaluation(record)

    @app.post('/api/v1/evaluations/{evaluation_id}/upload-ticket',tags=['evaluations'])
    async def upload_ticket(evaluation_id: UUID,request: Request):
        await authorized_evaluation(request, evaluation_id, Permission.CAPTURES_REVIEW)
        check_permission(request.state.auth_session["user"], Permission.INFERENCE_RUN)
        token = app.state.auth.issue_upload_credential(request, evaluation_id)
        await app.state.repository.issue_upload_ticket(evaluation_id,_token_hash(token))
        return {'upload_token':token,'expires_in':300}

    @app.get(
        "/api/v1/evaluations/{evaluation_id}",
        response_model=EvaluationResponse,
        tags=["evaluations"],
    )
    async def read_evaluation(
        evaluation_id: UUID,
        request: Request,
    ) -> EvaluationResponse:
        owner_id, access_token = await account_credentials(request, Permission.EVALUATIONS_READ)
        record = await app.state.repository.get_owned_evaluation(evaluation_id, owner_id, access_token)
        if record is None:
            raise EvaluationNotFound
        return public_evaluation(record)

    @app.put(
        "/api/v1/evaluations/{evaluation_id}/captures/{modality}",
        response_model=EvaluationResponse,
        tags=["captures"],
    )
    async def put_capture(
        evaluation_id: UUID,
        modality: str,
        payload: CaptureMetadata,
        request: Request,
    ) -> EvaluationResponse:
        record = await authorized_evaluation(request, evaluation_id, Permission.EVALUATIONS_WRITE)
        if modality not in MODALITIES:
            raise APIError(422, "REQUEST_SCHEMA_INVALID", "Unknown capture modality", "modality")
        field = validate_capture_policy(modality, payload)
        if field:
            raise APIError(
                422,
                "INPUT_POLICY_REJECTED",
                "Capture metadata does not match the modality policy",
                field,
            )
        updated = await app.state.repository.upsert_capture(
            record.id, modality, payload
        )
        return public_evaluation(updated)

    @app.delete(
        "/api/v1/evaluations/{evaluation_id}/captures/{modality}",
        status_code=204,
        tags=["captures"],
    )
    async def remove_capture(
        evaluation_id: UUID,
        modality: str,
        request: Request,
    ) -> Response:
        record = await authorized_evaluation(request, evaluation_id, Permission.EVALUATIONS_WRITE)
        if modality not in MODALITIES:
            raise APIError(422, "REQUEST_SCHEMA_INVALID", "Unknown capture modality", "modality")
        await app.state.repository.delete_capture(record.id, modality)
        return Response(status_code=204)

    @app.post(
        "/api/v1/evaluations/{evaluation_id}/complete",
        response_model=EvaluationResponse,
        tags=["evaluations"],
    )
    async def complete_evaluation(
        evaluation_id: UUID,
        request: Request,
    ) -> EvaluationResponse:
        await authorized_evaluation(request, evaluation_id, Permission.EVALUATIONS_WRITE)
        updated = await app.state.repository.complete_evaluation(evaluation_id)
        return public_evaluation(updated)

    return app


app = create_app()
