# Базовый образ закреплён по дайджесту (тег оставлен для читателя и Dependabot): сборка повторяема, а
# подмена образа под тем же тегом не пройдёт. Новый дайджест предлагает Dependabot (ecosystem docker).
FROM python:3.13-slim@sha256:8babce8949bb000dab731bfbba037feafc24364b72a509d4d7ef925dd4ac8fac
# tesseract — распознавание сканов (русский и английский); LibreOffice без графики — резюме в DOC
# (Word 97–2003). Без LibreOffice: docker build --build-arg WITH_LIBREOFFICE=false (образ меньше ~300 МБ).
ARG WITH_LIBREOFFICE=true
# apt-get upgrade: исправления безопасности для пакетов базового образа выходят чаще, чем сам образ.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng \
 && if [ "$WITH_LIBREOFFICE" = "true" ]; then apt-get install -y --no-install-recommends libreoffice-writer-nogui; fi \
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 10001 app
WORKDIR /app
COPY requirements.txt requirements-ner.txt requirements-lock.txt ./
# pip нужен только для сборки: после установки зависимостей он удаляется. В образе остались бы его
# собственные копии urllib3, msgpack и pkg_resources (setuptools 70), на которые Trivy выдаёт уязвимости,
# а самой программе pip во время работы не нужен.
RUN pip install --no-cache-dir -r requirements.txt -r requirements-ner.txt -c requirements-lock.txt \
 && pip uninstall -y pip
COPY app ./app
COPY alembic ./alembic
COPY config ./config
# VERSION кладёт сборка релиза (в репозитории его нет: тогда версия 0.0.0-dev).
COPY alembic.ini VERSION* ./
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
