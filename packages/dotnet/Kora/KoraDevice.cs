using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Kora;

internal static class KoraDevice
{
    private static string Read(string pattern, string command, params string[] args)
    {
        try
        {
            var start = new ProcessStartInfo(command) { RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true };
            foreach (var argument in args) start.ArgumentList.Add(argument);
            using var process = Process.Start(start)!;
            var match = Regex.Match(process.StandardOutput.ReadToEnd(), pattern);
            return match.Success ? match.Groups[1].Value : "";
        }
        catch (Win32Exception)
        {
            return "";
        }
    }

    private static bool Valid(string text) => Regex.IsMatch(text, "^[0-9a-f]{32}$");

    private static string Linux()
    {
        if (File.Exists("/.dockerenv") || File.Exists("/run/.containerenv")) return "";
        foreach (var file in new[] { "/etc/machine-id", "/var/lib/dbus/machine-id" })
        {
            if (!File.Exists(file)) continue;
            var text = File.ReadAllText(file).Trim();
            if (Valid(text)) return text;
        }
        return "";
    }

    private static string Machine()
    {
        if (OperatingSystem.IsMacOS()) return Read("\"IOPlatformUUID\" = \"([^\"]+)\"", "/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice");
        if (OperatingSystem.IsWindows()) return Read("MachineGuid\\s+REG_SZ\\s+(\\S+)", "reg", "query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid");
        return Linux();
    }

    internal static string Random() => Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

    private static string Saved(string folder)
    {
        var file = Path.Combine(folder, ".kora-device");
        try
        {
            var text = File.Exists(file) ? File.ReadAllText(file).Trim() : "";
            if (Valid(text)) return text;
            var id = Random();
            File.WriteAllText(file, id);
            return id;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            throw new KoraException($"This machine has no ID and {file} could not be saved");
        }
    }

    internal static string Id(string folder)
    {
        var machine = Machine();
        return machine.Length > 0 ? Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"kora:{machine}"))).ToLowerInvariant()[..32] : Saved(folder);
    }
}
