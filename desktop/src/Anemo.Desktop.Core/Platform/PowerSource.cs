using System;

namespace Anemo.Desktop.Core.Platform;

/// <summary>
/// Whether this computer runs on battery, for timers that aren't critical (the tray's
/// refresh): on battery they wait four times as long. The app sets <see cref="OnBattery"/>
/// at start (Windows: the power line status; macOS: pmset). Unknown counts as plugged in.
/// docs/perf/power.md has the why.
/// </summary>
public static class PowerSource
{
    public static Func<bool> OnBattery { get; set; } = () => false;

    /// <summary><paramref name="interval"/>, four times longer on battery.</summary>
    public static TimeSpan Relaxed(TimeSpan interval)
    {
        bool battery;
        try
        {
            battery = OnBattery();
        }
        catch (Exception)
        {
            battery = false;
        }

        return battery ? interval * 4 : interval;
    }
}
