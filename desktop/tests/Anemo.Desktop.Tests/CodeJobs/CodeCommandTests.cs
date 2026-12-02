using System.Text.Json.Nodes;
using Anemo.Desktop.Core.CodeJobs;
using Anemo.Desktop.Core.Commands;
using Anemo.Desktop.Core.Control;
using Anemo.Desktop.Core.Protocol;
using Anemo.Desktop.Core.Storage;
using Anemo.Desktop.Tests.Fakes;

namespace Anemo.Desktop.Tests.CodeJobs;

/// <summary>
/// 1.11.0 (docs/specs/45-code-commands.md): <c>code_start</c>'s <c>effort</c> and
/// <c>subagent_model</c>, and <c>code_command</c> (an allowlisted Claude Code command).
/// </summary>
public sealed class CodeCommandTests : IDisposable
{
    private static readonly DeviceInfo Trusted = new("dev-1", "Desk PC", "computer", "trusted");

    private readonly JobsFolder _jobs = new();
    private readonly ManualTime _time = new();
    private readonly FakeProcesses _processes = new();
    private readonly FakeCodeHost _host = FakeCodeHost.WithEverything();
    private readonly ControlState _control;
    private readonly CommandProcessor _processor;
    private readonly string _projects;

    public CodeCommandTests()
    {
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
        var jobControl = new CodeJobControl(() => Settings, _host, _processes, _time, new CodeJobControlOptions { NewIdSuffix = () => "k3x9" });
        _processor = new CommandProcessor(new FakePlatform().Services, _control, () => Settings, log, null, jobControl);
    }

    private DesktopSettings Settings { get; set; }

    public void Dispose() => _jobs.Dispose();

    // -- code_start: effort and sub-agent model --------------------------------------------

    [Fact]
    public async Task Effort_goes_on_the_command_line_and_the_sub_agent_model_into_the_environment()
    {
        var fields = Start();
        fields["effort"] = "xhigh";
        fields["subagent_model"] = "sonnet";

        var outcome = await RunAsync("code_start", fields);

        Assert.True(outcome.Ok, outcome.Error);
        var start = Assert.Single(_host.Started);
        Assert.Contains(" --effort xhigh < ", start.CommandLine);
        Assert.Equal("sonnet", start.Environment["CLAUDE_CODE_SUBAGENT_MODEL"]);
        Assert.Equal("1", start.Environment["CLAUDE_CODE_SUBAGENT_MODEL_FORCE"]);
        Assert.Equal("1", start.Environment["NoDefaultCurrentDirectoryInExePath"]);
        var launch = Assert.Single(_host.Launches);
        Assert.Equal(["--effort", "xhigh"], launch.Arguments.TakeLast(2));
        var folder = Path.Combine(_jobs.Jobs, (string)outcome.State!["job_id"]!);
        var meta = JsonNode.Parse(File.ReadAllText(Path.Combine(folder, "meta.json")))!.AsObject();
        Assert.Equal(["id", "pid", "dir", "resume", "started", "prompt_preview", "model", "effort", "subagent_model"], meta.Select(p => p.Key));
        Assert.Equal("xhigh", (string?)meta["effort"]);
        Assert.Equal("sonnet", (string?)meta["subagent_model"]);
    }

    [Fact]
    public async Task Without_them_nothing_changes()
    {
        Assert.True((await RunAsync("code_start", Start())).Ok);

        var start = Assert.Single(_host.Started);
        Assert.DoesNotContain("--effort", start.CommandLine);
        Assert.Same(CodeJobControl.StartEnvironment, start.Environment);
    }

    [Theory]
    [InlineData("effort", "ultra")]
    [InlineData("effort", "high --dangerously-skip-permissions")]
    [InlineData("subagent_model", "claude-opus-5-5")]
    [InlineData("subagent_model", "sonnet & calc")]
    public async Task Other_values_fail_before_anything_starts(string key, string value)
    {
        var fields = Start();
        fields[key] = value;

        var outcome = await RunAsync("code_start", fields);

        Assert.False(outcome.Ok);
        Assert.Equal(ResultCodes.Failed, outcome.Code);
        Assert.Empty(_host.Started);
    }

    [Fact]
    public void The_input_mode_line_takes_effort_too()
    {
        var line = JobFeeder.CommandLine(@"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", @"C:\claude.exe", @"C:\jobs\20261202-100000-k3x9", null, null, null, "low");

        Assert.Contains("--permission-mode bypassPermissions --effort low > ", line);
    }

    // -- code_command ---------------------------------------------------------------------

    [Fact]
    public async Task A_command_runs_claude_with_its_name_only_and_answers_the_text()
    {
        _host.Answer = _ => new ToolResult(0, """{"type":"result","is_error":false,"duration_api_ms":0,"result":"Current session: 7% used"}""", "");

        var outcome = await RunAsync("code_command", new JsonObject { ["command"] = "usage" });

        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal("""{"command":"usage","text":"Current session: 7% used"}""", outcome.State!.ToJsonString());
        var run = Assert.Single(_host.Runs);
        Assert.Equal(_host.OnPath["claude"], run.FileName);
        Assert.Equal(["-p", "/usage", "--output-format", "json", "--no-session-persistence"], run.Arguments);
        Assert.Equal(_projects, run.WorkingDirectory);
        Assert.DoesNotContain("bypassPermissions", run.Arguments);
    }

    [Fact]
    public async Task Context_of_a_job_runs_in_its_folder_against_its_session_as_a_fork()
    {
        var started = await RunAsync("code_start", Start());
        var job = (string)started.State!["job_id"]!;
        _host.Answer = _ => new ToolResult(0, """{"result":"## Context Usage","is_error":false}""", "");

        var outcome = await RunAsync("code_command", new JsonObject { ["command"] = "context", ["job_id"] = job, ["session"] = "4f1c2a9e-0b7d" });

        Assert.True(outcome.Ok, outcome.Error);
        var run = Assert.Single(_host.Runs);
        Assert.Equal(Path.Combine(_projects, "anemo"), run.WorkingDirectory);
        Assert.Equal(["--resume", "4f1c2a9e-0b7d", "--fork-session"], run.Arguments.TakeLast(3));
    }

    [Theory]
    [InlineData("compact", null, null)]
    [InlineData("clear", null, null)]
    [InlineData("usage now", null, null)]
    [InlineData("/usage", null, null)]
    [InlineData("usage", "20261202-100000-k3x9", "s-1")] // only context runs against a job
    [InlineData("context", null, "s-1")] // a session without its job
    [InlineData("context", "20261202-100000-k3x9", "a b")]
    public async Task Anything_else_fails_without_running_claude(string command, string? job, string? session)
    {
        var fields = new JsonObject { ["command"] = command };
        if (job is not null)
        {
            fields["job_id"] = job;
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
    public async Task A_command_needs_the_start_setting_and_control()
    {
        Settings = Settings with { StartCodeJobs = false };
        var off = await RunAsync("code_command", new JsonObject { ["command"] = "usage" });
        Assert.Equal(ResultCodes.Refused, off.Code);
        Assert.Equal(CodeJobControl.StartOffMessage, off.Error);

        Settings = Settings with { StartCodeJobs = true };
        _control.SetAllow(false);
        var noControl = await RunAsync("code_command", new JsonObject { ["command"] = "usage" });
        Assert.False(noControl.Ok);
        Assert.Empty(_host.Runs);
    }

    [Fact]
    public async Task A_timeout_or_unreadable_output_fails_with_a_sentence()
    {
        _host.Answer = _ => throw new TimeoutException();
        var late = await RunAsync("code_command", new JsonObject { ["command"] = "mcp" });
        Assert.Equal("/mcp didn't answer within 30 s.", late.Error);

        _host.Answer = _ => new ToolResult(1, "", "Not logged in");
        var broken = await RunAsync("code_command", new JsonObject { ["command"] = "usage" });
        Assert.Equal("/usage failed: Not logged in", broken.Error);

        _host.Answer = _ => new ToolResult(0, """{"is_error":true,"result":"Rate limited"}""", "");
        var error = await RunAsync("code_command", new JsonObject { ["command"] = "usage" });
        Assert.Equal("/usage failed: Rate limited", error.Error);
    }

    // -- helpers ----------------------------------------------------------------------------

    private Task<CommandOutcome> RunAsync(string action, JsonObject fields) =>
        _processor.ExecuteAsync(Command(action, fields), Trusted, CancellationToken.None);

    private static JsonObject Command(string action, JsonObject fields)
    {
        var command = new JsonObject { ["type"] = "device.command", ["id"] = Guid.NewGuid().ToString(), ["action"] = action };
        foreach (var (key, value) in fields)
        {
            command[key] = value?.DeepClone();
        }

        return command;
    }

    private static JsonObject Start() => new() { ["project"] = "anemo", ["prompt"] = "Fix the flaky test.", ["new"] = false };
}
