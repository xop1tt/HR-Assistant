"""Отчёты о сбоях: в них нет текста исключений, а значит, и персональных данных с ключами."""
import json

import pytest

from app import crashes, jobs
from app.ai.base import ProviderError
from app.config import get_settings

# Всё, что нельзя отправлять. Телефон из 10 цифр подряд — случай, который пропускает очистка в Customers.
SECRETS = ["Иван Петров", "9001234567", "+7 900 123-45-67", "ivan@mail.ru", "sk-live-0123456789", r"C:\Users\Иван\резюме.pdf"]


def boom():
    try:
        {}[" ".join(SECRETS)]
    except KeyError as exc:
        raise ValueError(f"не разобрать: {SECRETS}") from exc


def caught() -> Exception:
    try:
        boom()
    except ValueError as exc:
        return exc
    raise AssertionError


def assert_clean(text: str) -> None:
    for s in SECRETS:
        assert s not in text and json.dumps(s)[1:-1] not in text


def test_report_has_code_places_but_no_messages():
    rep = crashes.report("api", caught())
    assert rep["type"] == "ValueError" and "caused by KeyError" in rep["frames"]
    assert any(f.startswith("tests.test_crashes:boom:") or f.startswith("test_crashes:boom:") for f in rep["frames"])
    assert_clean(json.dumps(rep, ensure_ascii=False))
    assert "/" not in "".join(rep["frames"]) and "\\" not in "".join(rep["frames"])


@pytest.fixture
def crash_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "crash_dir", tmp_path / "crashes")
    return tmp_path / "crashes"


def test_save_dedupes_skips_expected_and_is_limited(crash_dir, monkeypatch):
    crashes.save("job", ProviderError("нет модели"))
    assert not crash_dir.exists()
    crashes.save("job", caught())
    crashes.save("job", caught())
    files = list(crash_dir.iterdir())
    assert len(files) == 1
    assert_clean(files[0].read_text(encoding="utf-8"))
    monkeypatch.setattr(crashes, "MAX_FILES", 1)
    crashes.save("job", RuntimeError("другой"))
    assert len(list(crash_dir.iterdir())) == 1


def test_save_without_folder_or_with_broken_one_is_silent(tmp_path, monkeypatch):
    crashes.save("job", caught())  # папка не задана (сервер)
    (tmp_path / "file").write_text("x")
    monkeypatch.setattr(get_settings(), "crash_dir", tmp_path / "file")
    crashes.save("job", caught())


def test_failed_job_leaves_report(crash_dir, monkeypatch):
    monkeypatch.setitem(jobs.HANDLERS, "boom", jobs.Handler(lambda org, payload: boom()))
    assert jobs._execute(jobs.Job(id="j", organization_id="o", kind="boom", payload={})).startswith("ValueError")
    assert len(list(crash_dir.glob("crash-*.json"))) == 1


def test_500_gives_report_only_to_signed_in(app, new_client, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import prefs, health

    c = new_client()
    monkeypatch.setattr(prefs, "_stored", lambda c: boom())
    quiet = TestClient(app, headers={"X-Requested-With": "hra"}, cookies=dict(c.cookies), raise_server_exceptions=False)
    r = quiet.get("/api/me/prefs")
    assert r.status_code == 500
    assert r.json()["crash"]["type"] == "ValueError" and r.json()["crash"]["kind"] == "api"
    assert r.headers["cache-control"] == "no-store"
    assert_clean(r.text)

    monkeypatch.setattr(health, "SessionLocal", boom)
    anon = TestClient(app, raise_server_exceptions=False).get("/api/ready")
    assert anon.status_code == 500 and "crash" not in anon.json()


def test_choice_is_saved_and_asks_by_default(client):
    p = client.get("/api/me/prefs").json()
    assert p["ui"]["crash_reports"] is True
    p["ui"]["crash_reports"] = False
    assert client.put("/api/me/prefs", json={"appearance": p["appearance"], "ui": p["ui"]}).status_code == 200
    assert client.get("/api/me/prefs").json()["ui"]["crash_reports"] is False
