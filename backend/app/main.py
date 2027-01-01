import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import DataError

from . import crashes, tasks  # noqa: F401  регистрирует обработчики фоновых задач
from .api import (
    admin,
    ai_admin,
    analytics,
    auth,
    health,
    insights,
    monitoring,
    prefs,
    recovery,
    routes,
    sources,
    transfer,
    two_factor,
)
from .api.deps import csrf_guard
from .config import get_settings
from .i18n import LanguageMiddleware, request_language, translate
from .migrations import upgrade_db
from .netconfig import use_system_certificates
from .version import current_version


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if get_settings().auto_migrate:
        upgrade_db()
    yield


logging.basicConfig(level=logging.INFO)
settings = get_settings()
use_system_certificates()
app = FastAPI(
    title="AI Recruitment Assistant", version=current_version(), lifespan=lifespan,
    dependencies=[Depends(csrf_guard)],
    docs_url="/api/docs" if settings.api_docs else None,
    openapi_url="/api/openapi.json" if settings.api_docs else None, redoc_url=None,
)


PERMISSIONS_POLICY = ("accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), "
                      "payment=(), usb=()")
UI_CSP = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; "
          "base-uri 'self'; form-action 'self'; frame-ancestors 'none'")

if settings.local_mode:
    # Движок слушает 127.0.0.1; проверка Host закрывает DNS rebinding со сторонних сайтов.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


app.add_middleware(LanguageMiddleware)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    # Камера, микрофон, геолокация и прочие возможности браузера интерфейсу не нужны.
    response.headers.setdefault("Permissions-Policy", PERMISSIONS_POLICY)
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    response.headers.setdefault("Cross-Origin-Resource-Policy", "same-site")
    if not request.url.path.startswith("/api/"):
        # Интерфейс, который раздаёт сам движок (локальный режим): та же политика, что у Caddy в проде.
        response.headers.setdefault("Content-Security-Policy", UI_CSP)
        if request.url.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif not request.url.path.startswith("/api/docs"):
        response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    return response


# Добавляется последним, то есть работает снаружи остальных: иначе ответ, который дал другой middleware,
# уходит без заголовков CORS, и браузер показывает вместо него сетевую ошибку.
if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                       allow_headers=["Content-Type", "X-Requested-With", "X-HRA-Idle"])


@app.exception_handler(DataError)
def bad_value(_request: Request, exc: DataError) -> JSONResponse:
    """PostgreSQL не принял само значение, например нулевой символ в строке: это ошибка в запросе, а не сбой программы."""
    logging.getLogger(__name__).warning("database rejected a value: %s", type(exc.orig).__name__)
    return JSONResponse({"detail": "В тексте есть недопустимые символы"}, 422)


@app.exception_handler(Exception)
def server_error(request: Request, exc: Exception) -> JSONResponse:
    """Ошибка в коде: интерфейс получает отчёт о сбое и предлагает его отправить. Сама ошибка остаётся в журнале."""
    # Обработчик работает снаружи LanguageMiddleware, поэтому переводит сам.
    text = "Внутренняя ошибка программы"
    body: dict = {"detail": translate(text) if request_language(request.scope) == "en" else text}
    if getattr(request.state, "signed_in", False):
        body["crash"] = crashes.report("api", exc)
    return JSONResponse(body, 500, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


app.include_router(health.router)
app.include_router(auth.router)
app.include_router(two_factor.router)
app.include_router(recovery.router)
app.include_router(routes.router)
app.include_router(admin.router)
app.include_router(insights.router)
app.include_router(ai_admin.router)
app.include_router(analytics.router)
app.include_router(monitoring.router)
app.include_router(transfer.router)
app.include_router(prefs.router)
app.include_router(sources.router)

if settings.static_dir:
    # После API: всё, что не /api, — файлы интерфейса (маршруты SPA живут в #hash).
    app.mount("/", StaticFiles(directory=settings.static_dir, html=True, check_dir=False), name="ui")
