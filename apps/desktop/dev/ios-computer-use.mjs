import { createHash, X509Certificate } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { createSimulatorExecutor } from './ios-simulator.mjs';

const pin = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const deviceSchema = z.object({
  platform: z.literal('ios'),
  deviceId: z.string().min(1),
  url: z.string().refine((value) => {
    const parsed = URL.parse(value);
    return (
      parsed?.protocol === 'https:' && (value === parsed.origin || value === parsed.origin + '/')
    );
  }),
  token: z.string().min(1).max(8192),
  agentId: z.string().min(1).max(256),
  certPem: z.string().min(1),
  tlsFingerprintSha256: pin,
  pinnedFingerprint: pin,
  apps: z.array(z.unknown()).min(1).max(128).optional(),
});
const cancel = z.strictObject({ version: z.literal(1), cancel: z.uuid() });
const request = z.strictObject({ version: z.literal(1), id: z.uuid(), action: z.unknown() });
const readyMessage = z.strictObject({ type: z.literal('ready'), version: z.literal(1) });

async function readPrivateFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      stat.size > 128 * 1024
    ) {
      throw new Error('private_file_required');
    }
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

function fingerprint(raw) {
  const key = new X509Certificate(raw).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(key).digest('base64url');
}

// Verify both the normal TLS chain/host and the leaf public key from the pairing ticket.
export function openDeviceSocket(config) {
  const { url, certPem, pinnedFingerprint, tlsFingerprintSha256 } = deviceSchema.parse(config);
  if (tlsFingerprintSha256 !== pinnedFingerprint || fingerprint(certPem) !== pinnedFingerprint) {
    throw new Error('pairing_pin_mismatch');
  }
  const target = new URL('/v1/devices/executor', url);
  target.protocol = 'wss:';
  return new WebSocket(target, {
    ca: certPem,
    rejectUnauthorized: true,
    checkServerIdentity(host, cert) {
      return (
        checkServerIdentity(host, cert) ??
        (fingerprint(cert.raw) === pinnedFingerprint
          ? undefined
          : new Error('pairing_pin_mismatch'))
      );
    },
    agent: false,
    handshakeTimeout: 5000,
    followRedirects: false,
    perMessageDeflate: false,
    maxPayload: 16384,
  });
}

// One registration owns one executor. Losing the socket cancels work and never reconnects.
export function serveDevice(socket, { token, agentId }, executor, controller, onReady) {
  return new Promise((resolve, reject) => {
    let ready = false;
    let pending;
    const seen = new Set();
    const stop = () => socket.terminate();
    const cancelConnection = () => controller.abort();
    function fail(code) {
      if (!controller.signal.aborted) reject(new Error(code));
      cancelConnection();
    }
    const registration = setTimeout(() => fail('registration_timeout'), 10000);
    const { signal } = controller;
    signal.addEventListener('abort', stop, { once: true });
    socket.once('error', () => fail('transport_error'));
    socket.once('close', () => {
      signal.removeEventListener('abort', stop);
      clearTimeout(registration);
      cancelConnection();
      if (ready) resolve();
      else reject(new Error('registration_failed'));
    });
    function send(frame) {
      if (signal.aborted || socket.readyState !== WebSocket.OPEN) return cancelConnection();
      socket.send(JSON.stringify(frame), (error) => {
        if (error) fail('transport_error');
      });
    }
    socket.once('open', () =>
      send({
        type: 'auth',
        version: 1,
        token,
        agentId,
        adapter: 'hi-cua',
        platform: 'ios',
        name: 'iOS Simulator',
      }),
    );
    socket.on('message', async (data, binary) => {
      if (signal.aborted) return;
      if (binary) return fail('invalid_frame');
      try {
        const frame = JSON.parse(data.toString());
        if (!ready) {
          readyMessage.parse(frame);
          clearTimeout(registration);
          ready = true;
          onReady();
          return;
        }
        if (cancel.safeParse(frame).success) {
          if (pending?.id === frame.cancel) {
            pending.abort.abort();
            pending = undefined;
          }
          return;
        }
        const { id, action } = request.parse(frame);
        if (pending || seen.has(id)) return fail('request_sequence_error');
        const current = { id, abort: new AbortController() };
        pending = current;
        if (seen.size === 4096) seen.delete(seen.values().next().value);
        seen.add(id);
        const result = await executor.execute(action, current.abort.signal);
        if (!signal.aborted && pending === current) {
          pending = undefined;
          send({ version: 1, id, result });
        }
      } catch {
        // Do not include credentials, UI content, or native errors in diagnostics.
        fail(pending ? 'device_action_failed' : 'invalid_frame');
      }
    });
    if (signal.aborted) stop();
  });
}

async function main([deviceFile, runnerFile]) {
  const config = deviceSchema.parse(await readPrivateFile(deviceFile));
  const runner = await readPrivateFile(runnerFile);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const executor = await createSimulatorExecutor(runner, config.apps, controller.signal);
  try {
    const socket = openDeviceSocket(config);
    await serveDevice(socket, config, executor, controller, () => console.log('ready'));
  } finally {
    stop();
    await executor.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    const reason = /^[a-z]+(?:_[a-z]+)+$/.test(error.message)
      ? error.message
      : 'startup_or_cleanup_failed';
    console.error('iOS computer use stopped:', reason);
    process.exitCode = 1;
  });
}
