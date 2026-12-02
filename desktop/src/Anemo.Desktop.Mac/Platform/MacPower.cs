using System;
using System.Diagnostics;

namespace Anemo.Desktop.Mac.Platform;

/// <summary>
/// Whether the Mac runs on battery, from <c>pmset -g ps</c> ("Now drawing from 'Battery
/// Power'"). Asked at most every 5 minutes: starting a process to save power must not cost
/// more than it saves. Any failure counts as plugged in.
/// </summary>
internal static class MacPower
{
    private static readonly TimeSpan CacheFor = TimeSpan.FromMinutes(5);
    private static DateTime _askedAt = DateTime.MinValue;
    private static bool _battery;

    public static bool OnBattery()
    {
        if (DateTime.UtcNow - _askedAt < CacheFor)
        {
            return _battery;
        }

        _askedAt = DateTime.UtcNow;
        try
        {
            using var process = Process.Start(new ProcessStartInfo("/usr/bin/pmset", "-g ps")
            {
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            if (process is null)
            {
                return _battery = false;
            }

            var output = process.StandardOutput.ReadToEnd();
            process.WaitForExit(2000);
            _battery = output.Contains("'Battery Power'", StringComparison.Ordinal);
        }
        catch (Exception)
        {
            _battery = false;
        }

        return _battery;
    }
}
