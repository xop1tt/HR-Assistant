from collections.abc import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


def make_engine(url: str):
    if url.startswith("sqlite"):
        from pathlib import Path

        path = url.removeprefix("sqlite:///")
        if path and path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        return create_engine(url, connect_args={"check_same_thread": False})
    return create_engine(url, pool_pre_ping=True)


engine = make_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def open_session(org_id: str) -> Session:
    """Сессия, привязанная к организации.

    В PostgreSQL выставляет app.organization_id, по которому работают политики RLS
    (см. sql/rls.sql). Приложение дополнительно фильтрует каждый запрос по org_id.
    """
    db = SessionLocal()
    if db.bind.dialect.name == "postgresql":
        db.execute(text("select set_config('app.organization_id', :org, false)"), {"org": org_id})
    return db


def session_scope(org_id: str) -> Iterator[Session]:
    db = open_session(org_id)
    try:
        yield db
    finally:
        db.close()
