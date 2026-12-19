using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace HrAssistant.Core;

/// <summary>
/// Локальный движок: программа работает без сервера на одном компьютере. Движок — тот же backend
/// (FastAPI), собранный PyInstaller в папку engine рядом с программой (desktop/engine/build.py).
/// Программа запускает его на 127.0.0.1 со свободным портом, данными в папке программы (SQLite и файлы
/// резюме) и одноразовым токеном входа. Движок завершается вместе с программой: она держит открытым
/// его stdin.
/// </summary>
public sealed class EngineProcess : IDisposable
{
    /// <summary>Первый запуск распаковывает библиотеки и создаёт базу: на медленном диске это не быстро.</summary>
    public static readonly TimeSpan ReadyTimeout = TimeSpan.FromSeconds(90);
    private const string Loopback = "127.0.0.1,localhost";

    private readonly Process _process;
    private readonly StreamWriter? _log;

    private EngineProcess(Process process, StreamWriter? log, string baseUrl, string token)
    {
        (_process, _log, BaseUrl, Token) = (process, log, baseUrl, token);
    }

    /// <summary>http://127.0.0.1:PORT</summary>
    public string BaseUrl { get; }
    public string Token { get; }
    /// <summary>Адрес, по которому главное окно входит в движок.</summary>
    public string LoginUrl => $"{BaseUrl}/api/auth/local?token={Token}";
    public bool HasExited => _process.HasExited;
    public string ExitStatus => _process.HasExited ? $"код {_process.ExitCode}" : "работает";

    public static string ExePath(string engineDir) => Path.Combine(engineDir, OperatingSystem.IsWindows() ? "hra-engine.exe" : "hra-engine");

    /// <summary>Есть ли в установке локальный движок (вместе с собранным интерфейсом).</summary>
    public static bool Available(string engineDir) => Directory.Exists(Path.Combine(engineDir, "web"));

    public static string LogPath(AppPaths paths) => Path.Combine(paths.LogDir, "engine.log");

    public static EngineProcess Start(string engineDir, AppPaths paths, string version, string? proxyUrl)
    {
        var bin = ExePath(engineDir);
        if (!File.Exists(bin)) throw new UserError($"в установке нет локального движка ({bin})");
        var data = DataDir(paths);
        try { Directory.CreateDirectory(Path.Combine(data, "files")); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw new UserError($"нет доступа к {data}: {e.Message}"); }
        var key = SecretKey(data);
        var token = RandomHex(32);
        var port = FreePort();

        var logPath = LogPath(paths);
        Directory.CreateDirectory(paths.LogDir);
        try { if (File.Exists(logPath)) File.Move(logPath, Path.ChangeExtension(logPath, "prev.log"), true); } catch (IOException) { }
        var log = new StreamWriter(new FileStream(logPath, FileMode.Create, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false)) { AutoFlush = true };

        var psi = new ProcessStartInfo(bin)
        {
            // Рабочая папка — данные программы: чужой .env из текущей папки не подхватится.
            WorkingDirectory = data,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        psi.ArgumentList.Add("--port");
        psi.ArgumentList.Add(port.ToString(System.Globalization.CultureInfo.InvariantCulture));
        var env = psi.Environment;
        env["HRA_DATABASE_URL"] = SqliteUrl(Path.Combine(data, "app.db"));
        env["HRA_STORAGE_DIR"] = Path.Combine(data, "files");
        env["HRA_STORAGE_BACKEND"] = "local";
        env["HRA_LOCAL_TOKEN"] = token;
        env["HRA_SECRET_KEY"] = key;
        env["HRA_STATIC_DIR"] = Path.Combine(engineDir, "web");
        env["HRA_VERSION"] = version;
        env["PYTHONUTF8"] = "1";
        env.Remove("HRA_AI_CONFIG_PATH");
        // Прокси компании для запросов движка к провайдерам ИИ и площадкам с резюме: из политики, иначе — как
        // в системе. К самому движку — всегда напрямую.
        if (proxyUrl is not null)
        {
            env["HTTPS_PROXY"] = proxyUrl;
            env["HTTP_PROXY"] = proxyUrl;
            env["ALL_PROXY"] = proxyUrl;
        }
        var noProxy = Environment.GetEnvironmentVariable("NO_PROXY");
        env["NO_PROXY"] = string.IsNullOrEmpty(noProxy) ? Loopback : $"{noProxy},{Loopback}";

        var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
        void Pump(object? _, DataReceivedEventArgs e)
        {
            if (e.Data is null) return;
            lock (log) { try { log.WriteLine(e.Data); } catch (Exception x) when (x is IOException or ObjectDisposedException) { } }
        }
        p.OutputDataReceived += Pump;
        p.ErrorDataReceived += Pump;
        try
        {
            if (!p.Start()) throw new UserError("не удалось запустить движок");
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            log.Dispose();
            p.Dispose();
            throw new UserError($"не удалось запустить движок: {e.Message}");
        }
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        return new EngineProcess(p, log, $"http://127.0.0.1:{port}", token);
    }

    /// <summary>Ждать, пока движок ответит на /api/health.</summary>
    public async Task WaitReady(CancellationToken ct = default)
    {
        using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(3) };
        var sw = Stopwatch.StartNew();
        while (true)
        {
            if (HasExited) throw new UserError($"движок завершился при запуске ({ExitStatus})");
            try
            {
                using var r = await client.GetAsync($"{BaseUrl}/api/health", ct);
                if (r.IsSuccessStatusCode) return;
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested) { }
            if (sw.Elapsed > ReadyTimeout) throw new UserError("движок не ответил за 90 секунд");
            await Task.Delay(300, ct);
        }
    }

    public void Stop()
    {
        try { _process.StandardInput.Close(); } catch (Exception e) when (e is IOException or InvalidOperationException) { }
        try
        {
            if (!_process.HasExited && !_process.WaitForExit(1500)) _process.Kill(entireProcessTree: true);
            _process.WaitForExit(5000);
        }
        catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
    }

    public void Dispose()
    {
        Stop();
        _process.Dispose();
        lock (_log!) { _log.Dispose(); }
    }

    public static string RandomHex(int bytes) => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(bytes));

    /// <summary>Ключ шифрования API-ключей провайдеров ИИ (HRA_SECRET_KEY): создаётся один раз.</summary>
    public static string SecretKey(string dataDir)
    {
        var path = Path.Combine(dataDir, "secret.key");
        try
        {
            var s = File.ReadAllText(path).Trim();
            if (s.Length >= 32) return s;
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
        var key = RandomHex(32);
        try { File.WriteAllText(path, key); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw new UserError($"не удалось сохранить ключ: {e.Message}"); }
        return key;
    }

    /// <summary>Путь для строки подключения SQLAlchemy: прямые слэши и в Windows.</summary>
    public static string SqliteUrl(string path) => "sqlite:///" + path.Replace('\\', '/');

    public static int FreePort()
    {
        using var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        return ((IPEndPoint)l.LocalEndpoint).Port;
    }

    /// <summary>Последние строки журнала движка: показываются, если он не запустился.</summary>
    public static string LogTail(string path)
    {
        try
        {
            using var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            f.Seek(Math.Max(0, f.Length - 2000), SeekOrigin.Begin);
            using var r = new StreamReader(f, Encoding.UTF8);
            var lines = r.ReadToEnd().Split('\n').Select(l => l.TrimEnd('\r')).Where(l => l.Trim().Length > 0).ToList();
            return string.Join("\n", lines.Skip(Math.Max(0, lines.Count - 6)));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }

    /// <summary>
    /// Папка данных локального режима в локальном профиле. Раньше данные лежали в перемещаемом профиле:
    /// его в компаниях синхронизируют или перенаправляют в сетевую папку, а SQLite по сети портится.
    /// Данные прежних версий переносятся при первом запуске.
    /// </summary>
    public static string DataDir(AppPaths paths)
    {
        try
        {
            MigrateDir(paths.OldLocalDataDir, paths.LocalDataDir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            AppLog.Warn($"Данные из {paths.OldLocalDataDir} не перенесены: {e.Message}");
            return paths.OldLocalDataDir; // не теряем доступ к прежним данным
        }
        return paths.LocalDataDir;
    }

    /// <summary>Перенести папку old в new, если new ещё нет: переименованием, а на другой диск — копией,
    /// после которой old переименовывается в «local.moved».</summary>
    public static void MigrateDir(string oldDir, string newDir)
    {
        if (string.Equals(Path.GetFullPath(oldDir), Path.GetFullPath(newDir), StringComparison.OrdinalIgnoreCase)
            || !Directory.Exists(oldDir) || Path.Exists(newDir)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(newDir))!);
        try
        {
            Directory.Move(oldDir, newDir);
            AppLog.Info($"Данные перенесены из {oldDir} в {newDir}");
            return;
        }
        catch (IOException) { }
        var tmp = newDir + ".partial";
        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
        try { CopyDir(oldDir, tmp); }
        catch { try { Directory.Delete(tmp, true); } catch (IOException) { } throw; }
        Directory.Move(tmp, newDir);
        try { Directory.Move(oldDir, oldDir + ".moved"); } catch (IOException) { }
        AppLog.Info($"Данные скопированы из {oldDir} в {newDir}");
    }

    public static void CopyDir(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var f in Directory.EnumerateFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)));
        foreach (var d in Directory.EnumerateDirectories(from)) CopyDir(d, Path.Combine(to, Path.GetFileName(d)));
    }
}
