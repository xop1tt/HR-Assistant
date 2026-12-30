"""Списки не должны обращаться к базе по запросу на каждого кандидата (N+1)."""
from contextlib import contextmanager

from sqlalchemy import event

from app.db import close_session, engine, open_session
from app.models import Analysis, Candidate, Vacancy
from app.services.analysis import requirements_hash
from tests.conftest import first


@contextmanager
def count_queries():
    n = {"q": 0}

    def on_exec(*_a):
        n["q"] += 1

    event.listen(engine, "before_cursor_execute", on_exec)
    try:
        yield n
    finally:
        event.remove(engine, "before_cursor_execute", on_exec)


def _seed(org: str, vacancy_id: str, count: int) -> None:
    db = open_session(org)  # RLS в PostgreSQL: видна и доступна для записи только своя организация
    v = db.get(Vacancy, vacancy_id)
    for i in range(count):
        cand = Candidate(organization_id=v.organization_id, vacancy_id=v.id, file_name=f"r{i}.txt", storage_key="k",
                         display_name=f"C{i}", raw_text="текст", anonymized_text="текст", status="done")
        db.add(cand)
        db.flush()
        db.add(Analysis(organization_id=v.organization_id, candidate_id=cand.id, score=60, recommendation="good",
                        provider="mock", model="mock", prompt_version="t",
                        requirements_hash=requirements_hash(v.requirements),
                        result={"requirements": [{"requirement_id": r.id, "status": "yes", "evidence": "e"}
                                                 for r in v.requirements]}))
    db.commit()
    close_session(db)


def test_lists_do_not_query_per_candidate(client):
    v = client.post("/api/vacancies", json={"title": "N+1", "description": "",
                                            "requirements": [{"text": "Python", "kind": "must"}]}).json()
    paths = ["/api/vacancies", f"/api/vacancies/{v['id']}/candidates", f"/api/vacancies/{v['id']}/matrix",
             "/api/candidates"]

    def measure() -> dict[str, int]:
        out = {}
        for p in paths:
            with count_queries() as n:
                assert client.get(p).status_code == 200
            out[p] = n["q"]
        return out

    org = client.get("/api/auth/me").json()["organization_id"]
    _seed(org, v["id"], 3)
    few = measure()
    _seed(org, v["id"], 30)
    many = measure()
    assert many == few, (few, many)
    rows = client.get(f"/api/vacancies/{v['id']}/candidates").json()
    assert len(rows) == 33 and rows[0]["score"] == 60 and rows[0]["stale"] is False
    summary = first(x for x in client.get("/api/vacancies").json() if x["id"] == v["id"])
    assert summary["candidates_total"] == 33 and summary["candidates_good"] == 33
