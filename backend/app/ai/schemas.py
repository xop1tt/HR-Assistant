"""Единый JSON-формат результатов ИИ. Любой провайдер обязан вернуть эти структуры."""
from typing import Literal

from pydantic import BaseModel, Field

Status = Literal["yes", "no", "unknown"]
Kind = Literal["must", "nice"]


class ExtractedRequirement(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    kind: Kind = "must"


class ExtractedRequirements(BaseModel):
    requirements: list[ExtractedRequirement]


class RequirementCheck(BaseModel):
    requirement_id: str
    status: Status
    # Цитата или пересказ из резюме, на котором основан статус. Пусто для unknown.
    evidence: str = ""
    comment: str = ""


class CandidateAnalysis(BaseModel):
    summary: str
    requirements: list[RequirementCheck]
    strengths: list[str] = []
    weaknesses: list[str] = []
    interview_questions: list[str] = []
    contradictions: list[str] = []
