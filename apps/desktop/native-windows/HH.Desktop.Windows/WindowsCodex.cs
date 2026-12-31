using System;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace HH.Desktop.Windows;

internal sealed partial class InstalledRuntime
{
    internal async Task RequireIdentity(string? identity, CancellationToken token)
    {
        var generation = Generation;
        var session = await Request("/hh-account/session", null, null, token);
        if (identity == null || generation != Generation || session.GetProperty("revision").GetString() != identity)
            throw new OperationCanceledException("identity_changed");
    }

}

internal sealed class WindowsCodex(string data, string resources, string node, string entry,
    Func<string?, CancellationToken, Task> requireIdentity, Func<Task>? applyCodex = null) : IDisposable
{
    private readonly SafeFileHandle job = RuntimeWorker.CreateJob();
    private event Action? ScopeChanged;
    private bool changingCodex;
    private CancellationTokenSource? codexLogin;

    internal void Reset(bool _) => ScopeChanged?.Invoke();

    public void Dispose()
    {
        Reset(false);
        job.Dispose();
    }

    internal async Task<string?> Handle(string json, Action<JsonElement?> progress,
        Func<string, string, CancellationToken, Task<bool>>? chooseCli)
    {
        using var input = JsonDocument.Parse(json);
        var value = input.RootElement;
        var method = value.GetProperty("method").GetString();
        if (method is not ("changeCodexAccount" or "loginCodex" or "cancelCodexLogin" or "chooseCodexCli"))
            throw new InvalidDataException();
        using var scope = new CancellationTokenSource();
        void Reset() => scope.Cancel();
        ScopeChanged += Reset;
        bool acquired = false;
        try {
            var identity = value.GetProperty("identity").GetString() ?? throw new OperationCanceledException();
            await requireIdentity(identity, scope.Token);
            if (method == "cancelCodexLogin") {
                codexLogin?.Cancel();
                return null;
            }
            if (changingCodex) throw new InvalidOperationException("conflict");
            acquired = changingCodex = true;
            using var ready = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(data, "desktop-ready.json")));
            if (method == "chooseCodexCli") {
                if (chooseCli == null) throw new InvalidDataException();
                var token = ready.RootElement.GetProperty("windowsCodexPickerToken").GetString() ?? throw new InvalidDataException();
                return await chooseCli(identity, token, scope.Token) ? "true" : null;
            }
            bool canApply = applyCodex != null && ready.RootElement.TryGetProperty("canApplyCodex", out var capability)
                && capability.ValueKind == JsonValueKind.True;
            bool change = method == "changeCodexAccount";
            string? mode = change ? value.GetProperty("mode").GetString() : null;
            if (change && mode is not ("local" or "browser" or "logout")) throw new InvalidDataException();
            if (change && File.Exists(Path.Combine(data, "codex-account-change.json")))
                throw new InvalidOperationException("conflict");
            bool login = method == "loginCodex" || mode == "browser";
            if (login) codexLogin = scope;
            var start = new ProcessStartInfo {
                FileName = node, WorkingDirectory = data,
                UseShellExecute = false, CreateNoWindow = !login, RedirectStandardInput = !login,
                RedirectStandardOutput = !login, RedirectStandardError = !login
            };
            start.Environment.Remove("NODE_OPTIONS");
            start.Environment.Remove("NODE_PATH");
            PrivateStorage.ApplySystemTempEnvironment(start);
            start.Environment["HH_WINDOWS_SECRET_HELPER"] = Environment.ProcessPath;
            object? argument = null;
            if (login) {
                using var selected = JsonDocument.Parse(await Run(Host("codex-login-entry"), true) ?? throw new IOException());
                string running = selected.RootElement.GetProperty("path").GetString() ?? "";
                await requireIdentity(value.GetProperty("identity").GetString(), scope.Token);
                if (!Path.IsPathFullyQualified(running) || !running.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("codex_unavailable");
                using var settings = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(data, "desktop-settings.json")));
                bool isolatedHome = settings.RootElement.TryGetProperty("isolatedCodexHome", out var isolated) && isolated.GetBoolean();
                if (change && !isolatedHome) throw new InvalidOperationException("codex_isolation_required");
                if (mode == "browser") {
                    var staging = Path.Combine(data, "codex-browser-login");
                    var directory = Directory.CreateDirectory(staging);
                    if (directory.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
                    var auth = Path.Combine(staging, "auth.json");
                    File.Delete(auth);
                    start.Environment["CODEX_HOME"] = staging;
                    try {
                        start.FileName = running;
                        start.ArgumentList.Add("login");
                        await Run(start, forward: false);
                        if (!File.Exists(auth)) throw new IOException("codex_browser_login_missing");
                        await requireIdentity(value.GetProperty("identity").GetString(), scope.Token);
                    } catch {
                        File.Delete(auth);
                        throw;
                    }
                    await Run(Host("queue-codex-account"), forward: true, new { mode });
                    if (canApply) await applyCodex!();
                    return null;
                }
                if (isolatedHome)
                    start.Environment["CODEX_HOME"] = Path.Combine(data, "codex-home");
                start.FileName = running;
                start.ArgumentList.Add("login");
            } else {
                argument = mode == "local" ? (object)new { mode, key = value.GetProperty("key").GetString() } : new { mode };
                start = Host("queue-codex-account");
            }
            var response = await Run(start, !login, argument);
            if (canApply && change) await applyCodex!();
            return response;

            ProcessStartInfo Host(string command)
            {
                var host = new ProcessStartInfo(node) {
                    WorkingDirectory = data, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
                };
                host.Environment.Remove("NODE_OPTIONS");
                host.Environment.Remove("NODE_PATH");
                PrivateStorage.ApplySystemTempEnvironment(host);
                host.Environment["HH_WINDOWS_SECRET_HELPER"] = Environment.ProcessPath;
                foreach (var arg in new[] { entry, command, data, resources })
                    host.ArgumentList.Add(arg);
                return host;
            }

            async Task<string?> Run(ProcessStartInfo info, bool forward, object? body = null)
            {
                scope.Token.ThrowIfCancellationRequested();
                using var process = Process.Start(info) ?? throw new IOException();
                if (!RuntimeWorker.AssignProcessToJobObject(job, process.SafeHandle)) { process.Kill(true); throw new IOException(); }
                using var cancel = scope.Token.Register(() => {
                    try { if (!process.HasExited) process.Kill(true); } catch (InvalidOperationException) { }
                });
                string? result = null;
                if (forward) {
                    var stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
                    await process.StandardInput.WriteLineAsync(JsonSerializer.Serialize(body));
                    process.StandardInput.Close();
                    while (await process.StandardOutput.ReadLineAsync(scope.Token) is { } line) {
                        if (line.Length == 0) continue;
                        using var reply = JsonDocument.Parse(line);
                        if (reply.RootElement.TryGetProperty("phase", out _)) progress(reply.RootElement);
                        else result = line;
                    }
                    await stderr;
                }
                await process.WaitForExitAsync(scope.Token);
                scope.Token.ThrowIfCancellationRequested();
                if (process.ExitCode != 0) throw new IOException("codex_failed");
                return result;
            }
        } finally {
            if (codexLogin == scope) codexLogin = null;
            ScopeChanged -= Reset;
            if (acquired) { changingCodex = false; if (!scope.IsCancellationRequested) progress(null); }
        }
    }
}
