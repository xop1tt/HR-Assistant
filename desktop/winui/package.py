#!/usr/bin/env python3
"""Сборка программы на WinUI и её установщиков (Windows).

1. dotnet publish — программа со страницами desktop/dist (npm run ui:build в desktop/ заранее);
2. рядом — локальный движок (desktop/engine/dist/hra-engine, python desktop/engine/build.py заранее);
3. подпись программы и движка, если подпись настроена (scripts/release/sign_windows.py);
4. установщик NSIS для пользователя (через него же идут обновления) и, с --msi, MSI для установки на компьютер.

Использование: python desktop/winui/package.py --version 1.2.3 --out out [--msi]
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent
ROOT = DESKTOP.parent
SIGN = ROOT / "scripts" / "release" / "sign_windows.py"
WIX_VERSION = "6.0.2"


def run(*cmd, **kw):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kw)


def signing() -> bool:
    return subprocess.run([sys.executable, str(SIGN), "--check"]).returncode == 0


def makensis() -> str:
    found = shutil.which("makensis")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
        if base and (Path(base) / "NSIS" / "makensis.exe").is_file():
            return str(Path(base) / "NSIS" / "makensis.exe")
    sys.exit("Нет makensis (NSIS 3): установите его, например choco install nsis")


def wix(tools: Path) -> str:
    exe = tools / ("wix.exe" if os.name == "nt" else "wix")
    if not exe.is_file():
        run("dotnet", "tool", "install", "wix", "--version", WIX_VERSION, "--tool-path", tools)
        run(exe, "extension", "add", "-g", f"WixToolset.UI.wixext/{WIX_VERSION}")
    return str(exe)


def numeric(version: str) -> str:
    """Версия файла Windows: четыре числа (у бета-версий номер бета-сборки — четвёртое)."""
    m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?", version)
    if not m:
        sys.exit(f"Неверная версия: {version}")
    return ".".join(x or "0" for x in m.groups())


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--version", required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--msi", action="store_true", help="ещё и MSI (только стабильные версии: в MSI версия из цифр)")
    ap.add_argument("--engine", type=Path, default=DESKTOP / "engine" / "dist" / "hra-engine")
    ap.add_argument("--app", type=Path, help="готовая сборка программы (dotnet publish) вместо новой; для проверки в CI")
    a = ap.parse_args()

    out = a.out.resolve()
    app = out / "app"
    if app.exists():
        shutil.rmtree(app)
    out.mkdir(parents=True, exist_ok=True)
    if a.app:
        shutil.copytree(a.app, app)
    elif not (DESKTOP / "dist" / "start.html").is_file():
        sys.exit("Нет страниц программы: выполните npm run ui:build в desktop/")
    if not (app / "engine").exists() and not (a.engine / "hra-engine.exe").is_file():
        sys.exit(f"Нет движка в {a.engine}: выполните python desktop/engine/build.py")

    if not a.app:
        run("dotnet", "publish", HERE / "src" / "HrAssistant.Desktop", "-c", "Release",
            f"-p:Version={a.version}", f"-p:FileVersion={numeric(a.version)}", "-o", app)
    if not (app / "engine").exists():
        shutil.copytree(a.engine, app / "engine")
    # Отладочные символы в установщике не нужны.
    for pdb in app.rglob("*.pdb"):
        pdb.unlink()

    sign = signing()
    if sign:
        run(sys.executable, SIGN, "--dir", app)

    name = f"HR-Assistant_{a.version}_windows_x86_64"
    setup = out / f"{name}-setup.exe"
    nsis = [makensis(), "-V3", "-INPUTCHARSET", "UTF8", f"-DVERSION={a.version}", f"-DVIVERSION={numeric(a.version)}",
            f"-DSOURCE={app}", f"-DOUTFILE={setup}"]
    if sign:
        nsis.append(f'-DSIGN="{sys.executable}" "{SIGN}" "%1"')
    run(*nsis, HERE / "installer" / "hr-assistant.nsi")
    if sign:
        run(sys.executable, SIGN, setup)

    if a.msi:
        msi = out / f"{name}.msi"
        run(wix(out / ".wix"), "build", "-arch", "x64", "-culture", "ru-RU", "-ext", f"WixToolset.UI.wixext/{WIX_VERSION}",
            "-d", f"Version={a.version}", "-bindpath", f"Source={app}", "-o", msi, HERE / "installer" / "hr-assistant.wxs",
            cwd=HERE / "installer")
        if sign:
            run(sys.executable, SIGN, msi)
    for f in sorted(out.glob(f"{name}*")):
        print(f"{f.name}: {f.stat().st_size // 1024} КБ")


if __name__ == "__main__":
    main()
