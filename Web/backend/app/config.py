"""Environment-backed application settings.

The production process receives its Supabase service key only through the
server environment.  This module deliberately does not load a key from a
file or provide a local database fallback.
"""

from __future__ import annotations

import os
from dataclasses import dataclass


def _origins(raw: str) -> tuple[str, ...]:
    """Parse a comma-separated allowlist and reject wildcard CORS entries."""

    values = []
    for item in raw.split(","):
        origin = item.strip().rstrip("/")
        if origin and origin != "*" and origin not in values:
            values.append(origin)
    return tuple(values)


@dataclass(frozen=True, slots=True)
class Settings:
    """Runtime settings used by the API and the Supabase repository."""

    supabase_url: str | None = None
    supabase_secret_key: str | None = None
    allowed_origins: tuple[str, ...] = ()
    host: str = "0.0.0.0"
    port: int = 8000
    supabase_timeout_seconds: float = 10.0
    auth_session_key: str | None = None
    auth_cookie_secure: bool = True
    auth_site_url: str = "http://127.0.0.1:4173/"
    supabase_publishable_key: str | None = None

    @classmethod
    def from_env(cls) -> "Settings":
        raw_port = os.getenv("PORT", "8000").strip()
        try:
            port = int(raw_port)
        except ValueError as exc:
            raise ValueError("PORT must be an integer") from exc
        if not 1 <= port <= 65535:
            raise ValueError("PORT must be between 1 and 65535")

        raw_timeout = os.getenv("SUPABASE_TIMEOUT_SECONDS", "10").strip()
        try:
            timeout = float(raw_timeout)
        except ValueError as exc:
            raise ValueError("SUPABASE_TIMEOUT_SECONDS must be numeric") from exc
        if timeout <= 0:
            raise ValueError("SUPABASE_TIMEOUT_SECONDS must be positive")

        url = os.getenv("SUPABASE_URL", "").strip() or None
        secret_key = os.getenv("SUPABASE_SECRET_KEY", "").strip() or None
        return cls(
            supabase_url=url,
            supabase_secret_key=secret_key,
            allowed_origins=_origins(os.getenv("ALLOWED_ORIGINS", "")),
            host=os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0",
            port=port,
            supabase_timeout_seconds=timeout,
            auth_session_key=os.getenv("AUTH_SESSION_KEY", "").strip() or None,
            auth_cookie_secure=os.getenv("AUTH_COOKIE_SECURE", "true").lower() != "false",
            auth_site_url=os.getenv("AUTH_SITE_URL", "http://127.0.0.1:4173/").strip(),
            supabase_publishable_key=(
                os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
                or os.getenv("SUPABASE_ANON_KEY", "").strip()
                or None
            ),
        )

    @property
    def database_configured(self) -> bool:
        """Whether both required Supabase server credentials are present."""

        return bool(self.supabase_url and self.supabase_secret_key)
