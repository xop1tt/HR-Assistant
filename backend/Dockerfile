FROM python:3.13-slim
# tesseract для распознавания сканов резюме (русский и английский)
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 10001 app
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY alembic ./alembic
COPY config ./config
# VERSION кладёт сборка релиза (в репозитории его нет: тогда версия 0.0.0-dev).
COPY alembic.ini VERSION* ./
# Папка для скачанных обновлений (том updates в docker-compose.prod.yml).
RUN mkdir -p /data/updates && chown app /data/updates
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
