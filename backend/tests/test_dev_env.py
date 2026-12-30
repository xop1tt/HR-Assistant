"""scripts/dev_env.py: случайные пароли стенда."""
import runpy
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "dev_env.py"


def test_creates_random_values_once(tmp_path, capsys):
    mod = runpy.run_path(str(SCRIPT))
    env = mod["main"].__globals__["ENV_FILE"] = tmp_path / ".env"
    env.write_text("DB_APP_PASSWORD=свой", encoding="utf-8")
    env.chmod(0o644)
    assert mod["main"]() == 0
    values = dict(line.split("=", 1) for line in env.read_text(encoding="utf-8").splitlines())
    assert set(values) == set(mod["NAMES"]) and values["DB_APP_PASSWORD"] == "свой"
    assert env.stat().st_mode & 0o077 == 0
    assert len(set(values.values())) == len(values)
    before = env.read_text(encoding="utf-8")
    assert mod["main"]() == 0 and env.read_text(encoding="utf-8") == before
    assert before.split("=")[1][:8] not in capsys.readouterr().out
