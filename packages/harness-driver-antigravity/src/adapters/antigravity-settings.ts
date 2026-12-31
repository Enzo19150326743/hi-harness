import { lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { AcpStartOptions } from '@hi-harness/harness-adapter/driver-acp';

// agy resolves a relative Gemini directory against the child's home. Preserve
// the app directory for sessions, but keep all host paths out of verification.
export function cliPaths({ args, env }: Pick<AcpStartOptions, 'args' | 'env'>, probe: boolean) {
  const home = (process.platform === 'win32' ? env?.USERPROFILE : env?.HOME) || homedir();
  let gemini = '.gemini';
  let app: string | undefined;
  let cli = '';
  const forwarded: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const match = /^--(gemini[-_]dir|app[-_]data[-_]dir|cli_dir_name)(?:=(.*))?$/.exec(arg);
    if (!match) {
      forwarded.push(arg);
      continue;
    }
    const value = match[2] ?? args[++i];
    if (value === undefined) throw new Error('Missing Antigravity directory argument');
    if (probe) continue;
    if (match[1] === 'cli_dir_name') {
      cli = value;
      continue;
    }
    if (match[1]?.startsWith('gemini')) gemini = value;
    else app = value;
    forwarded.push(arg);
    if (match[2] === undefined) forwarded.push(value);
  }
  const directory = resolve(home, gemini);
  return {
    args: forwarded,
    app: join(directory, app ?? 'antigravity-cli'),
    ...(app === undefined && { alternateApp: join(directory, 'antigravity') }),
    cli,
  };
}

async function hostSettings(directory: string) {
  const text = await readFile(join(directory, 'settings.json'), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    },
  );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid Antigravity settings');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid Antigravity settings');
  return value;
}

// Only this child belongs to the driver. Never recursively remove an entry in the
// host's app directory just because its name resembles a temporary directory.
const cliFolder = 'hh-cli';

export function ownerExited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function cleanupWarning(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
    process.emitWarning('Could not clean up temporary Antigravity settings.', {
      code: 'HH_AGY_CLEANUP',
    });
}

async function removeSettings(directory: string, probe: boolean) {
  try {
    // A process-per-session worker can still hold a log file after the ACP peer exits.
    await rm(probe ? directory : join(directory, cliFolder), {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
    if (!probe) await rmdir(directory);
  } catch (error) {
    // A cleanup failure must not change the result of a key write or session close.
    cleanupWarning(error);
  }
}

async function reclaimSettings(app: string) {
  for (const entry of await readdir(app, { withFileTypes: true })) {
    const match = /^hh-agy-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!entry.isDirectory() || !match || !ownerExited(Number(match[1]))) continue;
    const directory = join(app, entry.name);
    const child = await lstat(join(directory, cliFolder)).catch(cleanupWarning);
    if (child?.isDirectory()) await removeSettings(directory, false);
  }
}

/** agy keeps conversations in the app directory and reads settings from its CLI subdirectory. */
export class AntigravityKeySettings {
  private lastApp?: string;

  async prepare(options: AcpStartOptions, probe: boolean) {
    const { args, app, cli } = cliPaths(options, probe);
    // Probes use the same settings flag as real sessions, but never the host's data.
    if (!probe) {
      await mkdir(app, { recursive: true, mode: 0o700 });
      if (this.lastApp !== app) {
        this.lastApp = app;
        await reclaimSettings(app).catch(cleanupWarning);
      }
    }
    const settings = probe ? {} : await hostSettings(join(app, cli));
    const directory = await mkdtemp(join(probe ? tmpdir() : app, 'hh-agy-' + process.pid + '-'));
    const close = () => removeSettings(directory, probe);
    try {
      const target = probe
        ? join(directory, 'antigravity-cli', cliFolder)
        : join(directory, cliFolder);
      await mkdir(target, { recursive: true, mode: 0o700 });
      await writeFile(
        join(target, 'settings.json'),
        JSON.stringify({ ...settings, modelProvider: 'gemini' }),
        { mode: 0o600, flag: 'wx' },
      );
      if (probe) args.push('--gemini-dir', directory);
      args.push('--cli_dir_name', probe ? cliFolder : join(basename(directory), cliFolder));
      return { args, close };
    } catch (error) {
      await close();
      throw error;
    }
  }
}
