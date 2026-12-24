using System.Diagnostics;
using System.Text.Json;
using System.Web;

namespace HrAssistant.Core;

/// <summary>Окно программы. Методы вызываются из любого потока: реализация сама переходит в поток окна.</summary>
public interface IShell
{
    /// <summary>Открыть адрес рабочего места (движок или сервер) в главном окне, показать окно.</summary>
    void ShowWorkspace(Uri url);
    /// <summary>Показать стартовую страницу программы («Запускаем…» или ошибка запуска).</summary>
    void ShowStartPage();
    /// <summary>Локальная страница настроек — для интерфейса сервера старой версии без раздела «Программа».</summary>
    void ShowLegacySettingsPage();
    /// <summary>Открыть раздел настроек в интерфейсе рабочего места (window.__hraDesktopOpen).</summary>
    void OpenSettingsInPage(string section);
    /// <summary>Выполнить window.__hraDesktopState(json) на странице рабочего места.</summary>
    void PushToWorkspace(string messageJson);
    /// <summary>Событие для локальных страниц и меню: новое состояние; started — рабочее место открыто.</summary>
    void StateChanged(StateOut state, string localEventJson, bool started);
    void OpenExternal(string url);
    void OpenFolder(string path);
    /// <summary>Закрыть программу по-настоящему (после этого оболочка вызывает Shutdown).</summary>
    void RequestExit();
}

/// <summary>Что делать с переходом в главном окне.</summary>
public enum NavDecision { Allow, Bridge, External, Deny }

public sealed record ControllerOptions
{
    public string ManifestUrlTemplate { get; init; } = UpdateRules.ManifestUrl;
    public string DownloadPrefix { get; init; } = UpdateRules.DownloadPrefix;
    public bool HttpsOnly { get; init; } = true;
    public TimeSpan FirstCheckDelay { get; init; } = TimeSpan.FromSeconds(20);
    public TimeSpan CheckEvery { get; init; } = TimeSpan.FromHours(6);
    /// <summary>Сколько при запуске ждать ответа о новой версии; дольше — окно открывается, проверка идёт дальше в фоне.</summary>
    public TimeSpan StartupCheckTimeout { get; init; } = TimeSpan.FromSeconds(15);
    /// <summary>Сколько компьютер должен простаивать (без мыши и клавиатуры), чтобы поставить скачанное обновление.</summary>
    public TimeSpan IdleInstallAfter { get; init; } = TimeSpan.FromMinutes(20);
}

/// <summary>
/// Логика настольной программы без интерфейса (перенос из desktop/src-tauri/src/lib.rs).
///
/// Главное окно открывается сразу. Режимы: на этом компьютере (по умолчанию) — свой локальный движок,
/// один пользователь; сервер компании (адрес в настройках) — окно открывает веб-интерфейс сервера.
/// Интерфейс рабочего места открыт с адреса движка или сервера и переходит на служебные адреса
/// /__desktop/&lt;команда&gt;; программа перехватывает переход (страница не уходит) и отвечает вызовом
/// window.__hraDesktopState(...). Настройки открываются только в запущенной программе.
/// </summary>
public sealed class DesktopController : IDisposable
{
    public const string BridgePrefix = "/__desktop/";
    private const string LockedMsg = "Эту настройку задаёт администратор компании";

    private readonly IShell _shell;
    private readonly AppPaths _paths;
    private readonly string _engineDir;
    private readonly SemVer _version;
    private readonly ControllerOptions _opt;
    private readonly Lock _gate = new();
    private readonly SemaphoreSlim _checking = new(1, 1);
    private readonly CancellationTokenSource _stop = new();

    private Settings _settings;
    private Phase _phase = Phase.Idle;
    private UpdateInfo? _available;
    private string _error = "";
    private ulong? _lastCheck;
    private ulong _downloaded;
    private ulong? _total;
    private (string Version, string Path)? _pending;
    private string _serverError = "";
    private int _connecting;
    private EngineProcess? _engine;
    private Uri? _allowed;
    private ((string Version, string Path) Pending, bool Relaunch)? _installOnExit;
    private bool _startupCheck;
    private readonly TaskCompletionSource _skipStartup = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public DesktopController(IShell shell, AppPaths paths, string engineDir, string version, Policy policy,
        bool installWritable, ControllerOptions? options = null)
    {
        _shell = shell;
        _paths = paths;
        _engineDir = engineDir;
        _version = SemVer.TryParse(version, out var v) ? v : SemVer.Parse("0.0.0");
        _opt = options ?? new ControllerOptions();
        Policy = policy;
        InstallWritable = installWritable;
        _settings = Enforce(SettingsStore.Load(paths.SettingsFile), policy);
    }

    public Policy Policy { get; }
    public bool InstallWritable { get; }
    public string Version => _version.ToString();
    public UpdateMode UpdateMode => UpdateRules.Mode(Policy, InstallWritable);
    public Settings Settings { get { lock (_gate) return _settings; } }
    /// <summary>Адрес, который главное окно сейчас показывает (движок или сервер); null — стартовая страница.</summary>
    public Uri? Allowed { get { lock (_gate) return _allowed; } }
    public string UserAgent => $"HR-Assistant-Desktop/{Version}";

    // ---------- Политика ----------

    /// <summary>Подставить в настройки значения из политики.</summary>
    public static Settings Enforce(Settings s, Policy p) => s with
    {
        ServerUrl = p.ServerUrl ?? s.ServerUrl,
        Channel = p.UpdateChannel ?? s.Channel,
        AutoDownload = p.AutoDownload ?? s.AutoDownload,
        AutoInstall = p.AutoInstall ?? s.AutoInstall,
    };

    /// <summary>Пользователь не меняет настройки, заданные политикой. Возвращает итоговые настройки.</summary>
    public static Settings CheckLocked(Settings requested, Policy p)
    {
        var o = Enforce(requested, p);
        if (o != requested) throw new UserError(LockedMsg);
        return o;
    }

    // ---------- Запуск ----------

    /// <summary>
    /// Запуск, как у Steam и Discord: сначала проверить обновления (если включено) и, если новая версия есть
    /// и включена автоустановка, скачать и поставить её с перезапуском; иначе открыть рабочее место.
    /// Потом — фоновая проверка обновлений (через 20 с и раз в 6 ч).
    /// </summary>
    public void Start()
    {
        _ = Task.Run(async () =>
        {
            if (!await UpdateBeforeStart()) await OpenWorkspace();
        });
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(_opt.FirstCheckDelay, _stop.Token);
                if (UpdateMode == UpdateMode.Off)
                {
                    AppLog.Info("Обновления выключены");
                    return;
                }
                while (!_stop.IsCancellationRequested)
                {
                    await Check(false);
                    await Task.Delay(_opt.CheckEvery, _stop.Token);
                }
            }
            catch (OperationCanceledException) { }
        });
    }

    /// <summary>
    /// Проверка обновлений перед открытием рабочего места. true — обновление ставится и программа закрывается
    /// (установщик запустит её снова); false — открыть рабочее место. Нет связи, ответа дольше
    /// StartupCheckTimeout или пользователь нажал «Открыть без обновления» — программа открывается как обычно.
    /// </summary>
    public async Task<bool> UpdateBeforeStart()
    {
        var s = Settings;
        if (UpdateMode != UpdateMode.Auto || !s.CheckOnStart) return false;
        SetPhase(() => _startupCheck = true);
        try
        {
            // Версия, скачанная в прошлый раз, ставится сразу, без новой проверки.
            if (s.AutoInstall && TryInstallPending("при запуске")) return true;
            var check = Check(forceDownload: s.AutoInstall);
            var wait = Task.Delay(_opt.StartupCheckTimeout, _stop.Token);
            while (true)
            {
                var done = await Task.WhenAny(check, wait, _skipStartup.Task);
                if (done == check) break;
                if (done == _skipStartup.Task)
                {
                    AppLog.Info("Обновления: открываю программу, не дожидаясь обновления");
                    return false;
                }
                // Ответа нет слишком долго: не держать пользователя, проверка продолжится в фоне.
                // Если обновление уже скачивается, ждём его (на странице есть «Открыть без обновления»).
                lock (_gate) { if (_phase != Phase.Downloading) return false; }
                wait = Task.Delay(Timeout.Infinite, _stop.Token);
            }
            return Settings.AutoInstall && TryInstallPending("при запуске");
        }
        catch (OperationCanceledException)
        {
            return false;
        }
        finally
        {
            SetPhase(() => _startupCheck = false);
        }
    }

    /// <summary>«Открыть без обновления» на стартовой странице.</summary>
    public void SkipStartupUpdate() => _skipStartup.TrySetResult();

    /// <summary>
    /// Поставить скачанное обновление, пока программой не пользуются: компьютер простаивает не меньше
    /// IdleInstallAfter, включена автоустановка, версия скачана и проверена. hiddenAfter — после установки
    /// программа запустится свёрнутой в трей (окно было спрятано). Возвращает true, если установка началась.
    /// </summary>
    public bool InstallIfIdle(TimeSpan idle, bool hiddenAfter)
    {
        if (idle < _opt.IdleInstallAfter || !Settings.AutoInstall || Volatile.Read(ref _connecting) == 1) return false;
        lock (_gate) { if (_startupCheck) return false; }
        if (hiddenAfter) MarkStartHidden();
        if (TryInstallPending($"в простое ({(int)idle.TotalMinutes} мин без действий)")) return true;
        if (hiddenAfter) TakeStartHidden(_paths);
        return false;
    }

    private bool TryInstallPending(string when)
    {
        if (UpdateMode != UpdateMode.Auto) return false;
        string version;
        lock (_gate)
        {
            if (_phase != Phase.Ready || _pending is null) return false;
            version = _pending.Value.Version;
        }
        AppLog.Info($"Обновления: ставлю {version} {when}");
        try { Install(true); }
        catch (UserError e)
        {
            AppLog.Warn($"Обновления: {e.Message}");
            return false;
        }
        return true;
    }

    private void MarkStartHidden()
    {
        try
        {
            Directory.CreateDirectory(_paths.LocalDir);
            File.WriteAllText(_paths.StartHiddenFile, DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { AppLog.Warn($"Не удалось записать {_paths.StartHiddenFile}: {e.Message}"); }
    }

    /// <summary>
    /// Запуститься ли свёрнутой в трей: метку оставляет установка в простое, когда окно было спрятано.
    /// Метка одноразовая и действует 30 минут — обычный запуск позже открывает окно как всегда.
    /// </summary>
    public static bool TakeStartHidden(AppPaths paths)
    {
        try
        {
            if (!File.Exists(paths.StartHiddenFile)) return false;
            var text = File.ReadAllText(paths.StartHiddenFile).Trim();
            File.Delete(paths.StartHiddenFile);
            return long.TryParse(text, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var at)
                && DateTimeOffset.UtcNow.ToUnixTimeSeconds() - at is >= 0 and < 30 * 60;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    /// <summary>
    /// Открыть рабочее место: локальный движок или сервер из настроек. Пока идёт запуск, окно показывает
    /// стартовую страницу; при ошибке — причину и «Повторить» (а не белое окно).
    /// </summary>
    public async Task OpenWorkspace()
    {
        if (Interlocked.Exchange(ref _connecting, 1) == 1) return;
        lock (_gate) _serverError = "";
        Emit();
        var server = Settings.ServerUrl;
        string? error = null;
        try
        {
            if (server.Length == 0)
            {
                await StartLocal();
                AppLog.Info("Рабочее место: локальный движок");
            }
            else
            {
                StopLocal();
                try { await ProbeServer(server); }
                catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UserError)
                {
                    throw new UserError($"Не удалось открыть {server}: {UpdateRules.Describe(e)}");
                }
                var url = new Uri(server);
                lock (_gate) _allowed = url;
                _shell.ShowWorkspace(url);
                AppLog.Info($"Рабочее место: сервер {server}");
            }
        }
        catch (UserError e)
        {
            error = e.Message;
        }
        catch (Exception e)
        {
            error = $"Не удалось открыть рабочее место: {e.Message}";
        }
        if (error is not null)
        {
            AppLog.Warn($"Рабочее место не открылось: {error}");
            lock (_gate)
            {
                _serverError = error;
                _allowed = null;
            }
            _shell.ShowStartPage();
        }
        Volatile.Write(ref _connecting, 0);
        Emit();
    }

    /// <summary>Отвечает ли сервер. Без этой проверки при недоступном сервере окно остаётся белым.</summary>
    private async Task ProbeServer(string url)
    {
        using var client = UpdateRules.CreateClient(Policy.ProxyUrl, UserAgent, httpsOnly: false, TimeSpan.FromSeconds(20));
        using var resp = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
        var code = (int)resp.StatusCode;
        if (code >= 500 || code == 404) throw new UserError($"сервер ответил {code} {resp.ReasonPhrase}");
    }

    private async Task StartLocal()
    {
        EngineProcess running;
        lock (_gate)
        {
            if (_engine is null || _engine.HasExited)
            {
                _engine?.Dispose();
                _engine = null;
                try { _engine = EngineProcess.Start(_engineDir, _paths, Version, Policy.ProxyUrl); }
                catch (UserError e) { throw new UserError($"Не удалось запустить программу: {e.Message}"); }
            }
            running = _engine;
        }
        try
        {
            await running.WaitReady(_stop.Token);
        }
        catch (UserError e)
        {
            StopLocal();
            var log = EngineProcess.LogPath(_paths);
            var tail = EngineProcess.LogTail(log);
            throw new UserError($"Не удалось запустить программу: {e.Message}. Журнал: {log}{(tail.Length > 0 ? "\n\n" + tail : "")}");
        }
        lock (_gate) _allowed = new Uri(running.BaseUrl);
        _shell.ShowWorkspace(new Uri(running.LoginUrl));
    }

    private void StopLocal()
    {
        EngineProcess? e;
        lock (_gate)
        {
            e = _engine;
            _engine = null;
        }
        e?.Dispose();
    }

    // ---------- Состояние ----------

    private static ulong Now() => (ulong)DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    public StateOut Snapshot()
    {
        lock (_gate)
        {
            var mode = UpdateMode;
            return new StateOut
            {
                AppVersion = Version,
                Settings = _settings,
                UpdatesSupported = mode != UpdateMode.Off,
                Phase = _phase,
                Available = _available,
                Error = _error,
                LastCheck = _lastCheck,
                Downloaded = _downloaded,
                Total = _total,
                ReadyVersion = _pending?.Version,
                StartupCheck = _startupCheck,
                ServerError = _serverError,
                Connecting = Volatile.Read(ref _connecting) == 1,
                Mode = _settings.ServerUrl.Length == 0 ? "local" : "server",
                LocalAvailable = EngineProcess.Available(_engineDir),
                UpdateMode = mode switch { UpdateMode.Off => UpdateModeOut.Off, UpdateMode.Notify => UpdateModeOut.Notify, _ => UpdateModeOut.Auto },
                Locked = Policy.Locked,
                Managed = !Policy.IsEmpty,
                LogDir = _paths.LogDir,
            };
        }
    }

    public static string PageMessageJson(StateOut s, PageReply? reply) =>
        JsonSerializer.Serialize(new PageMessage { State = s, Reply = reply }, CoreJson.Default.PageMessage);

    public static string LocalJson(LocalReply r) => JsonSerializer.Serialize(r, CoreJson.Default.LocalReply);

    private void Emit()
    {
        var s = Snapshot();
#if DEBUG
        Debug.WriteLine($"update-state: {s.Phase} available={s.Available?.Version} ready={s.ReadyVersion} error={s.Error} server_error={s.ServerError}");
#endif
        if (Allowed is not null) _shell.PushToWorkspace(PageMessageJson(s, null));
        _shell.StateChanged(s, LocalJson(new LocalReply { Event = "update-state", State = s }), Allowed is not null);
    }

    private void SetPhase(Action f)
    {
        lock (_gate) f();
        Emit();
    }

    // ---------- Переходы и команды интерфейса ----------

    /// <summary>Стартовая страница и страница настроек программы (виртуальный адрес папки ui).</summary>
    public static bool IsAppPage(Uri u, string appHost) =>
        u.Scheme == Uri.UriSchemeHttps && string.Equals(u.Host, appHost, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Внутри окна — только страницы программы и текущее рабочее место (движок или сервер); остальные ссылки
    /// открываются в браузере. /__desktop/… — команды интерфейса программе.
    /// </summary>
    public NavDecision Decide(Uri u, string appHost)
    {
        if (IsAppPage(u, appHost) || u.Scheme == "about") return NavDecision.Allow;
        var allowed = Allowed;
        if (allowed is not null && UrlRules.SameOrigin(u, allowed))
            return u.AbsolutePath.StartsWith(BridgePrefix, StringComparison.Ordinal) ? NavDecision.Bridge : NavDecision.Allow;
        return u.Scheme is "http" or "https" or "mailto" ? NavDecision.External : NavDecision.Deny;
    }

    /// <summary>Открыть ли новое окно-ссылку снаружи: всё, что не рабочее место, — во внешнем браузере.</summary>
    public bool OpenNewWindowExternally(Uri u)
    {
        var allowed = Allowed;
        var inside = allowed is not null && UrlRules.SameOrigin(u, allowed);
        return !inside && u.Scheme is "http" or "https" or "mailto";
    }

    /// <summary>Команда интерфейса рабочего места: переход на /__desktop/&lt;команда&gt;?id=…&amp;…</summary>
    public async Task Bridge(Uri u)
    {
        var cmd = u.AbsolutePath[BridgePrefix.Length..];
        var q = HttpUtility.ParseQueryString(u.Query);
        var id = q["id"] ?? "";
        bool? Flag(string k) => q[k] is { } v ? v is "1" or "true" : null;
        string error = "";
        try
        {
            switch (cmd)
            {
                case "state":
                    break;
                case "settings":
                    // Интерфейс старой версии (сервер компании ещё не обновлён): настройки — своей страницей.
                    lock (_gate) _allowed = null;
                    _shell.ShowLegacySettingsPage();
                    break;
                case "save":
                    var s = Settings;
                    if (q["channel"] is { } c)
                        s = s with { Channel = ChannelExtensions.Parse(c) ?? throw new UserError("Неизвестный канал обновлений") };
                    if (Flag("auto_download") is { } ad) s = s with { AutoDownload = ad };
                    if (Flag("auto_install") is { } ai) s = s with { AutoInstall = ai };
                    if (Flag("check_on_start") is { } cs) s = s with { CheckOnStart = cs };
                    if (q["server_url"] is { } url) s = s with { ServerUrl = url };
                    ApplySettings(s);
                    break;
                case "check":
                    _ = Task.Run(() => Check(Flag("download") ?? false));
                    break;
                case "install":
                    Install(true);
                    break;
                case "retry":
                    _ = Task.Run(OpenWorkspace);
                    break;
                case "logs":
                    OpenLogs();
                    break;
                default:
                    throw new UserError("Неизвестная команда программы");
            }
        }
        catch (UserError e)
        {
            error = e.Message;
        }
        await Task.CompletedTask;
        if (Allowed is not null) _shell.PushToWorkspace(PageMessageJson(Snapshot(), new PageReply(id, error)));
    }

    /// <summary>
    /// Команда локальной страницы программы (стартовая, настройки): {"id","cmd","args"}.
    /// Возвращает JSON ответа для chrome.webview.postMessage.
    /// </summary>
    public async Task<string> HandleLocal(string messageJson)
    {
        string? id = null;
        try
        {
            using var doc = JsonDocument.Parse(messageJson);
            var root = doc.RootElement;
            id = root.TryGetProperty("id", out var i) ? i.ToString() : null;
            var cmd = root.GetProperty("cmd").GetString();
            var args = root.TryGetProperty("args", out var a) ? a : default;
            StateOut state;
            switch (cmd)
            {
                case "get_state":
                    state = Snapshot();
                    break;
                case "save_settings":
                    var raw = args.GetProperty("settings");
                    var requested = raw.Deserialize(CoreJson.Default.Settings) ?? throw new UserError("Нет настроек");
                    // Страница настроек старой версии не знает о проверке при запуске: её значение не сбрасываем.
                    if (!raw.TryGetProperty("check_on_start", out _)) requested = requested with { CheckOnStart = Settings.CheckOnStart };
                    state = ApplySettings(requested);
                    break;
                case "check_now":
                    var download = args.ValueKind == JsonValueKind.Object && args.TryGetProperty("download", out var d) && d.ValueKind == JsonValueKind.True;
                    _ = Task.Run(() => Check(download));
                    state = Snapshot();
                    break;
                case "install_update":
                    Install(true);
                    state = Snapshot();
                    break;
                case "retry_open":
                    _ = Task.Run(OpenWorkspace);
                    state = Snapshot();
                    break;
                case "skip_update":
                    SkipStartupUpdate();
                    state = Snapshot();
                    break;
                case "use_local":
                    // Сервер не открылся: «Работать на этом компьютере». Адрес потом меняют в настройках.
                    state = ApplySettings(Settings with { ServerUrl = "" });
                    break;
                case "open_log_folder":
                    OpenLogs();
                    state = Snapshot();
                    break;
                default:
                    throw new UserError("Неизвестная команда программы");
            }
            await Task.CompletedTask;
            return LocalJson(new LocalReply { Id = id, State = state });
        }
        catch (Exception e) when (e is UserError or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return LocalJson(new LocalReply { Id = id, Error = e.Message });
        }
    }

    public StateOut ApplySettings(Settings requested)
    {
        var server = UrlRules.ValidateServerUrl(requested.ServerUrl);
        var updated = CheckLocked(requested with { ServerUrl = server }, Policy);
        Settings old;
        bool retry;
        lock (_gate)
        {
            old = _settings;
            try { SettingsStore.Save(_paths.SettingsFile, updated); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                throw new UserError($"Не удалось сохранить настройки: {e.Message}");
            }
            _settings = updated;
            if (updated.Channel != old.Channel)
            {
                // Скачанное для другого канала больше не предлагаем.
                _pending = null;
                _available = null;
                _error = "";
                if (_phase == Phase.Ready) _phase = Phase.Idle;
            }
            retry = _serverError.Length > 0;
        }
        // Новый режим или адрес — открыть рабочее место заново; так же, если прошлая попытка не удалась.
        if (updated.ServerUrl != old.ServerUrl || retry) _ = Task.Run(OpenWorkspace);
        if (updated.Channel != old.Channel || (updated.AutoDownload && !old.AutoDownload)) _ = Task.Run(() => Check(false));
        Emit();
        return Snapshot();
    }

    public void OpenLogs()
    {
        try { Directory.CreateDirectory(_paths.LogDir); } catch (IOException) { }
        _shell.OpenFolder(_paths.LogDir);
    }

    /// <summary>Меню «Открыть сервер в браузере»: без сервера — настройки программы.</summary>
    public void OpenServerInBrowser()
    {
        var url = Settings.ServerUrl;
        if (url.Length == 0) OpenSettings("app");
        else _shell.OpenExternal(url);
    }

    /// <summary>
    /// Настройки программы: в рабочем месте — окно настроек интерфейса (раздел «Программа»). Пока рабочее
    /// место не открыто, настроек нет: окно показывает стартовую страницу.
    /// </summary>
    public void OpenSettings(string section)
    {
        if (Allowed is null) _shell.ShowStartPage();
        else _shell.OpenSettingsInPage(section);
    }

    // ---------- Обновления ----------

    private string ManifestUrl(Channel c) => _opt.ManifestUrlTemplate.Replace("{channel}", c.Id(), StringComparison.Ordinal);

    /// <summary>Проверить канал; скачать, если включено автоскачивание или forceDownload.</summary>
    public async Task Check(bool forceDownload)
    {
        if (UpdateMode == UpdateMode.Off || !await _checking.WaitAsync(0)) return;
        try
        {
            await CheckInner(forceDownload);
        }
        catch (Exception e) when (e is UserError or HttpRequestException or TaskCanceledException or IOException or UnauthorizedAccessException)
        {
            var msg = e is UserError ? e.Message : UpdateRules.Describe(e);
            AppLog.Warn($"Обновления: {msg}");
            SetPhase(() =>
            {
                _phase = _pending is null ? Phase.Idle : Phase.Ready;
                _error = msg;
                _lastCheck = Now();
            });
        }
        finally
        {
            _checking.Release();
        }
    }

    private async Task CheckInner(bool forceDownload)
    {
        var s = Settings;
        var channel = s.Channel;
        var auto = s.AutoDownload;
        // Программу поставил администратор: скачивать незачем, поставить можно только с его правами.
        if (UpdateMode == UpdateMode.Notify) (auto, forceDownload) = (false, false);
        SetPhase(() =>
        {
            _phase = Phase.Checking;
            _error = "";
        });
        using var client = UpdateRules.CreateClient(Policy.ProxyUrl, UserAgent, _opt.HttpsOnly, Timeout.InfiniteTimeSpan);
        Manifest manifest;
        using (var cts = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token))
        {
            cts.CancelAfter(TimeSpan.FromSeconds(60));
            try { manifest = await UpdateRules.FetchManifest(client, ManifestUrl(channel), cts.Token); }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UserError)
            {
                throw new UserError($"Не удалось проверить обновления: {UpdateRules.Describe(e)}");
            }
        }
        // Канал могли сменить, пока шла проверка: результат старого канала не нужен.
        if (Settings.Channel != channel)
        {
            SetPhase(() => _phase = Phase.Idle);
            return;
        }
        if (!SemVer.TryParse(manifest.Version.TrimStart('v'), out var remote))
            throw new UserError("Манифест обновления отклонён: неверный номер версии");
        if (!UpdateRules.Accept(channel, _version, remote))
        {
            SetPhase(() =>
            {
                _available = null;
                _lastCheck = Now();
                _phase = _pending is null ? Phase.Idle : Phase.Ready;
            });
            return;
        }
        if (!manifest.Platforms.TryGetValue(UpdateRules.Platform, out var asset))
            throw new UserError($"В версии {remote} нет файла для этой системы");
        var name = UpdateRules.CheckAsset(asset, _opt.DownloadPrefix);
        var version = remote.ToString();
        AppLog.Info($"Обновления: в канале {channel.Id()} доступна версия {version}");
        var info = new UpdateInfo(version, manifest.Notes, manifest.PubDate);
        bool already;
        lock (_gate) already = _pending?.Version == version;
        if (already || !(auto || forceDownload))
        {
            SetPhase(() =>
            {
                _available = info;
                _lastCheck = Now();
                _phase = _pending is null ? Phase.Idle : Phase.Ready;
            });
            return;
        }
        SetPhase(() =>
        {
            _available = info;
            _lastCheck = Now();
            _phase = Phase.Downloading;
            _pending = null;
            _downloaded = 0;
            _total = asset.Size;
        });
        ulong lastEmit = 0;
        string path;
        try
        {
            path = await UpdateRules.DownloadVerified(client, asset, _paths.UpdatesDir, name, (done, total) =>
            {
                lock (_gate)
                {
                    _downloaded = done;
                    _total = total;
                }
                if (done - lastEmit > 512 * 1024)
                {
                    lastEmit = done;
                    Emit();
                }
            }, _stop.Token);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UserError or IOException)
        {
            throw new UserError($"Обновление не скачано или не прошло проверку: {UpdateRules.Describe(e)}");
        }
        AppLog.Info($"Обновления: версия {version} скачана, SHA-256 совпала");
        SetPhase(() =>
        {
            _pending = (version, path);
            _phase = Phase.Ready;
        });
    }

    /// <summary>Установить скачанное обновление: программа закрывается, установщик запускается после выхода.</summary>
    public void Install(bool relaunch)
    {
        if (UpdateMode != UpdateMode.Auto) throw new UserError("Обновления этой программы устанавливает администратор компании");
        lock (_gate)
        {
            if (_phase != Phase.Ready || _pending is null) throw new UserError("Нет скачанного обновления");
            _phase = Phase.Installing;
            _error = "";
            _installOnExit = (_pending.Value, relaunch);
            _pending = null;
        }
        Emit();
        // Файлы программы и движка заняты, пока она работает: установка — после закрытия.
        _shell.RequestExit();
    }

    /// <summary>Пункт меню установки: текст и доступность.</summary>
    public static (string Text, bool Enabled) InstallMenuItem(StateOut s) =>
        s.ReadyVersion is { } v ? ($"Установить обновление {v}", s.Phase == Phase.Ready) : ("Нет готовых обновлений", false);

    /// <summary>
    /// Закрытие программы: остановить движок и поставить обновление, если его попросили («Установить
    /// сейчас») или включена автоустановка и версия уже скачана и проверена. Перед вызовом оболочка
    /// освобождает «одну копию», иначе запущенная установщиком новая версия приняла бы эту за работающую.
    /// </summary>
    public void Shutdown()
    {
        _stop.Cancel();
        StopLocal();
        ((string Version, string Path) Pending, bool Relaunch)? job;
        lock (_gate)
        {
            job = _installOnExit;
            _installOnExit = null;
            if (job is null && _settings.AutoInstall && UpdateMode == UpdateMode.Auto && _phase == Phase.Ready && _pending is { } p)
            {
                job = (p, false);
                _pending = null;
            }
        }
        if (job is not { } j) return;
        AppLog.Info($"Обновления: устанавливаю {j.Pending.Version}");
        try
        {
            // Установщик NSIS: /S — без окон, /UPDATE — обновление, /R — запустить программу после установки.
            var psi = new ProcessStartInfo(j.Pending.Path) { UseShellExecute = false };
            psi.ArgumentList.Add("/S");
            psi.ArgumentList.Add("/UPDATE");
            if (j.Relaunch) psi.ArgumentList.Add("/R");
            Process.Start(psi)?.Dispose();
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            // Окна уже нет: сообщение останется в журнале, файл — в папке обновлений до следующей проверки.
            AppLog.Warn($"Не удалось установить обновление {j.Pending.Version}: {e.Message}");
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        StopLocal();
        _stop.Dispose();
        _checking.Dispose();
    }

    /// <summary>Можно ли записывать туда, где лежит программа: иначе обновление поставить нельзя.</summary>
    public static bool InstallLocationWritable(string dir)
    {
        var probe = Path.Combine(dir, $".hra-write-test-{Environment.ProcessId}");
        try
        {
            using (File.Create(probe)) { }
            File.Delete(probe);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
