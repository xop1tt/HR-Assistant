using System.Diagnostics;
using System.Text.Json;
using HrAssistant.Core;
using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.Web.WebView2.Core;
using Windows.Graphics;
using Windows.System;

namespace HrAssistant.Desktop;

/// <summary>
/// Главное окно: меню программы и WebView2 с интерфейсом рабочего места (тот же веб-интерфейс, что
/// в браузере и в прежней версии). Крестик прячет окно в трей: программа и локальный движок работают дальше;
/// «Выход» в меню значка или «Выйти» в меню программы закрывает её вместе с движком.
/// </summary>
internal sealed class MainWindow : Window, IShell
{
    /// <summary>Виртуальный адрес папки ui со стартовой страницей и страницей настроек программы.</summary>
    public const string AppHost = "hr-assistant.example";
    private const string Title0 = "AI-ассистент рекрутера";
    /// <summary>Цвет фона интерфейса (--bg в frontend/src/styles.css): без белой вспышки при загрузке.</summary>
    private static readonly Windows.UI.Color Bg = ColorHelper.FromArgb(0xFF, 0x1C, 0x1C, 0x1D);

    private readonly AppPaths _paths;
    private readonly Policy _policy;
    private readonly WebView2 _web = new();
    private readonly Microsoft.UI.Dispatching.DispatcherQueue _ui;
    private readonly MenuFlyoutItem _settingsItem = new() { Text = "Настройки…", IsEnabled = false };
    private readonly MenuFlyoutItem _checkItem = new() { Text = "Проверить обновления", IsEnabled = false };
    private readonly MenuFlyoutItem _installItem = new() { Text = "Нет готовых обновлений", IsEnabled = false };
    private readonly Tray _tray;
    private DesktopController? _ctl;
    private CoreWebView2? _core;
    /// <summary>Куда перейти, когда WebView2 будет готов.</summary>
    private Uri? _pending;
    private bool _quitting;

    public MainWindow(AppPaths paths, Policy policy)
    {
        _paths = paths;
        _policy = policy;
        _ui = DispatcherQueue;
        Title = Title0;
        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "icon.ico");
        AppWindow.SetIcon(iconPath);
        AppWindow.TitleBar.PreferredTheme = TitleBarTheme.UseDefaultAppMode;

        var hwnd = Microsoft.UI.Win32Interop.GetWindowFromWindowId(AppWindow.Id);
        var scale = Math.Max(1.0, Native.GetDpiForWindow(hwnd) / 96.0);
        AppWindow.Resize(new SizeInt32((int)(1280 * scale), (int)(860 * scale)));
        if (AppWindow.Presenter is OverlappedPresenter op)
        {
            op.PreferredMinimumWidth = (int)(960 * scale);
            op.PreferredMinimumHeight = (int)(640 * scale);
        }
        // Крестик прячет окно в трей.
        AppWindow.Closing += (w, e) =>
        {
            if (_quitting) return;
            e.Cancel = true;
            w.Hide();
        };

        var root = new Grid { RequestedTheme = ElementTheme.Dark, Background = new SolidColorBrush(Bg) };
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        var menu = BuildMenu();
        root.Children.Add(menu);
        _web.DefaultBackgroundColor = Bg;
        Grid.SetRow(_web, 1);
        root.Children.Add(_web);
        Content = root;

        _tray = new Tray(iconPath, Title0);
        _tray.Open += ShowMain;
        _tray.Settings += () => _ctl?.OpenSettings("app");
        _tray.Quit += Quit;

        _ = InitWebView();
    }

    public void Attach(DesktopController controller)
    {
        _ctl = controller;
        // Раз в минуту: если компьютер простаивает, а обновление скачано, поставить его (как Discord).
        var idle = _ui.CreateTimer();
        idle.Interval = TimeSpan.FromMinutes(1);
        idle.Tick += (_, _) =>
        {
            if (_quitting) return;
            _ctl?.InstallIfIdle(Native.IdleTime(), hiddenAfter: !AppWindow.IsVisible);
        };
        idle.Start();
    }

    // ---------- Меню ----------

    private static MenuFlyoutItem Item(string text, Action click, VirtualKey? key = null, string? shortcut = null)
    {
        var i = new MenuFlyoutItem { Text = text };
        i.Click += (_, _) => click();
        if (key is { } k) i.KeyboardAccelerators.Add(new KeyboardAccelerator { Key = k, Modifiers = VirtualKeyModifiers.Control });
        if (shortcut is not null) i.KeyboardAcceleratorTextOverride = shortcut;
        return i;
    }

    private MenuBar BuildMenu()
    {
        _settingsItem.Click += (_, _) => _ctl?.OpenSettings("app");
        _settingsItem.KeyboardAccelerators.Add(new KeyboardAccelerator { Key = (VirtualKey)0xBC, Modifiers = VirtualKeyModifiers.Control }); // Ctrl+,
        _settingsItem.KeyboardAcceleratorTextOverride = "Ctrl+,";
        _checkItem.Click += (_, _) =>
        {
            if (_ctl is null) return;
            _ = Task.Run(() => _ctl.Check(false));
            _ctl.OpenSettings("system");
        };
        _installItem.Click += (_, _) =>
        {
            try { _ctl?.Install(true); }
            catch (UserError e) { AppLog.Warn($"Обновления: {e.Message}"); }
        };

        var app = new MenuBarItem { Title = "HR Assistant" };
        app.Items.Add(_settingsItem);
        app.Items.Add(_checkItem);
        app.Items.Add(_installItem);
        app.Items.Add(new MenuFlyoutSeparator());
        app.Items.Add(Item("Свернуть в трей", () => AppWindow.Hide()));
        app.Items.Add(Item("Выйти", Quit));

        // Правка: команды странице (сочетания клавиш работают в ней и сами).
        var edit = new MenuBarItem { Title = "Правка" };
        edit.Items.Add(Item("Отменить", () => Exec("undo"), shortcut: "Ctrl+Z"));
        edit.Items.Add(Item("Повторить", () => Exec("redo"), shortcut: "Ctrl+Y"));
        edit.Items.Add(new MenuFlyoutSeparator());
        edit.Items.Add(Item("Вырезать", () => Exec("cut"), shortcut: "Ctrl+X"));
        edit.Items.Add(Item("Копировать", () => Exec("copy"), shortcut: "Ctrl+C"));
        edit.Items.Add(Item("Вставить", () => _ = Paste(), shortcut: "Ctrl+V"));
        edit.Items.Add(Item("Выделить всё", () => Exec("selectAll"), shortcut: "Ctrl+A"));

        var view = new MenuBarItem { Title = "Вид" };
        view.Items.Add(Item("Обновить страницу", () => _core?.Reload(), VirtualKey.R, "Ctrl+R"));
        view.Items.Add(Item("Открыть сервер в браузере", () => _ctl?.OpenServerInBrowser()));
        view.Items.Add(new MenuFlyoutSeparator());
        view.Items.Add(Item("Папка журналов", () => _ctl?.OpenLogs()));

        var bar = new MenuBar();
        bar.Items.Add(app);
        bar.Items.Add(edit);
        bar.Items.Add(view);
        return bar;
    }

    private void Exec(string command)
    {
        _web.Focus(FocusState.Programmatic);
        _ = _core?.ExecuteScriptAsync($"document.execCommand({JsonSerializer.Serialize(command)})");
    }

    private async Task Paste()
    {
        try
        {
            var content = Windows.ApplicationModel.DataTransfer.Clipboard.GetContent();
            if (!content.Contains(Windows.ApplicationModel.DataTransfer.StandardDataFormats.Text) || _core is null) return;
            var text = await content.GetTextAsync();
            _web.Focus(FocusState.Programmatic);
            await _core.ExecuteScriptAsync($"document.execCommand('insertText', false, {JsonSerializer.Serialize(text)})");
        }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or UnauthorizedAccessException)
        {
            AppLog.Warn($"Вставка не удалась: {e.Message}");
        }
    }

    // ---------- WebView2 ----------

    private static Uri AppPage(string page) => new($"https://{AppHost}/{page}");

    private async Task InitWebView()
    {
        try
        {
            var opts = new CoreWebView2EnvironmentOptions { Language = "ru" };
            // Прокси из политики администратора.
            if (_policy.ProxyUrl is { } proxy) opts.AdditionalBrowserArguments = $"--proxy-server={proxy}";
            // Профиль WebView2 — там же, где у прежней версии: вход в интерфейс и его настройки сохраняются.
            var env = await CoreWebView2Environment.CreateWithOptionsAsync(null, _paths.WebViewDir, opts);
            await _web.EnsureCoreWebView2Async(env);
            var core = _web.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping(AppHost, Path.Combine(AppContext.BaseDirectory, "ui"), CoreWebView2HostResourceAccessKind.DenyCors);
            // Интерфейс узнаёт, что он внутри программы: настройки программы и обновления.
            await core.AddScriptToExecuteOnDocumentCreatedAsync("window.__HRA_DESKTOP__ = true;");
#if !DEBUG
            core.Settings.AreDevToolsEnabled = false;
#endif
            core.Settings.IsStatusBarEnabled = false;
            core.NavigationStarting += OnNavigationStarting;
            core.NewWindowRequested += OnNewWindowRequested;
            core.WebMessageReceived += OnWebMessage;
            core.DocumentTitleChanged += (_, _) => Title = string.IsNullOrWhiteSpace(core.DocumentTitle) || core.DocumentTitle.StartsWith("http", StringComparison.Ordinal) ? Title0 : core.DocumentTitle;
            core.ProcessFailed += (_, e) => AppLog.Warn($"WebView2: сбой процесса {e.ProcessFailedKind}");
            _core = core;
            core.Navigate((_pending ?? AppPage("start.html")).ToString());
            _pending = null;
        }
        catch (Exception e)
        {
            // Без WebView2 окно было бы пустым: объясняем, что поставить.
            AppLog.Warn($"WebView2 не запустился: {e.Message}");
            ((Grid)Content).Children.Add(new TextBlock
            {
                Text = "Не удалось запустить компонент Microsoft Edge WebView2, нужный программе.\n" +
                       "Установите его: https://go.microsoft.com/fwlink/p/?LinkId=2124703\n\n" + e.Message,
                Margin = new Thickness(24),
                TextWrapping = TextWrapping.Wrap,
                IsTextSelectionEnabled = true,
            });
            Grid.SetRow((FrameworkElement)((Grid)Content).Children[^1], 1);
        }
    }

    /// <summary>
    /// Внутри окна — только страницы программы и текущее рабочее место; остальные ссылки — во внешнем браузере.
    /// /__desktop/… — команды интерфейса программе: переход отменяется, страница остаётся на месте.
    /// </summary>
    private void OnNavigationStarting(CoreWebView2 sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (_ctl is null || !Uri.TryCreate(e.Uri, UriKind.Absolute, out var u))
        {
            e.Cancel = !e.Uri.StartsWith($"https://{AppHost}/", StringComparison.Ordinal);
            return;
        }
        switch (_ctl.Decide(u, AppHost))
        {
            case NavDecision.Allow:
                return;
            case NavDecision.Bridge:
                e.Cancel = true;
                // Команда выполняется вне обработчика перехода.
                _ = Task.Run(() => _ctl.Bridge(u));
                return;
            case NavDecision.External:
                e.Cancel = true;
                OpenExternal(u.ToString());
                return;
            default:
                e.Cancel = true;
                return;
        }
    }

    private void OnNewWindowRequested(CoreWebView2 sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true; // новых окон нет
        if (_ctl is not null && Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) && _ctl.OpenNewWindowExternally(u))
            OpenExternal(u.ToString());
    }

    /// <summary>Команды стартовой страницы и страницы настроек (только со страниц программы).</summary>
    private async void OnWebMessage(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (_ctl is null || !Uri.TryCreate(e.Source, UriKind.Absolute, out var src) || !DesktopController.IsAppPage(src, AppHost)) return;
        var json = e.WebMessageAsJson;
        var reply = await Task.Run(() => _ctl.HandleLocal(json));
        sender.PostWebMessageAsJson(reply);
    }

    private bool OnAppPage => _core is not null && Uri.TryCreate(_core.Source, UriKind.Absolute, out var u) && DesktopController.IsAppPage(u, AppHost);

    private void Navigate(Uri url)
    {
        if (_core is null) _pending = url;
        else _core.Navigate(url.ToString());
    }

    private void Ui(Action a)
    {
        if (_ui.HasThreadAccess) a();
        else _ui.TryEnqueue(() => a());
    }

    // ---------- IShell ----------

    public void ShowWorkspace(Uri url) => Ui(() =>
    {
        Navigate(url);
        ShowMain();
    });

    public void ShowStartPage() => Ui(() =>
    {
        if (!OnAppPage || _core?.Source.EndsWith("/start.html", StringComparison.Ordinal) != true) Navigate(AppPage("start.html"));
        ShowMain();
    });

    public void ShowLegacySettingsPage() => Ui(() =>
    {
        Navigate(AppPage("settings.html"));
        ShowMain();
    });

    public void OpenSettingsInPage(string section) => Ui(() =>
    {
        var s = JsonSerializer.Serialize(section);
        var fallback = JsonSerializer.Serialize(AppPage("settings.html").ToString());
        _ = _core?.ExecuteScriptAsync($"window.__hraDesktopOpen ? window.__hraDesktopOpen({s}) : location.assign({fallback})");
        // Настройки могут открыть из трея, когда окно спрятано или свёрнуто.
        ShowMain();
    });

    public void PushToWorkspace(string messageJson) => Ui(() =>
    {
        if (_core is null || OnAppPage) return;
        _ = _core.ExecuteScriptAsync($"window.__hraDesktopState && window.__hraDesktopState({messageJson})");
    });

    public void StateChanged(StateOut state, string localEventJson, bool started) => Ui(() =>
    {
        _settingsItem.IsEnabled = started;
        _checkItem.IsEnabled = started;
        _tray.SettingsEnabled = started;
        var (text, enabled) = DesktopController.InstallMenuItem(state);
        _installItem.Text = text;
        _installItem.IsEnabled = enabled;
        if (OnAppPage) _core!.PostWebMessageAsJson(localEventJson);
    });

    public void OpenExternal(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose(); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException) { AppLog.Warn($"Не удалось открыть {url}: {e.Message}"); }
    }

    public void OpenFolder(string path)
    {
        try { Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { path }, UseShellExecute = false })?.Dispose(); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException) { AppLog.Warn($"Не удалось открыть {path}: {e.Message}"); }
    }

    public void RequestExit() => Ui(Quit);

    // ---------- Окно ----------

    public void ShowMainFromAnyThread() => Ui(ShowMain);

    /// <summary>Показать окно: развернуть, если свёрнуто, и вывести вперёд.</summary>
    public void ShowMain()
    {
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } p) p.Restore();
        AppWindow.Show();
        Activate();
        Native.SetForegroundWindow(Microsoft.UI.Win32Interop.GetWindowFromWindowId(AppWindow.Id));
    }

    /// <summary>Закрыть программу: движок останавливается, скачанное обновление ставится.</summary>
    private void Quit()
    {
        if (_quitting) return;
        _quitting = true;
        AppLog.Info("Выход");
        Program.ReleaseSingleInstance();
        _ctl?.Shutdown();
        _tray.Dispose();
        AppLog.Close();
        Close();
        Application.Current.Exit();
    }
}
