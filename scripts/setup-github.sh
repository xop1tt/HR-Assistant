#!/usr/bin/env bash
# Настройка репозитория GitHub для безопасной разработки и релизов.
# Запускает владелец репозитория (нужны права администратора):
#   gh auth login            # один раз
#   ./scripts/setup-github.sh
# Скрипт можно запускать повторно: каждая настройка просто перезаписывается.
set -euo pipefail

REPO="${REPO:-xop1tt/HR-Assistant}"
api() { gh api -H "Accept: application/vnd.github+json" "$@"; }

echo "1. Общие настройки и ветка beta по умолчанию"
api -X PATCH "repos/$REPO" --input - >/dev/null <<'JSON'
{
  "default_branch": "beta",
  "allow_squash_merge": true,
  "allow_merge_commit": true,
  "allow_rebase_merge": false,
  "allow_auto_merge": false,
  "delete_branch_on_merge": true,
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "PR_BODY",
  "has_wiki": true,
  "has_projects": false,
  "security_and_analysis": {
    "secret_scanning": {"status": "enabled"},
    "secret_scanning_push_protection": {"status": "enabled"},
    "secret_scanning_non_provider_patterns": {"status": "enabled"},
    "secret_scanning_validity_checks": {"status": "enabled"},
    "dependabot_security_updates": {"status": "enabled"}
  }
}
JSON

echo "1b. CodeQL: выключить default setup (иначе codeql.yml не может загрузить результаты и проверки analyze падают)"
api -X PATCH "repos/$REPO/code-scanning/default-setup" -f state=not-configured >/dev/null

echo "2. Dependabot alerts и приватные сообщения об уязвимостях"
api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null
api -X PUT "repos/$REPO/automated-security-fixes" >/dev/null
api -X PUT "repos/$REPO/private-vulnerability-reporting" >/dev/null

echo "3. GitHub Actions: только проверенные actions, закреплённые по SHA, токен только на чтение"
api -X PUT "repos/$REPO/actions/permissions" --input - >/dev/null <<'JSON'
{"enabled": true, "allowed_actions": "selected", "sha_pinning_required": true}
JSON
api -X PUT "repos/$REPO/actions/permissions/selected-actions" --input - >/dev/null <<'JSON'
{"github_owned_allowed": true, "verified_allowed": false, "patterns_allowed": ["ossf/scorecard-action@*", "SonarSource/sonarqube-auth-action@*"]}
JSON
api -X PUT "repos/$REPO/actions/permissions/workflow" --input - >/dev/null <<'JSON'
{"default_workflow_permissions": "read", "can_approve_pull_request_reviews": false}
JSON
api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" --input - >/dev/null <<'JSON'
{"approval_policy": "all_external_contributors"}
JSON

echo "4. Правила для веток и тегов (rulesets)"
upsert_ruleset() {
  local name="$1" body="$2" id
  id=$(api "repos/$REPO/rulesets" --jq ".[] | select(.name == \"$name\") | .id")
  if [[ -n "$id" ]]; then
    api -X PUT "repos/$REPO/rulesets/$id" --input - >/dev/null <<<"$body"
  else
    api -X POST "repos/$REPO/rulesets" --input - >/dev/null <<<"$body"
  fi
  echo "   $name: ok"
}

# Обязательные проверки: имена задач из .github/workflows.
# main (релиз из beta): полный набор. beta: быстрые проверки, CodeQL и проверка новых зависимостей (review);
# остальное (PostgreSQL, сборка для Windows, стенд, Security) идёт после слияния в beta и в PR релиза в main.
# analyze (…) значит «анализ прошёл», CodeQL значит «новых серьёзных находок нет».
CHECKS_MAIN='[
  {"context": "backend"}, {"context": "backend-postgres"}, {"context": "frontend"}, {"context": "gitleaks"},
  {"context": "review"}, {"context": "conventional-title"}, {"context": "desktop"}, {"context": "engine"}, {"context": "stack"},
  {"context": "analyze (python)"}, {"context": "analyze (javascript-typescript)"}, {"context": "analyze (actions)"},
  {"context": "analyze (rust)"}, {"context": "CodeQL"}, {"context": "Python (Bandit, pip-audit)"}, {"context": "Semgrep"},
  {"context": "npm (подписи пакетов) (frontend)"}, {"context": "npm (подписи пакетов) (desktop)"},
  {"context": "Rust (cargo deny, cargo audit)"}, {"context": "Docker (Trivy)"}, {"context": "GitHub Actions (zizmor, actionlint)"},
  {"context": "fuzz"}, {"context": "python-lint"}, {"context": "python-coverage"}, {"context": "rust-format"}, {"context": "shell-lint"}, {"context": "web-lint"}
]'
CHECKS_BETA='[
  {"context": "backend"}, {"context": "frontend"}, {"context": "gitleaks"}, {"context": "conventional-title"},
  {"context": "analyze (python)"}, {"context": "analyze (javascript-typescript)"}, {"context": "analyze (actions)"},
  {"context": "CodeQL"}, {"context": "review"}
]'
# Администратор может обойти правила только через pull request (не прямым push).
BYPASS='[{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request"}]'

branch_ruleset() {
  local name="$1" branch="$2" methods="$3" strict="$4" checks="$5"
  cat <<JSON
{
  "name": "$name",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": $BYPASS,
  "conditions": {"ref_name": {"include": ["refs/heads/$branch"], "exclude": []}},
  "rules": [
    {"type": "deletion"},
    {"type": "non_fast_forward"},
    {"type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": true,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": true,
      "allowed_merge_methods": $methods
    }},
    {"type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": $strict,
      "required_status_checks": $checks
    }}
  ]
}
JSON
}

upsert_ruleset "main: только релизы" "$(branch_ruleset 'main: только релизы' main '["merge"]' true "$CHECKS_MAIN")"
upsert_ruleset "beta: разработка" "$(branch_ruleset 'beta: разработка' beta '["squash"]' false "$CHECKS_BETA")"
# Теги v* создаёт workflow Release после слияния в beta или main. GitHub не даёт
# добавить GitHub Actions в обход правила, поэтому создание тегов не ограничено;
# изменить или удалить тег v* может только администратор.
upsert_ruleset "Теги релизов" "$(cat <<JSON
{
  "name": "Теги релизов",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": [
    {"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}
  ],
  "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}},
  "rules": [{"type": "update"}, {"type": "deletion"}]
}
JSON
)"

echo "5. GitHub Pages из GitHub Actions: манифесты каналов обновлений (updates/stable.json, updates/beta.json)"
if api "repos/$REPO/pages" >/dev/null 2>&1; then
  api -X PUT "repos/$REPO/pages" -f build_type=workflow >/dev/null
else
  api -X POST "repos/$REPO/pages" -f build_type=workflow >/dev/null
fi
api -X PUT "repos/$REPO/pages" -F https_enforced=true >/dev/null 2>&1 || true

echo "Готово. Проверьте вручную пункты из wiki, «Параметры репозитория», которые нельзя задать через API."
