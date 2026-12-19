using System.Text.Json;

namespace HrAssistant.Core;

/// <summary>
/// Политика администратора: централизованная настройка программы в компании.
/// Источники (первое найденное значение каждого параметра побеждает):
/// 1. реестр HKLM\SOFTWARE\Policies\HR Assistant (групповая политика на компьютер);
/// 2. реестр HKCU\SOFTWARE\Policies\HR Assistant (на пользователя);
/// 3. файл %ProgramData%\HR Assistant\policy.json.
/// Каждый заданный параметр обязателен: пользователь видит его, но изменить не может.
/// Неверное значение пропускается и записывается в журнал. Параметры — в docs/ADMIN.md.
/// </summary>
public sealed record Policy
{
    /// <summary>Адрес сервера компании. Пустая строка — только на этом компьютере.</summary>
    public string? ServerUrl { get; init; }
    public Channel? UpdateChannel { get; init; }
    /// <summary>false — программа вообще не обращается за обновлениями (их ставит администратор).</summary>
    public bool? UpdatesEnabled { get; init; }
    public bool? AutoDownload { get; init; }
    public bool? AutoInstall { get; init; }
    /// <summary>Прокси: http://хост:порт или socks5://хост:порт.</summary>
    public string? ProxyUrl { get; init; }

    public static Policy Empty { get; } = new();

    public bool IsEmpty => this == Empty;

    public Locked Locked => new(ServerUrl is not null, UpdateChannel is not null, UpdatesEnabled is not null,
        AutoDownload is not null, AutoInstall is not null, ProxyUrl is not null);

    /// <summary>Дополнить незаданные параметры значениями из other (у this приоритет).</summary>
    public Policy FillFrom(Policy other) => new()
    {
        ServerUrl = ServerUrl ?? other.ServerUrl,
        UpdateChannel = UpdateChannel ?? other.UpdateChannel,
        UpdatesEnabled = UpdatesEnabled ?? other.UpdatesEnabled,
        AutoDownload = AutoDownload ?? other.AutoDownload,
        AutoInstall = AutoInstall ?? other.AutoInstall,
        ProxyUrl = ProxyUrl ?? other.ProxyUrl,
    };

    /// <summary>Проверить значения: неверные отбрасываются, причины — для журнала.</summary>
    public (Policy Policy, List<string> Problems) Validated()
    {
        var problems = new List<string>();
        var p = this;
        if (ServerUrl is { } url)
        {
            try { p = p with { ServerUrl = UrlRules.ValidateServerUrl(url) }; }
            catch (UserError e) { problems.Add($"ServerUrl «{url}» пропущен: {e.Message}"); p = p with { ServerUrl = null }; }
        }
        if (ProxyUrl is { } proxy)
        {
            try { p = p with { ProxyUrl = UrlRules.ValidateProxy(proxy) }; }
            catch (UserError e) { problems.Add($"ProxyUrl пропущен: {e.Message}"); p = p with { ProxyUrl = null }; }
        }
        return (p, problems);
    }

    /// <summary>
    /// Разбор policy.json. Ключи — snake_case: server_url, update_channel, updates_enabled, auto_download,
    /// auto_install, proxy_url. Параметр неверного типа пропускается, остальные действуют.
    /// </summary>
    public static (Policy Policy, List<string> Problems) ParseJson(ReadOnlySpan<byte> bytes)
    {
        using var doc = JsonDocument.Parse(bytes.ToArray(), new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
        if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new UserError("ожидается объект JSON");
        var obj = doc.RootElement;
        var problems = new List<string>();
        string? Str(string k)
        {
            if (!obj.TryGetProperty(k, out var v) || v.ValueKind == JsonValueKind.Null) return null;
            if (v.ValueKind == JsonValueKind.String) return v.GetString()!.Trim();
            problems.Add($"{k}: нужна строка");
            return null;
        }
        bool? Bool(string k)
        {
            if (!obj.TryGetProperty(k, out var v) || v.ValueKind == JsonValueKind.Null) return null;
            if (v.ValueKind is JsonValueKind.True or JsonValueKind.False) return v.GetBoolean();
            problems.Add($"{k}: нужно true или false");
            return null;
        }
        var server = Str("server_url");
        var channelRaw = Str("update_channel");
        var proxy = Str("proxy_url");
        Channel? channel = null;
        if (channelRaw is not null)
        {
            channel = ChannelExtensions.Parse(channelRaw);
            if (channel is null) problems.Add("update_channel: нужно stable или beta");
        }
        var policy = new Policy
        {
            ServerUrl = server,
            UpdateChannel = channel,
            UpdatesEnabled = Bool("updates_enabled"),
            AutoDownload = Bool("auto_download"),
            AutoInstall = Bool("auto_install"),
            ProxyUrl = string.IsNullOrEmpty(proxy) ? null : proxy,
        };
        return (policy, problems);
    }

    /// <summary>Политика из значений реестра (имена — как в ADMX: ServerUrl, UpdateChannel, UpdatesEnabled…).</summary>
    public static Policy FromRegistry(Func<string, string?> getString, Func<string, int?> getDword)
    {
        string? S(string n) => getString(n)?.Trim();
        bool? B(string n) => getDword(n) is { } v ? v != 0 : null;
        var proxy = S("ProxyUrl");
        return new Policy
        {
            ServerUrl = S("ServerUrl"),
            UpdateChannel = ChannelExtensions.Parse(S("UpdateChannel")),
            UpdatesEnabled = B("UpdatesEnabled"),
            AutoDownload = B("AutoDownload"),
            AutoInstall = B("AutoInstall"),
            ProxyUrl = string.IsNullOrEmpty(proxy) ? null : proxy,
        };
    }

    public static string FilePath()
    {
        var pd = Environment.GetEnvironmentVariable("ProgramData");
        if (string.IsNullOrEmpty(pd)) pd = @"C:\ProgramData";
        return Path.Combine(pd, "HR Assistant", "policy.json");
    }

    /// <summary>
    /// Прочитать политику: registry — источники реестра по порядку (имя и политика), затем policy.json.
    /// Возвращает политику, откуда она взята и замечания для журнала.
    /// </summary>
    public static (Policy Policy, List<string> Sources, List<string> Problems) Load(
        IEnumerable<(string Name, Policy Policy)> registry, string? jsonPath = null)
    {
        var policy = Empty;
        var sources = new List<string>();
        var problems = new List<string>();
        foreach (var (name, p) in registry)
        {
            if (p.IsEmpty) continue;
            sources.Add(name);
            policy = policy.FillFrom(p);
        }
        var path = jsonPath ?? FilePath();
        try
        {
            var bytes = File.ReadAllBytes(path);
            var (p, bad) = ParseJson(bytes);
            sources.Add(path);
            problems.AddRange(bad.Select(b => $"{path}: {b}"));
            policy = policy.FillFrom(p);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or UserError)
        {
            problems.Add($"{path} не прочитан: {e.Message}");
        }
        var (valid, more) = policy.Validated();
        problems.AddRange(more);
        return (valid, sources, problems);
    }
}

/// <summary>Какие настройки заданы политикой (интерфейс показывает их недоступными).</summary>
public sealed record Locked(bool ServerUrl, bool Channel, bool Updates, bool AutoDownload, bool AutoInstall, bool Proxy);
