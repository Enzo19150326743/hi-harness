import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { AcpTransportError, type AcpStartOptions } from '@hi-harness/harness-adapter/driver-acp';

/** One password-protected loopback server per ACP connection. Never log the startup banner. */
export async function startServer(options: AcpStartOptions, signal: AbortSignal) {
  const child = spawn(
    options.command,
    [
      ...options.args,
      '--serve',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--auth',
      'password',
      '--strict-mcp-config',
    ],
    {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...options.env,
        CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1',
        CODEBUDDY_GATEWAY_AUTH: 'password',
        CODEBUDDY_DISABLE_FILE_LOGS: '1',
        CODEBUDDY_DEFER_TOOL_LOADING: 'false',
        NO_COLOR: '1',
      },
    },
  );
  const closed = once(child, 'close').then(
    () => {},
    () => {},
  );
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 2000);
    try {
      await closed;
    } finally {
      clearTimeout(force);
    }
  }
  try {
    const address = await new Promise<{ url: string; password: string }>((resolve, reject) => {
      let output = '';
      function finish() {
        child.stdout.off('data', read);
        child.stderr.off('data', read);
        child.stdout.resume();
        child.stderr.resume();
        child.off('close', fail);
        child.off('error', fail);
        signal.removeEventListener('abort', fail);
        output = '';
      }
      function fail() {
        finish();
        reject(
          new AcpTransportError(
            signal.aborted ? 'runtime_timeout' : 'runtime_connection_lost',
            'WorkBuddy CLI did not start',
          ),
        );
      }
      function read(chunk: Buffer) {
        output += chunk.toString();
        const match = /http:\/\/127\.0\.0\.1:(\d{1,5})\/\?password=([^&\s\x1b]+)(?=[&\s\x1b])/.exec(
          output,
        );
        if (match) {
          try {
            resolve({
              url: 'http://127.0.0.1:' + match[1] + '/api/v1',
              password: decodeURIComponent(match[2]!),
            });
            finish();
          } catch {
            fail();
          }
        } else if (output.length > 65536) fail();
      }
      child.once('error', fail);
      child.once('close', fail);
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      signal.addEventListener('abort', fail, { once: true });
      if (signal.aborted) fail();
    });
    return { ...address, closed, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
