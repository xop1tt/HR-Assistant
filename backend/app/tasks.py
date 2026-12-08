"""Регистрация обработчиков фоновых задач."""
from .jobs import register
from .services.analysis import mark_analysis_failed, run_analysis_job

register("analyze_candidate", run_analysis_job, mark_analysis_failed)
