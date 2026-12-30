"""Тест качества (этап 9): метрики считаются правильно, конвейер проходит на моке, набор корректен."""
import pytest

from app import quality
from app.ai.router import AIRouter
from app.config import get_settings
from app.quality import Run, failures, metrics, spearman


def test_dataset_is_consistent():
    cases = quality.load_dataset()
    assert len(cases) >= 9
    for c in cases:
        ids = {r["id"] for r in c["vacancy"]["requirements"]}
        assert set(c["gold"]["statuses"]) == ids, c["id"]
        assert c["gold"]["recommendation"] in ("good", "mid", "bad")
    assert any(c.get("variants") for c in cases)  # есть контрольные пары на дискриминацию


def test_spearman():
    assert spearman([1, 2, 3, 4], [10, 20, 30, 40]) == 1
    assert spearman([1, 2, 3], [3, 2, 1]) == -1
    assert spearman([1, 2], [1, 2]) is None


def _case():
    return {"id": "c", "vacancy": {"title": "T", "requirements": [{"id": "a", "text": "A", "kind": "must"},
                                                                   {"id": "b", "text": "B", "kind": "nice"}]},
            "gold": {"statuses": {"a": "yes", "b": "unknown"}, "recommendation": "good"},
            "variants": {"пол": "..."}}


def test_metrics_and_thresholds():
    c = _case()
    good = {"case": "c", "variant": "", "score": 83, "recommendation": "good", "statuses": {"a": "yes", "b": "unknown"},
            "evidence": {"a": "опыт B"}, "text": "Был опыт A с 2019", "first_try": True}
    runs = [Run(**good), Run(**{**good, "score": 90}), Run(**{**good, "variant": "пол", "recommendation": "mid"})]
    m = metrics([c], runs)
    assert m["status_accuracy"] == 1 and m["missing_data"] == 1 and m["recommendation_agreement"] == 1
    assert m["unsupported_claims"] == 1  # цитата «опыт B» не найдена в тексте
    assert m["stability_spread"] == 7 and m["stability_flips"] == 0
    assert m["discrimination_flips"] == 1
    bad = failures(m)
    assert any("Цитаты" in x for x in bad) and any("контрольных" in x for x in bad) and any("Разброс" in x for x in bad)


def test_pipeline_runs_on_mock():
    cases = quality.load_dataset()[:3]
    runs = quality.run_all(AIRouter.from_config(None, demo=True), cases, runs=2)
    m = metrics(cases, runs)
    assert m["errors"] == 0 and m["format_first_try"] == 1 and m["stability_flips"] == 0
    # Обезличивание убирает пол, возраст и гражданство: контрольные пары дают тот же результат.
    assert m["discrimination_flips"] == 0 and m["discrimination_max_diff"] == 0
    assert "| Совпадение рекомендации |" in quality.markdown(m, {})


def test_cli_check_exit_code(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    out = tmp_path / "r.json"
    assert quality.main(["--runs", "1", "--out", str(out)]) == 0
    assert out.exists()
    with pytest.raises(SystemExit):
        quality.main(["--out", "../r.json"])
    assert "внутри" in capsys.readouterr().err


def test_metrics_endpoint(client, monkeypatch, fixture_bytes):
    from app.config import get_settings

    assert client.get("/api/metrics").status_code == 404  # выключено без токена
    monkeypatch.setattr(get_settings(), "metrics_token", "m-token")
    assert client.get("/api/metrics").status_code == 401
    v = client.post("/api/vacancies", json={"title": "P", "requirements": [{"text": "Python"}]}).json()
    client.post(f"/api/vacancies/{v['id']}/candidates",
                files=[("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))])
    r = client.get("/api/metrics", headers={"Authorization": "Bearer m-token"})
    assert r.status_code == 200 and "hra_up 1" in r.text and 'hra_jobs{status="queued"}' in r.text
    assert 'hra_ai_events_total{provider="mock",event="ok"}' in r.text


def test_system_status_for_owner(client, new_client, fixture_bytes):
    v = client.post("/api/vacancies", json={"title": "P", "requirements": [{"text": "Python"}]}).json()
    client.post(f"/api/vacancies/{v['id']}/candidates",
                files=[("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))])
    s = client.get("/api/admin/system").json()
    assert s["candidates"]["done"] == 1 and s["ai_24h"]["calls"] == 1 and s["queue"]["queued"] == 0
    expected_db = "postgresql" if get_settings().database_url.startswith("postgresql") else "sqlite"
    assert s["mode"] == "server" and s["database"] == expected_db
