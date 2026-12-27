# Настройка репозитория для открытой коммерческой разработки

## Что уже в репозитории (файлы)

| Что | Где |
| --- | --- |
| Тесты и сборка, аудит уязвимостей зависимостей (pip-audit, npm audit) | `.github/workflows/ci.yml` |
| CodeQL (Python, TypeScript, сами workflow), расширенный набор правил | `.github/workflows/codeql.yml` |
| Проверка новых зависимостей в PR: уязвимости и копилефт-лицензии | `.github/workflows/dependency-review.yml` |
| gitleaks по всей истории на каждый push, PR и раз в сутки | `.github/workflows/secrets.yml`, `.gitleaks.toml` |
| OpenSSF Scorecard: оценка безопасности цепочки поставки | `.github/workflows/scorecard.yml` |
| Релизы по тегам `v*` с подписью происхождения сборки | `.github/workflows/release.yml`, `docs/RELEASING.md` |
| Dependabot: pip, npm, GitHub Actions, Docker, PR в `beta` | `.github/dependabot.yml` |
| Владелец кода, политика безопасности, шаблоны | `.github/CODEOWNERS`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/`, `.github/pull_request_template.md` |
| Проверка секретов до коммита | `.pre-commit-config.yaml` |

Все сторонние actions закреплены по SHA коммита, у токена workflow по умолчанию только чтение,
`pull_request_target` не используется, checkout не сохраняет токен.

## Что нужно включить в настройках (один раз)

Эти настройки нельзя поменять из PR. Их задаёт скрипт, его запускает владелец:

```bash
gh auth login
./scripts/setup-github.sh
```

Скрипт делает:
- ветку `beta` веткой по умолчанию; squash для PR в `beta`, merge-коммит для релизов в `main`, rebase выключен;
  удаление веток после слияния; wiki и projects выключены;
- secret scanning, push protection, поиск паролей и прочих «непровайдерских» секретов, проверку действительности найденных ключей;
- Dependabot alerts и автоматические PR с исправлениями уязвимостей;
- приватные сообщения об уязвимостях (Security → Report a vulnerability);
- в Actions только actions от GitHub и Scorecard, обязательное закрепление по SHA, токен только на чтение,
  workflow не могут одобрять PR, запуск workflow из форков только после одобрения;
- правила (rulesets):
  - `main` и `beta`: только через PR, обязательные проверки, запрет force-push и удаления,
    все обсуждения в PR должны быть закрыты. Для PR в `beta` обязательны только быстрые проверки
    (`backend`, `frontend`, `gitleaks`, `conventional-title`); PostgreSQL, сборка для Windows, стенд,
    CodeQL, Security и проверка зависимостей идут после слияния в `beta` и в PR релиза в `main`,
    где обязателен полный набор;
  - теги `v*` создаёт только администратор, менять и удалять их нельзя.

Администратор может обойти правила веток только через PR, не прямым push.

## Что сделать вручную

1. **Оплата GitHub Actions.** Сейчас задачи не запускаются: «recent account payments have failed or your
   spending limit needs to be increased». Исправьте в Settings → Billing and plans. Пока это не сделано,
   обязательные проверки не пройдут, и сливать PR придётся в обход правил.
2. **CodeQL default setup.** Скрипт выключает его сам. Сейчас он включён, и из-за этого проверки
   `analyze (...)` в PR падают с ошибкой «advanced configurations cannot be processed when the default setup is enabled».
   Вручную: Settings → Code security → CodeQL analysis → «…» → Disable CodeQL.
3. **Неизменяемые релизы.** Settings → General → Releases → включите «Release immutability», чтобы
   опубликованные релизы и их файлы нельзя было подменить.
4. **Аккаунт.** Двухфакторная аутентификация (лучше passkey или ключ), без классических токенов
   с полным доступом; для автоматизации только fine-grained tokens с минимальными правами.
5. **Когда появится второй разработчик:** поднимите в rulesets `required_approving_review_count` до 1
   и включите `require_code_owner_review`. Сейчас это 0, потому что владелец не может одобрить свой PR.
6. **Лицензия.** Выбрать до первого публичного релиза, вместе с условиями приёма внешних PR (CLA).
