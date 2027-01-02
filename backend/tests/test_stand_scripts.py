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


def _report(folder: Path, *alerts: tuple[str, int], sites: bool = True) -> None:
    """Одинаковые отчёты по страницам и по API."""
    where = [{"method": "GET", "uri": "/x"}]
    listed = [{"name": name, "riskcode": str(risk), "riskdesc": "риск", "instances": where} for name, risk in alerts]
    for name in ("ui.json", "api-report.json"):
        (folder / name).write_text(json.dumps({"site": [{"alerts": listed}] if sites else []}), encoding="utf-8")


def test_zap_gets_real_ids_and_a_live_session(app, stand, script, tmp_path, monkeypatch):  # noqa: F811
    zap = script("zap_target")
    base = stand.rstrip("/")
    (tmp_path / "openapi.json").write_text(json.dumps(app.openapi()), encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("sys.argv", ["zap_target.py", "prepare", base])
    zap.main()
    spec = json.loads((tmp_path / "api.json").read_text(encoding="utf-8"))
    assert spec["servers"] == [{"url": base}]
    assert "post" not in spec["paths"]["/api/auth/logout"]  # иначе проверка вышла бы из системы сама
    params = {p["name"]: p["example"] for p in spec["paths"]["/api/candidates/{candidate_id}"]["get"]["parameters"] if "example" in p}
    client = zap.Client(base)
    cookie = {"Cookie": (tmp_path / "cookie").read_text(encoding="utf-8")}
    assert client.request("GET", f"/api/candidates/{params['candidate_id']}", headers=cookie)[0] == 200
    conf = (tmp_path / "zap.conf").read_text(encoding="utf-8")
    assert cookie["Cookie"] in conf and "replacer.full_list(1).matchstr=X-Requested-With" in conf

    accepted = next(iter(zap.ACCEPTED))
    _report(tmp_path, (accepted, 2), ("Сведения", 0))
    zap.verify(base, tmp_path)
    _report(tmp_path, (accepted, 2), ("SQL Injection", 3))
    with pytest.raises(SystemExit, match="ничего нового"):
        zap.verify(base, tmp_path)
    _report(tmp_path, sites=False)
    with pytest.raises(SystemExit, match="ZAP обошёл стенд"):
        zap.verify(base, tmp_path)
    (tmp_path / "cookie").write_text("hra_session=устарел".encode().hex(), encoding="utf-8")
    with pytest.raises(SystemExit, match="от имени вошедшего"):
        zap.verify(base, tmp_path)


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
    first, second = load.resume(3), load.resume(3)
    assert first != second  # каждый вызов уникален (uuid) — сервер не счёл бы их повторами
    assert b"person1@example.com" in load.resume(1)  # адрес кандидата из резюме на месте


class _Reply:
    """Ответ сервера в том виде, в каком его видит сценарий Locust."""
    ok = True

    def __init__(self, body, failures: list[str]):
        self.json, self.failure = lambda: body, failures.append

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return None


@pytest.mark.parametrize(("accepted", "statuses", "expected"), [
    (8, ["done"] * 8, []),
    (7, ["done"] * 7, ["принято не всё: ['файл не принят']"]),
    (8, ["done"] * 7 + ["error"], ["не проанализированы"]),
])
def test_load_notices_lost_resumes(load, accepted, statuses, expected):
    """Сервер отвечает 201 и на пачку, из которой принял не всё: сценарий обязан это заметить."""
    failures: list[str] = []
    rows = [{"id": str(i), "status": s} for i, s in enumerate(statuses)]
    upload = {"id": "v", "candidates": rows[:accepted], "errors": ["файл не принят"] * (8 - accepted)}
    user = load.Recruiter()
    user.client = SimpleNamespace(headers={}, post=lambda *_a, **_k: _Reply(upload, failures), get=lambda *_a, **_k: _Reply(rows, failures))

    def fire(exception, **_):
        if exception:
            failures.append(str(exception))

    user.environment = SimpleNamespace(events=SimpleNamespace(request=SimpleNamespace(fire=fire)))
    user.on_start()
    assert len(failures) == len(expected) and all(text in got for text, got in zip(expected, failures, strict=True))
    assert user.candidates == [r["id"] for r in rows]
    user.open_vacancy()
    assert len(failures) == len(expected)
    user.candidates = ["чужой"]
    user.open_vacancy()
    assert failures[-1] == "в списке не те кандидаты"
