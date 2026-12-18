FROM python:3.13-slim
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
RUN pip install --no-cache-dir -r requirements.txt -r requirements-ner.txt -c requirements-lock.txt
COPY app ./app
COPY alembic ./alembic
COPY config ./config
# VERSION кладёт сборка релиза (в репозитории его нет: тогда версия 0.0.0-dev).
COPY alembic.ini VERSION* ./
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
