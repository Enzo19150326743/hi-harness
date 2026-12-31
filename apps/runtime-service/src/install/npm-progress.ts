// Preloaded only in the managed npm process. Keep the observer independent of
// Runtime libraries, package contents, user environment and lifecycle scripts.
import { subscribe } from 'node:diagnostics_channel';
import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';

function observe() {
  let unavailable = false;
  function send(message: object) {
    if (!process.connected || unavailable) return;
    process.send?.(message, (error: Error | null) => {
      if (error) unavailable = true;
    });
  }
  // Node propagates an exception in a diagnostics_channel subscriber to the
  // process. Observing progress must never terminate an otherwise usable npm.
  function safe<A extends unknown[]>(action: (...args: A) => void) {
    return (...args: A) => {
      if (unavailable) return;
      try {
        action(...args);
      } catch {
        if (process.connected) process.send?.({ type: 'unavailable' }, () => {});
        unavailable = true;
      }
    };
  }

  const active = new Map<ClientRequest, { remaining: number; platform: boolean }>();
  let received = 0;
  let lastBytes = -1;
  let processing = false;
  let idleSince = 0;

  function report() {
    if (received === lastBytes || (lastBytes < 0 && !active.size)) return;
    lastBytes = received;
    let remaining = 0;
    let platform = false;
    for (const file of active.values()) {
      remaining += file.remaining;
      platform ||= file.platform;
    }
    send({ type: 'download', received, remaining, platform });
  }

  function endDownloads(type: 'dependencies' | 'scripts') {
    report();
    send({ type });
    idleSince = 0;
  }

  subscribe(
    'http.client.request.start',
    safe((event: unknown) => {
      const { request } = event as { request: ClientRequest };
      if (
        request.method !== 'GET' ||
        (request.getHeader('pacote-req-type') !== 'tarball' && !/\.tgz(?:\?|$)/i.test(request.path))
      )
        return;
      idleSince = 0;
      active.set(request, { remaining: 0, platform: false });
      request.once(
        'close',
        safe(() => {
          active.delete(request);
          if (active.size === 0) idleSince = performance.now();
        }),
      );
    }),
  );

  subscribe(
    'http.client.response.finish',
    safe((event: unknown) => {
      const { request, response } = event as { request: ClientRequest; response: IncomingMessage };
      const file = active.get(request);
      if (!file || response.statusCode !== 200) return;
      const length = Number(response.headers['content-length']);
      if (Number.isSafeInteger(length) && length > 0) {
        file.remaining = length;
        file.platform = /\/(?:claude-code|cli)-(?:darwin|linux|win32|windows)-/i.test(request.path);
      }
      if (lastBytes < 0) report();
      // Attaching through Readable.on('data') would start a paused stream.
      // Leave flow control to npm and only count chunks it actually consumes.
      EventEmitter.prototype.on.call(
        response,
        'data',
        safe((chunk: Buffer) => {
          received += chunk.byteLength;
          file.remaining = Math.max(0, file.remaining - chunk.byteLength);
        }),
      );
    }),
  );

  process.on(
    'time',
    safe((edge: string, name: string) => {
      if (typeof name !== 'string') return;
      if (name === 'reify:unpack') processing = edge === 'start';
      if (
        (edge === 'end' && name === 'reify:unpack') ||
        (edge === 'start' && name === 'reify:build')
      ) {
        if (!active.size) endDownloads('dependencies');
      } else if (edge === 'start' && name.startsWith('build:run:') && !active.size) {
        endDownloads('scripts');
      } else if (edge === 'end' && name === 'command:install') {
        report();
      }
    }),
  );

  setInterval(
    safe(() => {
      if (lastBytes < 0) return;
      report();
      // OpenClaw pauses between groups of tarballs. Avoid flickering for
      // short gaps while still reporting long unpack operations (e.g. DSH).
      if (processing && idleSince && performance.now() - idleSince > 2000)
        endDownloads('dependencies');
    }),
    250,
  ).unref();
}

if (process.send && process.connected) observe();
