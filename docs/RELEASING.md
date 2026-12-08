# Как выпустить релиз

Версии по [SemVer](https://semver.org/lang/ru/): `MAJOR.MINOR.PATCH`, предрелизы `X.Y.Z-beta.N`.

1. В `beta` перенесите раздел `[Unreleased]` в `CHANGELOG.md` под новую версию с датой
   и обновите ссылки внизу файла (PR в `beta`).
2. Откройте PR `beta → main` с заголовком `Release vX.Y.Z`, дождитесь проверок, слейте
   **merge-коммитом** (не squash), чтобы истории веток не расходились.
3. Поставьте тег на коммит в `main` и отправьте его (создавать теги `v*` может только администратор):
   ```bash
   git fetch origin && git checkout main && git pull
   git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z
   ```
4. Workflow `Release` проверит, что тег стоит на коммите из `main`, прогонит тесты,
   соберёт архивы, подпишет их происхождение (`gh attestation verify <файл> -R xop1tt/HR-Assistant`)
   и опубликует GitHub Release с заметками из `CHANGELOG.md`.

Тег с дефисом (`v0.2.0-beta.1`) публикуется как pre-release. Опубликованные теги изменить
или удалить нельзя: ошибку исправляйте новым патч-релизом.
