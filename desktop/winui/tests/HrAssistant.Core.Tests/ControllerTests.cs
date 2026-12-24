using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using HrAssistant.Core;

namespace HrAssistant.Core.Tests;

internal sealed class FakeShell : IShell
{
    public readonly List<string> Calls = [];
    public readonly List<string> Pushed = [];
    public StateOut? Last;
    public bool Started;
    public readonly SemaphoreSlim Changed = new(0);

    public void ShowWorkspace(Uri url) { lock (Calls) Calls.Add($"workspace {url}"); }
    public void ShowStartPage() { lock (Calls) Calls.Add("start"); }
    public void ShowLegacySettingsPage() { lock (Calls) Calls.Add("legacy-settings"); }
    public void OpenSettingsInPage(string section) { lock (Calls) Calls.Add($"settings {section}"); }
    public void PushToWorkspace(string json) { lock (Pushed) Pushed.Add(json); }
    public void StateChanged(StateOut s, string json, bool started)
    {
        Last = s;
        Started = started;
        Changed.Release();
    }
    public void OpenExternal(string url) { lock (Calls) Calls.Add($"external {url}"); }
    public void OpenFolder(string path) { lock (Calls) Calls.Add($"folder {path}"); }
    public void RequestExit() { lock (Calls) Calls.Add("exit"); }

    public async Task WaitFor(Func<StateOut, bool> f)
    {
        var until = DateTime.UtcNow.AddSeconds(20);
        while (DateTime.UtcNow < until)
        {
            if (Last is { } s && f(s)) return;
            await Changed.WaitAsync(200);
        }
        throw new TimeoutException($"состояние не дождались: {JsonSerializer.Serialize(Last)}");
    }
}

/// <summary>Маленький HTTP-сервер для манифеста, установщика и «сервера компании».</summary>
internal sealed class TestServer : IDisposable
{
    private readonly HttpListener _l = new();
    public readonly Dictionary<string, (int Code, byte[] Body)> Routes = [];
    public string Base { get; }

    public TestServer()
    {
        var port = EngineProcess.FreePort();
        Base = $"http://127.0.0.1:{port}";
        _l.Prefixes.Add(Base + "/");
        _l.Prefixes.Add($"http://localhost:{port}/");
        _l.Start();
        _ = Task.Run(Loop);
    }

    private async Task Loop()
    {
        while (_l.IsListening)
        {
            HttpListenerContext c;
            try { c = await _l.GetContextAsync(); } catch (Exception) { return; }
            var (code, body) = Routes.TryGetValue(c.Request.Url!.AbsolutePath, out var r) ? r : (404, Array.Empty<byte>());
            c.Response.StatusCode = code;
            c.Response.ContentLength64 = body.Length;
            await c.Response.OutputStream.WriteAsync(body);
            c.Response.Close();
        }
    }

    public void Dispose() => _l.Close();
}

public sealed class ControllerTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("hra-ctl").FullName;
    private readonly AppPaths _paths;
    private readonly FakeShell _shell = new();
    private readonly TestServer _srv = new();
    private const string AppHost = "hr-assistant.example";

    public ControllerTests() => _paths = new AppPaths(Path.Combine(_root, "roaming"), Path.Combine(_root, "local"));

    public void Dispose()
    {
        _srv.Dispose();
        try { Directory.Delete(_root, true); } catch (IOException) { }
    }

    private DesktopController Make(Policy? policy = null, string version = "0.5.0", bool writable = true) =>
        new(_shell, _paths, Path.Combine(_root, "engine"), version, policy ?? Policy.Empty, writable, new ControllerOptions
        {
            ManifestUrlTemplate = _srv.Base + "/updates/{channel}.json",
            DownloadPrefix = _srv.Base + "/releases/download/",
            HttpsOnly = false,
            FirstCheckDelay = TimeSpan.FromHours(1),
            IdleInstallAfter = TimeSpan.FromMinutes(20),
        });

    private int Count(string call) { lock (_shell.Calls) return _shell.Calls.Count(x => x == call); }

    [Fact]
    public async Task Startup_installs_a_new_version_before_opening_the_workspace()
    {
        Publish("0.6.0", "stable", "installer"u8.ToArray());
        using var c = Make();
        Assert.True(await c.UpdateBeforeStart());
        Assert.Equal(1, Count("exit"));
        Assert.Equal(Phase.Installing, c.Snapshot().Phase);
        Assert.False(c.Snapshot().StartupCheck);
        lock (_shell.Calls) Assert.DoesNotContain(_shell.Calls, x => x.StartsWith("workspace", StringComparison.Ordinal) || x == "start");
    }

    [Fact]
    public async Task Startup_opens_the_workspace_when_there_is_nothing_new_or_no_connection()
    {
        Publish("0.5.0", "stable", "installer"u8.ToArray());
        using (var c = Make()) Assert.False(await c.UpdateBeforeStart());
        _srv.Routes.Clear(); // манифест недоступен (404): программа всё равно открывается
        using (var c = Make()) Assert.False(await c.UpdateBeforeStart());
        Assert.Equal(0, Count("exit"));
    }

    [Fact]
    public async Task Startup_check_respects_settings_and_admin_install()
    {
        Publish("0.6.0", "stable", "installer"u8.ToArray());
        SettingsStore.Save(_paths.SettingsFile, new Settings { CheckOnStart = false });
        using (var c = Make())
        {
            Assert.False(await c.UpdateBeforeStart());
            Assert.Null(c.Snapshot().Available); // не проверялось
        }
        // Автоустановка выключена: при запуске только узнаём о версии, окно открывается.
        SettingsStore.Save(_paths.SettingsFile, new Settings { AutoInstall = false });
        using (var c = Make())
        {
            Assert.False(await c.UpdateBeforeStart());
            Assert.Equal("0.6.0", c.Snapshot().Available?.Version);
        }
        // Программу поставил администратор: при запуске ничего не ставится.
        SettingsStore.Save(_paths.SettingsFile, new Settings());
        using (var c = Make(writable: false)) Assert.False(await c.UpdateBeforeStart());
        Assert.Equal(0, Count("exit"));
    }

    /// <summary>Сервер, который принимает соединение и молчит: проверка обновлений «висит».</summary>
    private static (System.Net.Sockets.TcpListener L, string Url) Silent()
    {
        var l = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        l.Start();
        _ = Task.Run(async () => { try { while (true) _ = await l.AcceptTcpClientAsync(); } catch (Exception) { } });
        return (l, $"http://127.0.0.1:{((IPEndPoint)l.LocalEndpoint).Port}/{{channel}}.json");
    }

    private DesktopController MakeSilent(string url, TimeSpan timeout) =>
        new(_shell, _paths, Path.Combine(_root, "engine"), "0.5.0", Policy.Empty, true, new ControllerOptions
        {
            ManifestUrlTemplate = url, DownloadPrefix = _srv.Base + "/releases/download/", HttpsOnly = false,
            FirstCheckDelay = TimeSpan.FromHours(1), StartupCheckTimeout = timeout,
        });

    [Fact]
    public async Task Slow_update_server_does_not_hold_the_start()
    {
        var (l, url) = Silent();
        try
        {
            using var c = MakeSilent(url, TimeSpan.FromMilliseconds(300));
            var t = Task.Run(c.UpdateBeforeStart);
            Assert.Same(t, await Task.WhenAny(t, Task.Delay(TimeSpan.FromSeconds(10))));
            Assert.False(await t);
            Assert.Equal(0, Count("exit"));
        }
        finally { l.Stop(); }
    }

    [Fact]
    public async Task Skip_on_the_start_page_opens_the_program_without_waiting()
    {
        var (l, url) = Silent();
        try
        {
            using var c = MakeSilent(url, TimeSpan.FromHours(1));
            var t = Task.Run(c.UpdateBeforeStart);
            await _shell.WaitFor(s => s.StartupCheck);
            var r = JsonDocument.Parse(await c.HandleLocal("""{"id":"1","cmd":"skip_update"}""")).RootElement;
            Assert.Equal("", r.GetProperty("error").GetString());
            Assert.Same(t, await Task.WhenAny(t, Task.Delay(TimeSpan.FromSeconds(10))));
            Assert.False(await t);
            Assert.False(c.Snapshot().StartupCheck);
        }
        finally { l.Stop(); }
    }

    [Fact]
    public async Task Downloaded_update_installs_only_after_twenty_idle_minutes()
    {
        Publish("0.6.0", "stable", "installer"u8.ToArray());
        using var c = Make();
        await c.Check(true);
        Assert.Equal(Phase.Ready, c.Snapshot().Phase);
        Assert.False(c.InstallIfIdle(TimeSpan.FromMinutes(5), hiddenAfter: true));
        Assert.False(File.Exists(_paths.StartHiddenFile));
        Assert.Equal(0, Count("exit"));
        Assert.True(c.InstallIfIdle(TimeSpan.FromMinutes(21), hiddenAfter: true));
        Assert.Equal(1, Count("exit"));
        Assert.Equal(Phase.Installing, c.Snapshot().Phase);
        // После установки программа запустится в трее, и только один раз.
        Assert.True(DesktopController.TakeStartHidden(_paths));
        Assert.False(DesktopController.TakeStartHidden(_paths));
    }

    [Fact]
    public async Task Idle_install_needs_auto_install_and_a_downloaded_version()
    {
        using (var c = Make()) Assert.False(c.InstallIfIdle(TimeSpan.FromHours(2), hiddenAfter: false)); // нечего ставить
        Publish("0.6.0", "stable", "installer"u8.ToArray());
        SettingsStore.Save(_paths.SettingsFile, new Settings { AutoInstall = false });
        using (var c = Make())
        {
            await c.Check(true);
            Assert.Equal(Phase.Ready, c.Snapshot().Phase);
            Assert.False(c.InstallIfIdle(TimeSpan.FromHours(2), hiddenAfter: true));
            Assert.False(File.Exists(_paths.StartHiddenFile));
        }
        Assert.Equal(0, Count("exit"));
    }

    [Fact]
    public async Task Old_settings_page_does_not_reset_check_on_start()
    {
        SettingsStore.Save(_paths.SettingsFile, new Settings { CheckOnStart = false });
        using var c = Make();
        await c.HandleLocal("""{"id":"2","cmd":"save_settings","args":{"settings":{"server_url":"","channel":"stable","auto_download":true,"auto_install":true}}}""");
        Assert.False(SettingsStore.Load(_paths.SettingsFile).CheckOnStart);
        _srv.Routes["/"] = (200, "ok"u8.ToArray());
        await c.Bridge(new Uri("http://x/__desktop/save?id=1&check_on_start=1"));
        Assert.True(SettingsStore.Load(_paths.SettingsFile).CheckOnStart);
    }

    private void Publish(string version, string channel, byte[] installer, string? sha = null)
    {
        var name = $"HR-Assistant_{version}_windows_x86_64-setup.exe";
        _srv.Routes[$"/releases/download/v{version}/{name}"] = (200, installer);
        var manifest = new
        {
            version,
            notes = "что нового",
            pub_date = "2026-12-19T00:00:00Z",
            platforms = new Dictionary<string, object>
            {
                ["windows-x86_64"] = new { url = $"{_srv.Base}/releases/download/v{version}/{name}", sha256 = sha ?? Convert.ToHexStringLower(SHA256.HashData(installer)), size = installer.Length },
            },
        };
        _srv.Routes[$"/updates/{channel}.json"] = (200, JsonSerializer.SerializeToUtf8Bytes(manifest));
    }

    [Fact]
    public void State_json_has_the_fields_the_interface_reads()
    {
        using var c = Make();
        using var doc = JsonDocument.Parse(DesktopController.PageMessageJson(c.Snapshot(), new PageReply("7", "")));
        var root = doc.RootElement;
        Assert.Equal("state", root.GetProperty("type").GetString());
        Assert.Equal("7", root.GetProperty("reply").GetProperty("id").GetString());
        var s = root.GetProperty("state");
        // Поля DesktopState из frontend/src/desktop.ts.
        string[] keys = ["app_version", "settings", "updates_supported", "install_label", "phase", "available", "error",
            "last_check", "downloaded", "total", "ready_version", "server_error", "connecting", "mode", "local_available",
            "update_mode", "locked", "managed", "log_dir", "startup_check"];
        Assert.Equal(keys.Order(), s.EnumerateObject().Select(p => p.Name).Order());
        Assert.Equal(["auto_download", "auto_install", "channel", "check_on_start", "server_url"], s.GetProperty("settings").EnumerateObject().Select(p => p.Name).Order());
        Assert.Equal(["auto_download", "auto_install", "channel", "proxy", "server_url", "updates"], s.GetProperty("locked").EnumerateObject().Select(p => p.Name).Order());
        Assert.Equal("idle", s.GetProperty("phase").GetString());
        Assert.Equal("auto", s.GetProperty("update_mode").GetString());
        Assert.Equal("local", s.GetProperty("mode").GetString());
        Assert.Equal("stable", s.GetProperty("settings").GetProperty("channel").GetString());
        Assert.Equal(JsonValueKind.Null, s.GetProperty("last_check").ValueKind);
        using var noReply = JsonDocument.Parse(DesktopController.PageMessageJson(c.Snapshot(), null));
        Assert.False(noReply.RootElement.TryGetProperty("reply", out _));
    }

    [Fact]
    public void Navigation_stays_inside_workspace()
    {
        using var c = Make();
        Assert.Equal(NavDecision.Allow, c.Decide(new Uri($"https://{AppHost}/start.html"), AppHost));
        Assert.Equal(NavDecision.External, c.Decide(new Uri("https://example.com/"), AppHost));
        Assert.Equal(NavDecision.External, c.Decide(new Uri("mailto:a@b.ru"), AppHost));
        Assert.Equal(NavDecision.Deny, c.Decide(new Uri("file:///C:/x"), AppHost));
        Assert.True(c.OpenNewWindowExternally(new Uri("https://example.com/")));
        Assert.False(c.OpenNewWindowExternally(new Uri("javascript:alert(1)")));
    }

    [Fact]
    public async Task Server_mode_opens_server_and_bridge_saves_settings()
    {
        _srv.Routes["/"] = (200, "ok"u8.ToArray());
        SettingsStore.Save(_paths.SettingsFile, new Settings { ServerUrl = _srv.Base.Replace("127.0.0.1", "localhost") });
        using var c = Make();
        await c.OpenWorkspace();
        Assert.True(_shell.Calls.Contains($"workspace {_srv.Base.Replace("127.0.0.1", "localhost")}/"), string.Join("; ", _shell.Calls) + _shell.Last?.ServerError);
        Assert.Equal("server", _shell.Last!.Mode);
        Assert.True(_shell.Started);
        var origin = new Uri(_srv.Base.Replace("127.0.0.1", "localhost"));
        Assert.Equal(NavDecision.Allow, c.Decide(new Uri(origin, "/vacancies"), AppHost));
        Assert.Equal(NavDecision.Bridge, c.Decide(new Uri(origin, "/__desktop/save?id=1"), AppHost));

        await c.Bridge(new Uri(origin, "/__desktop/save?id=5&channel=beta&auto_install=0"));
        var reply = JsonDocument.Parse(_shell.Pushed[^1]).RootElement;
        Assert.Equal("5", reply.GetProperty("reply").GetProperty("id").GetString());
        Assert.Equal("", reply.GetProperty("reply").GetProperty("error").GetString());
        Assert.Equal(new Settings { ServerUrl = origin.ToString().TrimEnd('/'), Channel = Channel.Beta, AutoInstall = false }, SettingsStore.Load(_paths.SettingsFile));

        await c.Bridge(new Uri(origin, "/__desktop/save?id=6&channel=nightly"));
        Assert.Equal("Неизвестный канал обновлений", JsonDocument.Parse(_shell.Pushed[^1]).RootElement.GetProperty("reply").GetProperty("error").GetString());
        await c.Bridge(new Uri(origin, "/__desktop/rm-rf?id=7"));
        Assert.Equal("Неизвестная команда программы", JsonDocument.Parse(_shell.Pushed[^1]).RootElement.GetProperty("reply").GetProperty("error").GetString());
        await c.Bridge(new Uri(origin, "/__desktop/logs?id=8"));
        Assert.Contains($"folder {_paths.LogDir}", _shell.Calls);
        c.OpenSettings("app");
        Assert.Contains("settings app", _shell.Calls);
    }

    [Fact]
    public async Task Unreachable_server_shows_start_page_and_can_switch_to_local()
    {
        SettingsStore.Save(_paths.SettingsFile, new Settings { ServerUrl = "http://localhost:1" });
        using var c = Make();
        await c.OpenWorkspace();
        Assert.Contains("start", _shell.Calls);
        Assert.StartsWith("Не удалось открыть http://localhost:1", _shell.Last!.ServerError);
        Assert.False(_shell.Started);
        c.OpenSettings("app"); // настроек до запуска нет
        Assert.DoesNotContain("settings app", _shell.Calls);
        var r = JsonDocument.Parse(await c.HandleLocal("""{"id":"1","cmd":"use_local"}""")).RootElement;
        Assert.Equal("1", r.GetProperty("id").GetString());
        Assert.Equal("local", r.GetProperty("state").GetProperty("mode").GetString());
        Assert.Equal("", SettingsStore.Load(_paths.SettingsFile).ServerUrl);
    }

    [Fact]
    public async Task Local_commands_respect_policy()
    {
        using var c = Make(new Policy { UpdateChannel = Channel.Stable });
        var r = JsonDocument.Parse(await c.HandleLocal("""{"id":"2","cmd":"save_settings","args":{"settings":{"server_url":"","channel":"beta","auto_download":true,"auto_install":true}}}""")).RootElement;
        Assert.Equal("Эту настройку задаёт администратор компании", r.GetProperty("error").GetString());
        var bad = JsonDocument.Parse(await c.HandleLocal("""{"id":"3","cmd":"save_settings","args":{"settings":{"server_url":"http://evil.ru"}}}""")).RootElement;
        Assert.Equal("Адрес сервера должен начинаться с https://", bad.GetProperty("error").GetString());
        var unknown = JsonDocument.Parse(await c.HandleLocal("""{"id":"4","cmd":"format_c"}""")).RootElement;
        Assert.Equal("Неизвестная команда программы", unknown.GetProperty("error").GetString());
        var state = JsonDocument.Parse(await c.HandleLocal("""{"id":"5","cmd":"get_state"}""")).RootElement;
        Assert.True(state.GetProperty("state").GetProperty("locked").GetProperty("channel").GetBoolean());
        Assert.True(state.GetProperty("state").GetProperty("managed").GetBoolean());
    }

    [Fact]
    public async Task Update_is_found_downloaded_verified_and_installed_on_exit()
    {
        var installer = Encoding.UTF8.GetBytes("новая версия");
        Publish("0.6.0", "stable", installer);
        Publish("0.7.0-beta.1", "beta", installer);
        using var c = Make();
        await c.Check(false);
        var s = _shell.Last!;
        Assert.Equal(Phase.Ready, s.Phase);
        Assert.Equal("0.6.0", s.ReadyVersion);
        Assert.Equal("что нового", s.Available!.Notes);
        var file = Directory.GetFiles(_paths.UpdatesDir).Single();
        Assert.Equal(installer, File.ReadAllBytes(file));
        Assert.Equal(("Установить обновление 0.6.0", true), DesktopController.InstallMenuItem(s));

        c.Install(true);
        Assert.Contains("exit", _shell.Calls);
        Assert.Equal(Phase.Installing, _shell.Last!.Phase);
    }

    [Fact]
    public async Task Tampered_update_is_rejected()
    {
        Publish("0.6.0", "stable", "файл"u8.ToArray(), sha: new string('b', 64));
        using var c = Make();
        await c.Check(false);
        Assert.Equal(Phase.Idle, _shell.Last!.Phase);
        Assert.Contains("SHA-256", _shell.Last.Error);
        Assert.Null(_shell.Last.ReadyVersion);
    }

    [Fact]
    public async Task Stable_channel_ignores_beta_and_older_versions()
    {
        Publish("0.6.0-beta.2", "stable", "x"u8.ToArray());
        using var c = Make();
        await c.Check(true);
        Assert.Null(_shell.Last!.Available);
        Assert.NotNull(_shell.Last.LastCheck);
        Publish("0.4.0", "stable", "x"u8.ToArray());
        await c.Check(true);
        Assert.Null(_shell.Last!.Available);
    }

    [Fact]
    public async Task Admin_install_only_notifies()
    {
        Publish("0.6.0", "stable", "x"u8.ToArray());
        using var c = Make(writable: false);
        await c.Check(true);
        Assert.Equal("0.6.0", _shell.Last!.Available!.Version);
        Assert.Null(_shell.Last.ReadyVersion);
        Assert.Equal(UpdateModeOut.Notify, _shell.Last.UpdateMode);
        Assert.Throws<UserError>(() => c.Install(true));
    }

    [Fact]
    public async Task Updates_off_by_policy_never_fetch()
    {
        Publish("0.6.0", "stable", "x"u8.ToArray());
        using var c = Make(new Policy { UpdatesEnabled = false });
        await c.Check(true);
        Assert.Null(_shell.Last);
        Assert.False(c.Snapshot().UpdatesSupported);
    }

    [Fact]
    public async Task Missing_engine_shows_error_with_log_path()
    {
        using var c = Make();
        await c.OpenWorkspace();
        Assert.Contains("start", _shell.Calls);
        Assert.Contains("нет локального движка", _shell.Last!.ServerError);
        Assert.False(_shell.Last.Connecting);
        Assert.False(_shell.Last.LocalAvailable);
    }

    [Fact]
    public async Task Local_engine_is_started_and_opened()
    {
        if (OperatingSystem.IsWindows()) return; // на Windows нужен настоящий hra-engine.exe
        var engine = Path.Combine(_root, "engine");
        Directory.CreateDirectory(Path.Combine(engine, "web"));
        var exe = EngineProcess.ExePath(engine);
        // Поддельный движок: отвечает на /api/health и пишет окружение в журнал.
        File.WriteAllText(exe, """
            #!/usr/bin/env python3
            import http.server, os, sys
            port = int(sys.argv[sys.argv.index("--port") + 1])
            print("db", os.environ["HRA_DATABASE_URL"], "storage", os.environ["HRA_STORAGE_BACKEND"], flush=True)
            class H(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    self.send_response(200 if self.path == "/api/health" else 404); self.end_headers()
                def log_message(self, *a): pass
            http.server.HTTPServer(("127.0.0.1", port), H).serve_forever()
            """.Replace("            ", ""));
        File.SetUnixFileMode(exe, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        using var c = Make();
        await c.OpenWorkspace();
        var ws = _shell.Calls.SingleOrDefault(x => x.StartsWith("workspace", StringComparison.Ordinal)) ?? throw new Exception(string.Join("; ", _shell.Calls) + _shell.Last?.ServerError);
        Assert.Matches(@"^workspace http://127\.0\.0\.1:\d+/api/auth/local\?token=[0-9a-f]{64}$", ws);
        Assert.True(_shell.Started);
        Assert.True(_shell.Last!.LocalAvailable);
        Assert.True(File.Exists(Path.Combine(_paths.LocalDataDir, "secret.key")));
        Assert.Equal(NavDecision.Bridge, c.Decide(new Uri(new Uri(ws["workspace ".Length..]), "/__desktop/state"), AppHost));
        c.Shutdown();
        Assert.Contains("sqlite:///", File.ReadAllText(EngineProcess.LogPath(_paths)));
    }
}
