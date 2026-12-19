using System.Text;
using HrAssistant.Core;

namespace HrAssistant.Core.Tests;

public class PolicyTests
{
    private static (Policy, List<string>) Parse(string json) => Policy.ParseJson(Encoding.UTF8.GetBytes(json));

    [Fact]
    public void Json_policy_parses_and_validates()
    {
        var (p, bad) = Parse("""
            {"server_url":"https://hr.corp.ru/","update_channel":"stable","updates_enabled":false,
             "proxy_url":"http://proxy.corp.ru:3128","unknown":1}
            """);
        Assert.Empty(bad);
        var (v, problems) = p.Validated();
        Assert.Empty(problems);
        Assert.Equal("https://hr.corp.ru", v.ServerUrl);
        Assert.Equal(Channel.Stable, v.UpdateChannel);
        Assert.False(v.UpdatesEnabled);
        Assert.Equal("http://proxy.corp.ru:3128", v.ProxyUrl);
        Assert.Equal(new Locked(true, true, true, false, false, true), v.Locked);
    }

    [Fact]
    public void Example_policy_from_docs_is_valid()
    {
        var (p, bad) = Policy.ParseJson(File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "policy.example.json")));
        var (v, problems) = p.Validated();
        Assert.Empty(bad);
        Assert.Empty(problems);
        Assert.Equal(new Locked(true, true, true, true, true, true), v.Locked);
    }

    [Fact]
    public void Empty_server_url_means_local_only()
    {
        var (v, problems) = Parse("""{"server_url":""}""").Item1.Validated();
        Assert.Empty(problems);
        Assert.Equal("", v.ServerUrl);
        Assert.True(v.Locked.ServerUrl);
    }

    [Fact]
    public void Bad_values_are_dropped()
    {
        var (v, problems) = Parse("""{"server_url":"http://hr.corp.ru","proxy_url":"ftp://x:1"}""").Item1.Validated();
        Assert.Equal(2, problems.Count);
        Assert.True(v.IsEmpty);
        // Неверный тип одного параметра не отменяет остальные.
        var (p, bad) = Parse("""{"auto_install":"no","update_channel":"Beta","updates_enabled":1}""");
        Assert.Equal(2, bad.Count);
        Assert.Equal(Channel.Beta, p.UpdateChannel);
        Assert.Null(p.AutoInstall);
        Assert.Throws<UserError>(() => Parse("[1]"));
    }

    [Fact]
    public void First_source_wins_and_file_is_last()
    {
        var a = new Policy { UpdateChannel = Channel.Stable }.FillFrom(new Policy { UpdateChannel = Channel.Beta, AutoInstall = false });
        Assert.Equal(Channel.Stable, a.UpdateChannel);
        Assert.False(a.AutoInstall);

        var dir = Directory.CreateTempSubdirectory("hra-policy").FullName;
        var file = Path.Combine(dir, "policy.json");
        File.WriteAllText(file, """{"update_channel":"beta","auto_download":false,"proxy_url":"bad"}""");
        var (p, sources, problems) = Policy.Load(
            [("HKLM", new Policy { UpdateChannel = Channel.Stable }), ("HKCU", Policy.Empty)], file);
        Assert.Equal(["HKLM", file], sources);
        Assert.Equal(Channel.Stable, p.UpdateChannel);
        Assert.False(p.AutoDownload);
        Assert.Null(p.ProxyUrl);
        Assert.Single(problems);
        var (none, src, probs) = Policy.Load([], Path.Combine(dir, "нет.json"));
        Assert.True(none.IsEmpty);
        Assert.Empty(src);
        Assert.Empty(probs);
        Directory.Delete(dir, true);
    }

    [Fact]
    public void Registry_values_map_like_admx()
    {
        var strings = new Dictionary<string, string> { ["ServerUrl"] = " https://hr.corp.ru ", ["UpdateChannel"] = "BETA", ["ProxyUrl"] = "" };
        var dwords = new Dictionary<string, int> { ["UpdatesEnabled"] = 1, ["AutoInstall"] = 0 };
        var p = Policy.FromRegistry(n => strings.GetValueOrDefault(n), n => dwords.TryGetValue(n, out var v) ? v : null);
        Assert.Equal("https://hr.corp.ru", p.ServerUrl);
        Assert.Equal(Channel.Beta, p.UpdateChannel);
        Assert.True(p.UpdatesEnabled);
        Assert.False(p.AutoInstall);
        Assert.Null(p.AutoDownload);
        Assert.Null(p.ProxyUrl);
    }
}
