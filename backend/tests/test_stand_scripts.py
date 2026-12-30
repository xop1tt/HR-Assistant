"""Скрипты workflow Stand: подготовка и разбор OWASP ZAP, пороги нагрузки. Ворота, которые не закрываются, хуже их отсутствия."""
import importlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.test_smoke_script import stand  # noqa: F401  фикстура: приложение на свободном порту

SCRIPTS = str(Path(__file__).resolve().parents[2] / "scripts")


@pytest.fixture
def script(monkeypatch):
    monkeypatch.syspath_prepend(SCRIPTS)
    yield importlib.import_module
    for name in ("zap_target", "load_test", "smoke_test"):
        sys.modules.pop(name, None)


def _report(folder: Path, *alerts: tuple[str, int], sites: bool = True) -> str:
    where = [{"method": "GET", "uri": "/x"}]
    listed = [{"name": name, "riskcode": str(risk), "riskdesc": "риск", "instances": where} for name, risk in alerts]
    (folder / "report.json").write_text(json.dumps({"site": [{"alerts": listed}] if sites else []}), encoding="utf-8")
    return "report.json"


def test_zap_gets_real_ids_and_a_live_session(app, stand, script, tmp_path):  # noqa: F811
    zap = script("zap_target")
    base = stand.rstrip("/")
    (tmp_path / "openapi.json").write_text(json.dumps(app.openapi()), encoding="utf-8")
    zap.prepare(base, tmp_path / "openapi.json", tmp_path / "out")
    spec = json.loads((tmp_path / "out" / "api.json").read_text(encoding="utf-8"))
    assert spec["servers"] == [{"url": base}]
    assert "post" not in spec["paths"]["/api/auth/logout"]  # иначе проверка вышла бы из системы сама
    params = {p["name"]: p["example"] for p in spec["paths"]["/api/candidates/{candidate_id}"]["get"]["parameters"] if "example" in p}
    client = zap.Client(base)
    cookie = {"Cookie": (tmp_path / "out" / "cookie").read_text(encoding="utf-8")}
    assert client.request("GET", f"/api/candidates/{params['candidate_id']}", headers=cookie)[0] == 200
    conf = (tmp_path / "out" / "zap.conf").read_text(encoding="utf-8")
    assert cookie["Cookie"] in conf and "replacer.full_list(1).matchstr=X-Requested-With" in conf

    accepted = next(iter(zap.ACCEPTED))
    zap.verify(base, tmp_path / "out", [_report(tmp_path / "out", (accepted, 2), ("Сведения", 0))])
    with pytest.raises(SystemExit, match="ничего нового"):
        zap.verify(base, tmp_path / "out", [_report(tmp_path / "out", (accepted, 2), ("SQL Injection", 3))])
    with pytest.raises(SystemExit, match="ZAP обошёл стенд"):
        zap.verify(base, tmp_path / "out", [_report(tmp_path / "out", sites=False)])
    (tmp_path / "out" / "cookie").write_text("hra_session=устарел".encode().hex(), encoding="utf-8")
    with pytest.raises(SystemExit, match="от имени вошедшего"):
        zap.verify(base, tmp_path / "out", [])


@pytest.fixture
def load(script, monkeypatch):
    """Locust в зависимостях тестов нет: для порогов хватает заглушки его имён."""
    event = SimpleNamespace(add_listener=lambda f: f)
    monkeypatch.setitem(sys.modules, "locust", SimpleNamespace(
        HttpUser=object, between=lambda *_: None, events=SimpleNamespace(quitting=event), task=lambda _weight: lambda f: f))
    return script("load_test")


def _run(load, p95: dict[str, float], failures: int = 0, requests: int = 100) -> int:
    entries = {(name, "GET"): SimpleNamespace(get_response_time_percentile=lambda _p, v=v: v) for name, v in p95.items()}
    total = SimpleNamespace(num_requests=requests, num_failures=failures, fail_ratio=failures / requests if requests else 0)
    env = SimpleNamespace(stats=SimpleNamespace(total=total, entries=entries), process_exit_code=None)
    load.judge(env)
    return env.process_exit_code


def test_load_thresholds(load, capsys):
    good = {"анализ очередью": 9000, "GET /today": 100, "загрузка резюме": 7000, "регистрация": 9000}
    assert _run(load, good) == 0
    assert _run(load, {**good, "GET /today": 5000}) == 1  # медленное чтение
    assert _run(load, good, failures=1) == 1  # ошибка сервера
    assert _run(load, {"GET /today": 100}) == 1  # никто не дождался анализа
    assert _run(load, {}, requests=0) == 1  # нагрузки не было вовсе
    assert "GET /today: 95% за 5000 мс, порог 800 мс" in capsys.readouterr().out
    assert load.resume(3) != load.resume(3)  # каждый вызов уникален (uuid) — сервер не счёл бы их повторами
    assert b"person1@example.com" in load.resume(1)  # адрес кандидата из резюме на месте
