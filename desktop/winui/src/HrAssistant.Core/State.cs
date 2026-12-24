using System.Text.Json.Serialization;

namespace HrAssistant.Core;

[JsonConverter(typeof(JsonStringEnumConverter<Phase>))]
public enum Phase
{
    [JsonStringEnumMemberName("idle")] Idle,
    [JsonStringEnumMemberName("checking")] Checking,
    [JsonStringEnumMemberName("downloading")] Downloading,
    [JsonStringEnumMemberName("ready")] Ready,
    [JsonStringEnumMemberName("installing")] Installing,
}

public sealed record UpdateInfo(string Version, string? Notes, string? Date);

/// <summary>
/// Состояние программы для интерфейса: стартовой страницы, страницы настроек и раздела «Программа»
/// в рабочем месте (frontend/src/desktop.ts, тип DesktopState). Имена полей не менять.
/// </summary>
public sealed record StateOut
{
    public required string AppVersion { get; init; }
    public required Settings Settings { get; init; }
    public bool UpdatesSupported { get; init; }
    public string InstallLabel { get; init; } = "Установить и перезапустить";
    public Phase Phase { get; init; }
    public UpdateInfo? Available { get; init; }
    public string Error { get; init; } = "";
    public ulong? LastCheck { get; init; }
    public ulong Downloaded { get; init; }
    public ulong? Total { get; init; }
    public string? ReadyVersion { get; init; }
    /// <summary>Идёт проверка обновлений перед открытием рабочего места (стартовая страница).</summary>
    public bool StartupCheck { get; init; }
    public string ServerError { get; init; } = "";
    public bool Connecting { get; init; }
    /// <summary>local — работа на этом компьютере, server — сервер компании.</summary>
    public string Mode { get; init; } = "local";
    public bool LocalAvailable { get; init; }
    [JsonConverter(typeof(JsonStringEnumConverter<UpdateModeOut>))]
    public UpdateModeOut UpdateMode { get; init; }
    public required Locked Locked { get; init; }
    public bool Managed { get; init; }
    public string LogDir { get; init; } = "";
}

/// <summary>Режим обновлений в JSON: auto, notify, off.</summary>
public enum UpdateModeOut
{
    [JsonStringEnumMemberName("auto")] Auto,
    [JsonStringEnumMemberName("notify")] Notify,
    [JsonStringEnumMemberName("off")] Off,
}

/// <summary>Сообщение интерфейсу рабочего места: window.__hraDesktopState(msg).</summary>
public sealed record PageMessage
{
    public string Type { get; init; } = "state";
    public required StateOut State { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PageReply? Reply { get; init; }
}

public sealed record PageReply(string Id, string Error);

/// <summary>
/// Ответ локальной странице программы (стартовая, настройки) через chrome.webview.postMessage:
/// на команду (id) или событие update-state (event).
/// </summary>
public sealed record LocalReply
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Id { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Event { get; init; }
    public string Error { get; init; } = "";
    public StateOut? State { get; init; }
}
