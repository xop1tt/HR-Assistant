"""Хранилище исходных файлов резюме: локальная папка или S3-совместимое хранилище."""
import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from .config import get_settings

log = logging.getLogger(__name__)


class Storage(Protocol):
    def put(self, key: str, data: bytes, content_type: str = "") -> None: ...
    def get(self, key: str) -> bytes: ...
    def delete(self, key: str) -> None: ...
    def check(self) -> None: ...


class LocalStorage:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        # Ключ не должен выводить из корня хранилища (realpath + startswith распознаётся CodeQL).
        base = os.path.realpath(self.root)
        path = os.path.realpath(os.path.join(base, key))
        if not path.startswith(base + os.sep):
            raise ValueError("invalid storage key")
        return Path(path)

    def put(self, key: str, data: bytes, content_type: str = "") -> None:  # noqa: ARG002
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def get(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)

    def check(self) -> None:
        """Проверка готовности: папка существует и доступна на запись."""

        if not os.access(self.root, os.W_OK):
            raise RuntimeError(f"нет доступа на запись в {self.root}")


class S3Storage:
    """Yandex Object Storage, Cloud.ru, MinIO и любое S3-совместимое хранилище."""

    def __init__(self, bucket: str, prefix: str = "", endpoint_url: str | None = None,
                 region: str | None = None, sse: str | None = None, client=None):
        if client is None:
            import boto3

            client = boto3.client("s3", endpoint_url=endpoint_url, region_name=region)
        self.client = client
        self.bucket = bucket
        self.prefix = prefix
        self.sse = sse

    def _key(self, key: str) -> str:
        if ".." in key.split("/"):
            raise ValueError("invalid storage key")
        return self.prefix + key

    def put(self, key: str, data: bytes, content_type: str = "") -> None:
        extra = {"ServerSideEncryption": self.sse} if self.sse else {}
        self.client.put_object(Bucket=self.bucket, Key=self._key(key), Body=data,
                               ContentType=content_type or "application/octet-stream", **extra)

    def get(self, key: str) -> bytes:
        return self.client.get_object(Bucket=self.bucket, Key=self._key(key))["Body"].read()

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self._key(key))

    def check(self) -> None:
        """Проверка готовности: бакет существует и ключи подходят."""
        self.client.head_bucket(Bucket=self.bucket)

    def ensure_bucket(self) -> bool:
        """Создать бакет, если его нет (локальный стенд). Возвращает True, если создан."""
        try:
            self.client.head_bucket(Bucket=self.bucket)
        except Exception:  # noqa: BLE001 — у каждого совместимого с S3 хранилища свой ответ «бакета нет»
            self.client.create_bucket(Bucket=self.bucket)
            return True
        return False


@lru_cache
def get_storage() -> Storage:
    s = get_settings()
    if s.storage_backend == "s3":
        if not s.s3_bucket:
            raise RuntimeError("HRA_S3_BUCKET не задан")
        return S3Storage(s.s3_bucket, s.s3_prefix, s.s3_endpoint_url, s.s3_region, s.s3_server_side_encryption)
    return LocalStorage(s.storage_dir)


if __name__ == "__main__":
    # python -m app.storage — проверить хранилище; на локальном стенде
    # с HRA_S3_CREATE_BUCKET=true заодно создать бакет.
    logging.basicConfig(level=logging.INFO)
    storage = get_storage()
    if isinstance(storage, S3Storage) and get_settings().s3_create_bucket and storage.ensure_bucket():
        log.info("создан бакет %s", storage.bucket)
    storage.check()
    log.info("хранилище доступно")
