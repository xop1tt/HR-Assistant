using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using HrAssistant.Core;

namespace HrAssistant.Core.Tests;

public class RulesTests
{
    private static SemVer V(string s) => SemVer.Parse(s);

    [Fact]
    public void Stable_channel_never_takes_beta()
    {
        Assert.True(UpdateRules.Accept(Channel.Stable, V("0.2.0"), V("0.2.1")));
        Assert.False(UpdateRules.Accept(Channel.Stable, V("0.2.0"), V("0.3.0-beta.1")));
        Assert.False(UpdateRules.Accept(Channel.Stable, V("0.2.0"), V("0.2.0")));
        Assert.False(UpdateRules.Accept(Channel.Stable, V("0.2.0"), V("0.1.9")));
    }

    [Fact]
    public void Beta_channel_takes_newer_beta_and_stable()
    {
        Assert.True(UpdateRules.Accept(Channel.Beta, V("0.2.0"), V("0.3.0-beta.1")));
        Assert.True(UpdateRules.Accept(Channel.Beta, V("0.3.0-beta.1"), V("0.3.0-beta.2")));
        Assert.True(UpdateRules.Accept(Channel.Beta, V("0.3.0-beta.2"), V("0.3.0")));
        Assert.False(UpdateRules.Accept(Channel.Beta, V("0.3.0"), V("0.3.0-beta.9")));
        Assert.True(UpdateRules.Accept(Channel.Beta, V("0.3.0-beta.9"), V("0.3.0-beta.10")));
    }

    [Theory]
    [InlineData("1.0.0-alpha", "1.0.0-alpha.1")]
    [InlineData("1.0.0-alpha.1", "1.0.0-alpha.beta")]
    [InlineData("1.0.0-alpha.beta", "1.0.0-beta")]
    [InlineData("1.0.0-beta", "1.0.0-beta.2")]
    [InlineData("1.0.0-beta.2", "1.0.0-beta.11")]
    [InlineData("1.0.0-beta.11", "1.0.0-rc.1")]
    [InlineData("1.0.0-rc.1", "1.0.0")]
    [InlineData("1.9.0", "1.10.0")]
    public void Semver_precedence(string lower, string higher) => Assert.True(V(lower) < V(higher));

    [Theory]
    [InlineData("1.0")]
    [InlineData("01.0.0")]
    [InlineData("1.0.0-")]
    [InlineData("1.0.0-beta.01")]
    [InlineData("v1.0.0")]
    [InlineData("")]
    public void Semver_rejects_invalid(string s) => Assert.False(SemVer.TryParse(s, out _));

    [Fact]
    public void Semver_ignores_build_metadata() => Assert.Equal(V("1.0.0+abc"), V("1.0.0"));

    [Fact]
    public void Default_settings_are_stable_with_auto_download()
    {
        var s = JsonSerializer.Deserialize("{}", CoreJson.Default.Settings)!;
        Assert.Equal(Channel.Stable, s.Channel);
        Assert.True(s.AutoDownload);
        Assert.Equal(new Settings(), s);
    }

    [Fact]
    public void Settings_file_of_tauri_version_is_read_and_written_in_same_format()
    {
        var dir = Directory.CreateTempSubdirectory("hra-settings").FullName;
        var path = Path.Combine(dir, "settings.json");
        File.WriteAllText(path, """{ "server_url": "https://hr.corp.ru", "channel": "beta", "auto_download": false, "auto_install": true }""");
        var s = SettingsStore.Load(path);
        Assert.Equal(new Settings { ServerUrl = "https://hr.corp.ru", Channel = Channel.Beta, AutoDownload = false }, s);
        SettingsStore.Save(path, s with { Channel = Channel.Stable });
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        Assert.Equal("stable", doc.RootElement.GetProperty("channel").GetString());
        Assert.Equal("https://hr.corp.ru", doc.RootElement.GetProperty("server_url").GetString());
        Assert.False(doc.RootElement.GetProperty("auto_download").GetBoolean());
        File.WriteAllText(path, "не json");
        Assert.Equal(new Settings(), SettingsStore.Load(path));
        Directory.Delete(dir, true);
    }

    [Fact]
    public void Server_url_validation()
    {
        Assert.Equal("https://hr.example.ru", UrlRules.ValidateServerUrl("https://hr.example.ru/"));
        Assert.Equal("https://hr.example.ru:8443/app", UrlRules.ValidateServerUrl(" https://hr.example.ru:8443/app/ "));
        Assert.Equal("http://localhost:5173", UrlRules.ValidateServerUrl("http://localhost:5173"));
        Assert.Throws<UserError>(() => UrlRules.ValidateServerUrl("http://hr.example.ru"));
        Assert.Throws<UserError>(() => UrlRules.ValidateServerUrl("https://user:pw@hr.example.ru"));
        Assert.Throws<UserError>(() => UrlRules.ValidateServerUrl("file:///etc/passwd"));
        Assert.Throws<UserError>(() => UrlRules.ValidateServerUrl("hr.example.ru"));
        Assert.Equal("", UrlRules.ValidateServerUrl(""));
    }

    [Fact]
    public void Proxy_validation()
    {
        Assert.Equal("socks5://10.0.0.1:1080", UrlRules.ValidateProxy("socks5://10.0.0.1:1080/"));
        Assert.Equal("http://proxy.corp.ru:3128", UrlRules.ValidateProxy("http://proxy.corp.ru:3128"));
        Assert.Throws<UserError>(() => UrlRules.ValidateProxy("http://proxy"));
        Assert.Throws<UserError>(() => UrlRules.ValidateProxy("http://u:p@proxy:3128"));
        Assert.Throws<UserError>(() => UrlRules.ValidateProxy("https://proxy:3128"));
    }

    private static Asset A(string url, string sha, ulong size) => new() { Url = url, Sha256 = sha, Size = size };
    private const string Prefix = UpdateRules.DownloadPrefix;

    [Fact]
    public void Assets_only_from_this_repo_releases()
    {
        var sha = new string('a', 64);
        var ok = $"{Prefix}v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe";
        Assert.Equal("HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe", UpdateRules.CheckAsset(A(ok, sha, 10), Prefix));
        foreach (var url in new[]
        {
            "https://github.com/someone/HR-Assistant/releases/download/v1.0.0/x.exe",
            "http://github.com/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe",
            "https://github.com.evil.ru/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe",
            $"{Prefix}v1.0.0/../../x.exe",
            $"{Prefix}v1.0.0/x.exe?y=1",
            $"{Prefix}x.exe",
            $"{Prefix}v1.0.0/a b.exe",
        })
        {
            Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, sha, 10), Prefix));
        }
    }

    [Fact]
    public void Assets_need_sha256_and_size()
    {
        var url = $"{Prefix}v1.0.0/x.exe";
        Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, "", 10), Prefix));
        Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, new string('A', 64), 10), Prefix));
        Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, new string('a', 63), 10), Prefix));
        Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, new string('a', 64), 0), Prefix));
        Assert.Throws<UserError>(() => UpdateRules.CheckAsset(A(url, new string('a', 64), UpdateRules.MaxInstaller + 1), Prefix));
    }

    [Fact]
    public void Manifest_parses_release_format()
    {
        var m = JsonSerializer.Deserialize("""
            {"version":"0.2.0-beta.1","notes":"n","pub_date":"2026-12-09T00:00:00Z",
             "platforms":{"windows-x86_64":{"url":"u","sha256":"s","size":1}}}
            """, CoreJson.Default.Manifest)!;
        Assert.Equal("0.2.0-beta.1", m.Version);
        Assert.Equal("2026-12-09T00:00:00Z", m.PubDate);
        Assert.Equal(1UL, m.Platforms["windows-x86_64"].Size);
        var empty = JsonSerializer.Deserialize("""{"version":"0.0.0"}""", CoreJson.Default.Manifest)!;
        Assert.Empty(empty.Platforms);
    }

    [Fact]
    public void Update_mode_follows_policy_and_install_location()
    {
        Assert.Equal(UpdateMode.Auto, UpdateRules.Mode(Policy.Empty, true));
        Assert.Equal(UpdateMode.Notify, UpdateRules.Mode(Policy.Empty, false));
        Assert.Equal(UpdateMode.Off, UpdateRules.Mode(new Policy { UpdatesEnabled = false }, true));
        Assert.Equal(UpdateMode.Notify, UpdateRules.Mode(new Policy { UpdatesEnabled = true }, false));
    }

    [Fact]
    public void Policy_values_override_and_lock_settings()
    {
        var p = new Policy { ServerUrl = "https://hr.corp.ru", UpdateChannel = Channel.Stable, AutoInstall = false };
        var s = DesktopController.Enforce(new Settings { Channel = Channel.Beta }, p);
        Assert.Equal("https://hr.corp.ru", s.ServerUrl);
        Assert.Equal(Channel.Stable, s.Channel);
        Assert.False(s.AutoInstall);
        Assert.True(s.AutoDownload); // не заданное политикой остаётся у пользователя
        DesktopController.CheckLocked(s with { AutoDownload = false }, p);
        Assert.Equal("Эту настройку задаёт администратор компании",
            Assert.Throws<UserError>(() => DesktopController.CheckLocked(s with { Channel = Channel.Beta }, p)).Message);
        Assert.Throws<UserError>(() => DesktopController.CheckLocked(s with { ServerUrl = "" }, p));
    }

    [Fact]
    public async Task Download_checks_size_and_sha256()
    {
        var body = Encoding.UTF8.GetBytes("установщик");
        var sha = Convert.ToHexStringLower(SHA256.HashData(body));
        var dir = Path.Combine(Path.GetTempPath(), $"hra-dl-{Guid.NewGuid():N}");
        using var client = new HttpClient(new StubHandler(body));
        var asset = new Asset { Url = "https://x/v1/a.exe", Sha256 = sha, Size = (ulong)body.Length };
        var path = await UpdateRules.DownloadVerified(client, asset, dir, "a.exe", (_, _) => { });
        Assert.Equal(body, File.ReadAllBytes(path));
        var bad = asset with { Sha256 = new string('0', 64) };
        await Assert.ThrowsAsync<UserError>(() => UpdateRules.DownloadVerified(client, bad, dir, "a.exe", (_, _) => { }));
        Assert.Empty(Directory.GetFiles(dir));
        var big = asset with { Size = (ulong)body.Length + 1 };
        await Assert.ThrowsAsync<UserError>(() => UpdateRules.DownloadVerified(client, big, dir, "a.exe", (_, _) => { }));
        Directory.Delete(dir, true);
    }

    [Fact]
    public async Task Https_only_client_refuses_http()
    {
        using var c = UpdateRules.CreateClient(null, "t", httpsOnly: true, TimeSpan.FromSeconds(5));
        await Assert.ThrowsAsync<UserError>(() => c.GetAsync("http://127.0.0.1:1/"));
    }

    [Fact]
    public void Sha256_hex() =>
        Assert.Equal("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            Convert.ToHexStringLower(SHA256.HashData("abc"u8)));

    internal sealed class StubHandler(byte[] body) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new ByteArrayContent(body), RequestMessage = request });
    }
}
