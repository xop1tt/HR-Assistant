"""Очередь задач, S3-хранилище, OCR."""
import io
import shutil

import pytest

from app.storage import S3Storage


class FakeS3:
    def __init__(self):
        self.objects, self.calls = {}, []

    def put_object(self, **kw):
        self.calls.append(kw)
        self.objects[(kw["Bucket"], kw["Key"])] = kw["Body"]

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.objects[(Bucket, Key)])}

    def delete_object(self, Bucket, Key):
        self.objects.pop((Bucket, Key), None)


def test_s3_storage_roundtrip_with_encryption():
    fake = FakeS3()
    st = S3Storage("bucket", prefix="resumes/", sse="AES256", client=fake)
    st.put("org/v/1", b"data", "application/pdf")
    assert fake.calls[0]["ServerSideEncryption"] == "AES256" and fake.calls[0]["Key"] == "resumes/org/v/1"
    assert st.get("org/v/1") == b"data"
    st.delete("org/v/1")
    assert not fake.objects
    with pytest.raises(ValueError, match="invalid storage key"):
        st.put("../x", b"")


def test_queue_mode_worker_and_retries(client, fixture_text, fixture_bytes, monkeypatch):
    from app import jobs
    from app.config import get_settings
    from app.db import SessionLocal
    from app.models import Job

    monkeypatch.setattr(get_settings(), "jobs_mode", "queue")
    reqs = [{"text": "Python от 3 лет", "kind": "must"}]
    v = client.post("/api/vacancies", json={"title": "Q", "requirements": reqs}).json()
    up = client.post(f"/api/vacancies/{v['id']}/candidates",
                     files=[("files", ("a.txt", fixture_bytes("resume_good.txt"), "text/plain"))]).json()
    cid = up["candidates"][0]["id"]
    assert client.get(f"/api/candidates/{cid}").json()["status"] == "uploaded"  # ждёт воркер

    # Первый запуск падает: задача возвращается в очередь с отложенным повтором.
    calls = {"n": 0}
    original = jobs.HANDLERS["analyze_candidate"].run

    def flaky(org, payload):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("временный сбой")
        original(org, payload)

    monkeypatch.setattr(jobs.HANDLERS["analyze_candidate"], "run", flaky)
    while jobs.run_once():
        continue
    with SessionLocal() as db:
        job = db.query(Job).filter(Job.payload["candidate_id"].as_string() == cid).one()
        assert job.status == "queued" and job.attempts == 1
        job.run_after = job.created_at  # не ждать 30 секунд
        db.commit()
    assert jobs.run_once()
    assert client.get(f"/api/candidates/{cid}").json()["status"] == "done"


def test_failed_job_marks_candidate(client, fixture_bytes, monkeypatch):
    from app import jobs

    def broken(org, payload):
        raise RuntimeError("модель недоступна")

    monkeypatch.setattr(jobs.HANDLERS["analyze_candidate"], "run", broken)
    v = client.post("/api/vacancies", json={"title": "F", "requirements": [{"text": "Go", "kind": "must"}]}).json()
    up = client.post(f"/api/vacancies/{v['id']}/candidates",
                     files=[("files", ("a.txt", fixture_bytes("resume_good.txt"), "text/plain"))]).json()
    cand = client.get(f"/api/candidates/{up['candidates'][0]['id']}").json()
    assert cand["status"] == "error" and "модель" in cand["error"]


@pytest.mark.skipif(shutil.which("tesseract") is None, reason="tesseract не установлен")
def test_ocr_for_scanned_pdf():
    from PIL import Image, ImageDraw, ImageFont

    from app.services.extraction import extract_text

    img = Image.new("RGB", (1700, 600), "white")
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 56)
    d = ImageDraw.Draw(img)
    d.text((80, 100), "Опыт работы на Python 5 лет", fill="black", font=font)
    d.text((80, 250), "PostgreSQL, Docker, FastAPI", fill="black", font=font)
    buf = io.BytesIO()
    img.save(buf, format="PDF", resolution=200)
    text = extract_text(buf.getvalue(), "scan.pdf")
    # Смешанные слова OCR может прочитать с ошибкой, проверяем устойчивые.
    assert "Опыт работы" in text and "PostgreSQL" in text and "FastAPI" in text


def test_health_and_ready(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    r = client.get("/api/ready")
    assert r.status_code == 200 and r.json()["checks"] == {"database": "ok", "storage": "ok"}


def test_ready_reports_broken_storage_without_details(client, monkeypatch):
    from app.api import health

    class Broken:
        @staticmethod
        def check():
            raise RuntimeError("секретная подробность")

    monkeypatch.setattr(health, "get_storage", Broken)
    r = client.get("/api/ready")
    assert r.status_code == 503 and r.json()["checks"]["storage"] == "error"
    assert "секрет" not in r.text


def test_s3_ensure_bucket_creates_missing():
    class Client:
        def __init__(self):
            self.buckets = set()

        def head_bucket(self, Bucket):
            if Bucket not in self.buckets:
                raise RuntimeError("404")

        def create_bucket(self, Bucket):
            self.buckets.add(Bucket)

    st = S3Storage("hra", client=Client())
    assert st.ensure_bucket() is True
    assert st.ensure_bucket() is False
    st.check()


def test_storage_is_chosen_by_settings(monkeypatch, tmp_path):
    from types import SimpleNamespace

    from app import storage

    s = SimpleNamespace(storage_backend="s3", s3_bucket="", s3_prefix="r/", s3_endpoint_url="https://s3.test", s3_region="ru",
                        s3_server_side_encryption=None, storage_dir=tmp_path / "files")
    made = {}
    import boto3

    monkeypatch.setattr(boto3, "client", lambda name, **kw: made.update(kw, name=name) or object())
    monkeypatch.setattr(storage, "get_settings", lambda: s)
    choose = storage.get_storage.__wrapped__
    with pytest.raises(RuntimeError, match="HRA_S3_BUCKET"):
        choose()
    s.s3_bucket = "hra"
    st = choose()
    assert isinstance(st, S3Storage) and (st.bucket, st.prefix) == ("hra", "r/")
    assert made == {"name": "s3", "endpoint_url": "https://s3.test", "region_name": "ru"}
    s.storage_backend = "local"
    assert choose().root == tmp_path / "files"


def test_local_storage_reports_read_only_folder(monkeypatch, tmp_path):
    from app import storage

    st = storage.LocalStorage(tmp_path)
    st.check()
    monkeypatch.setattr(storage.os, "access", lambda *_: False)
    with pytest.raises(RuntimeError, match="нет доступа на запись"):
        st.check()


def test_ready_reports_what_is_down(client, monkeypatch):
    from app.api import health

    class Down:
        @staticmethod
        def check():
            raise RuntimeError("s3://секрет")

    monkeypatch.setattr(health, "get_storage", Down)
    monkeypatch.setattr(health, "text", lambda _: health.__dict__["_real_text"]("select 1 from no_such_table"))
    monkeypatch.setattr(health, "_real_text", __import__("sqlalchemy").text, raising=False)
    r = client.get("/api/ready")
    assert r.status_code == 503 and r.json() == {"status": "error", "checks": {"database": "error", "storage": "error"}}
