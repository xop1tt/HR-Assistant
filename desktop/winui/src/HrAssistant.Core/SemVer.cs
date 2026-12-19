using System.Globalization;

namespace HrAssistant.Core;

/// <summary>Номер версии по SemVer 2.0 и порядок версий (сборочные метаданные не учитываются).</summary>
public sealed class SemVer : IComparable<SemVer>, IEquatable<SemVer>
{
    public ulong Major { get; }
    public ulong Minor { get; }
    public ulong Patch { get; }
    /// <summary>Пред-релиз («beta.3»); пусто — стабильная версия.</summary>
    public string Pre { get; }

    private SemVer(ulong major, ulong minor, ulong patch, string pre)
    {
        (Major, Minor, Patch, Pre) = (major, minor, patch, pre);
    }

    public bool IsPrerelease => Pre.Length > 0;

    public static bool TryParse(string? s, out SemVer version)
    {
        version = null!;
        if (string.IsNullOrEmpty(s)) return false;
        var plus = s.IndexOf('+', StringComparison.Ordinal);
        if (plus >= 0) s = s[..plus];
        var dash = s.IndexOf('-', StringComparison.Ordinal);
        var core = dash >= 0 ? s[..dash] : s;
        var pre = dash >= 0 ? s[(dash + 1)..] : "";
        var parts = core.Split('.');
        if (parts.Length != 3 || !parts.All(IsNumber)) return false;
        if (dash >= 0 && (pre.Length == 0 || !pre.Split('.').All(ValidPreId))) return false;
        if (!ulong.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var ma)
            || !ulong.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var mi)
            || !ulong.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var pa)) return false;
        version = new SemVer(ma, mi, pa, pre);
        return true;
    }

    public static SemVer Parse(string s) =>
        TryParse(s, out var v) ? v : throw new FormatException($"неверный номер версии: {s}");

    private static bool ValidPreId(string id) =>
        id.Length > 0 && id.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') && (!id.All(char.IsAsciiDigit) || IsNumber(id));

    /// <summary>Число без ведущих нулей (кроме самого «0»).</summary>
    private static bool IsNumber(string s) => s.Length > 0 && s.All(char.IsAsciiDigit) && (s.Length == 1 || s[0] != '0');

    public int CompareTo(SemVer? other)
    {
        if (other is null) return 1;
        var c = Major.CompareTo(other.Major);
        if (c == 0) c = Minor.CompareTo(other.Minor);
        if (c == 0) c = Patch.CompareTo(other.Patch);
        if (c != 0) return c;
        if (Pre.Length == 0) return other.Pre.Length == 0 ? 0 : 1;
        if (other.Pre.Length == 0) return -1;
        var a = Pre.Split('.');
        var b = other.Pre.Split('.');
        for (var i = 0; i < Math.Min(a.Length, b.Length); i++)
        {
            var an = a[i].All(char.IsAsciiDigit);
            var bn = b[i].All(char.IsAsciiDigit);
            int r;
            if (an && bn) r = a[i].Length != b[i].Length ? a[i].Length.CompareTo(b[i].Length) : string.CompareOrdinal(a[i], b[i]);
            else if (an) r = -1;
            else if (bn) r = 1;
            else r = string.CompareOrdinal(a[i], b[i]);
            if (r != 0) return r;
        }
        return a.Length.CompareTo(b.Length);
    }

    public bool Equals(SemVer? other) => other is not null && CompareTo(other) == 0;
    public override bool Equals(object? obj) => obj is SemVer v && Equals(v);
    public override int GetHashCode() => HashCode.Combine(Major, Minor, Patch, Pre);
    public override string ToString() => Pre.Length > 0 ? $"{Major}.{Minor}.{Patch}-{Pre}" : $"{Major}.{Minor}.{Patch}";

    public static bool operator >(SemVer a, SemVer b) => a.CompareTo(b) > 0;
    public static bool operator <(SemVer a, SemVer b) => a.CompareTo(b) < 0;
    public static bool operator >=(SemVer a, SemVer b) => a.CompareTo(b) >= 0;
    public static bool operator <=(SemVer a, SemVer b) => a.CompareTo(b) <= 0;
    public static bool operator ==(SemVer? a, SemVer? b) => a is null ? b is null : a.Equals(b);
    public static bool operator !=(SemVer? a, SemVer? b) => !(a == b);
}
