namespace HrAssistant.Core;

/// <summary>
/// Папки программы. Те же, что у прежней версии на Tauri (идентификатор dev.xop1tt.hr-assistant),
/// чтобы после обновления остались настройки, данные, вход в интерфейс и журналы:
/// настройки — %APPDATA%\dev.xop1tt.hr-assistant\settings.json;
/// данные, журналы, скачанные обновления и профиль WebView2 — %LOCALAPPDATA%\dev.xop1tt.hr-assistant.
/// </summary>
public sealed record AppPaths(string RoamingDir, string LocalDir)
{
    public const string Identifier = "dev.xop1tt.hr-assistant";

    public static AppPaths ForCurrentUser() => new(
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Identifier),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Identifier));

    public string SettingsFile => Path.Combine(RoamingDir, "settings.json");
    public string LogDir => Path.Combine(LocalDir, "logs");
    public string UpdatesDir => Path.Combine(LocalDir, "updates");
    /// <summary>Метка «после установки обновления запуститься свёрнутой в трей».</summary>
    public string StartHiddenFile => Path.Combine(LocalDir, "start-hidden");
    /// <summary>Профиль WebView2 (cookie входа, хранилище страницы) — там же, где у прежней версии.</summary>
    public string WebViewDir => Path.Combine(LocalDir, "EBWebView");
    /// <summary>Данные локального режима (SQLite и файлы резюме).</summary>
    public string LocalDataDir => Path.Combine(LocalDir, "local");
    /// <summary>Где данные лежали раньше (перемещаемый профиль).</summary>
    public string OldLocalDataDir => Path.Combine(RoamingDir, "local");
}
