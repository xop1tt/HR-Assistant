"""Мок-модель: детерминированный анализ без сети и ключей.

Нужна для разработки, демо и тестов. Работает по ключевым словам, поэтому
качество заметно ниже настоящей модели, но формат ответа точно такой же.
"""
import json
import re

from .base import LLMRequest, LLMResponse, ProviderError

STOP = {
    "опыт", "опыта", "работы", "работа", "знание", "знания", "умение", "навыки", "навык", "уровень",
    "уровня", "года", "годы", "лет", "год", "менее", "более", "не", "или", "для", "при", "под",
    "как", "что", "это", "with", "and", "the", "of", "experience", "years", "knowledge",
    "понимание", "хорошее", "хорошие", "уверенное", "отличное", "коммерческой", "коммерческий", "разработки",
}
SKIP_SECTION = re.compile(r"обязанност|задачи|чем.*занимат|услови|предлагаем|мы да[её]м|о компании|о нас|бонус", re.IGNORECASE)
NICE_SECTION = re.compile(r"плюс|желательн|преимуществ|nice to have|будет здорово", re.IGNORECASE)
MUST_SECTION = re.compile(r"требовани|ожидаем|нам важно|нужно|необходим|must|requirements", re.IGNORECASE)
BULLET = re.compile(r"^\s*(?:[-–•*·▪]|\d+[.)])\s*(\S.*)$")
YEARS = re.compile(r"(\d{1,2})\s*(?:\+\s*)?(?:год|года|лет|years?)", re.IGNORECASE)
RANGE = re.compile(r"\b((?:19|20)\d{2})\s*[–—-]\s*((?:19|20)\d{2}|н\.?\s?в\.?|наст|по настоящее|present|now)", re.IGNORECASE)


def _stem(word: str) -> str:
    word = word.lower()
    return word[:5] if re.match(r"[а-яё]", word) and len(word) > 5 else word


def _keywords(text: str) -> list[str]:
    words = re.findall(r"[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё0-9+#.\-]*", text)
    out = []
    for w in words:
        w = w.strip(".-")  # noqa: PLW2901
        if len(w) < 2 or w.lower() in STOP:
            continue
        if len(w) < 3 and not re.search(r"[A-Z0-9#+]", w):
            continue
        s = _stem(w)
        if s not in out:
            out.append(s)
    return out


def _lines(text: str) -> list[str]:
    parts = re.split(r"\n|(?<=[.!?])\s+", text)
    return [p.strip() for p in parts if len(p.strip()) > 3]


def extract_requirements(description: str) -> list[dict]:
    result: list[dict] = []
    section = "must"
    bullets_found = False
    for raw in description.splitlines():
        line = raw.strip()
        if not line:
            continue
        m = BULLET.match(line)
        if not m:
            if len(line) < 80 or line.endswith(":"):
                if SKIP_SECTION.search(line):
                    section = "skip"
                elif NICE_SECTION.search(line):
                    section = "nice"
                elif MUST_SECTION.search(line):
                    section = "must"
            continue
        bullets_found = True
        if section == "skip":
            continue
        text = m.group(1).strip().rstrip(";.")
        kind = "nice" if NICE_SECTION.search(text) else section
        result.append({"text": text, "kind": kind})
    if not bullets_found:
        result.extend({"text": sent.rstrip("."), "kind": "nice" if NICE_SECTION.search(sent) else "must"}
                      for sent in _lines(description) if MUST_SECTION.search(sent) or YEARS.search(sent))
    return result[:30]


def _check(req: dict, lines: list[str], total_years: int | None) -> dict:
    keys = _keywords(req["text"])
    need_years = YEARS.search(req["text"])
    best, best_hits = "", 0
    for line in lines:
        low = line.lower()
        hits = sum(1 for k in keys if k.lower() in low)
        if hits > best_hits:
            best, best_hits = line, hits
    base = {"requirement_id": req["id"], "evidence": "", "comment": ""}
    if not keys or best_hits == 0:
        return {**base, "status": "unknown", "comment": "В резюме нет данных по этому пункту, стоит уточнить на интервью."}
    ratio = best_hits / len(keys)
    evidence = best if len(best) <= 220 else best[:217] + "…"
    if need_years:
        need = int(need_years.group(1))
        have = YEARS.search(best)
        years = int(have.group(1)) if have else total_years
        if years is not None and years < need:
            return {**base, "status": "no", "evidence": evidence,
                    "comment": f"Требуется от {need} лет, по резюме около {years}."}
    if ratio >= 0.5:
        if _bare_mention(best):
            return {**base, "status": "claimed", "evidence": evidence,
                    "comment": "Навык назван, но не подкреплён проектом, сроком или результатом."}
        return {**base, "status": "yes", "evidence": evidence, "comment": ""}
    return {**base, "status": "unknown", "evidence": "",
            "comment": "Есть косвенные упоминания, но подтверждения недостаточно."}


def _bare_mention(line: str) -> bool:
    """Строка-перечень без цифр и фактов: «Docker, GitLab CI, Kafka»."""
    if re.search(r"\d", line):
        return False
    return line.count(",") >= 2


def _contradictions(text: str) -> list[dict]:
    ranges = []
    for m in RANGE.finditer(text):
        start = int(m.group(1))
        end_raw = m.group(2)
        end = int(end_raw) if end_raw[:2].isdigit() else 2100
        ranges.append((start, end, m.group(0)))
    out = []
    for start, end, raw in ranges:
        if end < start:
            out.append({"title": "Дата окончания раньше даты начала", "quote": raw,
                        "explanation": "Возможна опечатка в датах. Уточните период работы."})
    for i in range(len(ranges)):
        for j in range(i + 1, len(ranges)):
            a, b = ranges[i], ranges[j]
            overlap = min(a[1], b[1]) - max(a[0], b[0])
            if overlap >= 1 and a[2] != b[2]:
                out.append({"title": "Периоды работы пересекаются", "quote": f"{a[2]}; {b[2]}",
                            "explanation": "Работа в двух местах одновременно возможна (совмещение, фриланс), "
                                           "но стоит уточнить формат занятости и загрузку."})
    return out[:5]


def analyze(payload: dict) -> dict:
    text = payload["resume_text"]
    lines = _lines(text)
    totals = [int(m.group(1)) for m in YEARS.finditer(text)]
    total_years = max(totals) if totals else None
    checks = [_check(r, lines, total_years) for r in payload["requirements"]]
    by_id = {r["id"]: r for r in payload["requirements"]}
    yes = [c for c in checks if c["status"] == "yes"]
    no = [c for c in checks if c["status"] == "no"]
    unk = [c for c in checks if c["status"] == "unknown"]
    strengths = [f"{by_id[c['requirement_id']]['text']}: {c['evidence']}" for c in yes][:5]
    weaknesses = [f"Не выполнено: {by_id[c['requirement_id']]['text']}. {c['comment']}" for c in no]
    weaknesses += [f"Нет данных: {by_id[c['requirement_id']]['text']}" for c in unk
                   if by_id[c["requirement_id"]]["kind"] == "must"]
    claimed = [c for c in checks if c["status"] == "claimed"]

    def q(c, text, reason, good):
        return {"text": text.format(t=by_id[c["requirement_id"]]["text"]), "reason": reason,
                "requirement_id": c["requirement_id"], "good_answer": good}

    questions = [q(c, "Расскажите о вашем опыте по пункту «{t}». Приведите пример задачи.",
                   "В резюме нет данных по этому требованию. Это не значит, что навыка нет.",
                   "Конкретный проект, своя роль, срок и измеримый результат.") for c in unk][:6]
    questions += [q(c, "Вы указали «{t}». Где и как вы это применяли?",
                    "Навык назван в резюме, но не подкреплён проектом или результатом.",
                    "Пример из работы с деталями: задача, решение, сложности.") for c in claimed][:4]
    questions += [q(c, "В вакансии нужно «{t}». Как вы оцениваете свой опыт здесь?",
                    "По резюме требование не выполнено. Стоит проверить, нет ли опыта, который не попал в резюме.",
                    "Опыт, которого нет в резюме, или готовность быстро закрыть пробел.") for c in no][:3]
    summary = (
        f"Подтверждено по резюме: {len(yes)} из {len(checks)} требований. Заявлено без подтверждения: {len(claimed)}. "
        f"Не выполнено: {len(no)}. Нет данных: {len(unk)}. "
        "Это результат мок-модели (сопоставление по ключевым словам), подключите реальную модель для точного анализа."
    )
    return {
        "summary": summary,
        "requirements": checks,
        "strengths": strengths,
        "weaknesses": weaknesses[:6],
        "interview_questions": questions,
        "contradictions": _contradictions(text),
    }


def summarize_pool(payload: dict) -> dict:
    """Детерминированная сводка по пулу: лидеры по баллу и требования, которых не хватает большинству."""
    cands = payload["candidates"]
    reqs = {r["id"]: r["text"] for r in payload["requirements"]}
    ranked = sorted((c for c in cands if c["recommendation"] != "bad"), key=lambda c: -c["score"])[:3]
    leaders = [{"candidate": c["label"], "why": "подтверждены: " + (", ".join(
        reqs[r] for r, st in c["statuses"].items() if st == "yes" and r in reqs) or "нет подтверждённых требований")}
        for c in ranked]
    gaps = []
    for rid, text in reqs.items():
        weak = sum(1 for c in cands if c["statuses"].get(rid, "unknown") in ("unknown", "no"))
        if cands and weak * 2 > len(cands):
            gaps.append(f"{text}: не подтверждено у {weak} из {len(cands)} — уточните на интервью")
    good = sum(1 for c in cands if c["recommendation"] == "good")
    return {"summary": f"Проанализировано кандидатов: {len(cands)}, рекомендованы к интервью: {good}.",
            "leaders": leaders, "gaps": gaps,
            "advice": "Начните с лидеров; по пробелам задайте вопросы из досье." if leaders else
                      "Подходящих кандидатов пока нет: проверьте, не слишком ли строгие обязательные требования."}


def chat_answer(payload: dict) -> dict:
    """Демо-ответ без нейросети: строки резюме, где встречаются слова вопроса."""
    words = set(re.findall(r"\w{4,}", payload["question"].lower()))
    lines = [ln.strip() for ln in payload["resume_text"].splitlines() if ln.strip()]
    hits = [ln for ln in lines if any(w[:5] in ln.lower() for w in words)][:3]
    if not hits:
        return {"answer": "Демонстрационная модель: в резюме не нашлось строк по словам вопроса."}
    return {"answer": "Демонстрационная модель нашла в резюме:\n" + "\n".join(f"- «{h[:200]}»" for h in hits)}


class MockProvider:
    def __init__(self, name: str = "mock", model: str = "mock-keyword-v1", fail: bool = False):
        self.name = name
        self.model = model
        self.fail = fail  # для тестов переключения на резерв

    def complete_json(self, request: LLMRequest) -> LLMResponse:
        if self.fail:
            raise ProviderError(f"{self.name}: имитация сбоя")
        if request.task == "extract_requirements":
            data = {"requirements": extract_requirements(request.payload["description"])}
        elif request.task == "analyze_candidate":
            data = analyze(request.payload)
        elif request.task == "summarize_vacancy":
            data = summarize_pool(request.payload)
        elif request.task == "chat_candidate":
            data = chat_answer(request.payload)
        else:
            raise ProviderError(f"mock: неизвестная задача {request.task}")
        content = json.dumps(data, ensure_ascii=False)
        # Примерно 4 символа на токен: этого хватает, чтобы учёт расхода работал и на моке.
        return LLMResponse(content=content, provider=self.name, model=self.model,
                           tokens_in=(len(request.system) + len(request.user)) // 4, tokens_out=len(content) // 4)
