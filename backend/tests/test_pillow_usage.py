"""Исключение GHSA-rr9w-vmjp-9cg9 в pip-audit (ci.yml, security.yml) держится на том, что
программа не вызывает ImageMath из Pillow: уязвимость именно там. Тест ломается, если это изменится."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_imagemath_is_not_used():
    found = [
        str(p.relative_to(ROOT))
        for base in (ROOT / "backend" / "app", ROOT / "desktop" / "engine")
        if base.exists()
        for p in base.rglob("*.py")
        if "ImageMath" in p.read_text(encoding="utf-8", errors="ignore")
    ]
    assert not found, (
        f"ImageMath используется в {found}. Для Pillow 13.0.0 в pip-audit отключена уязвимость "
        "GHSA-rr9w-vmjp-9cg9 в ImageMath: обновите Pillow или уберите вызов, затем исключение."
    )
