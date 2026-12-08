# Выпуск версий и каналы обновлений

Версии по [SemVer](https://semver.org/lang/ru/). Два канала:

| Канал | Откуда | Теги | Кто получает |
|---|---|---|---|
| `stable` | ветка `main` | `vX.Y.Z` | все установки по умолчанию |
| `beta` | ветка `beta` | `vX.Y.Z-beta.N` (pre-release) | только те, где администратор сам выбрал бету в «Настройки программы» |

Бета-канал получает и стабильные версии, если они новее последней беты.

## Как выходит версия (автоматически)

1. Каждый PR в `beta` сливается squash-ом, заголовок PR становится сообщением коммита.
   Заголовок — в формате [Conventional Commits](https://www.conventionalcommits.org/ru/v1.0.0/)
   (это проверяет workflow `PR title`):
   * `feat: …` — новая возможность, поднимает MINOR;
   * `fix: …`, `perf: …`, `security: …` — исправление, поднимает PATCH;
   * `feat!: …` или строка `BREAKING CHANGE: …` в описании PR — несовместимое изменение,
     поднимает MAJOR (до 1.0.0 — MINOR);
   * `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `build:`, `style:` релиз не вызывают.
2. После слияния в `beta` workflow **Release** считает следующую версию
   (`scripts/release/release.py`), прогоняет тесты, собирает архивы и публикует
   pre-release `vX.Y.Z-beta.N` с заметками, собранными из сообщений коммитов.
3. Когда бета готова, откройте PR `beta → main` с заголовком `Release vX.Y.Z` и слейте его
   **merge-коммитом**. Release опубликует `vX.Y.Z` в стабильный канал.
4. После каждого релиза workflow **Update manifests** обновляет манифесты каналов на GitHub Pages:
   `https://xop1tt.github.io/HR-Assistant/updates/stable.json` и `…/beta.json` (+ `.sig`).

Проверить, что выйдет, не публикуя: Actions → Release → Run workflow на нужной ветке
с `dry_run` (по умолчанию включён).

Опубликованные теги и релизы изменить или удалить нельзя: ошибку исправляйте новым релизом.

## Что лежит в релизе

* `hr-assistant-X.Y.Z.tar.gz` — архив для установки: исходники коммита и `backend/VERSION`;
* `hr-assistant-frontend-X.Y.Z.tar.gz` — собранный фронтенд;
* `SHA256SUMS` и `SHA256SUMS.sig` — контрольные суммы и их подпись;
* `update-manifest.json` и `update-manifest.json.sig` — манифест для программы: версия, канал,
  ссылки на файлы, размер и SHA-256, заметки. Подпись — Ed25519, base64.
* Аттестация происхождения сборки: `gh attestation verify <файл> -R xop1tt/HR-Assistant`.

Проверить архив вручную:

```bash
base64 -d update-manifest.json.sig > sig.bin
openssl pkeyutl -verify -pubin -inkey backend/app/updates/release-signing.pub -rawin \
  -in update-manifest.json -sigfile sig.bin
sha256sum -c SHA256SUMS
```

## Однократная настройка (владелец репозитория)

### 1. Ключ подписи релизов → секрет `RELEASE_SIGNING_KEY`

На своём компьютере (не на сервере и не в облаке):

```bash
openssl genpkey -algorithm ed25519 -out release-signing.pem
openssl pkey -in release-signing.pem -pubout -out backend/app/updates/release-signing.pub
gh secret set RELEASE_SIGNING_KEY -R xop1tt/HR-Assistant < release-signing.pem
```

* Закрытый ключ `release-signing.pem` сохраните в менеджере паролей и удалите с диска.
  В репозиторий он не попадает (pre-commit `detect-private-key` это проверяет).
* Открытый ключ `backend/app/updates/release-signing.pub` закоммитьте через PR в `beta`
  (`chore: ключ проверки подписи релизов`). По нему программа и `deploy/update.sh`
  проверяют каждое обновление. Без него обновления не скачиваются.
* Без секрета Release завершается ошибкой и ничего не публикует.

Смена ключа: программа принимает только релизы, подписанные ключом из уже установленной
версии. Поэтому сначала выпустите версию с новым `.pub`, подписанную ещё старым ключом,
и только после неё замените секрет `RELEASE_SIGNING_KEY` на новый закрытый ключ.

### 2. Права GitHub Actions на теги и GitHub Pages

Запустите ещё раз `./scripts/setup-github.sh` (нужен `gh` с правами администратора). Он:

* добавляет приложение **GitHub Actions** в обход правила «Теги релизов»: создавать теги `v*`
  могут только администратор и workflow Release; менять и удалять теги по-прежнему нельзя;
* включает GitHub Pages с источником «GitHub Actions» для манифестов каналов.

Если GitHub не даёт добавить GitHub Actions в обход правила, создайте fine-grained токен
(репозиторий `HR-Assistant`, Contents: Read and write) от учётной записи администратора и
сохраните его в секрет `RELEASE_TOKEN`: Release будет создавать релизы им.

Рекомендуется добавить проверку `conventional-title` в обязательные для `beta`.

## Обновление установленной программы

1. Администратор открывает меню → **Настройки программы** → «Обновления» и выбирает канал:
   «Стабильный» (по умолчанию) или «Бета». Там же включается и выключается автоматическое
   скачивание и есть кнопка «Проверить сейчас».
2. Воркер раз в `HRA_UPDATE_CHECK_HOURS` (6 ч) скачивает манифест выбранного канала,
   проверяет подпись, и если версия новее установленной — скачивает архив, сверяет размер
   и SHA-256 и кладёт его в том `updates` вместе с `ready.json`. Архив с неверной подписью
   или суммой удаляется, ошибка видна в окне настроек. Сборка разработчика (`0.0.0-dev`)
   сама ничего не скачивает.
3. Установка — на сервере, скриптом `deploy/update.sh` (вручную или таймером):
   повторная проверка подписи ключом **уже установленной** версии и SHA-256, распаковка в
   `/opt/hr-assistant/releases/<версия>`, миграции и перезапуск стека, при неудаче — откат.

Таймер systemd, раз в час:

```ini
# /etc/systemd/system/hr-assistant-update.service
[Service]
Type=oneshot
ExecStart=/opt/hr-assistant/current/deploy/update.sh

# /etc/systemd/system/hr-assistant-update.timer
[Timer]
OnCalendar=hourly
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
```

`systemctl enable --now hr-assistant-update.timer`

Переменные: `HRA_UPDATES_ENABLED` (выключить обновления), `HRA_UPDATE_CHECK_HOURS`,
`HRA_UPDATE_MANIFEST_URL`, `HRA_UPDATE_PUBLIC_KEY` (PEM вместо файла), `HRA_UPDATES_DIR`,
`HRA_UPDATE_MAX_MB`. В установке с открытой регистрацией (`HRA_ALLOW_SIGNUP=true`)
канал меняют только администраторы первой организации.
