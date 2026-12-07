namespace Anemo.Desktop.Core.CodeJobs;

/// <summary>Coding CLI engines supported by Anemo Desktop (1.12.0+; OpenCode 1.13.0).</summary>
public static class CodeEngines
{
    public const string Claude = "claude";
    public const string Antigravity = "antigravity";
    public const string OpenCode = "opencode";

    /// <summary>All known engines in offer order.</summary>
    public static readonly IReadOnlyList<string> All = [Claude, Antigravity, OpenCode];

    /// <summary>A known engine name, or <see cref="Claude"/> when missing, blank or unknown.</summary>
    public static string ParseOrDefault(string? value)
    {
        var trimmed = string.IsNullOrWhiteSpace(value) ? null : value.Trim();
        return trimmed is Claude or Antigravity or OpenCode ? trimmed : Claude;
    }

    /// <summary>The engines whose CLI binary is currently on PATH (<c>claude</c>, <c>agy</c>, <c>opencode</c>).</summary>
    public static IReadOnlyList<string> Available(ICodeHost host)
    {
        var engines = new List<string>(3);
        if (host.FindOnPath("claude") is not null)
        {
            engines.Add(Claude);
        }

        if (host.FindOnPath("agy") is not null)
        {
            engines.Add(Antigravity);
        }

        if (host.FindOnPath("opencode") is not null)
        {
            engines.Add(OpenCode);
        }

        return engines;
    }
}
