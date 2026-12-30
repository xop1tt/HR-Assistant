#!/usr/bin/env python3
"""Подпись Windows-кода в релизе (Authenticode). Включается сама, когда в секретах репозитория есть способ подписи.

Smart App Control и SmartScreen проверяют подпись каждого исполняемого файла: не только установщика,
но и программы, локального движка и его библиотек (.exe, .dll, .pyd). Поэтому release.yml подписывает
папку движка до сборки установщика, а программу, установщик NSIS, его деинсталлятор и MSI подписывает
сама сборка Tauri через bundle.windows.signCommand, который вызывает этот же скрипт.

Способ выбирается по переменным окружения (секретам), первый подходящий:
1. Azure Artifact Signing (бывш. Trusted Signing):
   AZURE_ARTIFACT_SIGNING_ENDPOINT (например https://weu.codesigning.azure.net), AZURE_ARTIFACT_SIGNING_ACCOUNT,
   AZURE_ARTIFACT_SIGNING_PROFILE, AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET.
   Нужны signtool из Windows SDK и dlib из NuGet-пакета Microsoft.ArtifactSigning.Client (скачивается здесь).
2. Сертификат PFX: WINDOWS_CERTIFICATE (файл .pfx в base64), WINDOWS_CERTIFICATE_PASSWORD.
3. Своя команда: WINDOWS_SIGN_COMMAND, где {file} — путь к файлу. Для сертификатов на облачном HSM
   (SSL.com eSigner, Certum SimplySign, DigiCert KeyLocker и т. п.): их утилиты подписывают файл одной командой.
Метка времени обязательна: без неё подпись перестаёт действовать вместе с сертификатом. Адрес сервера — в
WINDOWS_TIMESTAMP_URL (для Azure это timestamp.acs.microsoft.com, для DigiCert — timestamp.digicert.com; оба
работают по http: ответ подписан, и signtool проверяет эту подпись).

Использование:
  sign_windows.py --check                 есть ли способ подписи (выход 0 — да, 1 — нет)
  sign_windows.py --tauri-config          конфигурация Tauri с signCommand для этого скрипта (в stdout)
  sign_windows.py --dir DIR               подписать все .exe/.dll/.pyd в папке, кроме уже подписанных
  sign_windows.py FILE...                 подписать файлы
"""
import argparse
import base64
import glob
import json
import os
import shlex
import subprocess
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path

SIGNABLE = {".exe", ".dll", ".pyd"}
DLIB_PACKAGE = "Microsoft.ArtifactSigning.Client"
WORK = Path(os.environ.get("RUNNER_TEMP") or tempfile.gettempdir()) / "hra-signing"


def mode(env: Mapping[str, str] | None = None) -> str | None:
    env = os.environ if env is None else env
    if all(env.get(k) for k in ("AZURE_ARTIFACT_SIGNING_ENDPOINT", "AZURE_ARTIFACT_SIGNING_ACCOUNT",
                                "AZURE_ARTIFACT_SIGNING_PROFILE", "AZURE_TENANT_ID", "AZURE_CLIENT_ID",
                                "AZURE_CLIENT_SECRET")):
        return "azure"
    if env.get("WINDOWS_CERTIFICATE") and env.get("WINDOWS_CERTIFICATE_PASSWORD"):
        return "pfx"
    if env.get("WINDOWS_SIGN_COMMAND"):
        return "command"
    return None


def signable(folder: Path) -> list[Path]:
    return sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in SIGNABLE)


def existing(file: Path) -> Path:
    """Полный путь к настоящему файлу: строка вида «/f другой.pfx» не станет ключом signtool."""
    path = file.resolve()
    if not path.is_file():
        raise SystemExit(f"Нет такого файла: {path}")
    return path


def custom_command(template: str, file: Path) -> list[str]:
    """Своя команда подписи: {file} заменяется путём к файлу (отдельным аргументом, без оболочки)."""
    if "{file}" not in template:
        raise SystemExit("WINDOWS_SIGN_COMMAND: нужен {file} — место пути к подписываемому файлу")
    return [str(file) if part == "{file}" else part.replace("{file}", str(file))
            for part in shlex.split(template, posix=os.name != "nt")]


def signtool() -> str:
    found = sorted(glob.glob(r"C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\signtool.exe"))
    if not found:
        raise SystemExit("signtool.exe не найден: нужен Windows SDK")
    return found[-1]


def azure_dlib() -> Path:
    dlibs = sorted(WORK.glob(f"{DLIB_PACKAGE}*/bin/x64/Azure.CodeSigning.Dlib.dll"))
    if not dlibs:
        WORK.mkdir(parents=True, exist_ok=True)
        # Bandit B603, B607: nuget из PATH раннера, список аргументов без shell.
        subprocess.run(["nuget", "install", DLIB_PACKAGE, "-OutputDirectory", str(WORK), "-NonInteractive"], check=True)  # nosec B603, B607  # noqa: S603, S607
        dlibs = sorted(WORK.glob(f"{DLIB_PACKAGE}*/bin/x64/Azure.CodeSigning.Dlib.dll"))
    if not dlibs:
        raise SystemExit(f"В пакете {DLIB_PACKAGE} нет Azure.CodeSigning.Dlib.dll")
    return dlibs[-1]


def sign_args(m: str) -> list[str]:
    """Аргументы signtool (до имени файла) для способов azure и pfx."""
    ts = os.environ.get("WINDOWS_TIMESTAMP_URL")
    if not ts:
        raise SystemExit("Не задан WINDOWS_TIMESTAMP_URL: сервер меток времени вашего удостоверяющего центра")
    base = [signtool(), "sign", "/fd", "SHA256", "/tr", ts, "/td", "SHA256"]
    if m == "azure":
        meta = WORK / "metadata.json"
        WORK.mkdir(parents=True, exist_ok=True)
        meta.write_text(json.dumps({
            "Endpoint": os.environ["AZURE_ARTIFACT_SIGNING_ENDPOINT"],
            "CodeSigningAccountName": os.environ["AZURE_ARTIFACT_SIGNING_ACCOUNT"],
            "CertificateProfileName": os.environ["AZURE_ARTIFACT_SIGNING_PROFILE"],
            # Вне Azure удостоверение берётся из переменных окружения (AZURE_CLIENT_ID и др.).
            "ExcludeCredentials": ["ManagedIdentityCredential"],
        }), encoding="utf-8")
        return [*base, "/dlib", str(azure_dlib()), "/dmdf", str(meta)]
    pfx = WORK / "certificate.pfx"
    if not pfx.exists():
        WORK.mkdir(parents=True, exist_ok=True)
        pfx.write_bytes(base64.b64decode(os.environ["WINDOWS_CERTIFICATE"]))
    return [*base, "/f", str(pfx), "/p", os.environ["WINDOWS_CERTIFICATE_PASSWORD"]]


def is_signed(file: Path) -> bool:
    """Уже подписан доверенной подписью (Python и его библиотеки подписаны PSF, системные — Microsoft)."""
    # Bandit B603: signtool, аргументы без shell.
    r = subprocess.run([signtool(), "verify", "/pa", "/q", str(file)], capture_output=True, check=False)  # nosec B603  # noqa: S603
    return r.returncode == 0


def sign(files: list[Path], skip_signed: bool) -> int:
    m = mode()
    if m is None:
        print("Подпись Windows-кода не настроена (нет секретов): файлы не подписаны")
        return 0
    todo = [f for f in files if not (skip_signed and is_signed(f))]
    print(f"Подпись ({m}): {len(todo)} из {len(files)} файлов")
    args = sign_args(m) if m != "command" else []
    # signtool подписывает пачку файлов одним вызовом; длина командной строки Windows ограничена.
    batch = 40
    for i in range(0, len(todo), 1 if m == "command" else batch):
        chunk = todo[i:i + (1 if m == "command" else batch)]
        cmd = custom_command(os.environ["WINDOWS_SIGN_COMMAND"], chunk[0]) if m == "command" \
            else args + [str(f) for f in chunk]
        # Пароль и ключи не печатаются: только имена файлов.
        print("  " + ", ".join(f.name for f in chunk), flush=True)
        # Команда подписи из секрета владельца, список аргументов без shell (Bandit B603 и Semgrep — ложное срабатывание).
        r = subprocess.run(cmd, check=False)  # nosec B603  # nosemgrep: python.lang.security.audit.dangerous-subprocess-use-tainted-env-args.dangerous-subprocess-use-tainted-env-args  # noqa: S603
        if r.returncode != 0:
            print(f"Ошибка подписи (код {r.returncode})", file=sys.stderr)
            return r.returncode
    return 0


def tauri_config(script: Path) -> dict:
    """signCommand для Tauri: он вызывает скрипт для программы, установщиков и деинсталлятора (%1 — файл)."""
    return {"bundle": {"windows": {"signCommand": {
        "cmd": sys.executable, "args": [script.resolve().as_posix(), "%1"]}}}}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--tauri-config", action="store_true")
    ap.add_argument("--dir", type=Path)
    ap.add_argument("files", nargs="*", type=Path)
    a = ap.parse_args(argv)
    if a.check:
        m = mode()
        print(f"Подпись Windows-кода: {m or 'не настроена'}")
        return 0 if m else 1
    if a.tauri_config:
        print(json.dumps(tauri_config(Path(__file__))))
        return 0
    if a.dir:
        return sign(signable(a.dir), skip_signed=True)
    if a.files:
        return sign([existing(f) for f in a.files], skip_signed=False)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
