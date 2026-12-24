using System.Reflection;
using HrAssistant.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace HrAssistant.Desktop;

/// <summary>
/// Программа: журнал, политика администратора, логика (DesktopController), главное окно и значок в трее.
/// Главное окно открывается сразу; по умолчанию программа работает на этом компьютере со своим движком.
/// </summary>
public sealed class App : Application
{
    private MainWindow? _window;

    public App()
    {
        // Стили элементов WinUI (Fluent): то, что в шаблоне проекта задаёт App.xaml.
        Resources.MergedDictionaries.Add(new XamlControlsResources());
        UnhandledException += (_, e) => AppLog.Warn($"Необработанная ошибка: {e.Exception}");
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        var paths = AppPaths.ForCurrentUser();
        AppLog.Init(paths.LogDir);
        var version = Version();
        var (policy, sources, problems) = Policy.Load(RegistryPolicy.Sources());
        var installDir = AppContext.BaseDirectory;
        var writable = DesktopController.InstallLocationWritable(installDir);
        AppLog.Info($"Запуск HR Assistant {version} (WinUI, {Environment.OSVersion.VersionString} {System.Runtime.InteropServices.RuntimeInformation.OSArchitecture}), " +
            $"политика: {(sources.Count == 0 ? "нет" : string.Join(", ", sources))}, " +
            $"запись в папку программы: {(writable ? "да" : "нет (обновления ставит администратор)")}");
        foreach (var p in problems) AppLog.Warn($"Политика: {p}");
        if (policy.ProxyUrl is { } proxy) AppLog.Info($"Прокси из политики: {proxy}");

        var options = new ControllerOptions();
#if DEBUG
        // Отладочная сборка: адрес манифеста и источник установщиков можно подменить для проверки.
        if (Environment.GetEnvironmentVariable("HRA_DEBUG_MANIFEST_URL") is { Length: > 0 } m) options = options with { ManifestUrlTemplate = m, HttpsOnly = false };
        if (Environment.GetEnvironmentVariable("HRA_DEBUG_DOWNLOAD_PREFIX") is { Length: > 0 } d) options = options with { DownloadPrefix = d, HttpsOnly = false };
#endif
        _window = new MainWindow(paths, policy);
        var engineDir = Path.Combine(installDir, "engine");
#if DEBUG
        if (Environment.GetEnvironmentVariable("HRA_ENGINE_DIR") is { Length: > 0 } e) engineDir = e;
#endif
        var controller = new DesktopController(_window, paths, engineDir, version, policy, writable, options);
        _window.Attach(controller);
        Program.Reactivated += () =>
        {
            AppLog.Info("Повторный запуск: показываю уже открытое окно");
            _window.ShowMainFromAnyThread();
        };
        _window.Activate();
        // После установки обновления в простое программа возвращается туда же, где была: в трей.
        if (DesktopController.TakeStartHidden(paths))
        {
            AppLog.Info("Запуск после обновления в простое: окно остаётся в трее");
            _window.AppWindow.Hide();
        }
        controller.Start();
    }

    /// <summary>Версия программы: задаёт сборка релиза (-p:Version=…).</summary>
    private static string Version()
    {
        var v = typeof(App).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0";
        var plus = v.IndexOf('+', StringComparison.Ordinal);
        return plus >= 0 ? v[..plus] : v;
    }
}
