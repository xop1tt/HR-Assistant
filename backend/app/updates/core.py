"""Проверка и скачивание обновлений без работы с БД.

Цепочка доверия:
  1. манифест канала скачивается с GitHub Pages вместе с подписью (.sig, Ed25519, base64);
  2. подпись проверяется открытым ключом из репозитория — до разбора JSON;
  3. из подписанного манифеста берутся ссылка, размер и SHA-256 архива;
  4. архив качается во временный файл, и только при совпадении размера и SHA-256
     переносится в папку готовых обновлений.
Канал в подписанном манифесте должен подходить выбранному: в stable никогда не
попадает бета-версия, даже если кто-то подменит файл на сервере.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import re
import shutil
from dataclasses import dataclass
from functools import total_ordering
from pathlib import Path

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from ..config import BASE_DIR, get_settings

CHANNELS = ("stable", "beta")
PRODUCT = "hr-assistant"
DEFAULT_KEY_FILE = Path(__file__).with_name("release-signing.pub")
MAX_MANIFEST_BYTES = 512 * 1024
_VER = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$")
_SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+\.tar\.gz$")


class UpdateError(Exception):
    """Понятная администратору причина, по которой обновление не проверено или не скачано."""


@total_ordering
@dataclass(frozen=True)
class Version:
    major: int
    minor: int
    patch: int
    beta: int | None = None  # None — стабильная версия

    @classmethod
    def parse(cls, s: str) -> "Version":
        m = _VER.match(s.strip().removeprefix("v"))
        if not m:
            raise UpdateError(f"Неверный номер версии: {s!r}")
        a, b, c, n = m.groups()
        return cls(int(a), int(b), int(c), int(n) if n is not None else None)

    @property
    def stable(self) -> bool:
        return self.beta is None

    def _key(self):
        # Стабильная X.Y.Z новее любой X.Y.Z-beta.N.
        return (self.major, self.minor, self.patch, 1 if self.beta is None else 0, self.beta or 0)

    def __lt__(self, other: "Version") -> bool:
        return self._key() < other._key()

    def __str__(self) -> str:
        s = f"{self.major}.{self.minor}.{self.patch}"
        return s if self.stable else f"{s}-beta.{self.beta}"


def current_version() -> str:
    """Версия этой установки: HRA_VERSION, затем файл backend/VERSION из архива релиза."""
    s = get_settings()
    if s.version:
        return s.version.strip()
    f = BASE_DIR / "VERSION"
    if f.is_file():
        return f.read_text(encoding="utf-8").strip()
    return "0.0.0-dev"


def current_version_parsed() -> Version | None:
    try:
        return Version.parse(current_version())
    except UpdateError:
        return None  # сборка разработчика: любое обновление считается новее


def public_key() -> Ed25519PublicKey | None:
    s = get_settings()
    pem = s.update_public_key
    if not pem and DEFAULT_KEY_FILE.is_file():
        pem = DEFAULT_KEY_FILE.read_text(encoding="utf-8")
    if not pem or "BEGIN PUBLIC KEY" not in pem:
        return None
    key = load_pem_public_key(pem.encode())
    if not isinstance(key, Ed25519PublicKey):
        raise UpdateError("Ключ проверки обновлений должен быть Ed25519")
    return key


def verify_signature(data: bytes, sig_b64: bytes, key: Ed25519PublicKey) -> None:
    try:
        sig = base64.b64decode(sig_b64.strip(), validate=True)
        key.verify(sig, data)
    except (InvalidSignature, binascii.Error, ValueError) as exc:
        raise UpdateError("Подпись манифеста не прошла проверку: обновление отклонено") from exc


@dataclass
class Manifest:
    raw: bytes
    signature: bytes
    data: dict

    @property
    def version(self) -> Version:
        return Version.parse(self.data["version"])

    @property
    def bundle(self) -> dict:
        return next(f for f in self.data["files"] if f.get("kind") == "bundle")

    def summary(self) -> dict:
        return {k: self.data.get(k) for k in ("version", "channel", "tag", "published_at", "notes_url", "commit")}


def parse_manifest(raw: bytes, signature: bytes, channel: str, key: Ed25519PublicKey) -> Manifest:
    """Проверить подпись, затем содержимое. Вызывающий код получает только проверенный манифест."""
    if channel not in CHANNELS:
        raise UpdateError(f"Неизвестный канал: {channel}")
    verify_signature(raw, signature, key)
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise UpdateError("Манифест не в формате JSON") from exc
    if data.get("schema") != 1 or data.get("product") != PRODUCT:
        raise UpdateError("Манифест от другого продукта или неизвестной версии формата")
    v = Version.parse(str(data.get("version", "")))
    if data.get("channel") not in CHANNELS or (data["channel"] == "stable") != v.stable:
        raise UpdateError("Канал в манифесте не совпадает с номером версии")
    if channel == "stable" and not v.stable:
        raise UpdateError("В стабильном канале оказалась бета-версия: обновление отклонено")
    if data.get("tag") != f"v{v}":
        raise UpdateError("Тег в манифесте не совпадает с версией")
    bundles = [f for f in data.get("files", []) if isinstance(f, dict) and f.get("kind") == "bundle"]
    if len(bundles) != 1:
        raise UpdateError("В манифесте должен быть ровно один архив приложения")
    b = bundles[0]
    if not _SAFE_NAME.match(str(b.get("name", ""))) or not re.fullmatch(r"[0-9a-f]{64}", str(b.get("sha256", ""))):
        raise UpdateError("Неверное имя файла или SHA-256 в манифесте")
    if not isinstance(b.get("size"), int) or b["size"] <= 0:
        raise UpdateError("Неверный размер архива в манифесте")
    prefix = get_settings().update_download_prefix
    if b.get("url") != f"{prefix}{data['tag']}/{b['name']}":
        raise UpdateError("Ссылка на архив ведёт не на релиз этого репозитория")
    return Manifest(raw, signature, data)


def _get(client: httpx.Client, url: str, limit: int) -> bytes | None:
    """Скачать небольшой файл целиком. None — файла нет (404)."""
    with client.stream("GET", url) as r:
        if r.status_code == 404:
            return None
        r.raise_for_status()
        buf = bytearray()
        for chunk in r.iter_bytes():
            buf += chunk
            if len(buf) > limit:
                raise UpdateError("Слишком большой файл манифеста")
        return bytes(buf)


def http_client() -> httpx.Client:
    return httpx.Client(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True,
                        headers={"User-Agent": f"{PRODUCT}/{current_version()}"})


def fetch_manifest(channel: str, client: httpx.Client | None = None) -> Manifest | None:
    """Манифест канала или None, если в канале ещё нет релизов."""
    key = public_key()
    if key is None:
        raise UpdateError("Не настроен ключ проверки подписи (backend/app/updates/release-signing.pub "
                          "или HRA_UPDATE_PUBLIC_KEY): без него обновления не скачиваются")
    url = get_settings().update_manifest_url.format(channel=channel)
    if not url.startswith("https://"):
        raise UpdateError("Адрес манифеста должен начинаться с https://")
    own = client is None
    client = client or http_client()
    try:
        raw = _get(client, url, MAX_MANIFEST_BYTES)
        if raw is None:
            return None
        sig = _get(client, url + ".sig", 4096)
        if sig is None:
            raise UpdateError("У манифеста нет подписи: обновление отклонено")
        return parse_manifest(raw, sig, channel, key)
    except httpx.HTTPError as exc:
        raise UpdateError(f"Не удалось получить манифест: {exc.__class__.__name__}") from exc
    finally:
        if own:
            client.close()


def is_newer(m: Manifest) -> bool:
    cur = current_version_parsed()
    return cur is None or m.version > cur


def download(m: Manifest, client: httpx.Client | None = None) -> Path:
    """Скачать архив из манифеста, проверить размер и SHA-256, положить в updates_dir/<версия>/.

    Рядом сохраняются манифест и подпись: deploy/update.sh проверяет их ещё раз перед установкой.
    Возвращает путь к проверенному архиву.
    """
    s = get_settings()
    b = m.bundle
    if b["size"] > s.update_max_mb * 1024 * 1024:
        raise UpdateError(f"Архив больше {s.update_max_mb} МБ")
    root = Path(s.updates_dir)
    incoming = root / "incoming"
    incoming.mkdir(parents=True, exist_ok=True)
    part = incoming / (b["name"] + ".part")
    h, size = hashlib.sha256(), 0
    own = client is None
    client = client or http_client()
    try:
        with client.stream("GET", b["url"]) as r, part.open("wb") as out:
            r.raise_for_status()
            # После редиректов архив отдаёт хранилище GitHub; проверяем итоговый адрес.
            host = r.url.host or ""
            if r.url.scheme != "https" or not (host == "github.com" or host.endswith(".githubusercontent.com")):
                raise UpdateError(f"Архив отдал неожиданный сервер: {host}")
            for chunk in r.iter_bytes(1 << 20):
                size += len(chunk)
                if size > b["size"]:
                    raise UpdateError("Архив больше размера, указанного в манифесте")
                h.update(chunk)
                out.write(chunk)
    except httpx.HTTPError as exc:
        part.unlink(missing_ok=True)
        raise UpdateError(f"Не удалось скачать архив: {exc.__class__.__name__}") from exc
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    finally:
        if own:
            client.close()
    if size != b["size"] or h.hexdigest() != b["sha256"]:
        part.unlink(missing_ok=True)
        raise UpdateError("Контрольная сумма SHA-256 архива не совпала: файл удалён")

    target = root / str(m.version)
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    os.replace(part, target / b["name"])
    (target / "update-manifest.json").write_bytes(m.raw)
    (target / "update-manifest.json.sig").write_bytes(m.signature)
    ready = {"version": str(m.version), "channel": m.data["channel"], "dir": str(m.version), "file": b["name"],
             "sha256": b["sha256"]}
    tmp = root / "ready.json.tmp"
    tmp.write_text(json.dumps(ready, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, root / "ready.json")
    # Старые скачанные версии больше не нужны.
    for d in root.iterdir():
        if d.is_dir() and d.name not in (str(m.version), "incoming") and _VER.match(d.name):
            shutil.rmtree(d, ignore_errors=True)
    return target / b["name"]
