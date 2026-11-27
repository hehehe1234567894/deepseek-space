using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;

internal static class WindowsInstaller
{
    private static int Main(string[] args)
    {
        try
        {
            return Install(args);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("DeepSeek Space installation failed: " + error.Message);
            return 1;
        }
    }

    private static int Install(string[] args)
    {
        bool chooseHarness = false;
        bool installOnly = false;
        int port = 0;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--setup")
            {
                chooseHarness = true;
            }
            else if (args[i] == "--install-only")
            {
                installOnly = true;
            }
            else if (args[i] == "--port" && i + 1 < args.Length &&
                     int.TryParse(args[i + 1], out port) && port >= 1 && port <= 65535)
            {
                i++;
            }
            else
            {
                Console.Error.WriteLine("Usage: deepseek-space-windows-x64.exe [--setup] [--install-only] [--port PORT]");
                return 2;
            }
        }

        string installRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DeepSeekSpace");
        string releases = Path.Combine(installRoot, "releases");
        Directory.CreateDirectory(releases);

        using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("DeepSeekSpace.Payload"))
        {
            if (payload == null) throw new InvalidOperationException("The embedded runtime is missing.");
            string releaseId;
            using (SHA256 sha256 = SHA256.Create())
            {
                releaseId = BitConverter.ToString(sha256.ComputeHash(payload)).Replace("-", "").Substring(0, 24).ToLowerInvariant();
            }
            payload.Position = 0;
            string target = Path.Combine(releases, releaseId);
            ExtractRelease(payload, target);
            int status = Run(target, chooseHarness ? "install-only --setup" : "install-only", port);
            if (status != 0) return status;
            InstallLauncher(installRoot, releaseId);
            Console.WriteLine("Installed: " + Path.Combine(installRoot, "deepseek-space.cmd"));
            return installOnly ? 0 : Run(target, "accounts web", port);
        }
    }

    private static int Run(string target, string arguments, int port)
    {
        string runner = Path.Combine(target, "deploy", "run-windows.ps1");
        var start = new ProcessStartInfo
        {
            FileName = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe"),
            Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + runner + "\" " + arguments,
            WorkingDirectory = target,
            UseShellExecute = false
        };
        if (port != 0) start.EnvironmentVariables["DSH_SPACE_ACCOUNTS_PORT"] = port.ToString();
        using (Process process = Process.Start(start))
        {
            process.WaitForExit();
            return process.ExitCode;
        }
    }

    private static void ExtractRelease(Stream payload, string target)
    {
        string entry = Path.Combine(target, "deploy", "run-windows.ps1");
        if (File.Exists(entry)) return;
        string staging = Path.Combine(Path.GetDirectoryName(target), ".install-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            using (var archive = new ZipArchive(payload, ZipArchiveMode.Read, true))
            {
                archive.ExtractToDirectory(staging);
            }
            if (!File.Exists(Path.Combine(staging, "deploy", "run-windows.ps1")))
                throw new InvalidDataException("The archive is missing its launcher.");
            try
            {
                Directory.Move(staging, target);
            }
            catch (IOException)
            {
                if (!File.Exists(entry)) throw;
            }
        }
        finally
        {
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
        }
    }

    private static void InstallLauncher(string installRoot, string releaseId)
    {
        string launcher = Path.Combine(installRoot, "deepseek-space.cmd");
        string staging = launcher + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(staging, "@echo off\r\n\"%~dp0releases\\" + releaseId + "\\deepseek-space.cmd\" %*\r\n");
            if (File.Exists(launcher)) File.Replace(staging, launcher, null);
            else File.Move(staging, launcher);
        }
        finally
        {
            if (File.Exists(staging)) File.Delete(staging);
        }
    }
}
