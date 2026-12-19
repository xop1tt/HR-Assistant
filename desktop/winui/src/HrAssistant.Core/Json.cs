using System.Text.Json;
using System.Text.Json.Serialization;

namespace HrAssistant.Core;

/// <summary>JSON программы: ключи в snake_case, как у прежней версии и у интерфейса (frontend/src/desktop.ts).</summary>
[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.SnakeCaseLower,
    DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    ReadCommentHandling = JsonCommentHandling.Skip,
    AllowTrailingCommas = true)]
[JsonSerializable(typeof(Settings))]
[JsonSerializable(typeof(Manifest))]
[JsonSerializable(typeof(StateOut))]
[JsonSerializable(typeof(PageMessage))]
[JsonSerializable(typeof(LocalReply))]
internal sealed partial class CoreJson : JsonSerializerContext
{
    public static CoreJson Pretty { get; } = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        WriteIndented = true,
    });
}
