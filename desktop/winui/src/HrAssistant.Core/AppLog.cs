using System.Text;

namespace HrAssistant.Core;

/// <summary>
/// Журнал программы для поддержки: desktop.log в папке журналов (рядом с engine.log движка).
/// Файл больше 2 МБ при запуске переименовывается в desktop.prev.log. Пароли, токены и ключи в журнал
/// не пишутся: только события программы.
/// </summary>
public static class AppLog
{
    public const long MaxSize = 2 * 1024 * 1024;
    private static readonly Lock Gate = new();
    private static StreamWriter? _file;

    public static string? Init(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, "desktop.log");
            var info = new FileInfo(path);
            if (info.Exists && info.Length > MaxSize) File.Move(path, Path.Combine(dir, "desktop.prev.log"), true);
            var fs = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
            lock (Gate)
            {
                _file?.Dispose();
                _file = new StreamWriter(fs, new UTF8Encoding(false)) { AutoFlush = true };
            }
            return path;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null; // журнал не пишется, программа работает
        }
    }

    public static void Close()
    {
        lock (Gate)
        {
            _file?.Dispose();
            _file = null;
        }
    }

    public static string Timestamp(DateTime utc) => utc.ToString("yyyy-MM-dd HH:mm:ss'Z'", System.Globalization.CultureInfo.InvariantCulture);

    public static void Write(string level, string msg)
    {
        var line = $"{Timestamp(DateTime.UtcNow)} {level} {msg}";
#if DEBUG
        Console.Error.WriteLine(line);
#endif
        lock (Gate)
        {
            try { _file?.WriteLine(line); } catch (IOException) { }
        }
    }

    public static void Info(string msg) => Write("INFO", msg);
    public static void Warn(string msg) => Write("WARN", msg);
}
