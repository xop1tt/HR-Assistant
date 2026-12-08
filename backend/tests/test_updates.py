"""Каналы обновлений: подпись манифеста, SHA-256 архива, настройки в окне администратора."""
import base64
import hashlib
import json

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.updates import core

PREFIX = "https://github.com/xop1tt/HR-Assistant/releases/download/"
MANIFEST_URL = "https://updates.test/{channel}.json"


@pytest.fixture
def signer(monkeypatch, tmp_path):
    from app.config import get_settings

    key = Ed25519PrivateKey.generate()
    pem = key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()
    s = get_settings()
    monkeypatch.setattr(s, "update_public_key", pem)
    monkeypatch.setattr(s, "update_manifest_url", MANIFEST_URL)
    monkeypatch.setattr(s, "updates_dir", tmp_path / "updates")
    monkeypatch.setattr(s, "version", "0.2.0")
    return key


def make_release(key, version, channel=None, payload=b"bundle-bytes", **override):
    channel = channel or ("stable" if "-" not in version else "beta")
    name = f"hr-assistant-{version}.tar.gz"
    data = {
        "schema": 1, "product": "hr-assistant", "repository": "xop1tt/HR-Assistant", "version": version,
        "channel": channel, "tag": f"v{version}", "commit": "0" * 40, "published_at": "2026-12-08T00:00:00Z",
        "notes_url": f"https://github.com/xop1tt/HR-Assistant/releases/tag/v{version}", "notes": "- новое",
        "files": [{"name": name, "kind": "bundle", "url": f"{PREFIX}v{version}/{name}",
                   "size": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}],
    }
    data.update(override)
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True).encode()
    sig = base64.b64encode(key.sign(raw))
    return raw, sig, payload


def transport(channels: dict, payloads: dict | None = None, calls: list | None = None):
    """channels: {'stable': (raw, sig, payload)}; файлы архивов отдаются по URL из манифеста."""
    files = {}
    for ch, (raw, sig, payload) in channels.items():
        files[MANIFEST_URL.format(channel=ch)] = raw
        files[MANIFEST_URL.format(channel=ch) + ".sig"] = sig
        for f in json.loads(raw)["files"]:
            files[f["url"]] = payload
    files.update(payloads or {})

    def handler(request: httpx.Request):
        if calls is not None:
            calls.append(str(request.url))
        body = files.get(str(request.url))
        return httpx.Response(200, content=body) if body is not None else httpx.Response(404)

    return httpx.MockTransport(handler)


def test_version_order():
    V = core.Version.parse
    assert V("0.2.0-beta.1") < V("0.2.0-beta.2") < V("0.2.0") < V("0.2.1-beta.1") < V("1.0.0")
    with pytest.raises(core.UpdateError):
        V("latest")


def test_manifest_signature_and_channel_checks(signer):
    raw, sig, _ = make_release(signer, "0.3.0")
    key = core.public_key()
    assert str(core.parse_manifest(raw, sig, "stable", key).version) == "0.3.0"
    # подделанный манифест
    with pytest.raises(core.UpdateError, match="Подпись"):
        core.parse_manifest(raw.replace(b"0.3.0", b"0.3.1"), sig, "stable", key)
    # подпись чужим ключом
    other = Ed25519PrivateKey.generate()
    with pytest.raises(core.UpdateError, match="Подпись"):
        core.parse_manifest(raw, base64.b64encode(other.sign(raw)), "stable", key)
    # бета никогда не попадает в стабильный канал, даже с верной подписью
    braw, bsig, _ = make_release(signer, "0.3.0-beta.1")
    with pytest.raises(core.UpdateError, match="бета"):
        core.parse_manifest(braw, bsig, "stable", key)
    assert core.parse_manifest(braw, bsig, "beta", key).version.beta == 1
    # стабильный релиз виден и в бета-канале
    assert core.parse_manifest(raw, sig, "beta", key)
    # ссылка на архив не на релиз этого репозитория
    eraw, esig, _ = make_release(signer, "0.3.0", files=[{"name": "x.tar.gz", "kind": "bundle",
                                 "url": "https://evil.test/x.tar.gz", "size": 1, "sha256": "0" * 64}])
    with pytest.raises(core.UpdateError, match="Ссылка"):
        core.parse_manifest(eraw, esig, "stable", key)


def test_download_verifies_sha256(signer, tmp_path):
    raw, sig, payload = make_release(signer, "0.3.0")
    m = core.parse_manifest(raw, sig, "stable", core.public_key())
    bad = httpx.Client(transport=transport({}, {m.bundle["url"]: b"tampered!!!!"}))
    with pytest.raises(core.UpdateError, match="SHA-256"):
        core.download(m, bad)
    root = tmp_path / "updates"
    assert not (root / "ready.json").exists() and not list((root / "incoming").iterdir())

    good = httpx.Client(transport=transport({"stable": (raw, sig, payload)}))
    path = core.download(m, good)
    assert path.read_bytes() == payload
    ready = json.loads((root / "ready.json").read_text())
    assert ready == {"version": "0.3.0", "channel": "stable", "dir": "0.3.0", "file": path.name,
                     "sha256": hashlib.sha256(payload).hexdigest()}
    assert (root / "0.3.0" / "update-manifest.json").read_bytes() == raw


def _use(monkeypatch, tr):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "updates_enabled", True)
    monkeypatch.setattr(core, "http_client", lambda: httpx.Client(transport=tr))


def _reset():
    from app.db import SessionLocal
    from app.models import UpdateSettings

    db = SessionLocal()
    db.query(UpdateSettings).delete()
    db.commit()
    db.close()


def test_settings_window_default_stable_and_beta_by_choice(client, signer, monkeypatch, tmp_path):
    from app.config import get_settings

    _reset()
    monkeypatch.setattr(get_settings(), "allow_signup", False)
    stable = make_release(signer, "0.2.1", payload=b"stable")
    beta = make_release(signer, "0.3.0-beta.2", payload=b"beta")
    calls = []
    _use(monkeypatch, transport({"stable": stable, "beta": beta}, calls=calls))

    st = client.get("/api/updates").json()
    assert st["channel"] == "stable" and st["auto_download"] is True and st["current_version"] == "0.2.0"
    assert st["signature_configured"] and st["can_manage"]

    # Проверка сейчас: стабильный канал, скачана 0.2.1, бета не тронута.
    client.post("/api/updates/check")
    st = client.get("/api/updates").json()
    assert st["available"]["version"] == "0.2.1" and st["downloaded_version"] == "0.2.1", st
    assert st["last_error"] == "" and not any("beta" in u for u in calls)
    assert (tmp_path / "updates" / "0.2.1" / "hr-assistant-0.2.1.tar.gz").read_bytes() == b"stable"

    # Пользователь сам выбирает бету и выключает автоскачивание: версия найдена, но не скачана.
    st = client.put("/api/updates", json={"channel": "beta", "auto_download": False}).json()
    assert st["channel"] == "beta" and st["auto_download"] is False
    st = client.get("/api/updates").json()
    assert st["available"]["version"] == "0.3.0-beta.2" and st["update_available"] is True
    assert st["downloaded_version"] == "0.2.1"

    # Скачать вручную.
    client.post("/api/updates/check?download=true")
    st = client.get("/api/updates").json()
    assert st["downloaded_version"] == "0.3.0-beta.2" and not st["update_available"]
    assert not (tmp_path / "updates" / "0.2.1").exists()
    assert client.put("/api/updates", json={"channel": "nightly"}).status_code == 422


def test_bad_signature_is_reported_and_nothing_downloaded(client, signer, monkeypatch, tmp_path):
    from app.config import get_settings

    _reset()
    monkeypatch.setattr(get_settings(), "allow_signup", False)
    raw, sig, payload = make_release(signer, "0.9.0")
    forged = raw.replace(b"0.9.0", b"0.9.1")
    _use(monkeypatch, transport({"stable": (forged, sig, payload)}))
    client.post("/api/updates/check")
    st = client.get("/api/updates").json()
    assert "Подпись" in st["last_error"] and st["downloaded_version"] is None
    assert not (tmp_path / "updates" / "ready.json").exists()


def test_without_public_key_nothing_is_downloaded(client, signer, monkeypatch):
    from app.config import get_settings

    _reset()
    monkeypatch.setattr(get_settings(), "allow_signup", False)
    monkeypatch.setattr(get_settings(), "update_public_key", None)
    monkeypatch.setattr(core, "DEFAULT_KEY_FILE", core.DEFAULT_KEY_FILE.with_name("missing.pub"))
    _use(monkeypatch, transport({"stable": make_release(signer, "0.9.0")}))
    client.post("/api/updates/check")
    st = client.get("/api/updates").json()
    assert not st["signature_configured"] and "ключ" in st["last_error"] and st["downloaded_version"] is None


def test_only_install_admin_manages_updates(client, new_client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "allow_signup", True)
    other = new_client(org="Second")  # организация, созданная позже, — не владелец установки
    assert other.get("/api/updates").json()["can_manage"] is False
    assert other.put("/api/updates", json={"channel": "beta"}).status_code == 403
    assert other.post("/api/updates/check").status_code == 403
