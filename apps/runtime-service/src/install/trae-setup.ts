import { execFile } from 'node:child_process';
import { localHarnessEnvironment } from '../launch/environment.js';
import { windowsShimCommand } from './environment.js';

type Entry = { command: string; args: readonly string[] };

function runTrae(entry: Entry, args: readonly string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const shim = windowsShimCommand(entry.command);
    execFile(
      shim.command,
      [...entry.args, ...args],
      {
        env,
        timeout: 10_000,
        windowsHide: true,
        maxBuffer: 65536,
        ...(shim.shell ? { shell: true } : {}),
      },
      (error, stdout) => {
        const code = error
          ? typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : null
          : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      },
    );
  });
}

export async function traeLoginStatus(
  entry: Entry,
  env?: NodeJS.ProcessEnv,
): Promise<'signed_in' | 'signed_out' | 'unknown'> {
  const resolved = env ?? (await localHarnessEnvironment(process.env));
  const { code } = await runTrae(entry, ['login', 'status'], resolved);
  if (code === 0) return 'signed_in';
  if (code === 1) return 'signed_out';
  return 'unknown';
}

export async function traeModelStatus(
  entry: Entry,
  env?: NodeJS.ProcessEnv,
): Promise<'available' | 'unavailable' | 'unknown'> {
  const resolved = env ?? (await localHarnessEnvironment(process.env));
  const { code, stdout } = await runTrae(entry, ['models', '--json'], resolved);
  if (code !== 0) return 'unknown';
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed)) return 'unknown';
    return parsed.length ? 'available' : 'unavailable';
  } catch {
    return 'unknown';
  }
}
