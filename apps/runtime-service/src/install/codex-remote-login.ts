import { codexAccountEntry, runCodexAccountCommand, type CodexCommand } from './codex-entry.js';
import { createBrowserLogin, lockCodexLogin } from './codex-oauth-login.js';
import type { CodexLoginStatus, CodexOAuthRequest, CodexOAuthResult } from '@hi-harness/contracts';
import { codexLoginStatus } from './codex.js';

type DiscoveredCodex = { command: string; args: string[]; version: string };

const AUTH_TTL_MS = 15 * 60 * 1000;
const LOGOUT_TIMEOUT_MS = 15_000;

export function createCodexRemoteLogin(options: {
  discover(): Promise<DiscoveredCodex | undefined>;
  codexHome?: () => string | undefined;
  invalidate?: () => Promise<void>;
  authTtlMs?: number;
  checkLoginStatus?: (
    command: string,
    home?: string,
    args?: string[],
    cwd?: string,
  ) => Promise<CodexLoginStatus>;
}) {
  const authTtlMs = options.authTtlMs ?? AUTH_TTL_MS;
  const checkLoginStatus = options.checkLoginStatus ?? codexLoginStatus;

  const shutdown = new AbortController();
  let loggingOut: Promise<{ ok: true; loginStatus: CodexLoginStatus }> | undefined;
  const browser = createBrowserLogin({
    discover: options.discover,
    invalidate: options.invalidate,
    check: checkLoginStatus,
    ttl: authTtlMs,
  });
  async function oauth(
    input: CodexOAuthRequest,
    owner: string,
    home = resolveHome(),
    profileId?: string,
    cli: CodexCommand = {},
  ): Promise<CodexOAuthResult> {
    if (disposed || loggingOut) return { phase: 'failed', error: 'busy' };
    return browser.run(input, owner, home, profileId, cli);
  }
  let disposed = false;
  function resolveHome(): string | undefined {
    const configured = options.codexHome?.()?.trim();
    if (configured) return configured;
    const fromEnv = process.env.CODEX_HOME?.trim();
    return fromEnv || undefined;
  }

  async function logout(
    home = resolveHome(),
    cli: CodexCommand = {},
  ): Promise<{ ok: true; loginStatus: CodexLoginStatus }> {
    if (disposed || browser.active() || loggingOut) throw new Error('codex_oauth_busy');
    loggingOut = performLogout(home, cli).finally(() => {
      loggingOut = undefined;
    });
    return loggingOut;
  }

  async function performLogout(home: string | undefined, cli: CodexCommand) {
    const entry = await codexAccountEntry(cli, options.discover);
    if (!entry) throw new Error('harness_cli_missing');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(home ? { CODEX_HOME: home } : {}),
      NO_COLOR: '1',
    };
    shutdown.signal.throwIfAborted();
    const release = await lockCodexLogin(home);
    try {
      // An already signed-out CLI may exit nonzero. Verify via status.
      await runCodexAccountCommand(
        entry.command,
        [...entry.args, 'logout'],
        env,
        cli.cwd,
        LOGOUT_TIMEOUT_MS,
        shutdown.signal,
      );
    } finally {
      await release();
    }
    await options.invalidate?.();
    shutdown.signal.throwIfAborted();
    const loginStatus = await checkLoginStatus(entry.command, home, entry.args, cli.cwd);
    if (loginStatus !== 'signedOut') throw new Error('codex_logout_failed');
    return { ok: true as const, loginStatus };
  }

  async function dispose(): Promise<void> {
    disposed = true;
    shutdown.abort();
    await Promise.allSettled([browser.dispose(), loggingOut]);
  }
  return { oauth, logout, dispose };
}
