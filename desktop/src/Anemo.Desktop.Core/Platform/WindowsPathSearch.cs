namespace Anemo.Desktop.Core.Platform;

/// <summary>
/// Finding executables on Windows without relying only on the process's inherited PATH snapshot
/// (which goes stale whenever a CLI installer like <c>agy</c> or <c>claude</c> updates the user's
/// Registry PATH after Anemo Desktop or Explorer started). Only rooted folders are searched so a
/// cloned repository's current directory can never shadow a CLI binary.
/// </summary>
public static class WindowsPathSearch
{
    /// <summary>Default executable extensions when PATHEXT is unset.</summary>
    public const string DefaultPathExt = ".COM;.EXE;.BAT;.CMD";

    /// <summary>Well-known per-user CLI bin folders on Windows (Antigravity, Claude Code, OpenCode, npm).</summary>
    public static IReadOnlyList<string> DefaultUserBinDirs(string? localAppData, string? userProfile, string? appData)
    {
        var dirs = new List<string>(4);
        if (!string.IsNullOrWhiteSpace(localAppData))
        {
            dirs.Add(JoinWindows(localAppData, "agy", "bin"));
        }

        if (!string.IsNullOrWhiteSpace(userProfile))
        {
            dirs.Add(JoinWindows(userProfile, ".local", "bin"));
            dirs.Add(JoinWindows(userProfile, ".opencode", "bin"));
        }

        if (!string.IsNullOrWhiteSpace(appData))
        {
            dirs.Add(JoinWindows(appData, "npm"));
        }

        return dirs;
    }

    /// <summary>
    /// Searches each semicolon-separated PATH string in <paramref name="pathValues"/> followed by
    /// <paramref name="extraDirs"/> for <paramref name="program"/> (with <paramref name="pathExt"/>
    /// extensions when bare). Returns the first candidate accepted by <paramref name="fileExists"/>.
    /// </summary>
    public static string? Find(
        string program,
        string? pathExt,
        IEnumerable<string?> pathValues,
        IEnumerable<string?> extraDirs,
        Func<string, bool> fileExists,
        Func<string, string>? expandEnv = null)
    {
        if (string.IsNullOrWhiteSpace(program) || program.Contains('\\') || program.Contains('/') || program is "." or "..")
        {
            return null;
        }

        var extensions = Path.HasExtension(program)
            ? new[] { "" }
            : (string.IsNullOrWhiteSpace(pathExt) ? DefaultPathExt : pathExt)
                .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var rawDirs = pathValues
            .Where(v => !string.IsNullOrWhiteSpace(v))
            .SelectMany(v => v!.Split(';', StringSplitOptions.RemoveEmptyEntries))
            .Concat(extraDirs.Where(d => !string.IsNullOrWhiteSpace(d)).Select(d => d!));

        foreach (var raw in rawDirs)
        {
            var trimmed = raw.Trim().Trim('"');
            if (trimmed.Length == 0)
            {
                continue;
            }

            var dir = expandEnv is not null ? expandEnv(trimmed) : trimmed;
            if (!IsRootedWindowsPath(dir))
            {
                continue;
            }

            var normalized = dir.TrimEnd('\\', '/');
            if (!seen.Add(normalized))
            {
                continue;
            }

            foreach (var ext in extensions)
            {
                var candidate = normalized + "\\" + program + ext;
                try
                {
                    if (fileExists(candidate))
                    {
                        return candidate;
                    }
                }
                catch (ArgumentException)
                {
                    // A PATH entry with characters a path can't have.
                }
            }
        }

        return null;
    }

    private static bool IsRootedWindowsPath(string dir) =>
        (dir.Length >= 3 && char.IsAsciiLetter(dir[0]) && dir[1] == ':' && (dir[2] == '\\' || dir[2] == '/'))
        || dir.StartsWith(@"\\", StringComparison.Ordinal);

    private static string JoinWindows(string root, params string[] parts)
    {
        var result = root.TrimEnd('\\', '/');
        foreach (var part in parts)
        {
            result += "\\" + part.Trim('\\', '/');
        }

        return result;
    }
}
