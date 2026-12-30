"""scripts/release: номер версии по Conventional Commits, выбор релизов для каналов."""
import importlib.util
import io
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts" / "release"


def _load(name):
    sys.path.insert(0, str(SCRIPTS))
    try:
        spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(str(SCRIPTS))


def stdin(text: str) -> io.TextIOWrapper:
    return io.TextIOWrapper(io.BytesIO(text.encode("utf-8")), encoding="utf-8")


rel = _load("release")
channels = _load("channels")
desktop = _load("desktop_manifest")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    def git(*a):
        return subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True, text=True).stdout

    git("init", "-q", "-b", "beta")
    git("config", "user.email", "t@t")
    git("config", "user.name", "t")
    git("config", "commit.gpgsign", "false")
    git("config", "tag.gpgsign", "false")
    monkeypatch.chdir(tmp_path)

    def commit(msg):
        git("commit", "-q", "--allow-empty", "-m", msg)

    return git, commit


def test_versions_for_both_channels(repo):
    git, commit = repo
    commit("chore: init")
    assert not rel.plan("beta").release  # только chore: выпускать нечего
    commit("feat: выбор канала обновлений")
    p = rel.plan("beta")
    assert p.release and str(p.version) == "0.2.0-beta.1"  # initial_version 0.1.0 + feat
    git("tag", "v0.2.0-beta.1")
    assert not rel.plan("beta").release  # с прошлой беты ничего нового
    commit("fix: опечатка")
    assert str(rel.plan("beta").version) == "0.2.0-beta.2"
    assert str(rel.plan("stable").version) == "0.2.0"
    git("tag", "v0.2.0")
    commit("fix: ещё исправление")
    assert str(rel.plan("stable").version) == "0.2.1"
    assert str(rel.plan("beta").version) == "0.2.1-beta.1"
    commit("feat(api)!: новый формат ответа")
    p = rel.plan("beta")
    assert str(p.version) == "0.3.0-beta.1"  # до 1.0.0 несовместимое изменение поднимает MINOR
    text = rel.notes(p, "o/r")
    assert "Несовместимые изменения" in text and "**api:** новый формат ответа" in text
    assert "Предварительный релиз" in text and "compare/v0.2.0...v0.3.0-beta.1" in text


def test_breaking_after_1_0_bumps_major(repo):
    git, commit = repo
    commit("feat: x")
    git("tag", "v1.4.2")
    commit("refactor: y\n\nBREAKING CHANGE: убран старый API")
    assert str(rel.plan("stable").version) == "2.0.0"


def test_desktop_manifest(tmp_path):
    d = tmp_path / "out"
    d.mkdir()
    names = {"windows-x86_64": "HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe"}
    for name in names.values():
        (d / name).write_bytes(b"abc")
    m = desktop.build("0.2.0-beta.1", "o/r", d, "notes", "2026-12-08T00:00:00Z")
    assert set(m["platforms"]) == set(names)
    w = m["platforms"]["windows-x86_64"]
    assert w == {
        "url": "https://github.com/o/r/releases/download/v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe",
        "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "size": 3,
    }
    (d / names["windows-x86_64"]).unlink()
    with pytest.raises(SystemExit):
        desktop.build("0.2.0-beta.1", "o/r", d, "notes")


def test_channel_placeholder_has_no_files():
    p = channels.placeholder("o/r")
    assert p["version"] == "0.0.0" and p["platforms"] == {}


def test_channel_pick():
    assets = [{"name": "update.json"}]
    rels = [
        {"tag_name": "v0.2.0", "prerelease": False, "assets": assets},
        {"tag_name": "v0.3.0-beta.2", "prerelease": True, "assets": assets},
        {"tag_name": "v0.3.0-beta.3", "prerelease": True, "draft": True, "assets": assets},
        {"tag_name": "v0.2.1", "prerelease": False, "assets": []},  # без манифеста
    ]
    assert channels.pick(rels) == {"stable": "v0.2.0", "beta": "v0.3.0-beta.2"}
    rels.append({"tag_name": "v0.3.0", "prerelease": False, "assets": assets})
    assert channels.pick(rels) == {"stable": "v0.3.0", "beta": "v0.3.0"}


sign = _load("sign_windows")


def test_signing_mode_from_secrets():
    azure = dict.fromkeys(("AZURE_ARTIFACT_SIGNING_ENDPOINT", "AZURE_ARTIFACT_SIGNING_ACCOUNT", "AZURE_ARTIFACT_SIGNING_PROFILE",
                           "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"), "x")
    assert sign.mode({}) is None
    assert sign.mode(azure) == "azure"
    assert sign.mode({**azure, "AZURE_CLIENT_SECRET": ""}) is None
    assert sign.mode({"WINDOWS_CERTIFICATE": "YQ==", "WINDOWS_CERTIFICATE_PASSWORD": "p"}) == "pfx"
    assert sign.mode({"WINDOWS_CERTIFICATE": "YQ=="}) is None
    assert sign.mode({"WINDOWS_SIGN_COMMAND": "tool sign {file}"}) == "command"


def test_signing_without_secrets_is_noop(monkeypatch, tmp_path, capsys):
    for k in ("AZURE_ARTIFACT_SIGNING_ENDPOINT", "WINDOWS_CERTIFICATE", "WINDOWS_SIGN_COMMAND"):
        monkeypatch.delenv(k, raising=False)
    (tmp_path / "a.exe").write_bytes(b"MZ")
    assert sign.main(["--dir", str(tmp_path)]) == 0
    assert "не настроена" in capsys.readouterr().out
    assert sign.main(["--check"]) == 1


def test_custom_sign_command_and_tauri_config(tmp_path):
    f = tmp_path / "dir with space" / "hra-engine.exe"
    assert sign.custom_command("CodeSignTool sign -input_file_path={file} -override", f) == \
        ["CodeSignTool", "sign", f"-input_file_path={f}", "-override"]
    assert sign.custom_command("tool {file}", f) == ["tool", str(f)]
    with pytest.raises(SystemExit):
        sign.custom_command("tool sign", f)
    cfg = sign.tauri_config(SCRIPTS / "sign_windows.py")["bundle"]["windows"]["signCommand"]
    assert cfg["args"][-1] == "%1" and cfg["args"][0].endswith("sign_windows.py")


def test_signable_files(tmp_path):
    for name in ("hra-engine.exe", "_internal/python313.dll", "_internal/x/_ssl.pyd", "web/index.html", "README.txt"):
        p = tmp_path / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x")
    assert {p.name for p in sign.signable(tmp_path)} == {"_ssl.pyd", "python313.dll", "hra-engine.exe"}


def test_plan_command_writes_notes_and_outputs(repo, tmp_path, capsys):
    _, commit = repo
    commit("feat(поиск): фильтр по городу")
    commit("fix!: новый формат выгрузки")
    commit("security: закрыта дыра")
    commit("заметка без типа")
    rel.main(["plan", "--channel", "beta"])
    printed = capsys.readouterr()
    assert printed.err.startswith("release: ")
    values = dict(x.split("=", 1) for x in printed.out.splitlines())
    assert values["release"] == "true" and values["tag"] == "v" + values["version"] and "-beta.1" in values["tag"]
    rel.main(["notes", "--channel", "beta"])
    text = capsys.readouterr().out
    places = [text.index(x) for x in ("Предварительный релиз", "### Несовместимые изменения", "### Новое", "### Безопасность")]
    assert places == sorted(places)
    assert "- **поиск:** фильтр по городу (" in text and "заметка без типа" not in text


def test_plan_command_skips_when_nothing_to_release(repo, capsys):
    _, commit = repo
    commit("docs: опечатка")
    rel.main(["plan", "--channel", "stable"])
    printed = capsys.readouterr()
    assert printed.err.startswith("skip: ") and printed.out.startswith("release=false\nversion=\ntag=\n")
    rel.main(["notes", "--channel", "stable"])
    assert not capsys.readouterr().out


def test_notes_without_conventional_commits():
    p = rel.Plan(True, rel.Version(1, 0, 0), "v0.9.0", "", [rel.Commit("a" * 40, "правки", "")])
    text = rel.notes(p, "o/r")
    assert "Изменения без описания" in text and "https://github.com/o/r/compare/v0.9.0...v1.0.0" in text


def test_channels_command(monkeypatch, capsys):
    import json
    import runpy

    asset = [{"name": "update.json"}]
    releases = [{"tag_name": "v1.0.0", "assets": asset}, {"tag_name": "v1.1.0-beta.1", "prerelease": True, "assets": asset}]
    monkeypatch.setattr(sys, "stdin", stdin(json.dumps(releases)))
    monkeypatch.setattr(sys, "argv", ["channels.py"])
    runpy.run_path(str(SCRIPTS / "channels.py"), run_name="__main__")
    assert capsys.readouterr().out == "stable v1.0.0\nbeta v1.1.0-beta.1\n"
    monkeypatch.setattr(sys, "argv", ["channels.py", "--placeholder", "o/r"])
    with pytest.raises(SystemExit) as e:
        runpy.run_path(str(SCRIPTS / "channels.py"), run_name="__main__")
    assert e.value.code == 0 and json.loads(capsys.readouterr().out)["version"] == "0.0.0"


def test_desktop_manifest_command(tmp_path, monkeypatch, capsys):
    import json

    monkeypatch.chdir(tmp_path)
    (tmp_path / "HR_1.0.0_windows_x86_64-setup.exe").write_bytes(b"MZ")
    (tmp_path / "update.json").touch()  # его уже создало перенаправление вывода
    args = ["--version", "1.0.0", "--repo", "o/r"]
    monkeypatch.setattr(sys, "stdin", stdin("Новое"))
    assert desktop.main(args) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["notes"] == "Новое" and data["platforms"]["windows-x86_64"]["size"] == 2
    (tmp_path / "лишний_windows_x86_64-setup.exe").write_bytes(b"MZ")
    monkeypatch.setattr(sys, "stdin", stdin(""))
    with pytest.raises(SystemExit, match="ровно один файл"):
        desktop.main(args)


TIMESTAMP = "https://timestamp.example.com"


class SignTool:
    """Запуски signtool и nuget вместо настоящих: что вызвано и с каким кодом завершилось."""

    def __init__(self, monkeypatch, tmp_path):
        self.calls, self.codes, self.signed = [], {}, set()
        self.dlib = tmp_path / "work" / f"{sign.DLIB_PACKAGE}.1.0" / "bin/x64/Azure.CodeSigning.Dlib.dll"
        monkeypatch.setattr(sign, "WORK", tmp_path / "work")
        monkeypatch.setattr(sign.glob, "glob", lambda _: [r"C:\10.0.1\signtool.exe", r"C:\10.0.2\signtool.exe"])
        monkeypatch.setattr(sign.subprocess, "run", self.run)

    def run(self, cmd, **_):
        self.calls.append(cmd)
        if cmd[0] == "nuget":
            self.dlib.parent.mkdir(parents=True)
            self.dlib.write_bytes(b"")
        code = 0 if "verify" not in cmd else int(Path(cmd[-1]).name not in self.signed)
        return subprocess.CompletedProcess(cmd, self.codes.get(cmd[1], code))


@pytest.fixture
def signtool(monkeypatch, tmp_path):
    for k in ("AZURE_ARTIFACT_SIGNING_ENDPOINT", "WINDOWS_CERTIFICATE", "WINDOWS_SIGN_COMMAND", "WINDOWS_TIMESTAMP_URL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("WINDOWS_TIMESTAMP_URL", TIMESTAMP)
    return SignTool(monkeypatch, tmp_path)


def test_sign_folder_with_pfx(signtool, monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("WINDOWS_CERTIFICATE", "cGZ4")
    monkeypatch.setenv("WINDOWS_CERTIFICATE_PASSWORD", "пароль-сертификата")
    folder = tmp_path / "engine"
    folder.mkdir()
    for i in range(42):
        (folder / f"lib{i:02}.dll").write_bytes(b"MZ")
    signtool.signed = {"lib00.dll"}  # подписан поставщиком: своей подписью не заменяем
    assert sign.main(["--dir", str(folder)]) == 0
    signs = [c for c in signtool.calls if "sign" in c]
    assert [len([x for x in c if x.endswith(".dll")]) for c in signs] == [40, 1]
    assert signs[0][0].endswith(r"10.0.2\signtool.exe") and TIMESTAMP in signs[0]
    assert (tmp_path / "work/certificate.pfx").read_bytes() == b"pfx"
    out = capsys.readouterr().out
    assert "41 из 42" in out and "пароль-сертификата" not in out


def test_sign_with_azure(signtool, monkeypatch, tmp_path):
    import json

    for k in ("ENDPOINT", "ACCOUNT", "PROFILE"):
        monkeypatch.setenv(f"AZURE_ARTIFACT_SIGNING_{k}", k.lower())
    for k in ("AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"):
        monkeypatch.setenv(k, "x")
    (tmp_path / "setup.exe").write_bytes(b"MZ")
    assert sign.main(["--check"]) == 0
    assert sign.main([str(tmp_path / "setup.exe")]) == 0
    assert sign.main([str(tmp_path / "setup.exe")]) == 0
    assert [c[0] for c in signtool.calls].count("nuget") == 1  # пакет скачивается один раз
    meta = json.loads((tmp_path / "work/metadata.json").read_text(encoding="utf-8"))
    assert (meta["Endpoint"], meta["CodeSigningAccountName"], meta["CertificateProfileName"]) == ("endpoint", "account", "profile")
    assert str(signtool.dlib) in signtool.calls[-1] and TIMESTAMP in signtool.calls[-1]


def test_sign_failure_stops_release(signtool, monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("WINDOWS_SIGN_COMMAND", "tool sign {file}")
    signtool.codes["sign"] = 7
    for name in ("a.exe", "b.exe"):
        (tmp_path / name).write_bytes(b"MZ")
    assert sign.main([str(tmp_path / "a.exe"), str(tmp_path / "b.exe")]) == 7
    assert len(signtool.calls) == 1 and "код 7" in capsys.readouterr().err


def test_sign_tools_missing(signtool, monkeypatch):
    monkeypatch.setattr(sign.glob, "glob", lambda _: [])
    with pytest.raises(SystemExit, match="Windows SDK"):
        sign.signtool()
    monkeypatch.setattr(sign.subprocess, "run", lambda *a, **kw: None)
    with pytest.raises(SystemExit, match="нет Azure"):
        sign.azure_dlib()


def test_sign_needs_timestamp_and_real_file(signtool, monkeypatch, tmp_path):
    with pytest.raises(SystemExit, match="Нет такого файла"):
        sign.main([str(tmp_path / "нет.exe")])
    monkeypatch.setenv("WINDOWS_CERTIFICATE", "cGZ4")
    monkeypatch.setenv("WINDOWS_CERTIFICATE_PASSWORD", "x")
    monkeypatch.delenv("WINDOWS_TIMESTAMP_URL")
    (tmp_path / "a.exe").write_bytes(b"MZ")
    with pytest.raises(SystemExit, match="WINDOWS_TIMESTAMP_URL"):
        sign.main([str(tmp_path / "a.exe")])


def test_sign_command_line(capsys):
    assert sign.main(["--tauri-config"]) == 0 and "signCommand" in capsys.readouterr().out
    assert sign.main([]) == 2 and "usage" in capsys.readouterr().out
