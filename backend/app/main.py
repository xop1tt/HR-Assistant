import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from . import tasks  # noqa: F401  регистрирует обработчики фоновых задач
from .api import admin, ai_admin, analytics, auth, health, insights, routes
from .api.deps import csrf_guard
from .config import get_settings
from .migrations import upgrade_db
from .version import current_version


@asynccontextmanager
async def lifespan(app: FastAPI):
    if get_settings().auto_migrate:
        upgrade_db()
    yield


logging.basicConfig(level=logging.INFO)
settings = get_settings()
app = FastAPI(
    title="AI Recruitment Assistant", version=current_version(), lifespan=lifespan,
    dependencies=[Depends(csrf_guard)],
    docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None,
)
if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                       allow_headers=["Content-Type", "X-Requested-With"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    if not request.url.path.startswith("/api/docs"):
        response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    return response


app.include_router(health.router)
app.include_router(auth.router)
app.include_router(routes.router)
app.include_router(admin.router)
app.include_router(insights.router)
app.include_router(ai_admin.router)
app.include_router(analytics.router)
