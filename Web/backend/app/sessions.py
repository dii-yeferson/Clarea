"""Supabase Auth behind a same-origin BFF with revocable HttpOnly sessions."""
from __future__ import annotations
import asyncio
import hashlib
import hmac
import json
import re
import secrets
import time
from collections import deque
from datetime import datetime, timezone
from urllib.parse import urlencode
from uuid import UUID
import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from .permissions import account_role, permissions_for


class EmailInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=254)


class LoginInput(EmailInput):
    password: SecretStr = Field(min_length=1, max_length=1024)


class PasswordInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: SecretStr = Field(min_length=12, max_length=128)


class ExchangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    refresh_token: SecretStr = Field(min_length=10, max_length=8192)


def email_value(value):
    value = value.strip()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise HTTPException(422, "Escribe un correo válido.")
    return value


def public_user(value):
    try:
        identifier = str(UUID(value["id"]))
        email = str(value["email"])
    except (KeyError, ValueError, TypeError):
        raise HTTPException(503, "El servicio no pudo confirmar la sesión.") from None
    role = account_role(value)
    return {"id": identifier, "email": email, "role": role, "permissions": permissions_for(role)}


class SessionStore:
    """Persist only a cookie digest and encrypted provider credentials."""
    def __init__(self, settings, transport=None):
        self.settings, self.transport = settings, transport

    async def request(self, method, *, params=None, body=None):
        key = self.settings.supabase_secret_key
        headers = {"apikey": key, "Prefer": "return=representation"}
        if not key.startswith("sb_secret_"):
            headers["Authorization"] = f"Bearer {key}"
        try:
            async with httpx.AsyncClient(timeout=15, transport=self.transport) as client:
                r = await client.request(method, f"{self.settings.supabase_url.rstrip('/')}/rest/v1/web_sessions", headers=headers, params=params, json=body)
            if not r.is_success:
                raise HTTPException(503, "No pudimos consultar la sesión. Intenta nuevamente.")
            return r.json() if r.content else []
        except (httpx.HTTPError, ValueError):
            raise HTTPException(503, "No pudimos consultar la sesión. Intenta nuevamente.") from None

    async def get(self, digest):
        rows = await self.request("GET", params={"id_hash": f"eq.{digest}", "select": "*", "limit": "1"})
        return rows[0] if rows else None

    async def create(self, row):
        await self.request("DELETE", params={"expires_at": "lt."+datetime.now(timezone.utc).isoformat()})
        await self.request("POST", body=row)

    async def update(self, digest, sealed):
        rows = await self.request("PATCH", params={"id_hash": f"eq.{digest}"}, body={"sealed": sealed})
        if not rows:
            raise HTTPException(401, "Tu sesión terminó. Vuelve a iniciar sesión.")

    async def delete(self, digest):
        await self.request("DELETE", params={"id_hash": f"eq.{digest}"})

    async def delete_user(self, user_id):
        await self.request("DELETE", params={"user_id": f"eq.{user_id}"})


class SupabaseAuth:
    def __init__(self, settings, transport=None, store=None):
        self.settings, self.transport = settings, transport
        self.store = store or SessionStore(settings, transport)
        self.refresh_lock = asyncio.Lock()
        self.cookie_name = "__Host-anemia_session" if settings.auth_cookie_secure else "anemia_session"

    def configured(self):
        if not self.settings.database_configured or not self.settings.auth_session_key:
            raise HTTPException(503, "El servicio de acceso todavía no está configurado.")
        try:
            return Fernet(self.settings.auth_session_key.encode("ascii"))
        except (ValueError, UnicodeError):
            raise HTTPException(503, "El servicio de acceso todavía no está configurado.") from None

    def origin(self, request):
        if request.headers.get("origin") not in self.settings.allowed_origins:
            raise HTTPException(403, "Abre la aplicación para realizar esta acción.")

    async def provider(self, method, path, *, token=None, body=None):
        self.configured()
        headers = {"apikey": self.settings.supabase_secret_key}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            async with httpx.AsyncClient(timeout=20, transport=self.transport) as client:
                r = await client.request(method, f"{self.settings.supabase_url.rstrip('/')}/auth/v1/{path}", headers=headers, json=body)
        except httpx.RequestError:
            raise HTTPException(503, "No pudimos conectar con el servicio de acceso.") from None
        if r.status_code == 429:
            raise HTTPException(429, "Hay varios intentos. Espera unos minutos y vuelve a intentarlo.")
        if r.status_code in (400, 401, 403, 422):
            raise HTTPException(401, "No pudimos validar el acceso. Revisa tus datos y confirma tu correo si acabas de registrarte.")
        if not r.is_success:
            raise HTTPException(503, "El servicio de acceso no está disponible. Intenta nuevamente.")
        try:
            return r.json() if r.content else None
        except ValueError:
            raise HTTPException(503, "El servicio devolvió una respuesta no válida.") from None

    def seal(self, value):
        return self.configured().encrypt(json.dumps(value).encode()).decode()

    def unseal(self, value):
        try:
            return json.loads(self.configured().decrypt(value.encode()))
        except (InvalidToken, ValueError, KeyError, TypeError):
            raise HTTPException(401, "Tu sesión terminó. Vuelve a iniciar sesión.") from None

    async def issue(self, result, response, request):
        try:
            access, refresh = result["access_token"], result["refresh_token"]
            expires = time.time() + max(1, min(int(result["expires_in"]), 86400))
            user = public_user(await self.provider("GET", "user", token=access))
        except (KeyError, TypeError, ValueError):
            raise HTTPException(503, "El servicio no pudo confirmar la sesión.") from None
        secret, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        digest = hashlib.sha256(secret.encode()).hexdigest()
        expiry = datetime.fromtimestamp(time.time()+7*86400, timezone.utc).isoformat()
        await self.store.create({"id_hash": digest, "user_id": user["id"], "sealed": self.seal({"access": access, "refresh": refresh, "expires": expires, "csrf": csrf}), "expires_at": expiry})
        previous = request.cookies.get(self.cookie_name)
        if previous and re.fullmatch(r"[A-Za-z0-9_-]{43}", previous):
            await self.store.delete(hashlib.sha256(previous.encode()).hexdigest())
        response.set_cookie(self.cookie_name, secret, max_age=7*86400, path="/", httponly=True, secure=self.settings.auth_cookie_secure, samesite="lax")
        return {"user": user, "csrf_token": csrf}

    async def require(self, request, *, write=False):
        secret = request.cookies.get(self.cookie_name, "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", secret):
            self.configured()
            raise HTTPException(401, "Inicia sesión para guardar y consultar tus evaluaciones.")
        digest = hashlib.sha256(secret.encode()).hexdigest()
        return await self._require_session(request, digest, write=write)

    def issue_upload_credential(self, request, evaluation_id):
        return self.seal({
            "upload_evaluation": str(evaluation_id),
            "session_digest": request.state.auth_session["digest"],
            "nonce": secrets.token_urlsafe(32),
        })

    async def require_upload(self, request, credential, evaluation_id):
        try:
            ticket = self.unseal(credential)
        except HTTPException as exc:
            if exc.status_code != 401:
                raise
            ticket = None
        if not isinstance(ticket, dict) or ticket.get("upload_evaluation") != str(evaluation_id):
            raise HTTPException(401, "El permiso de análisis terminó. Vuelve a solicitarlo desde tu cuenta.")
        digest = ticket.get("session_digest")
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise HTTPException(401, "El permiso de análisis terminó. Vuelve a solicitarlo desde tu cuenta.")
        return await self._require_session(request, digest, write=False)

    async def _require_session(self, request, digest, *, write):
        self.configured()
        row = await self.store.get(digest)
        if not row or datetime.fromisoformat(row["expires_at"].replace("Z", "+00:00")).timestamp() <= time.time():
            raise HTTPException(401, "Tu sesión terminó. Vuelve a iniciar sesión.")
        tokens = self.unseal(row["sealed"])
        if write:
            self.origin(request)
            if not hmac.compare_digest(tokens["csrf"], request.headers.get("x-csrf-token", "")):
                raise HTTPException(403, "Actualiza la página y vuelve a intentarlo.")
        if tokens["expires"] <= time.time()+60:
            # Render currently runs one instance; serialize refresh and re-read under the lock.
            async with self.refresh_lock:
                latest = await self.store.get(digest)
                if not latest:
                    raise HTTPException(401, "Tu sesión terminó.")
                tokens = self.unseal(latest["sealed"])
                if tokens["expires"] <= time.time()+60:
                    try:
                        refreshed = await self.provider("POST", "token?grant_type=refresh_token", body={"refresh_token": tokens["refresh"]})
                        tokens.update(access=refreshed["access_token"], refresh=refreshed["refresh_token"], expires=time.time()+int(refreshed["expires_in"]))
                        await self.store.update(digest, self.seal(tokens))
                    except HTTPException as exc:
                        if exc.status_code == 401:
                            await self.store.delete(digest)
                        raise
        user = public_user(await self.provider("GET", "user", token=tokens["access"]))
        if user["id"] != row["user_id"]:
            raise HTTPException(401, "No pudimos validar la sesión.")
        request.state.auth_session = {"digest": digest, "tokens": tokens, "user": user}
        return user


def auth_router(settings, app):
    router = APIRouter(prefix="/api/v1/auth", tags=["Account access"])
    app.state.auth = SupabaseAuth(settings)
    attempts = deque()

    def attempt(request):
        app.state.auth.origin(request)
        now = time.monotonic()
        while attempts and attempts[0] < now-60:
            attempts.popleft()
        if len(attempts) >= 30:
            raise HTTPException(429, "Hay varios intentos. Espera un minuto.")
        attempts.append(now)

    @router.post("/login")
    async def login(body: LoginInput, request: Request, response: Response):
        attempt(request)
        result = await app.state.auth.provider("POST", "token?grant_type=password", body={"email": email_value(body.email), "password": body.password.get_secret_value()})
        return await app.state.auth.issue(result, response, request)

    @router.post("/signup")
    async def signup(body: LoginInput, request: Request, response: Response):
        attempt(request)
        password = body.password.get_secret_value()
        if not 12 <= len(password) <= 128:
            raise HTTPException(422, "Usa una contraseña de 12 a 128 caracteres.")
        result = await app.state.auth.provider("POST", "signup?"+urlencode({"redirect_to": settings.auth_site_url}), body={"email": email_value(body.email), "password": password})
        if result and result.get("access_token"):
            return await app.state.auth.issue(result, response, request)
        return {"message": "Si el correo puede registrarse, recibirás un enlace para confirmar tu cuenta. Revisa también la carpeta de spam."}

    @router.post("/recover")
    async def recover(body: EmailInput, request: Request):
        attempt(request)
        await app.state.auth.provider("POST", "recover?"+urlencode({"redirect_to": settings.auth_site_url}), body={"email": email_value(body.email)})
        return {"message": "Si existe una cuenta para ese correo, recibirás un enlace para restablecer la contraseña."}

    @router.post("/exchange")
    async def exchange(body: ExchangeInput, request: Request, response: Response):
        attempt(request)
        result = await app.state.auth.provider("POST", "token?grant_type=refresh_token", body={"refresh_token": body.refresh_token.get_secret_value()})
        return await app.state.auth.issue(result, response, request)

    @router.get("/session")
    async def session(request: Request):
        user = await app.state.auth.require(request)
        return {"user": user, "csrf_token": request.state.auth_session["tokens"]["csrf"]}

    @router.post("/password")
    async def password(body: PasswordInput, request: Request, response: Response):
        await app.state.auth.require(request, write=True)
        session = request.state.auth_session
        await app.state.auth.provider("PUT", "user", token=session["tokens"]["access"], body={"password": body.password.get_secret_value()})
        await app.state.auth.store.delete_user(session["user"]["id"])
        try:
            await app.state.auth.provider("POST", "logout?scope=global", token=session["tokens"]["access"])
        except HTTPException:
            pass
        response.delete_cookie(app.state.auth.cookie_name, path="/", secure=settings.auth_cookie_secure, httponly=True, samesite="lax")
        return {"message": "Contraseña actualizada. Inicia sesión con tu nueva contraseña."}

    @router.post("/logout", status_code=204)
    async def logout(request: Request, response: Response):
        await app.state.auth.require(request, write=True)
        session = request.state.auth_session
        await app.state.auth.store.delete(session["digest"])
        response.delete_cookie(app.state.auth.cookie_name, path="/", secure=settings.auth_cookie_secure, httponly=True, samesite="lax")
        try:
            await app.state.auth.provider("POST", "logout?scope=local", token=session["tokens"]["access"])
        except HTTPException:
            pass

    return router
