from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


def _strip_values(context) -> None:
    """Убрать значения строк из ошибок PostgreSQL. hide_parameters прячет параметры запроса, но сам сервер добавляет
    к ошибке DETAIL: «Key (email)=(…) already exists» или «Failing row contains (…)» со всей строкой. В таблицах с RLS
    он этого не делает, а в users, invites и jobs — да. Остаётся первая фраза: в ней имя таблицы, столбца или
    ограничения. У ошибок в самом значении (класс 22) она приводит и его, поэтому от них остаётся только тип."""
    orig = context.original_exception
    diag = getattr(orig, "diag", None)
    if diag is None or diag.message_primary is None:
        return  # обрыв связи и ошибки самого драйвера: ответа сервера нет
    kind = type(orig).__name__
    orig.args = (kind if (diag.sqlstate or "").startswith("22") else diag.message_primary,)
    if context.sqlalchemy_exception is not None:
        context.sqlalchemy_exception.args = (f"({kind}) {orig.args[0]}",)


def make_engine(url: str):
    """hide_parameters: текст ошибки базы попадает в журнал сервера и в jobs.error, а в параметрах запроса — резюме и контакты."""
    if url.startswith("sqlite"):
        from pathlib import Path

        path = url.removeprefix("sqlite:///")
        if path and path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        sqlite_engine = create_engine(url, hide_parameters=True, connect_args={"check_same_thread": False, "timeout": 30})

        @event.listens_for(sqlite_engine, "connect")
        def _sqlite_pragmas(dbapi_conn, _record):
            # WAL: интерфейс читает, пока фоновая задача пишет (локальный режим настольной программы).
            cur = dbapi_conn.cursor()
            if path and path != ":memory:":
                cur.execute("PRAGMA journal_mode=WAL")
                # С WAL безопасно и заметно быстрее записи: fsync при контрольной точке, а не на каждой транзакции.
                cur.execute("PRAGMA synchronous=NORMAL")
            cur.close()

        @event.listens_for(sqlite_engine, "savepoint")
        def _sqlite_begin(conn, _name):
            # sqlite3 в Python сам начинает транзакцию только перед записью. Без неё первая точка сохранения
            # стала бы самой транзакцией: её фиксация записала бы данные, и общий откат их уже не отменил бы.
            if not conn.connection.dbapi_connection.in_transaction:
                conn.exec_driver_sql("BEGIN")

        return sqlite_engine
    pg_engine = create_engine(url, hide_parameters=True, pool_pre_ping=True)
    event.listen(pg_engine, "handle_error", _strip_values)
    return pg_engine


engine = make_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

_SET_ORG = text("select set_config('app.organization_id', :org, true)")


def is_postgres(db: Session) -> bool:
    return db.get_bind().dialect.name == "postgresql"


@event.listens_for(Session, "after_begin")
def _apply_org(session: Session, _transaction, connection) -> None:
    """В начале каждой транзакции выставить организацию для политик RLS.

    set_config(..., true) действует только до конца транзакции, поэтому значение
    не утекает в соединение пула, а после commit (когда сессия может получить
    другое соединение) выставляется заново.
    """
    if connection.dialect.name == "postgresql":
        connection.execute(_SET_ORG, {"org": session.info.get("org", "")})


def set_org(db: Session, org_id: str) -> None:
    """Привязать сессию к организации (RLS в PostgreSQL, миграция 0002).

    Приложение дополнительно фильтрует каждый запрос по organization_id.
    """
    db.info["org"] = org_id or ""
    if is_postgres(db) and db.in_transaction():
        db.connection().execute(_SET_ORG, {"org": db.info["org"]})


def close_session(db: Session) -> None:
    db.close()


def open_session(org_id: str | None = None) -> Session:
    db = SessionLocal()
    set_org(db, org_id or "")
    return db
