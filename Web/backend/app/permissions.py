"""Per-account permissions granted by trusted Supabase app metadata."""
from enum import StrEnum

from .errors import APIError


class Permission(StrEnum):
    EVALUATIONS_READ = "evaluations:read"
    EVALUATIONS_WRITE = "evaluations:write"
    EVALUATIONS_EXPORT = "evaluations:export"
    CAPTURES_REVIEW = "captures:review"
    INFERENCE_RUN = "inference:run"
    LABORATORY_WRITE = "laboratory:write"
    MONITORING_READ = "monitoring:read"
    MONITORING_EXPORT = "monitoring:export"


MONITORING_PERMISSIONS = frozenset({Permission.MONITORING_READ, Permission.MONITORING_EXPORT})
ROLE_PERMISSIONS = {
    "personal": frozenset(Permission),
    "admin": frozenset(Permission),
    "operador": frozenset({
        Permission.EVALUATIONS_READ,
        Permission.EVALUATIONS_WRITE,
        Permission.CAPTURES_REVIEW,
        Permission.INFERENCE_RUN,
    }),
    "analista": MONITORING_PERMISSIONS,
    "supervisor": MONITORING_PERMISSIONS | {
        Permission.EVALUATIONS_READ,
        Permission.EVALUATIONS_EXPORT,
        Permission.LABORATORY_WRITE,
    },
}


def account_role(value: dict) -> str:
    metadata = value.get("app_metadata", {})
    if not isinstance(metadata, dict):
        return "sin_acceso"
    role = metadata.get("hemovia_role", "personal")
    return role if isinstance(role, str) and role in ROLE_PERMISSIONS else "sin_acceso"


def permissions_for(role: str) -> list[Permission]:
    return sorted(ROLE_PERMISSIONS.get(role, ()))


def check_permission(user: dict, permission: Permission) -> None:
    if permission not in user["permissions"]:
        raise APIError(403, "PERMISSION_DENIED", "Tu rol no tiene permiso para realizar esta acción.")
