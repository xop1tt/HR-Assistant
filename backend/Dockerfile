# Базовый образ закреплён по digest (тег оставлен для читаемости); обновляет его Dependabot.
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
# После установки pip удаляется: серверу он не нужен, а его встроенные копии библиотек (urllib3,
# msgpack, setuptools) отстают от исправлений и попадают в отчёт сканера образа.
# Из исходников собирается только docopt (зависимость Natasha): готового пакета у него нет.
RUN pip install --no-cache-dir --only-binary :all: --no-binary docopt --require-hashes -r requirements.txt -r requirements-ner.txt -c requirements-lock.txt \
 && pip uninstall -y pip \
 && rm -rf /usr/local/lib/python3.13/ensurepip/_bundled
COPY app ./app
COPY alembic ./alembic
COPY config ./config
# VERSION кладёт сборка релиза (в репозитории его нет: тогда версия 0.0.0-dev).
COPY alembic.ini VERSION* ./
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
