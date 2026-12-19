# HR Assistant на WinUI 3

Настольная программа для Windows: окно на WinUI 3 (Windows App SDK 2.7, .NET 10) с интерфейсом рабочего места
в WebView2. Пришла на смену оболочке на Tauri: папки данных, настройки, ключи реестра и папка установки
те же, поэтому новая версия ставится поверх старой и видит прежние данные.

- `src/HrAssistant.Core` — логика без интерфейса: настройки, политика (реестр и `policy.json`), обновления
  (манифест, проверка SHA-256), локальный движок, журнал. Проверяется тестами на любой системе.
- `src/HrAssistant.Desktop` — окно, меню, значок в трее, одна копия программы. Интерфейс собран в коде, без XAML.
- `tests/HrAssistant.Core.Tests` — тесты (xUnit v3).

Страницы программы (стартовая и настройки) — `desktop/ui`, собираются `npm run ui:build` в `desktop/`.

## Сборка

```bash
cd desktop && npm ci && npm run ui:build
cd winui && dotnet test
dotnet publish src/HrAssistant.Desktop -c Release -p:Version=0.0.1 -o out
```

Для работы на этом компьютере положите собранный движок (`python desktop/engine/build.py`) в `out/engine`.
В отладочной сборке движок можно указать переменной `HRA_ENGINE_DIR`, а источник обновлений —
`HRA_DEBUG_MANIFEST_URL` и `HRA_DEBUG_DOWNLOAD_PREFIX`.

Окно собирается только на Windows. На Linux проходят тесты логики и проверка компиляции:
`dotnet build src/HrAssistant.Desktop -p:ManifestTool=<заглушка mt>` (шаг ресурсов PRI на Linux не выполняется).

## Установщики

`python package.py --version X.Y.Z --out ../../out [--msi]` собирает программу, кладёт рядом движок, подписывает
файлы (если подпись настроена, `scripts/release/sign_windows.py`) и собирает `installer/hr-assistant.nsi`
(установщик для пользователя, им же ставятся обновления) и `installer/hr-assistant.wxs` (MSI на компьютер для
GPO, SCCM и Intune; только для версий из цифр, то есть стабильных).
