import { spawn } from 'node:child_process';
import { spawnWindowsLogin, stopWindowsLogin } from './antigravity-windows.js';
import { isLocalExecutableFile } from '@hi-harness/fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { localHarnessEnvironment } from '../launch/environment.js';

export type CodexCommand = {
  command?: string;
  commandArgs?: readonly string[];
  searchPath?: string;
  cwd?: string;
};
type Entry = { command: string; args: string[]; version?: string };

export function managedCodexArgs(entry: Entry, profile: CodexCommand) {
  const args = [...entry.args, ...(profile.commandArgs ?? [])];
  if (entry.command.endsWith('/CodexCLI.app/Contents/MacOS/codex') && !args.includes('--no-daemon'))
    args.push('--no-daemon');
  return args;
}

// Only server-side profile configuration supplies commands, never the request body.
export async function codexAccountEntry(
  profile: CodexCommand,
  discover: () => Promise<Entry | undefined>,
): Promise<Entry | undefined> {
  const command = profile.command;
  if (!command || command === 'codex') {
    const entry = await discover();
    return entry && { ...entry, args: managedCodexArgs(entry, profile) };
  }
  // Account operations must not pass profile arguments through cmd.exe.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) return undefined;
  const args = [...(profile.commandArgs ?? [])];
  if (isAbsolute(command))
    return (await isLocalExecutableFile(command)) ? { command, args } : undefined;
  // Config-relative commands should already be absolute. Never look them up on PATH.
  if (command.includes('/') || command.includes('\\')) return undefined;
  const env = await localHarnessEnvironment(
    profile.searchPath === undefined ? process.env : { ...process.env, PATH: profile.searchPath },
  );
  const name =
    process.platform === 'win32' && !/\.exe$/i.test(command) ? command + '.exe' : command;
  for (const dir of (env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const path = join(dir, name);
    if (await isLocalExecutableFile(path)) return { command: path, args };
  }
  return undefined;
}

// Keep the supervisor's stdin open until the entire Windows job has exited.
export async function runCodexAccountCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  timeout: number,
  signal?: AbortSignal,
) {
  const win = process.platform === 'win32';
  const failed = { code: null, stdout: '', stderr: '' };
  if (signal?.aborted) return failed;
  try {
    const child = win
      ? spawnWindowsLogin(command, args, cwd ?? process.cwd(), env, timeout)
      : spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    return await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      let stopped = false;
      const output = { stdout: '', stderr: '' };
      const stop = () => {
        if (stopped) return;
        stopped = true;
        // A detached shim descendant may keep the output pipes open after its parent exits.
        child.stdout.destroy();
        child.stderr.destroy();
        if (win) stopWindowsLogin(child);
        else if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
      };
      const timer = setTimeout(stop, timeout);
      signal?.addEventListener('abort', stop, { once: true });
      for (const stream of ['stdout', 'stderr'] as const) {
        child[stream].setEncoding('utf8').on('data', (chunk: string) => {
          if (stopped) return;
          if (output[stream].length + chunk.length > 32768) stop();
          else output[stream] += chunk;
        });
      }
      child.once('error', stop);
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        resolve(stopped ? failed : { code, ...output });
      });
    });
  } catch {
    return failed;
  }
}
