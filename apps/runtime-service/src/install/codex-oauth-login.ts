import { codexAccountEntry, type CodexCommand } from './codex-entry.js';
import { acquireStorageFileLock } from '@hi-harness/fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import {
  codexAuthorization,
  codexAuthorizationCode,
  type CodexOAuthRequest,
  type CodexOAuthResult as Result,
  type CodexLoginStatus,
} from '@hi-harness/contracts';
import { spawnWindowsLogin, stopWindowsLogin } from './antigravity-windows.js';

type Failure = Extract<Result, { phase: 'failed' }>['error'];
const failed = (error: Failure): Result => ({ phase: 'failed', error });
export function exchangeFailure(output: string): Failure {
  if (/address already in use|EADDRINUSE|port.*in use/i.test(output))
    return 'codex_oauth_port_busy';
  if (/\b429\b|too many requests/i.test(output)) return 'rate';
  if (/\b403\b|forbidden|access denied|unsupported_country/i.test(output)) return 'denied';
  if (
    /error sending request|proxy|connection refused|timed out|tls|certificate|dns|network|connection reset/i.test(
      output,
    )
  )
    return 'network';
  if (/invalid_grant|invalid.*code|\b40[01]\b|could not validate/i.test(output)) return 'code';
  return 'exchange';
}
// Independent Runtime processes can share one CLI home. The OS releases this lock on crash.
export function lockCodexLogin(home?: string) {
  return acquireStorageFileLock(join(home || join(homedir(), '.codex'), 'codex-login'));
}
const host = '127.0.0.1';
// Check first: some CLI versions try to cancel the previous listener on collision.
function portFree() {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(1455, host, () => server.close(() => resolve(true)));
  });
}
function loopback(port: number, path: string, signal: AbortSignal) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = get({ hostname: host, port, path, agent: false, signal }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
  });
}
const startupMs = 15_000;
const exchangeMs = 30_000;
const cleanupMs = 10_000;

// The job starts before the CLI emits its URL; the user TTL starts only after that.
export function codexJobLifetimeMs(ttl: number) {
  return startupMs + ttl + exchangeMs + cleanupMs;
}

function launch(command: string, args: string[], ttl: number, home?: string, cwd = homedir()) {
  const env = {
    ...process.env,
    ...(home ? { CODEX_HOME: home } : {}),
    NO_COLOR: '1',
    BROWSER: '/bin/true',
    DISPLAY: '',
    WAYLAND_DISPLAY: '',
    DBUS_SESSION_BUS_ADDRESS: '',
  };
  const argv = [...args, 'login'];
  if (process.platform === 'win32')
    return spawnWindowsLogin(command, argv, cwd, env, codexJobLifetimeMs(ttl));
  // macOS webbrowser can use LaunchServices directly, bypassing BROWSER.
  const mac = process.platform === 'darwin';
  return spawn(
    mac ? '/usr/bin/sandbox-exec' : command,
    mac
      ? [
          '-p',
          '(version 1)(allow default)(deny process-exec (literal "/usr/bin/open"))(deny mach-lookup (global-name-regex #"^com.apple.lsd"))',
          command,
          ...argv,
        ]
      : argv,
    { env, cwd, detached: true, stdio: 'pipe' },
  );
}

export function createBrowserLogin(options: {
  discover(): Promise<{ command: string; args: string[] } | undefined>;
  invalidate: (() => Promise<void>) | undefined;
  check(command: string, home?: string, args?: string[], cwd?: string): Promise<CodexLoginStatus>;
  ttl: number;
}) {
  let current: ReturnType<typeof begin> | undefined;
  function begin(
    owner: string,
    home: string | undefined,
    profileId: string | undefined,
    cli: CodexCommand,
  ) {
    const flowId = randomUUID();
    let result: Result | undefined,
      child: ChildProcess | undefined,
      link: ReturnType<typeof codexAuthorization>,
      submitted = false;
    const controller = new AbortController();
    let ready!: (value: Result) => void;
    const started = new Promise<Result>((resolve) => {
      ready = resolve;
    });
    let timer = setTimeout(() => stop(failed('start')), startupMs);
    function stop(value: Result) {
      if (result) return;
      result = value;
      controller.abort();
      if (child?.pid) {
        if (process.platform === 'win32') stopWindowsLogin(child);
        else {
          // Detached descendants can keep inherited pipes open after the wrapper exits.
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
      }
    }
    async function execute(): Promise<Result> {
      const unlock = await lockCodexLogin(home).catch(() => undefined);
      if (!unlock) return failed('busy');
      try {
        return await signIn(home);
      } finally {
        await unlock();
      }
    }
    async function signIn(home: string | undefined): Promise<Result> {
      const entry = await codexAccountEntry(cli, options.discover);
      if (!entry || result) return result ?? failed('start');
      if (!(await portFree())) return failed('codex_oauth_port_busy');
      if (result) return result;

      const proc = (child = launch(entry.command, entry.args, options.ttl, home, cli.cwd));
      let output = '';
      function read(chunk: Buffer) {
        if (result) return;
        output = (output + chunk.toString()).slice(-32768);
        if (link) return;
        const line = output
          .replace(/\x1b\[[0-9;]*m/g, '')
          .match(/(?:^|\n)[ \t]*(https:\/\/\S+)[ \t]*\r?\n/);
        if (!line) return;
        const url = line[1]!;
        link = codexAuthorization(url);
        if (!link) return stop(failed('start'));
        clearTimeout(timer);
        timer = setTimeout(() => stop(failed('expired')), options.ttl);
        ready({ phase: 'waiting', flowId, url });
      }
      proc.stderr.on('data', read);
      proc.stdout.on('data', read);
      const exit = await new Promise<number | null>((resolve) => {
        proc.on('error', () => stop(failed('start')));
        proc.once('close', resolve);
      });
      child = undefined;
      if (result) return result;
      if (exit !== 0) {
        const error = exchangeFailure(output.replace(/https?:\/\/\S+/g, ''));
        return failed(!link && error === 'exchange' ? 'start' : error);
      }
      if (!link) return failed('start');
      // A stale model cache must not suppress the independent CLI status check.
      await options.invalidate?.().catch(() => undefined);
      const status = await options.check(entry.command, home, entry.args, cli.cwd);
      return status === 'chatgpt' || status === 'localChatgpt'
        ? { phase: 'signedIn' }
        : failed('unverified');
    }
    const done = execute()
      .catch(() => failed(link ? 'unverified' : 'start'))
      .then((value) => {
        clearTimeout(timer);
        controller.abort();
        current = undefined;
        ready(result ?? value);
        return result ?? value;
      });
    async function complete(answer: string): Promise<Result> {
      if (!link || submitted || result) return failed('busy');
      const parsed = codexAuthorizationCode(answer, link.state);
      if ('reason' in parsed) return { phase: 'invalid', reason: parsed.reason };
      submitted = true;
      clearTimeout(timer);
      timer = setTimeout(() => stop(failed('network')), exchangeMs);
      const params = new URLSearchParams({ code: parsed.code, state: link.state });
      try {
        const status = await loopback(link.port, '/auth/callback?' + params, controller.signal);
        // Local success pages finish the CLI. Never follow Location or forward its query.
        if (status === 302) await loopback(link.port, '/success', controller.signal);
        else if (status !== 200) stop(failed('exchange'));
      } catch {
        if (child) stop(failed('exchange'));
      }
      return done;
    }
    return {
      flowId,
      owner,
      home,
      profileId,
      started,
      complete,
      cancel() {
        stop({ phase: 'cancelled' });
        return done;
      },
    };
  }
  async function run(
    input: CodexOAuthRequest,
    owner: string,
    home: string | undefined,
    profileId?: string,
    cli: CodexCommand = {},
  ): Promise<Result> {
    if (input.action === 'start') {
      if (current) return failed('busy');
      current = begin(owner, home, profileId, cli);
      return current.started;
    }
    if (!current || current.owner !== owner || current.flowId !== input.flowId)
      return failed('expired');
    if (input.action === 'cancel') return current.cancel();
    if (current.home !== home || current.profileId !== profileId) return failed('expired');
    return current.complete(input.answer);
  }
  return { run, active: () => !!current, dispose: () => current?.cancel() };
}
