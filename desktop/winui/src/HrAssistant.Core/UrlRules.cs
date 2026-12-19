namespace HrAssistant.Core;

public static class UrlRules
{
    /// <summary>
    /// Адрес сервера: https, либо http только для localhost (разработка). Возвращает адрес без
    /// завершающего «/», пустая строка — работа на этом компьютере. Ошибка — текст для пользователя.
    /// </summary>
    public static string ValidateServerUrl(string raw)
    {
        raw = raw.Trim();
        if (raw.Length == 0) return "";
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var url)) throw new UserError("Неверный адрес сервера");
        var local = url.Host is "localhost" or "127.0.0.1";
        if (url.Scheme == Uri.UriSchemeHttps) { }
        else if (url.Scheme == Uri.UriSchemeHttp && local) { }
        else throw new UserError("Адрес сервера должен начинаться с https://");
        if (string.IsNullOrEmpty(url.Host) || url.UserInfo.Length > 0) throw new UserError("Неверный адрес сервера");
        var origin = url.GetLeftPart(UriPartial.Authority);
        return origin + url.AbsolutePath.TrimEnd('/');
    }

    public static bool SameOrigin(Uri a, Uri b) =>
        a.Scheme == b.Scheme && string.Equals(a.Host, b.Host, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port;

    /// <summary>Прокси: http:// или socks5:// с хостом и портом, без логина и пароля в адресе.</summary>
    public static string ValidateProxy(string raw)
    {
        // Uri не знает порт по умолчанию для socks5 и вернёт -1, если порт не указан.
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var url)) throw new UserError("неверный адрес прокси");
        if (url.Scheme is not ("http" or "socks5"))
            throw new UserError("адрес прокси должен начинаться с http:// или socks5://");
        var explicitPort = HasExplicitPort(raw.Trim());
        if (string.IsNullOrEmpty(url.Host) || !explicitPort) throw new UserError("в адресе прокси нужны хост и порт");
        if (url.UserInfo.Length > 0) throw new UserError("логин и пароль прокси в адресе не поддерживаются");
        return $"{url.Scheme}://{url.Host}:{url.Port}";
    }

    private static bool HasExplicitPort(string raw)
    {
        var rest = raw[(raw.IndexOf("://", StringComparison.Ordinal) + 3)..];
        var end = rest.IndexOfAny(['/', '?', '#']);
        var authority = end < 0 ? rest : rest[..end];
        authority = authority[(authority.LastIndexOf('@') + 1)..];
        var colon = authority.LastIndexOf(':');
        return colon >= 0 && colon > authority.LastIndexOf(']') && colon < authority.Length - 1;
    }
}

/// <summary>Ошибка, текст которой показывается пользователю как есть.</summary>
public sealed class UserError : Exception
{
    public UserError(string message) : base(message) { }
    public UserError() { }
    public UserError(string message, Exception inner) : base(message, inner) { }
}
