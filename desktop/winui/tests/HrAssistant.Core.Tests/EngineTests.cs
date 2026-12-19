using HrAssistant.Core;

namespace HrAssistant.Core.Tests;

public class EngineTests
{
    [Fact]
    public void Sqlite_url_uses_forward_slashes()
    {
        Assert.Equal("sqlite:////home/u/x/app.db", EngineProcess.SqliteUrl("/home/u/x/app.db"));
        Assert.Equal("sqlite:///C:/Users/u/AppData/x/app.db", EngineProcess.SqliteUrl(@"C:\Users\u\AppData\x\app.db"));
    }

    [Fact]
    public void Secret_key_is_created_once()
    {
        var dir = Directory.CreateTempSubdirectory("hra-key").FullName;
        var a = EngineProcess.SecretKey(dir);
        Assert.Equal(64, a.Length);
        Assert.Equal(a, EngineProcess.SecretKey(dir));
        Directory.Delete(dir, true);
    }

    [Fact]
    public void Data_moves_out_of_roaming_profile_once()
    {
        var root = Directory.CreateTempSubdirectory("hra-migrate").FullName;
        var old = Path.Combine(root, "roaming", "local");
        var @new = Path.Combine(root, "localappdata", "local");
        Directory.CreateDirectory(Path.Combine(old, "files", "org"));
        File.WriteAllText(Path.Combine(old, "app.db"), "db");
        File.WriteAllText(Path.Combine(old, "files", "org", "r1"), "cv");
        EngineProcess.MigrateDir(old, @new);
        Assert.Equal("db", File.ReadAllText(Path.Combine(@new, "app.db")));
        Assert.Equal("cv", File.ReadAllText(Path.Combine(@new, "files", "org", "r1")));
        Assert.False(Directory.Exists(old));
        // Повторно ничего не делает, новая папка не перезаписывается.
        Directory.CreateDirectory(old);
        File.WriteAllText(Path.Combine(old, "app.db"), "other");
        EngineProcess.MigrateDir(old, @new);
        Assert.Equal("db", File.ReadAllText(Path.Combine(@new, "app.db")));
        // Копия (как при другом диске) тоже переносит всё.
        var copy = Path.Combine(root, "copy");
        EngineProcess.CopyDir(@new, copy);
        Assert.Equal("cv", File.ReadAllText(Path.Combine(copy, "files", "org", "r1")));
        Directory.Delete(root, true);
    }

    [Fact]
    public void Tokens_differ() => Assert.NotEqual(EngineProcess.RandomHex(32), EngineProcess.RandomHex(32));

    [Fact]
    public void Log_tail_returns_last_lines()
    {
        var f = Path.GetTempFileName();
        File.WriteAllLines(f, Enumerable.Range(1, 20).Select(i => $"строка {i}"));
        Assert.Equal(string.Join("\n", Enumerable.Range(15, 6).Select(i => $"строка {i}")), EngineProcess.LogTail(f));
        File.Delete(f);
        Assert.Equal("", EngineProcess.LogTail(f));
    }

    [Fact]
    public void Missing_engine_is_reported()
    {
        var root = Directory.CreateTempSubdirectory("hra-noengine").FullName;
        var paths = new AppPaths(Path.Combine(root, "r"), Path.Combine(root, "l"));
        var e = Assert.Throws<UserError>(() => EngineProcess.Start(Path.Combine(root, "engine"), paths, "1.0.0", null));
        Assert.Contains("нет локального движка", e.Message);
        Directory.Delete(root, true);
    }

    [Fact]
    public void Log_writes_and_rotates()
    {
        var dir = Directory.CreateTempSubdirectory("hra-log").FullName;
        File.WriteAllBytes(Path.Combine(dir, "desktop.log"), new byte[AppLog.MaxSize + 1]);
        var path = AppLog.Init(dir)!;
        AppLog.Info("проверка");
        AppLog.Close();
        Assert.True(File.Exists(Path.Combine(dir, "desktop.prev.log")));
        Assert.Contains("INFO проверка", File.ReadAllText(path));
        Directory.Delete(dir, true);
    }

    [Fact]
    public void Timestamp_format() =>
        Assert.Equal("2026-12-18 08:19:38Z", AppLog.Timestamp(new DateTime(2026, 12, 18, 8, 19, 38, DateTimeKind.Utc)));
}
