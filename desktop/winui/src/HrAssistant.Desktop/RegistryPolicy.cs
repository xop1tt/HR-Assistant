using HrAssistant.Core;
using Microsoft.Win32;

namespace HrAssistant.Desktop;

/// <summary>Политика администратора из реестра: HKLM, затем HKCU \SOFTWARE\Policies\HR Assistant.</summary>
internal static class RegistryPolicy
{
    private const string KeyPath = @"SOFTWARE\Policies\HR Assistant";

    public static IEnumerable<(string Name, Policy Policy)> Sources()
    {
        yield return (@"HKLM\" + KeyPath, Read(Registry.LocalMachine));
        yield return (@"HKCU\" + KeyPath, Read(Registry.CurrentUser));
    }

    private static Policy Read(RegistryKey root)
    {
        try
        {
            using var k = root.OpenSubKey(KeyPath);
            if (k is null) return Policy.Empty;
            var names = new HashSet<string>(k.GetValueNames(), StringComparer.OrdinalIgnoreCase);
            return Policy.FromRegistry(
                n => names.Contains(n) && k.GetValueKind(n) is RegistryValueKind.String or RegistryValueKind.ExpandString ? k.GetValue(n) as string : null,
                n => names.Contains(n) && k.GetValueKind(n) == RegistryValueKind.DWord ? (int?)k.GetValue(n) : null);
        }
        catch (Exception e) when (e is System.Security.SecurityException or IOException or UnauthorizedAccessException)
        {
            return Policy.Empty;
        }
    }
}
