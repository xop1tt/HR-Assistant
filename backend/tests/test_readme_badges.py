"""Плашки README показывают настоящие проверки: переименованный job или workflow оставил бы вечное «not found»."""
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
EXTERNAL = {"Socket Security: Project Report"}  # проверку присылает приложение Socket
README = (ROOT / "README.md").read_text(encoding="utf-8")


def _jobs() -> set[str]:
    names = set()
    for path in WORKFLOWS.glob("*.yml"):
        jobs = path.read_text(encoding="utf-8").split("\njobs:\n", 1)[1]
        for job, body in re.findall(r"^  ([\w-]+):\n((?:(?:    .*)?\n)+)", jobs + "\n", re.MULTILINE):
            own = re.search(r"^    name: (.+)$", body, re.MULTILINE)
            names.add(own[1] if own else job)
    return names


def test_badges_point_to_existing_checks():
    images = re.findall(r"\[!\[[^\]]+\]\((https://[^)]+)\)\]", README)
    workflows = {urlsplit(x).path.rsplit("/", 1)[1] for x in images if "/actions/workflow/status/" in x}
    checks = {parse_qs(urlsplit(x).query)["nameFilter"][0] for x in images if "/check-runs/" in x}
    assert {"ci.yml", "e2e.yml", "quality.yml", "security.yml", "ai-eval.yml"} <= workflows
    assert {"backend", "frontend", "stack"} <= checks
    assert all((WORKFLOWS / name).is_file() for name in workflows)
    assert checks - EXTERNAL <= _jobs()


def test_links_to_files_in_docs_exist():
    for source in (ROOT / "README.md", ROOT / "CONTRIBUTING.md", ROOT / "docs" / "QA.md"):
        for link in re.findall(r"\]\((?!https?:|#|mailto:)([^)#]+)", source.read_text(encoding="utf-8")):
            assert (source.parent / link).exists(), f"{source.name}: {link}"
