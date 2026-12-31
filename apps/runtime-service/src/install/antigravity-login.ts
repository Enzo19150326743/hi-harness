import { spawnWindowsLogin, stopWindowsLogin } from './antigravity-windows.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import {
  agyLoginLink,
  agyLoginAnswer,
  type AntigravityLoginResult as Result,
  type AntigravityLoginRequest as Request,
} from '@hi-harness/contracts';
import { localHarnessEnvironment } from '../launch/environment.js';
import { shellArgument } from './environment.js';

type Entry = { command: string; args: string[] };
const args = ['acp', '--login'];
export function loginCommand(entry: Entry) {
  const executable = [entry.command, ...entry.args].map(shellArgument).join(' ');
  return (process.platform === 'win32' ? '& ' : '') + executable + ' ' + args.join(' ');
}

function status(code: number | null, output: string): Result {
  if (code === 0) return { phase: 'signedIn' };
  const diagnostic = output.trim().replace(/^Error: /i, '');
  if (
    code === 1 &&
    (/^not (?:signed|logged) in(?:; run '[^'\r\n]+ login' to sign in)?[.]?$/i.test(diagnostic) ||
      /^(?:(?:access |refresh )?token|credentials?|session) (?:has |have )?expired[.]?$/i.test(
        diagnostic,
      ) ||
      /^(?:unauthenticated|authentication required|invalid_grant)$/i.test(diagnostic))
  )
    return { phase: 'required' };
  return { phase: 'unverified' };
}

// One task owns discovery, preflight, the open stdin and the final status check.
// The first response may resolve early, but the host stays reserved through close.
class LoginTask {
  readonly flowId = randomUUID();
  child: ChildProcessWithoutNullStreams | undefined;
  url?: string;
  expectedState: string | null = null;
  submitted = false;
  stopped?: Result;
  private reportFailure!: (value: Result) => void;
  readonly cleanupFailure = new Promise<Result>((resolve) => {
    this.reportFailure = resolve;
  });
  private committed = false;
  private interrupt!: () => void;
  private interrupted = new Promise<undefined>((resolve) => {
    this.interrupt = () => resolve(undefined);
  });

  private ready!: (value: Result) => void;
  readonly first = new Promise<Result>((resolve) => {
    this.ready = resolve;
  });
  constructor(
    readonly owner: string,
    readonly start: boolean,
    readonly windowsSpawn: typeof spawnWindowsLogin | undefined,
  ) {}
  stop(result: Result) {
    if (this.stopped) return;
    if (this.committed) {
      if (result.phase !== 'cancelled') this.interrupt();
      return;
    }
    this.stopped = result;
    this.interrupt();
    const child = this.child;
    if (!child) return;
    if (this.windowsSpawn) {
      // Keep the lock until natural close, even if the supervisor has exited
      // and descendants are still releasing their inherited pipes.
      child.stdin.end();
      if (!stopWindowsLogin(child)) this.stopped = { phase: 'failed' };
      const watchdog = setTimeout(() => {
        this.stopped = { phase: 'failed' };
        this.ready(this.stopped);
        this.reportFailure(this.stopped);
      }, 3000);
      child.once('close', () => clearTimeout(watchdog));
      return;
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {
        /* The group may have exited between output and cancellation. */
      }
    }
    child.kill('SIGKILL');
  }
  async invoke(entry: Entry, env: NodeJS.ProcessEnv, check: boolean): Promise<Result> {
    if (this.stopped) return this.stopped;
    const argv = [...entry.args, ...(check ? ['login', '--status'] : args)];
    const child = (this.child = this.windowsSpawn
      ? this.windowsSpawn(entry.command, argv, homedir(), env)
      : spawn(entry.command, argv, {
          cwd: homedir(),
          env,
          detached: true,
          stdio: 'pipe',
          windowsHide: true,
        }));
    const failure: Result = { phase: check ? 'unverified' : 'failed' };
    const timer = setTimeout(() => this.stop(failure), 15000);
    const fail = () => this.stop(failure);
    child.on('error', fail);
    child.stdin.on('error', fail);
    let bytes = 0;
    const outputs = ['', ''];
    for (const [i, stream] of [child.stdout, child.stderr].entries()) {
      stream.on('error', fail);
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        if (this.stopped) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 65536) return fail();
        outputs[i] += chunk;
        if (check) return;
        const lines = outputs[i]!.split(/\r?\n/);
        outputs[i] = lines.pop()!;
        for (const line of lines) {
          const url = agyLoginLink(line);
          if (!url) continue;
          if (this.url && this.url !== url) return fail();
          if (!this.url) {
            clearTimeout(timer);
            this.url = url;
            this.expectedState = new URL(url).searchParams.get('state');
            this.ready({ phase: 'waiting', flowId: this.flowId, url });
          }
        }
      });
    }
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
    clearTimeout(timer);
    this.child = undefined;
    if (this.stopped) return this.stopped;
    if (check) return status(code, outputs.join('\n'));
    if (
      outputs.some((line) => {
        const link = agyLoginLink(line);
        return link && link !== this.url;
      })
    )
      return failure;
    return code === 0 && this.submitted ? { phase: 'verifying' } : failure;
  }
  async execute(
    discover: () => Promise<Entry | undefined>,
    onSignedIn: () => Promise<void>,
  ): Promise<Result> {
    const entry = await Promise.race([discover(), this.interrupted]);
    if (!entry || this.stopped) return { phase: 'unverified' };
    const env = await Promise.race([localHarnessEnvironment(), this.interrupted]);
    if (!env || this.stopped) return { phase: 'unverified' };
    let result = await this.invoke(entry, env, true);
    if (this.start && result.phase === 'required') {
      const login = await this.invoke(entry, env, false);
      if (login.phase !== 'verifying') return login;
      result = await this.invoke(entry, env, true);
      if (result.phase === 'required') return { phase: 'failed' };
    }
    if (result.phase === 'signedIn' && !this.stopped) {
      // Once the CLI has confirmed credentials, cancellation cannot undo sign-in.
      this.committed = true;
      const refreshed = await Promise.race([
        onSignedIn().then(
          () => true,
          () => false,
        ),
        this.interrupted,
      ]);
      if (!refreshed) return { phase: 'signedIn', refreshFailed: true };
    }
    return result;
  }
  finish(result: Result) {
    const terminal = this.stopped ?? result;
    this.ready(terminal);
    return terminal;
  }
}

export function createAntigravityLogin(
  discover: () => Promise<Entry | undefined>,
  onSignedIn: () => Promise<void>,
  timeoutMs = 300000,
  windowsSpawn = process.platform === 'win32' ? spawnWindowsLogin : undefined,
) {
  let active: { task: LoginTask; done: Promise<Result>; inspecting: boolean } | undefined;
  let last: { owner: string; flowId: string; result: Result } | undefined;
  let closed = false;
  async function run(input: Request | { action: 'inspect' }, owner: string): Promise<Result> {
    if (closed) return { phase: 'unverified' };
    if ('flowId' in input) {
      const current = active;
      if (!current || current.task.flowId !== input.flowId || current.task.owner !== owner) {
        if (input.action === 'status' && last?.owner === owner && last.flowId === input.flowId)
          return last.result;
        return { phase: 'failed' };
      }
      const { task, done } = current;
      if (input.action === 'cancel') {
        task.stop({ phase: 'cancelled' });
        return done;
      }
      if (task.stopped) return done;
      if (input.action === 'status' && task.url)
        return task.submitted
          ? { phase: 'verifying' }
          : { phase: 'waiting', url: task.url, flowId: task.flowId };
      if (input.action !== 'complete' || !task.url || task.submitted || !task.child)
        return { phase: 'failed' };
      const parsed = agyLoginAnswer(input.answer, task.expectedState);
      if ('reason' in parsed) return { phase: 'invalid', reason: parsed.reason };
      task.submitted = true;
      const line = parsed.answer + '\n';
      if (task.windowsSpawn) task.child.stdin.write(line);
      else task.child.stdin.end(line);
      return done;
    }
    if (active && input.action === 'inspect')
      return active.inspecting ? active.done : { phase: 'busy' };
    if (active)
      return !active.task.start && !active.inspecting && input.action === 'check'
        ? active.done
        : { phase: 'busy' };
    const task = new LoginTask(owner, input.action === 'start', windowsSpawn);
    const timer = setTimeout(() => task.stop({ phase: 'expired' }), timeoutMs);
    const done = task
      .execute(discover, input.action === 'inspect' ? async () => {} : onSignedIn)
      .catch((): Result => ({ phase: 'unverified' }))
      .then((result) => {
        clearTimeout(timer);
        active = undefined;
        const terminal = task.finish(result);
        if (task.start) last = { owner, flowId: task.flowId, result: terminal };
        return terminal;
      });
    active = {
      task,
      inspecting: input.action === 'inspect',
      done: Promise.race([done, task.cleanupFailure]),
    };
    return task.first;
  }
  return {
    run,
    async dispose() {
      closed = true;
      active?.task.stop({ phase: 'unverified' });
      await active?.done;
    },
  };
}
