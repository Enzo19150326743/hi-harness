import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

// The supervisor is the sole owner of an unnamed, non-inheritable job handle.
// Join before starting the CLI so even a short-lived shim cannot orphan a worker.
// Windows closes the handle on supervisor termination, killing every job member.
// Keep stdout/stderr inherited. Runtime stdin EOF independently stops the job.
const supervisor = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class LoginJob {
  [DllImport("kernel32.dll")]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll")]
  static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] data, int length);
  [DllImport("kernel32.dll")]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")]
  static extern bool QueryInformationJobObject(IntPtr job, int kind, [Out] byte[] data, int length, IntPtr written);

  public static int Run(string file, string args, int limit) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (64-bit), BasicLimitInformation.LimitFlags
    byte[] limits = new byte[144];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (IntPtr.Size != 8 || job == IntPtr.Zero ||
        !SetInformationJobObject(job, 9, limits, limits.Length) ||
        !AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle))
      throw new InvalidOperationException("Cannot isolate sign-in");

    // Bound the job even if the host loses both the process handle and pipe.
    var lifetime = Stopwatch.StartNew();
    var info = new ProcessStartInfo(file, args) { UseShellExecute = false, RedirectStandardInput = true };
    int code;
    using (Process cli = Process.Start(info)) {
      Stream target = cli.StandardInput.BaseStream;
      // Forward exactly one UTF-8 line and close CLI stdin, but keep listening
      // for Runtime disconnect even during verification or after shim exit.
      ThreadPool.QueueUserWorkItem(delegate {
        try {
          Stream source = Console.OpenStandardInput();
          byte[] buffer = new byte[4096];
          int count;
          while ((count = source.Read(buffer, 0, buffer.Length)) > 0) {
            target.Write(buffer, 0, count);
            if (buffer[count - 1] == 10) target.Close();
          }
        } catch (IOException) {
        } catch (ObjectDisposedException) {
        }
        Environment.Exit(2);
      });
      int remaining = limit - (int)lifetime.ElapsedMilliseconds;
      if (remaining <= 0 || !cli.WaitForExit(remaining)) return 2;
      code = cli.ExitCode;
    }
    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION.ActiveProcesses includes us.
    byte[] accounting = new byte[48];
    while (QueryInformationJobObject(job, 1, accounting, accounting.Length, IntPtr.Zero)) {
      if (BitConverter.ToUInt32(accounting, 40) == 1) return code;
      if (lifetime.ElapsedMilliseconds >= limit) return 2;
      Thread.Sleep(50);
    }
    throw new InvalidOperationException("Cannot verify sign-in process exit");
  }
}
'@
$file = $env:HH_AGY_FILE
$arguments = $env:HH_AGY_ARGS
$limit = [int]$env:HH_LOGIN_JOB_LIMIT_MS
Remove-Item Env:HH_AGY_FILE, Env:HH_AGY_ARGS, Env:HH_LOGIN_JOB_LIMIT_MS
exit [LoginJob]::Run($file, $arguments, $limit)
`;

// ProcessStartInfo.Arguments uses Windows command-line escaping, not shell syntax.
function quote(value: string) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export function spawnWindowsLogin(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  limitMs = 310_000, // Antigravity: five minutes plus cleanup grace.
) {
  if (!Number.isInteger(limitMs) || limitMs < 1 || limitMs > 0x7fffffff)
    throw new RangeError('Invalid Windows login lifetime');
  if (!process.env.SystemRoot) throw new Error('Windows system directory unavailable');
  return spawn(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', supervisor],
    {
      cwd,
      windowsHide: true,
      stdio: 'pipe',
      env: {
        ...env,
        HH_LOGIN_JOB_LIMIT_MS: String(limitMs),
        HH_AGY_FILE: command,
        HH_AGY_ARGS: args.map(quote).join(' '),
      },
    },
  );
}

export function stopWindowsLogin(supervisor: ChildProcess) {
  // ChildProcess.kill uses the owned process handle, never a recycled numeric PID.
  if (supervisor.exitCode !== null || supervisor.signalCode !== null) return true;
  try {
    // Node can return false if exit raced the signal. Natural close is
    // authoritative; the caller reports failure if it never arrives.
    supervisor.kill('SIGKILL');
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
