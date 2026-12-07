using System.Text.Json.Nodes;
using Anemo.Desktop.Core.CodeJobs;
using Anemo.Desktop.Core.Commands;
using Anemo.Desktop.Core.Control;
using Anemo.Desktop.Core.Platform;
using Anemo.Desktop.Core.Protocol;
using Anemo.Desktop.Core.Storage;
using Anemo.Desktop.Tests.Fakes;

namespace Anemo.Desktop.Tests.CodeJobs;

/// <summary>
/// 1.13.0: OpenCode (<c>opencode</c>) engine support across <see cref="CodeEngines"/>,
/// <see cref="OpenCodeSupport"/>, <see cref="JobState"/>, <see cref="JobLaunch"/>,
/// <see cref="WindowsJobCommand"/>, <see cref="CodeJobControl"/>, and <see cref="WindowsPathSearch"/>.
/// </summary>
public sealed class OpenCodeEngineTests : IDisposable
{
    private static readonly DeviceInfo Trusted = new("dev-1", "Desk PC", "computer", "trusted");
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];

    private readonly JobsFolder _jobs = new();
    private readonly ManualTime _time = new();
    private readonly FakeProcesses _processes = new();
    private readonly FakeCodeHost _host = FakeCodeHost.WithEverything();
    private readonly CommandProcessor _processor;
    private readonly string _projects;

    public OpenCodeEngineTests()
    {
        _host.OnPath["opencode"] = @"C:\Users\me\.opencode\bin\opencode.exe";
        _projects = Path.Combine(_jobs.Root, "projects");
        Directory.CreateDirectory(Path.Combine(_projects, "anemo"));
        Settings = new DesktopSettings
        {
            Address = "https://anemo.example.com/",
            ShareCodeJobs = true,
            StartCodeJobs = true,
            CodeJobsFolder = _jobs.Jobs,
            CodeProjectsFolder = _projects,
            GitHubOwner = "essntl",
        };
        var control = new ControlState(_time, allow: true, pausedUntil: null);
        var log = new CommandLog(Path.Combine(_jobs.Root, "log"), _time);
        var jobControl = new CodeJobControl(() => Settings, _host, _processes, _time, new CodeJobControlOptions { NewIdSuffix = () => "oc13" });
        _processor = new CommandProcessor(new FakePlatform().Services, control, () => Settings, log, null, jobControl);
    }

    private DesktopSettings Settings { get; set; }

    public void Dispose() => _jobs.Dispose();

    [Fact]
    public void CodeEngines_and_WindowsPathSearch_include_OpenCode()
    {
        Assert.Equal(CodeEngines.OpenCode, CodeEngines.ParseOrDefault("opencode"));
        Assert.Contains(CodeEngines.OpenCode, CodeEngines.Available(_host));

        var dirs = WindowsPathSearch.DefaultUserBinDirs(@"C:\Local", @"C:\Users\me", @"C:\Roaming");
        Assert.Contains(@"C:\Users\me\.opencode\bin", dirs);
    }

    [Fact]
    public void OpenCodeSupport_builds_v2_and_v1_configs_without_writing_secret_tokens()
    {
        var openaiSpec = new OpenCodeProxySpec(
            "openai", "/api/code/llm-proxy/openai/v1", "super-secret-ephemeral-token",
            "openai/gpt-5.2", "GPT-5.2", 128000, 16384, true);

        var v2 = OpenCodeSupport.BuildConfigJson(openaiSpec, "https://anemo.example.com/api/code/llm-proxy/openai/v1", 2);
        Assert.DoesNotContain("super-secret-ephemeral-token", v2, StringComparison.Ordinal);
        var v2Obj = JsonNode.Parse(v2)!.AsObject();
        Assert.Equal("@opencode/ai/providers/openai-compatible", (string?)v2Obj["providers"]!["anemo"]!["package"]);
        Assert.Equal("{env:ANEMO_OPENCODE_PROXY_KEY}", (string?)v2Obj["providers"]!["anemo"]!["settings"]!["apiKey"]);
        Assert.Equal("https://anemo.example.com/api/code/llm-proxy/openai/v1", (string?)v2Obj["providers"]!["anemo"]!["settings"]!["baseURL"]);

        var anthropicSpec = openaiSpec with { Protocol = "anthropic", Path = "/api/code/llm-proxy/anthropic/v1", Vision = false };
        var v1 = OpenCodeSupport.BuildConfigJson(anthropicSpec, "https://anemo.example.com/api/code/llm-proxy/anthropic/v1", 1);
        Assert.DoesNotContain("super-secret-ephemeral-token", v1, StringComparison.Ordinal);
        var v1Obj = JsonNode.Parse(v1)!.AsObject();
        Assert.Equal("@ai-sdk/anthropic", (string?)v1Obj["provider"]!["anemo"]!["npm"]);
        Assert.Equal("{env:ANEMO_OPENCODE_PROXY_KEY}", (string?)v1Obj["provider"]!["anemo"]!["options"]!["apiKey"]);
    }

    [Fact]
    public void OpenCodeSupport_builds_v2_and_v1_arguments_and_parses_versions()
    {
        Assert.Equal(2, OpenCodeSupport.ParseMajorVersion("opencode 2.0.21"));
        Assert.Equal(1, OpenCodeSupport.ParseMajorVersion("1.4.8"));
        Assert.Equal(2, OpenCodeSupport.ParseMajorVersion("unknown"));

        var v2 = OpenCodeSupport.BuildRunArguments("ses_abc_1", "ollama/qwen3-coder:30b", "high", 2, [@"C:\jobs\1\images\1-a.png"]);
        Assert.Equal(
            ["run", "--standalone", "--format", "json", "--auto", "--thinking", "--session", "ses_abc_1", "--model", "ollama/qwen3-coder:30b#high", "--file", @"C:\jobs\1\images\1-a.png"],
            v2);

        var v1 = OpenCodeSupport.BuildRunArguments("ses_abc_1", "openai/o3#medium", null, 1);
        Assert.Equal(
            ["run", "--format", "json", "--thinking", "--session", "ses_abc_1", "--model", "openai/o3", "--variant", "medium"],
            v1);
    }

    [Fact]
    public void JobState_keeps_OpenCode_running_while_alive_and_handles_v2_text_only_exit()
    {
        var job = _jobs.Add(_time.Now.AddMinutes(-1), pid: 4242, suffix: "oc01");
        var metaPath = Path.Combine(job.Folder, JobFolder.Meta);
        var metaObj = JsonNode.Parse(File.ReadAllText(metaPath))!.AsObject();
        metaObj["engine"] = CodeEngines.OpenCode;
        File.WriteAllText(metaPath, metaObj.ToJsonString());
        job.Write("""{"type":"text","sessionID":"ses_1","part":{"text":"Intermediate text"}}""");

        var meta = JobFolder.ReadMeta(job.Folder, job.Id)!;
        _processes.Running[4242] = _time.Now.AddMinutes(-1);
        Assert.Equal(JobStates.Running, JobState.Read(job.Folder, meta, _processes, _time.Now));

        // Process exits without a final step_finish (OpenCode v2 quirk): still Done because text was emitted.
        _processes.Running.TryRemove(4242, out _);
        Assert.Equal(JobStates.Done, JobState.Read(job.Folder, meta, _processes, _time.Now));

        // An error event marks it Failed after exit.
        job.Write("""{"type":"error","sessionID":"ses_1","error":{"name":"APIError","data":{"message":"429"}}}""");
        Assert.Equal(JobStates.Failed, JobState.Read(job.Folder, meta, _processes, _time.Now));
    }

    [Fact]
    public async Task Start_with_Anemo_proxy_writes_config_without_token_and_passes_token_in_env()
    {
        _host.Answer = run => run.Arguments.SequenceEqual(["--version"])
            ? new ToolResult(0, "2.0.21\n", "")
            : new ToolResult(0, "", "");

        var outcome = await RunAsync("code_start", new JsonObject
        {
            ["engine"] = "opencode",
            ["project"] = "anemo",
            ["prompt"] = "Add endpoint",
            ["model"] = "anemo/openai/gpt-5.2",
            ["effort"] = "high",
            ["resume_session"] = "ses_prev_1",
            ["images"] = new JsonArray
            {
                new JsonObject { ["name"] = "1-ui.png", ["data"] = Convert.ToBase64String(Png) },
            },
            ["opencode_proxy"] = new JsonObject
            {
                ["protocol"] = "openai",
                ["path"] = "/api/code/llm-proxy/openai/v1",
                ["token"] = "ephemeral-token-value-1234567890",
                ["model_id"] = "openai/gpt-5.2",
                ["display_name"] = "GPT-5.2",
                ["context_limit"] = 200000,
                ["output_limit"] = 32768,
                ["vision"] = true,
            },
        });

        Assert.True(outcome.Ok, outcome.Error);

        var launch = Assert.Single(_host.Launches);
        Assert.True(launch.IsOpenCode);
        Assert.False(launch.Input);
        Assert.Equal(2, launch.OpenCodeMajorVersion);
        Assert.Equal("ephemeral-token-value-1234567890", launch.OpenCodeProxyToken);
        Assert.NotNull(launch.OpenCodeConfigPath);
        Assert.True(File.Exists(launch.OpenCodeConfigPath));

        // Token NEVER written to opencode.json or command line
        var configText = File.ReadAllText(launch.OpenCodeConfigPath!);
        Assert.DoesNotContain("ephemeral-token-value-1234567890", configText, StringComparison.Ordinal);
        Assert.Contains("{env:ANEMO_OPENCODE_PROXY_KEY}", configText, StringComparison.Ordinal);

        var win = Assert.Single(_host.Started);
        Assert.DoesNotContain("ephemeral-token-value-1234567890", win.CommandLine, StringComparison.Ordinal);
        Assert.Equal(launch.OpenCodeConfigPath, win.Environment["OPENCODE_CONFIG"]);
        Assert.Equal("ephemeral-token-value-1234567890", win.Environment[OpenCodeSupport.ProxyKeyEnv]);
        Assert.Contains("--standalone", win.CommandLine, StringComparison.Ordinal);
        Assert.Contains("--model anemo/openai/gpt-5.2#high", win.CommandLine, StringComparison.Ordinal);
        Assert.Contains("--session ses_prev_1", win.CommandLine, StringComparison.Ordinal);
        Assert.Contains("--file ", win.CommandLine, StringComparison.Ordinal);
    }

    [Fact]
    public async Task OpenCode_models_command_runs_and_rejects_disallowed_commands()
    {
        _host.Answer = run => new ToolResult(0, "ollama/qwen3-coder:30b\nopenai/gpt-5.2\n", "");

        var ok = await RunAsync("code_command", new JsonObject { ["engine"] = "opencode", ["command"] = "models" });
        Assert.True(ok.Ok, ok.Error);
        Assert.Equal("ollama/qwen3-coder:30b\nopenai/gpt-5.2", (string?)ok.State!["text"]);

        var bad = await RunAsync("code_command", new JsonObject { ["engine"] = "opencode", ["command"] = "usage" });
        Assert.False(bad.Ok);
        Assert.Equal(ResultCodes.Failed, bad.Code);
    }

    private Task<CommandOutcome> RunAsync(string action, JsonObject fields)
    {
        var command = new JsonObject { ["type"] = "device.command", ["id"] = Guid.NewGuid().ToString(), ["action"] = action };
        foreach (var (key, value) in fields)
        {
            command[key] = value?.DeepClone();
        }

        return _processor.ExecuteAsync(command, Trusted, CancellationToken.None);
    }
}
