import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.routes import router
from .config import get_settings
from .db import Base, engine


@asynccontextmanager
async def lifespan(app: FastAPI):
    # MVP: схема создаётся при старте. Этап 1: миграции Alembic.
    Base.metadata.create_all(engine)
    yield


logging.basicConfig(level=logging.INFO)
app = FastAPI(title="AI Recruitment Assistant", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware, allow_origins=get_settings().cors_origins, allow_methods=["*"], allow_headers=["*"],
)
app.include_router(router)
