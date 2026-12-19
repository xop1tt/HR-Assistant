"""Единый JSON-формат результатов ИИ. Любой провайдер обязан вернуть эти структуры.

Схема v2 (промпт 2.0): статус «claimed» (заявлено без подтверждения), противоречия и вопросы
к интервью — объекты с пояснениями. Результаты v1 (строки) читаются через upgrade_result.
"""
from typing import Literal

from pydantic import BaseModel, Field, field_validator

# yes — подтверждено фактами; claimed — заявлено без подтверждения (навык в списке, без проекта/срока);
# unknown — в резюме нет данных; no — резюме явно противоречит требованию.
Status = Literal["yes", "claimed", "no", "unknown"]
Kind = Literal["must", "nice"]


class ExtractedRequirement(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    kind: Kind = "must"


class ExtractedRequirements(BaseModel):
    requirements: list[ExtractedRequirement]


class RequirementCheck(BaseModel):
    requirement_id: str
    status: Status
    # Цитата из резюме, на которой основан статус. Пусто для unknown.
    evidence: str = ""
    comment: str = ""


class Contradiction(BaseModel):
    title: str
    # Фрагмент(ы) резюме, где видна несостыковка.
    quote: str = ""
    # Почему это несостыковка и что уточнить.
    explanation: str = ""


class InterviewQuestion(BaseModel):
    text: str
    # Зачем задавать вопрос: какой пробел или сомнение он закрывает.
    reason: str = ""
    # Требование, которое проверяет вопрос (может отсутствовать).
    requirement_id: str | None = None
    # Признаки хорошего ответа.
    good_answer: str = ""


def _upgrade_contradiction(x):
    return {"title": x} if isinstance(x, str) else x


def _upgrade_question(x):
    return {"text": x} if isinstance(x, str) else x


class CandidateAnalysis(BaseModel):
    summary: str
    requirements: list[RequirementCheck]
    strengths: list[str] = []
    weaknesses: list[str] = []
    interview_questions: list[InterviewQuestion] = []
    contradictions: list[Contradiction] = []

    @field_validator("contradictions", mode="before")
    @classmethod
    def _contr(cls, v):
        return [_upgrade_contradiction(x) for x in v or []]

    @field_validator("interview_questions", mode="before")
    @classmethod
    def _questions(cls, v):
        return [_upgrade_question(x) for x in v or []]


def upgrade_result(result: dict) -> dict:
    """Приводит сохранённый результат любой версии к схеме v2, не теряя полей."""
    out = dict(result)
    out["contradictions"] = [{"quote": "", "explanation": "", **_upgrade_contradiction(x)}
                             for x in result.get("contradictions") or []]
    out["interview_questions"] = [{"reason": "", "requirement_id": None, "good_answer": "", **_upgrade_question(x)}
                                  for x in result.get("interview_questions") or []]
    for key in ("strengths", "weaknesses"):
        out.setdefault(key, [])
    return out


class PoolLeader(BaseModel):
    candidate: str = Field(max_length=16)
    why: str = Field(default="", max_length=600)


class VacancySummaryAI(BaseModel):
    """Сводка ИИ по пулу кандидатов вакансии."""
    summary: str = Field(default="", max_length=2000)
    leaders: list[PoolLeader] = Field(default_factory=list, max_length=5)
    gaps: list[str] = Field(default_factory=list, max_length=10)
    advice: str = Field(default="", max_length=800)


class ChatAnswer(BaseModel):
    """Ответ модели в чате по резюме."""
    answer: str = Field(min_length=1, max_length=8000)
