from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..ai.schemas import upgrade_result

Decision = Literal["invite", "reserve", "reject"]


class RequirementIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    kind: Literal["must", "nice"] = "must"
    # Важность: 1 — обычная, 2 — повышенная, 3 — ключевая.
    weight: int = Field(default=1, ge=1, le=3)


class RequirementOut(RequirementIn):
    model_config = ConfigDict(from_attributes=True)
    id: str
    position: int


class VacancyIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str = ""
    requirements: list[RequirementIn] = []


class VacancyPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    requirements: list[RequirementIn] | None = None


class VacancySummary(BaseModel):
    id: str
    title: str
    created_at: datetime
    candidates_total: int
    candidates_done: int
    candidates_good: int


class VacancyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    description: str
    created_at: datetime
    requirements: list[RequirementOut]


class ExtractIn(BaseModel):
    description: str = Field(min_length=1, max_length=50_000)


class ExtractOut(BaseModel):
    requirements: list[RequirementIn]


class AnalysisOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    score: int
    recommendation: str
    result: dict
    provider: str
    model: str
    prompt_version: str
    created_at: datetime

    @field_validator("result")
    @classmethod
    def _upgrade(cls, v: dict) -> dict:
        # Старые результаты (промпт до 2.0) отдаются в формате v2.
        return upgrade_result(v)


class CandidateOut(BaseModel):
    id: str
    vacancy_id: str
    file_name: str
    display_name: str
    status: str
    error: str
    decision: str | None
    decided_at: datetime | None
    created_at: datetime
    score: int | None
    recommendation: str | None
    stale: bool = False  # требования изменились после анализа
    consent: str = "unknown"
    # upload — файл загрузили вручную; hh, superjob — импорт с площадки.
    source: str = "upload"
    source_url: str = ""


class CandidateListItem(CandidateOut):
    """Кандидат в общем списке по всем вакансиям."""

    vacancy_title: str


class CandidateDetail(CandidateOut):
    analysis: AnalysisOut | None
    anonymized_text: str
    removed_personal_data: dict[str, int] = {}
    # Положение цитаты-основания в anonymized_text по id требования: [начало, конец).
    evidence_spans: dict[str, tuple[int, int]] = {}


class ConsentIn(BaseModel):
    consent: Literal["unknown", "given", "withdrawn"]


# Причины отказа — фиксированный список: без защищённых характеристик (пол, возраст, семья и т. п.).
RejectReason = Literal["requirements", "experience", "conditions", "declined", "other"]


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str
    at: str = ""
    author: str = ""
    model: str = ""


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


class DecisionIn(BaseModel):
    decision: Decision | None
    # Только для отказа: причина и короткий комментарий попадают в журнал действий.
    reason: RejectReason | None = None
    comment: str = Field(default="", max_length=300)


class UploadError(BaseModel):
    file_name: str
    error: str


class UploadOut(BaseModel):
    candidates: list[CandidateOut]
    errors: list[UploadError]


class MatrixCell(BaseModel):
    requirement_id: str
    status: str
    evidence: str


class MatrixRow(BaseModel):
    candidate: CandidateOut
    cells: list[MatrixCell]


class MatrixOut(BaseModel):
    requirements: list[RequirementOut]
    rows: list[MatrixRow]
