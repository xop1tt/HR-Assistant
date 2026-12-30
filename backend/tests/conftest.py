import os
import sys
import tempfile
import uuid
from pathlib import Path

import pytest

_tmp = tempfile.mkdtemp(prefix="hra-test-")
os.environ.setdefault("HRA_DATABASE_URL", f"sqlite:///{_tmp}/test.db")
os.environ["HRA_STORAGE_DIR"] = f"{_tmp}/files"
os.environ["HRA_ALLOW_SIGNUP"] = "true"
os.environ["HRA_COOKIE_SECURE"] = "false"
os.environ["HRA_JOBS_MODE"] = "inline"
os.environ.pop("HRA_AI_CONFIG_PATH", None)
os.environ["HRA_AI_DEMO"] = "true"  # мок-модель: тесты не ходят к настоящим провайдерам
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

FIXTURES = Path(__file__).parent / "fixtures"
# Новый при каждом запуске: в репозитории нет ни одного пароля, даже учебного.
PASSWORD = f"Aa1-{uuid.uuid4().hex[:12]}"


@pytest.fixture(scope="session", name="app")
def _app():
    from app.main import app as fastapi_app

    return fastapi_app


def first(items):
    """Первый подходящий элемент; если его нет, тест падает с понятной причиной, а не со StopIteration."""
    for item in items:
        return item
    raise AssertionError("подходящего элемента нет")


def make_client(app, register: bool = True, org: str = "Org"):
    from fastapi.testclient import TestClient

    c = TestClient(app, headers={"X-Requested-With": "hra"})
    c.__enter__()
    if register:
        email = f"admin-{uuid.uuid4().hex[:8]}@hra.dev"
        r = c.post("/api/auth/register", json={"organization": org, "email": email, "password": PASSWORD})
        if r.status_code != 201:
            raise AssertionError(r.text)
        c.email = email
    return c


@pytest.fixture
def client(app):
    c = make_client(app)
    yield c
    c.__exit__(None, None, None)


@pytest.fixture
def new_client(app):
    made = []

    def factory(**kw):
        c = make_client(app, **kw)
        made.append(c)
        return c

    yield factory
    for c in made:
        c.__exit__(None, None, None)


@pytest.fixture
def fixture_text():
    return lambda name: (FIXTURES / name).read_text(encoding="utf-8")


@pytest.fixture
def fixture_bytes():
    return lambda name: (FIXTURES / name).read_bytes()


@pytest.fixture(autouse=True)
def _reset_login_limiter():
    from app.security import login_limiter

    login_limiter.clear()


@pytest.fixture(autouse=True)
def _fast_router(monkeypatch):
    """Повторы маршрутизатора без пауз и чистый счётчик сбоев в каждом тесте."""
    from app.ai import router

    monkeypatch.setattr(router.AIRouter, "retry_delays", (0.0, 0.0))
    router.breaker.clear()


@pytest.fixture(autouse=True)
def _offline_dns(monkeypatch):
    """Тесты не ходят в DNS: проверка SSRF (app/netguard.py) видит «имя не разрешается» и адрес не отклоняет.
    Тесты защиты от SSRF подставляют свои ответы DNS."""
    import socket

    from app import netguard

    def offline(host, port=None):
        raise socket.gaierror(f"offline test: {host}")

    monkeypatch.setattr(netguard, "resolve", offline)
