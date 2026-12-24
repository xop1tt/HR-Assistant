using System.Text.Json;
using System.Text.Json.Serialization;

namespace HrAssistant.Core;

/// <summary>Канал обновлений. Стабильный — по умолчанию, на бету пользователь переходит только сам.</summary>
[JsonConverter(typeof(JsonStringEnumConverter<Channel>))]
public enum Channel
{
    [JsonStringEnumMemberName("stable")] Stable,
    [JsonStringEnumMemberName("beta")] Beta,
}

public static class ChannelExtensions
{
    public static string Id(this Channel c) => c == Channel.Beta ? "beta" : "stable";

    public static Channel? Parse(string? s) => s?.Trim().ToLowerInvariant() switch
    {
        "stable" => Channel.Stable,
        "beta" => Channel.Beta,
        _ => null,
    };
}

/// <summary>Настройки программы (settings.json в папке настроек, тот же формат, что у версии на Tauri).</summary>
public sealed record Settings
{
    /// <summary>Адрес сервера компании; пусто — работа на этом компьютере.</summary>
    public string ServerUrl { get; set; } = "";
    public Channel Channel { get; set; } = Channel.Stable;
    public bool AutoDownload { get; set; } = true;
    /// <summary>Ставить скачанное обновление, не спрашивая: при запуске, в простое и при закрытии программы.</summary>
    public bool AutoInstall { get; set; } = true;
    /// <summary>При каждом запуске сначала проверять обновления, потом открывать рабочее место (как Steam и Discord).</summary>
    public bool CheckOnStart { get; set; } = true;
}

/// <summary>Чтение и запись settings.json. Неверный или отсутствующий файл — настройки по умолчанию.</summary>
public static class SettingsStore
{
    public static Settings Load(string path)
    {
        try
        {
            var bytes = File.ReadAllBytes(path);
            return JsonSerializer.Deserialize(bytes, CoreJson.Default.Settings) ?? new Settings();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return new Settings();
        }
    }

    /// <summary>Записать атомарно: во временный файл и переименовать.</summary>
    public static void Save(string path, Settings s)
    {
        var dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var tmp = path + ".tmp";
        File.WriteAllBytes(tmp, JsonSerializer.SerializeToUtf8Bytes(s, CoreJson.Pretty.Settings));
        File.Move(tmp, path, overwrite: true);
    }
}
