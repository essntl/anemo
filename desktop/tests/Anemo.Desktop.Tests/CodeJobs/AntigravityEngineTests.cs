using System.Text;
using System.Text.Json.Nodes;
using Anemo.Desktop.Core;
using Anemo.Desktop.Core.CodeJobs;
using Anemo.Desktop.Core.Commands;
using Anemo.Desktop.Core.Connection;
using Anemo.Desktop.Core.Control;
using Anemo.Desktop.Core.Platform;
using Anemo.Desktop.Core.Protocol;
using Anemo.Desktop.Core.Storage;
using Anemo.Desktop.Tests.Fakes;

namespace Anemo.Desktop.Tests.CodeJobs;

/// <summary>
/// 1.12.0: Antigravity (<c>agy</c>) engine support across <see cref="JobState"/>,
/// <see cref="JobFolder"/>, <see cref="JobLaunch"/>, <see cref="WindowsJobCommand"/>,
/// <see cref="CodeJobControl"/>, <see cref="CodeWire"/>, and <see cref="DesktopAgent"/>.
/// </summary>
public sealed class AntigravityEngineTests : IDisposable
{
    private static readonly DeviceInfo Trusted = new("dev-1", "Desk PC", "computer", "trusted");
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];

    private readonly JobsFolder _jobs = new();
    private readonly ManualTime _time = new();
    private readonly FakeProcesses _processes = new();
    private readonly FakeCodeHost _host = FakeCodeHost.WithEverything();
    private readonly ControlState _control;
    private readonly CommandProcessor _processor;
    private readonly string _projects;

    public AntigravityEngineTests()
    {
        _host.OnPath["agy"] = @"C:\Users\me\.local\bin\agy.exe";
        _projects = Path.Combine(_jobs.Root, "projects");
        Directory.CreateDirectory(Path.Combine(_projects, "anemo"));
        Settings = new DesktopSettings
        {
            ShareCodeJobs = true,
            StartCodeJobs = true,
            CodeJobsFolder = _jobs.Jobs,
            CodeProjectsFolder = _projects,
            GitHubOwner = "essntl",
        };
        _control = new ControlState(_time, allow: true, pausedUntil: null);
        var log = new CommandLog(Path.Combine(_jobs.Root, "log"), _time);
        var jobControl = new CodeJobControl(() => Settings, _host, _processes, _time, new CodeJobControlOptions { NewIdSuffix = () => "ag7y" });
        _processor = new CommandProcessor(new FakePlatform().Services, _control, () => Settings, log, null, jobControl);
    }

    private DesktopSettings Settings { get; set; }

    public void Dispose() => _jobs.Dispose();

    // -- JobState.ResultOf -----------------------------------------------------------------

    [Fact]
    public void ResultOf_recognizes_Antigravity_success_error_and_non_result_lines()
    {
        Assert.Equal(false, JobState.ResultOf("""{"event":"result","result":{"status":"SUCCESS","summary":"All done"}}"""));
        Assert.Equal(true, JobState.ResultOf("""{"event":"result","result":{"status":"ERROR","error":"Tool failed"}}"""));
        Assert.Equal(true, JobState.ResultOf("""{"event":"result","result":{"status":"CANCELLED"}}"""));
        Assert.Equal(true, JobState.ResultOf("""{"event":"result","result":{}}"""));
        Assert.Null(JobState.ResultOf("""{"event":"result","result":"not-an-object"}"""));
        Assert.Null(JobState.ResultOf("""{"event":"result"}"""));
        Assert.Null(JobState.ResultOf("""{"event":"assistant","message":{"content":"The result is 42"}}"""));
        Assert.Null(JobState.ResultOf("""{"event":"init","conversation_id":"conv-1"}"""));
        Assert.Null(JobState.ResultOf("""not json "result" line"""));

        // Claude Code result lines keep working alongside Antigravity lines.
        Assert.Equal(false, JobState.ResultOf("""{"type":"result","subtype":"success","is_error":false}"""));
        Assert.Equal(true, JobState.ResultOf("""{"type":"result","subtype":"success","is_error":true}"""));
        Assert.Equal(true, JobState.ResultOf("""{"type":"result","subtype":"error_max_turns","is_error":false}"""));
    }

    [Theory]
    [InlineData("SUCCESS", JobStates.Done)]
    [InlineData("ERROR", JobStates.Failed)]
    public async Task An_Antigravity_job_transitions_to_terminal_state_and_carries_its_engine_on_code_job(string status, string expectedState)
    {
        var job = _jobs.Add(_time.Now.AddMinutes(-2), suffix: "ag01");
        var metaPath = Path.Combine(job.Folder, JobFolder.Meta);
        var metaObj = JsonNode.Parse(File.ReadAllText(metaPath))!.AsObject();
        metaObj["engine"] = CodeEngines.Antigravity;
        File.WriteAllText(metaPath, metaObj.ToJsonString());
        job.Write($$$"""{"event":"result","result":{"status":"{{{status}}}"}}""");

        var meta = JobFolder.ReadMeta(job.Folder, job.Id)!;
        Assert.Equal(CodeEngines.Antigravity, meta.Engine);
        Assert.Equal(expectedState, JobState.Read(job.Folder, meta, _processes, _time.Now));

        var store = new CodeJobStore(_jobs.StateFile, _time, new ListLog());
        var harness = new SessionHarness(_jobs, _time, _processes, store, new ListLog());
        await harness.SettleAsync();

        var sent = harness.Server.Jobs[job.Id].Job!;
        Assert.Equal(CodeEngines.Antigravity, (string?)sent["engine"]);
        Assert.Equal(expectedState, (string?)sent["state"]);
    }

    // -- JobFolder.ReadMeta & CodeWire -----------------------------------------------------

    [Theory]
    [InlineData("\"antigravity\"", CodeEngines.Antigravity)]
    [InlineData("\"claude\"", CodeEngines.Claude)]
    [InlineData("\"\"", CodeEngines.Claude)]
    [InlineData("\"   \"", CodeEngines.Claude)]
    [InlineData("\"unknown-engine\"", CodeEngines.Claude)]
    [InlineData("null", CodeEngines.Claude)]
    public void Meta_reads_engine_and_defaults_missing_blank_or_unknown_to_claude(string engineJson, string expected)
    {
        var folder = Path.Combine(_jobs.Jobs, "20261203-100000-en01");
        Directory.CreateDirectory(folder);
        File.WriteAllText(
            Path.Combine(folder, JobFolder.Meta),
            $$$"""{"id":"20261203-100000-en01","pid":42,"dir":"C:\\dev\\anemo","started":"2026-12-03T10:00:00+00:00","engine":{{{engineJson}}}}""");

        Assert.Equal(expected, JobFolder.ReadMeta(folder, "20261203-100000-en01")!.Engine);
    }

    [Fact]
    public void CodeWire_Job_includes_engine()
    {
        var claude = new JobSnapshot("20261203-100000-a1b2", @"C:\jobs\a", "anemo", @"C:\dev\anemo", _time.Now, "p", null, null, 1, JobStates.Running, null, null, null);
        var agy = claude with { Engine = CodeEngines.Antigravity };

        Assert.Equal(CodeEngines.Claude, (string?)JsonNode.Parse(CodeWire.Job(claude))!["job"]!["engine"]);
        Assert.Equal(CodeEngines.Antigravity, (string?)JsonNode.Parse(CodeWire.Job(agy))!["job"]!["engine"]);
    }

    // -- JobLaunch & WindowsJobCommand & EnvironmentFor ------------------------------------

    [Fact]
    public void JobLaunch_and_WindowsJobCommand_build_Antigravity_arguments_prompt_path_and_environment()
    {
        var folder = Path.Combine("C:", "jobs", "20261203-100000-ag7y");
        var launch = new JobLaunch(
            @"C:\Users\me\.local\bin\agy.exe",
            folder,
            @"C:\dev\anemo",
            Resume: "conv-123",
            Model: "gemini-3-pro",
            MaxTurns: 25,
            Feeder: @"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            Effort: "high",
            SubagentModel: "sonnet",
            Engine: CodeEngines.Antigravity);

        Assert.True(launch.IsAntigravity);
        Assert.False(launch.Input);
        Assert.Equal(Path.Combine(folder, JobFolder.PromptJsonl), launch.PromptPath);
        Assert.Equal(
            [
                "--input-format", "stream-json",
                "--output-format", "stream-json",
                "--dangerously-skip-permissions",
                "--conversation", "conv-123",
                "--model", "gemini-3-pro",
                "--effort", "high",
            ],
            launch.Arguments);

        var start = WindowsJobCommand.For(launch);
        Assert.Equal("cmd.exe", start.FileName);
        Assert.Equal(@"C:\dev\anemo", start.WorkingDirectory);
        Assert.Equal(
            "/d /v:off /s /c \"\"C:\\Users\\me\\.local\\bin\\agy.exe\" --input-format stream-json --output-format stream-json --dangerously-skip-permissions"
            + " --conversation conv-123 --model gemini-3-pro --effort high"
            + $" < \"{Path.Combine(folder, "prompt.jsonl")}\" > \"{Path.Combine(folder, "out.jsonl")}\" 2> \"{Path.Combine(folder, "err.txt")}\"\"",
            start.CommandLine);
        Assert.Equal("true", start.Environment["AGY_CLI_DISABLE_AUTO_UPDATE"]);
        Assert.Equal("1", start.Environment["NoDefaultCurrentDirectoryInExePath"]);
        Assert.False(start.Environment.ContainsKey("CLAUDE_CODE_SUBAGENT_MODEL"));
        Assert.False(start.Environment.ContainsKey("CLAUDE_CODE_SUBAGENT_MODEL_FORCE"));

        var macEnv = CodeJobControl.EnvironmentFor(launch, new Dictionary<string, string> { ["PATH"] = "/usr/bin" });
        Assert.Equal("/usr/bin", macEnv["PATH"]);
        Assert.Equal("true", macEnv["AGY_CLI_DISABLE_AUTO_UPDATE"]);
        Assert.False(macEnv.ContainsKey("CLAUDE_CODE_SUBAGENT_MODEL"));
    }

    [Fact]
    public void JobLaunch_arguments_for_Antigravity_omit_absent_optional_flags()
    {
        var launch = new JobLaunch("/usr/local/bin/agy", "/jobs/j1", "/dev/anemo", null, null, null, Engine: CodeEngines.Antigravity);

        Assert.Equal(
            ["--input-format", "stream-json", "--output-format", "stream-json", "--dangerously-skip-permissions"],
            launch.Arguments);
        Assert.Equal(Path.Combine("/jobs/j1", JobFolder.PromptJsonl), launch.PromptPath);
    }

    // -- CodeJobControl: code_start with Antigravity ---------------------------------------

    [Fact]
    public async Task Code_start_with_Antigravity_writes_prompt_txt_prompt_jsonl_and_meta_with_engine()
    {
        var fields = new JsonObject
        {
            ["project"] = "anemo",
            ["prompt"] = "Fix the flaky test — Grüße ✓",
            ["new"] = false,
            ["engine"] = CodeEngines.Antigravity,
            ["resume_session"] = "conv-42",
            ["model"] = "gemini-3-pro",
            ["effort"] = "medium",
            ["max_turns"] = 10,
            ["input"] = true,
            ["images"] = new JsonArray(new JsonObject { ["name"] = "1-shot.png", ["data"] = Convert.ToBase64String(Png) }),
        };

        var outcome = await RunAsync("code_start", fields);

        Assert.True(outcome.Ok, outcome.Error);
        var id = (string)outcome.State!["job_id"]!;
        var folder = Path.Combine(_jobs.Jobs, id);
        var shot = Path.Combine(folder, "images", "1-shot.png");
        var expectedPrompt = $"Fix the flaky test — Grüße ✓\n\n{CodeJobImages.Heading}\n- {shot}\n";

        Assert.Equal(new UTF8Encoding(false).GetBytes(expectedPrompt), File.ReadAllBytes(Path.Combine(folder, JobFolder.Prompt)));
        var jsonlRaw = File.ReadAllText(Path.Combine(folder, JobFolder.PromptJsonl), new UTF8Encoding(false));
        Assert.EndsWith("\n", jsonlRaw);
        var jsonl = JsonNode.Parse(jsonlRaw.TrimEnd('\n'))!.AsObject();
        Assert.Equal("user", (string?)jsonl["event"]);
        Assert.Equal(expectedPrompt, (string?)jsonl["message"]!["content"]);

        Assert.False(File.Exists(Path.Combine(folder, JobFeeder.ScriptName)));
        Assert.False(Directory.Exists(Path.Combine(folder, JobFeeder.Inbox)));

        var meta = JsonNode.Parse(File.ReadAllText(Path.Combine(folder, JobFolder.Meta)))!.AsObject();
        Assert.Equal(CodeEngines.Antigravity, (string?)meta["engine"]);
        Assert.Null(meta["input"]);
        Assert.Null(meta["subagent_model"]);
        Assert.Equal("medium", (string?)meta["effort"]);
        Assert.Equal(CodeEngines.Antigravity, JobFolder.ReadMeta(folder, id)!.Engine);

        var launch = Assert.Single(_host.Launches);
        Assert.Equal(CodeEngines.Antigravity, launch.Engine);
        Assert.Equal(_host.OnPath["agy"], launch.Claude);
        Assert.Null(launch.MaxTurns);
        Assert.Null(launch.Feeder);
        Assert.Null(launch.SubagentModel);
        Assert.False(launch.Input);

        var start = Assert.Single(_host.Started);
        Assert.Contains("--conversation conv-42", start.CommandLine);
        Assert.Contains("--model gemini-3-pro", start.CommandLine);
        Assert.Contains("--effort medium", start.CommandLine);
        Assert.DoesNotContain("--max-turns", start.CommandLine);
        Assert.Contains("prompt.jsonl", start.CommandLine);
        Assert.Equal("true", start.Environment["AGY_CLI_DISABLE_AUTO_UPDATE"]);
    }

    [Fact]
    public async Task Code_start_with_Antigravity_fails_when_agy_is_missing_from_PATH()
    {
        _host.OnPath.TryRemove("agy", out _);

        var outcome = await RunAsync("code_start", new JsonObject
        {
            ["project"] = "anemo",
            ["prompt"] = "Fix it.",
            ["engine"] = CodeEngines.Antigravity,
        });

        Assert.False(outcome.Ok);
        Assert.Equal(ResultCodes.Failed, outcome.Code);
        Assert.Equal(CodeJobControl.NoAgyMessage, outcome.Error);
        Assert.Empty(_host.Started);
        Assert.Empty(Directory.GetDirectories(_jobs.Jobs));
    }

    [Fact]
    public async Task Code_start_rejects_unknown_engine_with_refused_and_rejects_subagent_model_for_Antigravity()
    {
        var unknown = await RunAsync("code_start", new JsonObject
        {
            ["project"] = "anemo",
            ["prompt"] = "Fix it.",
            ["engine"] = "codex",
        });
        Assert.False(unknown.Ok);
        Assert.Equal(ResultCodes.Refused, unknown.Code);

        var subagent = await RunAsync("code_start", new JsonObject
        {
            ["project"] = "anemo",
            ["prompt"] = "Fix it.",
            ["engine"] = CodeEngines.Antigravity,
            ["subagent_model"] = "sonnet",
        });
        Assert.False(subagent.Ok);
        Assert.Equal(ResultCodes.Failed, subagent.Code);
        Assert.Contains("subagent_model", subagent.Error);
        Assert.Empty(_host.Started);
    }

    // -- CodeJobControl: code_command with Antigravity -------------------------------------

    [Fact]
    public async Task Code_command_runs_agy_usage_and_models_with_auto_update_disabled()
    {
        _host.Answer = run => run.Arguments[0] == "usage"
            ? new ToolResult(0, "  {\"remaining\": 95}\n", "")
            : new ToolResult(0, "  gemini-3-pro\ngemini-3-flash\n", "");

        var usage = await RunAsync("code_command", new JsonObject { ["command"] = "usage", ["engine"] = CodeEngines.Antigravity });
        var models = await RunAsync("code_command", new JsonObject { ["command"] = "models", ["engine"] = CodeEngines.Antigravity });

        Assert.True(usage.Ok, usage.Error);
        Assert.Equal("usage", (string?)usage.State!["command"]);
        Assert.Equal("""{"remaining": 95}""", (string?)usage.State["text"]);
        Assert.True(models.Ok, models.Error);
        Assert.Equal("models", (string?)models.State!["command"]);
        Assert.Equal("gemini-3-pro\ngemini-3-flash", (string?)models.State["text"]);

        var runs = _host.Runs.ToArray();
        Assert.Equal(2, runs.Length);
        Assert.Equal(_host.OnPath["agy"], runs[0].FileName);
        Assert.Equal(["usage", "--output-format", "json"], runs[0].Arguments);
        Assert.Equal("true", runs[0].Environment["AGY_CLI_DISABLE_AUTO_UPDATE"]);
        Assert.Equal(_projects, runs[0].WorkingDirectory);

        Assert.Equal(_host.OnPath["agy"], runs[1].FileName);
        Assert.Equal(["models"], runs[1].Arguments);
        Assert.Equal("true", runs[1].Environment["AGY_CLI_DISABLE_AUTO_UPDATE"]);
    }

    [Theory]
    [InlineData("context", null, null)]
    [InlineData("mcp", null, null)]
    [InlineData("clear", null, null)]
    [InlineData("usage", "20261203-100000-ag7y", null)]
    [InlineData("models", null, "conv-1")]
    public async Task Code_command_for_Antigravity_rejects_disallowed_commands_and_job_or_session_args(string command, string? jobId, string? session)
    {
        var fields = new JsonObject { ["command"] = command, ["engine"] = CodeEngines.Antigravity };
        if (jobId is not null)
        {
            fields["job_id"] = jobId;
        }

        if (session is not null)
        {
            fields["session"] = session;
        }

        var outcome = await RunAsync("code_command", fields);

        Assert.False(outcome.Ok);
        Assert.Equal(ResultCodes.Failed, outcome.Code);
        Assert.Empty(_host.Runs);
    }

    [Fact]
    public async Task Code_command_for_Antigravity_reports_missing_agy_unknown_engine_failures_and_timeouts()
    {
        var unknown = await RunAsync("code_command", new JsonObject { ["command"] = "usage", ["engine"] = "codex" });
        Assert.Equal(ResultCodes.Refused, unknown.Code);

        _host.Answer = _ => new ToolResult(1, "", "Not authenticated\n");
        var failed = await RunAsync("code_command", new JsonObject { ["command"] = "usage", ["engine"] = CodeEngines.Antigravity });
        Assert.Equal(ResultCodes.Failed, failed.Code);
        Assert.Equal("agy usage failed: Not authenticated", failed.Error);

        _host.Answer = _ => throw new TimeoutException();
        var timedOut = await RunAsync("code_command", new JsonObject { ["command"] = "models", ["engine"] = CodeEngines.Antigravity });
        Assert.Equal("agy models didn't answer within 30 s.", timedOut.Error);

        _host.OnPath.TryRemove("agy", out _);
        var missing = await RunAsync("code_command", new JsonObject { ["command"] = "usage", ["engine"] = CodeEngines.Antigravity });
        Assert.Equal(CodeJobControl.NoAgyMessage, missing.Error);
    }

    // -- Wire.Offer & DesktopAgent capabilities / code_engines -----------------------------

    [Fact]
    public void Wire_Offer_includes_code_engines_only_when_code_or_code_start_is_offered()
    {
        var both = JsonNode.Parse(Wire.Offer(true, true, code: true, codeStart: true, codeEngines: [CodeEngines.Claude, CodeEngines.Antigravity]))!;
        Assert.Equal([CodeEngines.Claude, CodeEngines.Antigravity], both["code_engines"]!.AsArray().Select(n => (string)n!));

        var empty = JsonNode.Parse(Wire.Offer(true, false, code: true, codeStart: false, codeEngines: []))!;
        Assert.Empty(empty["code_engines"]!.AsArray());

        var off = JsonNode.Parse(Wire.Offer(true, true, code: false, codeStart: false, codeEngines: [CodeEngines.Claude]))!;
        Assert.Null(off["code_engines"]);
    }

    [Fact]
    public async Task DesktopAgent_announces_code_engines_capability_and_probes_available_engines_in_offer()
    {
        await using var server = await FakeAnemoServer.StartAsync();
        server.Trust = "trusted";
        using var http = new HttpClient();
        using var stop = new CancellationTokenSource();
        var store = new SettingsStore(Path.Combine(_jobs.Root, "agent-settings.json"), new FakeProtector());
        store.Save(store.WithToken(
            new DesktopSettings { Address = server.BaseUri.ToString(), ShareCodeJobs = true, StartCodeJobs = true, CodeJobsFolder = _jobs.Jobs },
            FakeAnemoServer.Token));

        var agent = new DesktopAgent(new DesktopAgentParts(
            store,
            new FakePlatform().Services,
            new CommandLog(Path.Combine(_jobs.Root, "agent-log"), TimeProvider.System),
            new ListLog(),
            TimeProvider.System,
            http,
            "1.12.0",
            @"C:\Users\me\AnemoWork",
            new DeviceConnectionOptions { Backoff = () => new Backoff(TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(200)) },
            new CommandOptions { SettleDelay = TimeSpan.Zero, OpenDelay = TimeSpan.Zero },
            _processes,
            new CodeJobsOptions { PollInterval = TimeSpan.FromMilliseconds(50) },
            _host));
        var running = agent.RunAsync(stop.Token);
        try
        {
            var client = await server.NextClientAsync();
            var caps = client.Hello!["capabilities"]!.AsArray().Select(c => (string)c!).ToArray();
            Assert.Contains("code.commands", caps);
            Assert.Contains("code.options", caps);
            Assert.Contains("code.engines", caps);

            var offer = await client.NextAsync("device.offer");
            Assert.Equal([CodeEngines.Claude, CodeEngines.Antigravity], offer["code_engines"]!.AsArray().Select(e => (string)e!));

            // Removing claude leaves only antigravity on the next offer.
            _host.OnPath.TryRemove("claude", out _);
            agent.Connection.OfferNow();
            var agyOnly = await client.NextAsync("device.offer");
            Assert.Equal([CodeEngines.Antigravity], agyOnly["code_engines"]!.AsArray().Select(e => (string)e!));

            // Switching sharing off omits code_engines.
            agent.Save(agent.Settings with { ShareCodeJobs = false }, newToken: null);
            var sharingOff = await client.NextAsync("device.offer");
            Assert.Null(sharingOff["code_engines"]);
        }
        finally
        {
            stop.Cancel();
            try
            {
                await running.WaitAsync(TimeSpan.FromSeconds(5));
            }
            catch (OperationCanceledException)
            {
            }
        }
    }

    [Fact]
    public async Task DesktopAgent_with_NoCodeHost_offers_empty_code_engines_when_sharing_is_on()
    {
        await using var server = await FakeAnemoServer.StartAsync();
        server.Trust = "trusted";
        using var http = new HttpClient();
        using var stop = new CancellationTokenSource();
        var store = new SettingsStore(Path.Combine(_jobs.Root, "nohost-settings.json"), new FakeProtector());
        store.Save(store.WithToken(
            new DesktopSettings { Address = server.BaseUri.ToString(), ShareCodeJobs = true, CodeJobsFolder = _jobs.Jobs },
            FakeAnemoServer.Token));

        var agent = new DesktopAgent(new DesktopAgentParts(
            store,
            new FakePlatform().Services,
            new CommandLog(Path.Combine(_jobs.Root, "nohost-log"), TimeProvider.System),
            new ListLog(),
            TimeProvider.System,
            http,
            "1.12.0",
            @"C:\Users\me\AnemoWork",
            new DeviceConnectionOptions { Backoff = () => new Backoff(TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(200)) },
            new CommandOptions { SettleDelay = TimeSpan.Zero, OpenDelay = TimeSpan.Zero },
            _processes,
            new CodeJobsOptions { PollInterval = TimeSpan.FromMilliseconds(50) },
            CodeHost: null));
        var running = agent.RunAsync(stop.Token);
        try
        {
            var client = await server.NextClientAsync();
            var offer = await client.NextAsync("device.offer");
            Assert.True((bool)offer["code"]!);
            Assert.Empty(offer["code_engines"]!.AsArray());
        }
        finally
        {
            stop.Cancel();
            try
            {
                await running.WaitAsync(TimeSpan.FromSeconds(5));
            }
            catch (OperationCanceledException)
            {
            }
        }
    }

    [Fact]
    public void WindowsPathSearch_finds_agy_in_live_user_path_and_localappdata_fallback()
    {
        var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            @"C:\Users\drift\AppData\Local\agy\bin\agy.exe",
        };
        var extra = WindowsPathSearch.DefaultUserBinDirs(
            @"C:\Users\drift\AppData\Local",
            @"C:\Users\drift",
            @"C:\Users\drift\AppData\Roaming");

        // Stale process PATH misses agy, but fallback %LOCALAPPDATA%\agy\bin finds it.
        var foundFallback = WindowsPathSearch.Find(
            "agy",
            ".COM;.EXE;.BAT;.CMD",
            [@"C:\Windows\System32;."],
            extra,
            existing.Contains);
        Assert.Equal(@"C:\Users\drift\AppData\Local\agy\bin\agy.exe", foundFallback, ignoreCase: true);

        // Unexpanded %LOCALAPPDATA% entry in User PATH is expanded and found.
        var foundUser = WindowsPathSearch.Find(
            "agy",
            ".EXE",
            [@"C:\Windows\System32", @"%LOCALAPPDATA%\agy\bin"],
            [],
            existing.Contains,
            s => s.Replace("%LOCALAPPDATA%", @"C:\Users\drift\AppData\Local", StringComparison.OrdinalIgnoreCase));
        Assert.Equal(@"C:\Users\drift\AppData\Local\agy\bin\agy.exe", foundUser, ignoreCase: true);

        // Relative entries (".") are ignored so cloned repositories cannot shadow a CLI.
        var relativeOnly = WindowsPathSearch.Find(
            "agy",
            ".EXE;.CMD",
            [".;relative\\bin"],
            [],
            _ => true);
        Assert.Null(relativeOnly);
    }

    // -- helpers ---------------------------------------------------------------------------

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
