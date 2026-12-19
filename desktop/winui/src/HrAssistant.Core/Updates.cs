using System.Net;
using System.Security.Cryptography;
using System.Text.Json;

namespace HrAssistant.Core;

/// <summary>Манифест канала (update.json релиза, см. scripts/release/desktop_manifest.py).</summary>
public sealed record Manifest
{
    public string Version { get; set; } = "";
    public string? Notes { get; set; }
    public string? PubDate { get; set; }
    public Dictionary<string, Asset> Platforms { get; set; } = [];
}

public sealed record Asset
{
    public string Url { get; set; } = "";
    public string Sha256 { get; set; } = "";
    public ulong Size { get; set; }
}

/// <summary>Как программа обновляется: сама, только сообщает о новой версии или не обращается за обновлениями.</summary>
public enum UpdateMode { Auto, Notify, Off }

/// <summary>
/// Правила обновлений: манифест канала с GitHub Pages, установщик только из GitHub Releases этого
/// репозитория и только по HTTPS, сверка размера и SHA-256. Цифровой подписи обновлений нет:
/// целостность держится на учётной записи GitHub и HTTPS (docs/RELEASING.md). В стабильном канале
/// бета-версии отклоняются, даже если их подсунут в манифест.
/// </summary>
public static class UpdateRules
{
    public const string ManifestUrl = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
    public const string DownloadPrefix = "https://github.com/xop1tt/HR-Assistant/releases/download/";
    /// <summary>Платформа в манифесте: программа выпускается только для Windows x64.</summary>
    public const string Platform = "windows-x86_64";
    public const int MaxManifest = 1024 * 1024;
    public const ulong MaxInstaller = 600UL * 1024 * 1024;

    /// <summary>Режим обновлений: выключены политикой; только уведомления, если файлы программы недоступны
    /// пользователю для записи (установка на компьютер, MSI); иначе — сами.</summary>
    public static UpdateMode Mode(Policy policy, bool installWritable) =>
        policy.UpdatesEnabled == false ? UpdateMode.Off : !installWritable ? UpdateMode.Notify : UpdateMode.Auto;

    /// <summary>Только новее текущей, а в стабильном канале — только стабильные версии.</summary>
    public static bool Accept(Channel channel, SemVer current, SemVer update) =>
        update > current && (channel == Channel.Beta || !update.IsPrerelease);

    /// <summary>Проверка записи манифеста до скачивания. Возвращает имя файла.</summary>
    public static string CheckAsset(Asset asset, string prefix)
    {
        static UserError Bad(string what) => new($"Манифест обновления отклонён: {what}");
        if (!asset.Url.StartsWith(prefix, StringComparison.Ordinal)) throw Bad("файл не из релизов GitHub этого репозитория");
        var rest = asset.Url[prefix.Length..];
        if (!Uri.TryCreate(asset.Url, UriKind.Absolute, out _) || rest.Contains("..", StringComparison.Ordinal)
            || rest.Contains('?', StringComparison.Ordinal) || rest.Contains('#', StringComparison.Ordinal))
            throw Bad("неверный адрес файла");
        var name = rest[(rest.LastIndexOf('/') + 1)..];
        var nameOk = name.Length is > 0 and <= 128 && name[0] != '.'
            && name.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-');
        if (!nameOk || rest.Count(c => c == '/') != 1) throw Bad("неверное имя файла");
        if (asset.Sha256.Length != 64 || !asset.Sha256.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f'))
            throw Bad("нет контрольной суммы SHA-256");
        if (asset.Size == 0 || asset.Size > MaxInstaller) throw Bad("неверный размер файла");
        return name;
    }

    public static async Task<Manifest> FetchManifest(HttpClient client, string url, CancellationToken ct = default)
    {
        using var resp = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
        resp.EnsureSuccessStatusCode();
        await using var s = await resp.Content.ReadAsStreamAsync(ct);
        var buf = new MemoryStream();
        var chunk = new byte[64 * 1024];
        int n;
        while ((n = await s.ReadAsync(chunk, ct)) > 0)
        {
            buf.Write(chunk, 0, n);
            if (buf.Length > MaxManifest) throw new UserError("манифест слишком большой");
        }
        try
        {
            return JsonSerializer.Deserialize(buf.ToArray(), CoreJson.Default.Manifest) ?? throw new UserError("неверный манифест");
        }
        catch (JsonException e)
        {
            throw new UserError($"неверный манифест: {e.Message}");
        }
    }

    /// <summary>Скачать файл в dir/name, сверяя размер и SHA-256. Неполный или чужой файл удаляется.</summary>
    public static async Task<string> DownloadVerified(HttpClient client, Asset asset, string dir, string name,
        Action<ulong, ulong> progress, CancellationToken ct = default)
    {
        try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch (IOException) { } // прежние версии не нужны
        Directory.CreateDirectory(dir);
        var part = Path.Combine(dir, name + ".part");
        var dest = Path.Combine(dir, name);
        try
        {
            using var resp = await client.GetAsync(asset.Url, HttpCompletionOption.ResponseHeadersRead, ct);
            resp.EnsureSuccessStatusCode();
            if (resp.Content.Headers.ContentLength is { } len && (ulong)len != asset.Size)
                throw new UserError("размер файла не совпадает с манифестом");
            await using var src = await resp.Content.ReadAsStreamAsync(ct);
            using var hasher = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            ulong done = 0;
            await using (var file = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16, true))
            {
                var buf = new byte[1 << 16];
                int n;
                while ((n = await src.ReadAsync(buf, ct)) > 0)
                {
                    done += (ulong)n;
                    if (done > asset.Size) throw new UserError("файл больше, чем указано в манифесте");
                    hasher.AppendData(buf, 0, n);
                    await file.WriteAsync(buf.AsMemory(0, n), ct);
                    progress(done, asset.Size);
                }
                await file.FlushAsync(ct);
            }
            if (done != asset.Size) throw new UserError("файл скачан не полностью");
            if (Convert.ToHexStringLower(hasher.GetHashAndReset()) != asset.Sha256)
                throw new UserError("контрольная сумма SHA-256 не совпала");
            File.Move(part, dest, overwrite: true);
            return dest;
        }
        catch
        {
            try { File.Delete(part); } catch (IOException) { }
            throw;
        }
    }

    /// <summary>
    /// HTTP-клиент для обновлений и проверки сервера: прокси из политики (иначе системный), только HTTPS
    /// (в том числе при переадресации GitHub на хранилище файлов), не больше 5 переадресаций.
    /// </summary>
    public static HttpClient CreateClient(string? proxyUrl, string userAgent, bool httpsOnly, TimeSpan timeout)
    {
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = true,
            MaxAutomaticRedirections = 5,
            ConnectTimeout = TimeSpan.FromSeconds(20),
            AutomaticDecompression = DecompressionMethods.All,
        };
        if (proxyUrl is not null)
        {
            handler.Proxy = new WebProxy(proxyUrl);
            handler.UseProxy = true;
        }
        HttpMessageHandler h = handler;
        if (httpsOnly) h = new HttpsOnlyHandler(handler);
        var c = new HttpClient(h) { Timeout = timeout };
        c.DefaultRequestHeaders.UserAgent.ParseAdd(userAgent);
        return c;
    }

    /// <summary>Отказ, если запрос или переадресация ушли не на HTTPS.</summary>
    private sealed class HttpsOnlyHandler(HttpMessageHandler inner) : DelegatingHandler(inner)
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri?.Scheme != Uri.UriSchemeHttps) throw new UserError("адрес не HTTPS");
            var resp = await base.SendAsync(request, ct);
            if (resp.RequestMessage?.RequestUri?.Scheme != Uri.UriSchemeHttps)
            {
                resp.Dispose();
                throw new UserError("переадресация не на HTTPS");
            }
            return resp;
        }
    }

    /// <summary>Текст ошибки вместе с причинами (сертификат, отказ в соединении, DNS и т. п.).</summary>
    public static string Describe(Exception e)
    {
        var parts = new List<string>();
        for (var x = e; x is not null; x = x.InnerException)
        {
            var t = x is TaskCanceledException ? "превышено время ожидания" : x.Message;
            if (!parts.Any(p => p.Contains(t, StringComparison.Ordinal))) parts.Add(t);
        }
        return string.Join(": ", parts);
    }
}
