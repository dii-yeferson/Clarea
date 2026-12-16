"""Repository boundary and Supabase PostgREST implementation.

The API depends on this small interface so tests can use a fake repository.
Production uses Supabase PostgREST over HTTPS. Account history uses the
session JWT, and privileged operations use the backend-only service key.
"""

from __future__ import annotations

from typing import Any, Protocol
from datetime import datetime, timezone
from uuid import UUID

import httpx

from .config import Settings
from .models import CaptureMetadata, CaptureRecord, EvaluationHistoryFields, EvaluationRecord, MODALITIES, OperationalMetadata


class RepositoryUnavailable(RuntimeError):
    """The database cannot be reached or is not configured."""


class RepositoryConflict(RuntimeError):
    """A persistence constraint rejected a request."""


class EvaluationNotFound(RuntimeError):
    """The requested evaluation does not exist."""


class IncompleteCaptures(RuntimeError):
    """An atomic completion attempt did not observe exactly three captures."""

    def __init__(self, count: int):
        self.count = count
        super().__init__(f"expected exactly 3 captures, found {count}")


class EvaluationRepository(Protocol):
    async def healthcheck(self) -> None: ...

    async def create_evaluation(self, code: str, token_hash: str, owner_id: str, metadata: OperationalMetadata | None = None) -> EvaluationRecord: ...

    async def list_evaluations(self, owner_id: str, access_token: str, *, limit: int, offset: int) -> list[EvaluationRecord]: ...

    async def export_page(self, owner_id: str, access_token: str, *, after_id: UUID | None, as_of: str, limit: int) -> list[EvaluationRecord]: ...

    async def save_prediction(self, record: EvaluationRecord, values: dict[str, Any]) -> None: ...

    async def record_inference_event(self, event: dict[str, Any]) -> None: ...

    async def monitoring_report(self, owner_id: str, days: int) -> dict[str, Any]: ...

    async def monitoring_simulation_report(self, owner_id: str, days: int) -> dict[str, Any] | None: ...

    async def monitoring_simulation_available(self, owner_id: str) -> bool: ...

    async def confirm_lab(self, evaluation_id: UUID, owner_id: str, access_token: str, values: dict[str, Any]) -> EvaluationRecord: ...

    async def get_evaluation(self, evaluation_id: UUID) -> EvaluationRecord | None: ...

    async def get_owned_evaluation(self, evaluation_id: UUID, owner_id: str, access_token: str) -> EvaluationRecord | None: ...

    async def issue_upload_ticket(self, evaluation_id: UUID, digest: str) -> None: ...

    async def consume_upload_ticket(self, evaluation_id: UUID, digest: str) -> bool: ...

    async def upsert_capture(
        self, evaluation_id: UUID, modality: str, payload: CaptureMetadata
    ) -> EvaluationRecord: ...

    async def delete_capture(self, evaluation_id: UUID, modality: str) -> None: ...

    async def complete_evaluation(self, evaluation_id: UUID) -> EvaluationRecord: ...


class UnconfiguredRepository:
    """Fail closed when Supabase credentials are absent."""

    async def healthcheck(self) -> None:
        raise RepositoryUnavailable("Supabase configuration is missing")

    async def create_evaluation(self, code: str, token_hash: str, owner_id: str, metadata: OperationalMetadata | None = None) -> EvaluationRecord:
        raise RepositoryUnavailable("Supabase configuration is missing")

    async def get_evaluation(self, evaluation_id: UUID) -> EvaluationRecord | None:
        raise RepositoryUnavailable("Supabase configuration is missing")

    async def _unavailable(self, *args: Any, **kwargs: Any) -> Any:
        raise RepositoryUnavailable("Supabase configuration is missing")

    list_evaluations = export_page = confirm_lab = get_owned_evaluation = _unavailable
    issue_upload_ticket = consume_upload_ticket = save_prediction = _unavailable
    record_inference_event = monitoring_report = _unavailable
    monitoring_simulation_report = monitoring_simulation_available = _unavailable

    async def upsert_capture(
        self, evaluation_id: UUID, modality: str, payload: CaptureMetadata
    ) -> EvaluationRecord:
        raise RepositoryUnavailable("Supabase configuration is missing")

    async def delete_capture(self, evaluation_id: UUID, modality: str) -> None:
        raise RepositoryUnavailable("Supabase configuration is missing")

    async def complete_evaluation(self, evaluation_id: UUID) -> EvaluationRecord:
        raise RepositoryUnavailable("Supabase configuration is missing")


class SupabaseRepository:
    """PostgREST repository using the Supabase service key on the server."""

    _history_select = "id,code,owner_id,status,analysis_status,created_at,updated_at,completed_at," + ",".join(EvaluationHistoryFields.model_fields)
    _public_select = _history_select + ",captures(modality,mime,bytes,width,height,duration_seconds)"
    _evaluation_select = _public_select + ",token_hash"

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None):
        if not settings.database_configured:
            raise RepositoryUnavailable("Supabase configuration is missing")
        assert settings.supabase_url is not None
        assert settings.supabase_secret_key is not None
        self._base_url = settings.supabase_url.rstrip("/") + "/rest/v1"
        self._publishable_key = settings.supabase_publishable_key
        if self._publishable_key == settings.supabase_secret_key or (
            self._publishable_key and self._publishable_key.startswith("sb_secret_")
        ):
            self._publishable_key = None
        self._headers = {
            "apikey": settings.supabase_secret_key,
            "Accept": "application/json",
            "Content-Type": "application/json",
            "Content-Profile": "public",
            "Accept-Profile": "public",
        }
        if not settings.supabase_secret_key.startswith("sb_secret_"):
            self._headers["Authorization"] = f"Bearer {settings.supabase_secret_key}"
        self._client = client or httpx.AsyncClient(timeout=settings.supabase_timeout_seconds)
        self._owns_client = client is None

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    def _url(self, resource: str) -> str:
        return f"{self._base_url}/{resource.lstrip('/')}"

    async def _send(self, method: str, resource: str, **kwargs: Any) -> httpx.Response:
        headers = {**self._headers, **kwargs.pop("headers", {})}
        try:
            response = await self._client.request(
                method,
                self._url(resource),
                headers=headers,
                **kwargs,
            )
        except httpx.HTTPError as exc:
            raise RepositoryUnavailable("Supabase request failed") from exc
        if response.status_code >= 500:
            raise RepositoryUnavailable("Supabase service unavailable")
        if response.status_code >= 400:
            if response.status_code == 409:
                raise RepositoryConflict("Supabase constraint rejected the request")
            raise RepositoryUnavailable("Supabase request was rejected")
        return response

    @staticmethod
    def _json(response: httpx.Response) -> Any:
        try:
            return response.json()
        except ValueError as exc:
            raise RepositoryUnavailable("Supabase returned invalid JSON") from exc

    @classmethod
    def _record(cls, row: dict[str, Any]) -> EvaluationRecord:
        captures: dict[str, CaptureRecord] = {}
        for item in row.get("captures") or []:
            captures[item["modality"]] = CaptureRecord(
                modality=item["modality"],
                mime=item["mime"],
                bytes=int(item["bytes"]),
                width=int(item["width"]),
                height=int(item["height"]),
                duration_seconds=(
                    float(item["duration_seconds"])
                    if item.get("duration_seconds") is not None
                    else None
                ),
                object_key=item.get("object_key"),
                created_at=item.get("created_at"),
                updated_at=item.get("updated_at"),
            )
        try:
            evaluation_id = UUID(str(row["id"]))
        except (KeyError, ValueError) as exc:
            raise RepositoryUnavailable("Supabase returned an invalid evaluation") from exc
        return EvaluationRecord(
            id=evaluation_id,
            code=str(row.get("code", "")),
            token_hash=row.get("token_hash"),
            status=str(row.get("status", "draft")),
            analysis_status=str(row.get("analysis_status", "unavailable")),
            owner_id=UUID(row['owner_id']) if row.get('owner_id') else None,
            captures=captures,
            created_at=row.get("created_at"),
            updated_at=row.get("updated_at"),
            completed_at=row.get("completed_at"),
            history=EvaluationHistoryFields.model_validate({key: row[key] for key in EvaluationHistoryFields.model_fields if key in row}),
        )

    async def healthcheck(self) -> None:
        await self._send(
            "GET",
            "evaluations",
            params={"select": "id", "limit": "1"},
        )

    async def create_evaluation(self, code: str, token_hash: str, owner_id: str, metadata: OperationalMetadata | None = None) -> EvaluationRecord:
        response = await self._send(
            "POST",
            "evaluations",
            params={"select": self._evaluation_select},
            headers={"Prefer": "return=representation"},
            json={"code": code, "consent": True, "token_hash": token_hash, "owner_id": owner_id,
                  **(metadata.model_dump(exclude_none=True) if metadata else {})},
        )
        rows = self._json(response)
        if not isinstance(rows, list) or not rows:
            raise RepositoryUnavailable("Supabase did not return the new evaluation")
        return self._record(rows[0])

    async def get_evaluation(self, evaluation_id: UUID) -> EvaluationRecord | None:
        response = await self._send(
            "GET",
            "evaluations",
            params={
                "select": self._evaluation_select,
                "id": f"eq.{evaluation_id}",
                "limit": "1",
            },
        )
        rows = self._json(response)
        if not isinstance(rows, list) or not rows:
            return None
        return self._record(rows[0])

    async def _user_rows(
        self, method: str, owner_id: str, access_token: str, params: dict[str, Any], **kwargs: Any
    ) -> list[EvaluationRecord]:
        # PostgREST evaluates auth.uid() using this verified session JWT.
        if not self._publishable_key or not access_token:
            raise RepositoryUnavailable("Supabase account access is not configured")
        response = await self._send(
            method, "evaluations",
            headers={
                "apikey": self._publishable_key,
                "Authorization": f"Bearer {access_token}",
                "Prefer": "return=representation",
            },
            params={**params, "owner_id": f"eq.{owner_id}"},
            **kwargs,
        )
        rows = self._json(response)
        if not isinstance(rows, list):
            raise RepositoryUnavailable("Supabase returned invalid account evaluations")
        return [self._record(row) for row in rows]

    async def get_owned_evaluation(self, evaluation_id: UUID, owner_id: str, access_token: str) -> EvaluationRecord | None:
        rows = await self._user_rows("GET", owner_id, access_token, {
            "select": self._public_select, "id": f"eq.{evaluation_id}", "limit": 1,
        })
        return rows[0] if rows else None

    async def list_evaluations(self, owner_id: str, access_token: str, *, limit: int, offset: int) -> list[EvaluationRecord]:
        return await self._user_rows("GET", owner_id, access_token, {
            "select": self._public_select, "order": "created_at.desc,id.desc", "limit": limit, "offset": offset,
        })

    async def export_page(
        self, owner_id: str, access_token: str, *, after_id: UUID | None, as_of: str, limit: int
    ) -> list[EvaluationRecord]:
        params = {"select": self._history_select, "created_at": f"lte.{as_of}", "order": "id.asc", "limit": str(limit)}
        if after_id:
            params["id"] = f"gt.{after_id}"
        return await self._user_rows("GET", owner_id, access_token, params)

    async def save_prediction(self, record: EvaluationRecord, values: dict[str, Any]) -> None:
        if record.owner_id is None or not record.completed_at:
            raise RepositoryConflict("Evaluation is unavailable for inference")
        response = await self._send("PATCH", "evaluations", headers={"Prefer": "return=representation"},
            params={"select": "id", "id": f"eq.{record.id}", "owner_id": f"eq.{record.owner_id}",
                    "status": "eq.completed", "completed_at": f"eq.{record.completed_at}",
                    "fecha_confirmacion_lab": "is.null"},
            json={**values, "analysis_status": "completed", "updated_at": values["fecha_inferencia"]})
        if not self._json(response):
            raise RepositoryConflict("Evaluation changed before inference could be recorded")

    async def record_inference_event(self, event: dict[str, Any]) -> None:
        await self._send("POST", "inference_events", json=event, timeout=2.0,
                         headers={"Prefer": "return=minimal"})

    async def monitoring_report(self, owner_id: str, days: int) -> dict[str, Any]:
        response = await self._send("POST", "rpc/monitoring_report", json={
            "p_owner_id": owner_id, "p_days": days,
        })
        report = self._json(response)
        if not isinstance(report, dict):
            raise RepositoryUnavailable("Supabase returned an invalid monitoring report")
        return report

    async def monitoring_simulation_report(self, owner_id: str, days: int) -> dict[str, Any] | None:
        response = await self._send("POST", "rpc/monitoring_report_for_source", json={
            "p_owner_id": owner_id, "p_days": days, "p_simulated": True,
        })
        report = self._json(response)
        if report is not None and (not isinstance(report, dict) or report.get("source") != "simulated"):
            raise RepositoryUnavailable("Supabase returned an invalid monitoring simulation report")
        return report

    async def monitoring_simulation_available(self, owner_id: str) -> bool:
        response = await self._send("GET", "monitoring_simulation_people", params={
            "select": "person_no", "owner_id": f"eq.{owner_id}", "limit": "1",
        })
        rows = self._json(response)
        if not isinstance(rows, list):
            raise RepositoryUnavailable("Supabase returned invalid simulation availability")
        return bool(rows)

    async def confirm_lab(
        self, evaluation_id: UUID, owner_id: str, access_token: str, values: dict[str, Any]
    ) -> EvaluationRecord:
        params = {"select": self._public_select, "id": f"eq.{evaluation_id}"}
        rows = await self._user_rows("PATCH", owner_id, access_token,
            {**params, "score_experimental": "not.is.null"}, json=values)
        if not rows:
            if await self.get_owned_evaluation(evaluation_id, owner_id, access_token):
                raise RepositoryConflict("Se requiere una inferencia antes de confirmar el laboratorio")
            raise EvaluationNotFound
        return rows[0]

    async def issue_upload_ticket(self, evaluation_id, digest):
        expires = datetime.fromtimestamp(datetime.now(timezone.utc).timestamp()+300,timezone.utc).isoformat()
        await self._send('PATCH','evaluations',params={'id':f'eq.{evaluation_id}'},json={'token_hash':digest,'upload_token_expires_at':expires})

    async def consume_upload_ticket(self, evaluation_id, digest):
        response = await self._send('POST','rpc/consume_upload_ticket',json={'p_evaluation_id':str(evaluation_id),'p_token_hash':digest})
        return self._json(response) is True

    async def upsert_capture(
        self, evaluation_id: UUID, modality: str, payload: CaptureMetadata
    ) -> EvaluationRecord:
        body = {
            "evaluation_id": str(evaluation_id),
            "modality": modality,
            **payload.model_dump(exclude_none=True),
        }
        await self._send(
            "POST",
            "captures",
            params={"on_conflict": "evaluation_id,modality"},
            headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
            json=body,
        )
        record = await self.get_evaluation(evaluation_id)
        if record is None:
            raise EvaluationNotFound
        return record

    async def delete_capture(self, evaluation_id: UUID, modality: str) -> None:
        await self._send(
            "DELETE",
            "captures",
            params={
                "evaluation_id": f"eq.{evaluation_id}",
                "modality": f"eq.{modality}",
            },
            headers={"Prefer": "return=minimal"},
        )

    async def complete_evaluation(self, evaluation_id: UUID) -> EvaluationRecord:
        response = await self._send(
            "POST",
            "rpc/complete_evaluation",
            json={"p_evaluation_id": str(evaluation_id)},
        )
        rows = self._json(response)
        if not isinstance(rows, list) or not rows:
            raise EvaluationNotFound
        count = int(rows[0].get("capture_count", -1))
        if count != len(MODALITIES):
            raise IncompleteCaptures(count)
        record = await self.get_evaluation(evaluation_id)
        if record is None:
            raise EvaluationNotFound
        return record
