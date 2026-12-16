import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { ApplicationError, type OpenCodeSetupStatus } from '@hi-harness/contracts';
import { z } from 'zod';
import { openCodeTransport, type createHarnessInstallations } from './harness-tools.js';
import { installEnvironment, shellArgument as quote } from './environment.js';

export function openCodePaths(root: string): Record<string, string> {
  return {
    HOME: root,
    ...(process.platform === 'win32' && {
      USERPROFILE: root,
      APPDATA: join(root, 'AppData/Roaming'),
      LOCALAPPDATA: join(root, 'AppData/Local'),
    }),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
  };
}

export function openCodeEnvironment(isolatedRoot?: string): NodeJS.ProcessEnv {
  return isolatedRoot
    ? { ...installEnvironment(isolatedRoot), ...openCodePaths(isolatedRoot) }
    : { ...process.env };
}

export async function openCodeLoginStatus(
  root: string | undefined,
  installations: ReturnType<typeof createHarnessInstallations>,
  signal: AbortSignal,
): Promise<OpenCodeSetupStatus> {
  const tool = await installations.discover('opencode', false, signal, 'acp');
  if (!tool || tool.unsupportedOpenCode || openCodeTransport(tool.version) !== 'acp')
    throw new ApplicationError('unavailable', 'OpenCode ACP is unavailable');
  const paths = root ? openCodePaths(root) : {};
  const { stdout } = await promisify(execFile)(
    tool.command,
    [...tool.args, 'auth', 'list', '--format', 'json', '--standalone'],
    {
      env: openCodeEnvironment(root),
      signal,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    },
  ).catch(() => {
    throw new ApplicationError('unavailable', 'OpenCode login status is unavailable');
  });
  const accounts = z.array(z.unknown()).parse(JSON.parse(stdout));
  const args = [tool.command, ...tool.args, 'auth', 'login', '--standalone'];
  const entries = Object.entries(paths);
  const login = args.map(quote).join(' ');
  const command = !root
    ? (process.platform === 'win32' ? '& ' : '') + login
    : process.platform === 'win32'
      ? '& (Get-Process -Id $PID).Path -NoProfile -Command ' +
        quote(
          entries.map(([key, value]) => '$env:' + key + '=' + quote(value)).join('; ') +
            '; & ' +
            login,
        )
      : 'env ' + entries.map(([key, value]) => quote(key + '=' + value)).join(' ') + ' ' + login;
  return { hasCredentials: accounts.length > 0, command };
}
