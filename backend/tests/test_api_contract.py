"""Интерфейс и сервер согласованы: каждый запрос из frontend/src/api.ts есть в API с тем же методом.

Типы TypeScript про сервер ничего не знают: переименованный адрес прошёл бы и tsc, и тесты интерфейса с его
поддельным сервером, а сломался бы уже у пользователя.
"""
import re
from pathlib import Path

API_TS = Path(__file__).resolve().parents[2] / "frontend" / "src" / "api.ts"
CALL = re.compile(r"\breq<.*?>\(\s*(['`])(?P<path>/.*)")
URL = re.compile(r"`/api(?P<path>/.*)")
METHOD = re.compile(r"json\('(\w+)'|method: '(\w+)'")


def _path(raw: str) -> str:
    raw = re.sub(r"\$\{\w+\}", "{}", raw)       # `${id}` — часть пути
    return re.split(r"\$\{|[?'`]", raw)[0]      # дальше строка запроса или конец шаблона


def _frontend_calls() -> set[tuple[str, str]]:
    source = API_TS.read_text(encoding="utf-8")
    source = source[source.index("export const api = {"):]
    calls = set()
    # Одно свойство объекта api — один запрос; перенос строки внутри него ничего не меняет.
    for item in re.split(r"\n  (?=\w+: )", source):
        flat = item.replace("\n", " ")
        if m := CALL.search(flat):
            method = METHOD.search(m["path"])
            calls.add((method[1] or method[2] if method else "GET", _path(m["path"])))
        elif m := URL.search(flat):
            calls.add(("GET", _path(m["path"])))
    return calls


def test_every_frontend_request_exists_in_api(app):
    server = {(method.upper(), re.sub(r"\{\w+\}", "{}", path.removeprefix("/api")))
              for path, methods in app.openapi()["paths"].items() for method in methods}
    calls = _frontend_calls()
    assert len(calls) > 85, "разбор api.ts сломался: найдено слишком мало запросов"
    assert calls - server == set()
