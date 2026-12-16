import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIP } from 'node:net';
import { readTextFile } from '@hi-harness/fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnalytics, uaHint } from './analytics.js';
import { openHostTokens } from './host-tokens.js';
import { WebSocketServer } from 'ws';

const MAX_BODY_BYTES = 40 * 1024 * 1024;
const RATE_WINDOW_MS = 60_000;
const rootDir = dirname(fileURLToPath(import.meta.url));

function send(ws, text) {
  if (ws.readyState !== ws.OPEN) return;
  if (ws.bufferedAmount > MAX_BODY_BYTES) return ws.terminate();
  ws.send(text);
}

function tokenMatch(provided, expected) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function extractToken(req) {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim();
  }
  return '';
}

/**
 * Zero-Knowledge Hub Relay Server with 2-role credential isolation:
 * - hostToken  (required by default): authorizes Runtime Host outbound registration (/v1/relay/host).
 * - adminToken (required by default): authorizes Admin dashboard & management APIs (/api/stats, /api/hosts/:id/disconnect).
 * Client authentication is handled end-to-end by the Runtime Host (one-time QR pairCode + Ed25519 device keys).
 *
 * Managed host credentials are stored as hashes alongside their routing grants.
 * NEVER stores or decrypts plaintext payloads, pairing codes, or Runtime tokens.
 */
export async function startHubRelayServer({
  host = '0.0.0.0',
  port = 8787,
  tls,
  hostToken,
  adminToken,
  maxRequestsPerMinute = 300,
  heartbeatMs = 20_000,
  onWireFrame,
  logHours,
  logRetention,
  dataDir,
  statsFile,
} = {}) {
  const effectiveHostToken = hostToken ?? randomBytes(24).toString('base64url');
  const effectiveAdminToken = adminToken ?? randomBytes(24).toString('base64url');
  if (
    !effectiveHostToken ||
    !effectiveAdminToken ||
    typeof effectiveHostToken !== 'string' ||
    typeof effectiveAdminToken !== 'string' ||
    effectiveHostToken.trim() !== effectiveHostToken ||
    effectiveAdminToken.trim() !== effectiveAdminToken ||
    tokenMatch(effectiveHostToken, effectiveAdminToken)
  )
    throw new Error('Host and admin credentials must be distinct non-empty tokens');
  const adminHtml = Buffer.from(await readTextFile(join(rootDir, '..', 'admin.html')));

  const startedAt = Date.now();
  const hostEntries = new Map(); // hostId -> { ws, ip, connectedAt, lastSeenAt, rpcCount, frameCount, bytesRelayed, devices: Map<deviceId, lastSeenAt> }
  const seenDevices = new Map(); // deviceId -> { hostId, firstSeenAt, lastSeenAt, rpcCount, onlineStreams }
  const analytics = await createAnalytics({
    seenDevices,
    logHours,
    logRetention,
    dataDir,
    statsFile,
  });
  function scheduleExpiry(hostId, entry, expiresAt) {
    clearTimeout(entry.expiry);
    if (expiresAt === null || hostEntries.get(hostId) !== entry) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      hostEntries.delete(hostId);
      entry.ws.terminate();
      return;
    }
    entry.expiry = setTimeout(
      () => scheduleExpiry(hostId, entry, expiresAt),
      Math.min(remaining, 2147483647),
    );
    entry.expiry.unref();
  }

  const tokens = await openHostTokens(dataDir, hostEntries, (id, target, enabled, expiresAt) => {
    for (const [hostId, entry] of hostEntries) {
      if (entry.tokenId !== id || (target && target !== hostId)) continue;
      scheduleExpiry(hostId, entry, enabled ? expiresAt : 0);
    }
  });
  const pendingRpcs = new Map(); // reqId -> { resolve, reject, timer, hostId }
  const clientStreams = new Map(); // streamId -> { ws, hostId, deviceId, ip, openedAt }
  const rateBuckets = new Map(); // ip -> { count, resetAt }
  const trustLoopbackProxy = process.env.HUB_TRUST_LOOPBACK_PROXY === '1';

  const totals = {
    rpcCount: 0,
    streamFrameCount: 0,
    bytesRelayed: 0,
    rateLimitedCount: 0,
    authRejectedCount: 0,
  };

  function clientIpFrom(req) {
    const peer = req.socket?.remoteAddress?.replace(/^::ffff:/, '') ?? '';
    if (!trustLoopbackProxy || peer !== '127.0.0.1') return peer;
    const ip = req.headers['x-real-ip'];
    return typeof ip === 'string' && isIP(ip) ? ip : peer;
  }

  function allowRate(ip) {
    if (!ip || maxRequestsPerMinute <= 0) return true;
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && rateBuckets.size >= 8192) rateBuckets.delete(rateBuckets.keys().next().value);
      rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    if (bucket.count >= maxRequestsPerMinute) {
      totals.rateLimitedCount++;
      return false;
    }
    bucket.count++;
    return true;
  }

  function isAdmin(req) {
    return tokenMatch(extractToken(req), effectiveAdminToken);
  }

  function touchDevice(deviceId, hostId, { rpc = false, streamDelta = 0 } = {}) {
    if (streamDelta === -1) analytics.record('stream_close', hostId, deviceId);
    if (typeof deviceId !== 'string' || !/^[a-f0-9]{16,64}$/i.test(deviceId)) return;
    const now = Date.now();
    const entry = seenDevices.get(deviceId) ?? {
      deviceId,
      hostId,
      firstSeenAt: now,
      lastSeenAt: now,
      rpcCount: 0,
      onlineStreams: 0,
    };
    entry.hostId = hostId;
    entry.lastSeenAt = now;
    if (rpc) entry.rpcCount++;
    entry.onlineStreams = Math.max(0, entry.onlineStreams + streamDelta);
    seenDevices.set(deviceId, entry);

    const h = hostEntries.get(hostId);
    if (h) h.devices.set(deviceId, now);
  }

  function liveSummary() {
    const now = Date.now();
    return {
      ok: true,
      service: 'hh-hub-relay',
      mode: 'zero-knowledge-e2ee-relay',
      uptimeSeconds: Math.floor((now - startedAt) / 1000),
      authPolicy: {
        hostAuthRequired: Boolean(effectiveHostToken),
        adminAuthRequired: Boolean(effectiveAdminToken),
      },
      summary: {
        onlineHosts: hostEntries.size,
        totalDevicesSeen: seenDevices.size,
        onlineDevices: [...seenDevices.values()].filter((d) => d.onlineStreams > 0).length,
        activeStreams: clientStreams.size,
        rpcCount: totals.rpcCount,
        streamFrameCount: totals.streamFrameCount,
        bytesRelayed: totals.bytesRelayed,
        rateLimitedCount: totals.rateLimitedCount,
        authRejectedCount: totals.authRejectedCount,
      },
    };
  }

  function statsSnapshot() {
    const hosts = [...hostEntries.entries()].map(([hostId, h]) => ({
      hostId,
      ip: h.ip,
      connectedAt: new Date(h.connectedAt).toISOString(),
      lastSeenAt: new Date(h.lastSeenAt).toISOString(),
      knownDevices: h.devices.size,
      activeStreams: [...clientStreams.values()].filter((s) => s.hostId === hostId).length,
      rpcCount: h.rpcCount,
      frameCount: h.frameCount,
      bytesRelayed: h.bytesRelayed,
    }));

    const devices = [...seenDevices.values()]
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 100)
      .map((d) => ({
        deviceId: d.deviceId,
        uaHint: d.uaHint,
        hostId: d.hostId,
        online: d.onlineStreams > 0,
        onlineStreams: d.onlineStreams,
        rpcCount: d.rpcCount,
        firstSeenAt: new Date(d.firstSeenAt).toISOString(),
        lastSeenAt: new Date(d.lastSeenAt).toISOString(),
      }));

    return { ...liveSummary(), hosts, devices };
  }

  const requestHandler = async (req, res) => {
    const reqUrl = URL.parse(req.url ?? '/', 'http://localhost');
    if (!reqUrl) return res.writeHead(400).end();
    res.setHeader('cache-control', 'no-store');
    if (reqUrl.pathname.startsWith('/v1/relay/')) {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'content-type, authorization');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
    }

    if (req.method === 'GET' && ['/healthz', '/health'].includes(reqUrl.pathname)) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'hh-hub-relay',
          connectedHosts: hostEntries.size,
          activeStreams: clientStreams.size,
          totalDevicesSeen: seenDevices.size,
          hostAuthRequired: Boolean(effectiveHostToken),
        }),
      );
      return;
    }

    // Lightweight online probe for paired clients (returns only online boolean for the queried hostId).
    if (req.method === 'GET' && reqUrl.pathname === '/v1/relay/host-status') {
      const hostId = reqUrl.searchParams.get('hostId') ?? '';
      if (!/^[a-f0-9]{16,64}$/i.test(hostId)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_host_id' }));
        return;
      }
      const entry = hostEntries.get(hostId);
      const online = Boolean(entry && entry.ws.readyState === entry.ws.OPEN);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, hostId, online }));
      return;
    }

    if (
      req.method === 'GET' &&
      ['/', '/admin', '/admin/analysis', '/admin/tokens'].includes(reqUrl.pathname)
    ) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(adminHtml);
      return;
    }

    // Admin routes strictly require adminToken
    if (reqUrl.pathname.startsWith('/api/') && !isAdmin(req)) {
      totals.authRejectedCount++;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'admin_unauthorized' }));
      return;
    }
    if (reqUrl.pathname === '/api/host-tokens' || reqUrl.pathname.startsWith('/api/host-tokens/')) {
      return tokens.handle(req, res, reqUrl.pathname);
    }
    const report = /^\/api\/analytics\/(hourly|recent|summary)$/.exec(reqUrl.pathname);
    if (req.method === 'GET' && (reqUrl.pathname === '/api/stats' || report)) {
      const data = report
        ? analytics.query(report[1], reqUrl.searchParams)
        : reqUrl.searchParams.get('view') === 'summary'
          ? liveSummary()
          : statsSnapshot();
      res.writeHead(data.error ? 400 : 200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(data));
      return;
    }

    const kickMatch = /^\/api\/hosts\/([a-f0-9]{16,64})\/disconnect$/i.exec(reqUrl.pathname);
    if (req.method === 'POST' && kickMatch) {
      const target = hostEntries.get(kickMatch[1]);
      if (target) {
        try {
          target.ws.close();
        } catch {}
        hostEntries.delete(kickMatch[1]);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, disconnected: Boolean(target) }));
      return;
    }

    const ip = clientIpFrom(req);
    if (!allowRate(ip)) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'rate_limited' }));
      return;
    }

    // Client RPC route forwards opaque E2EE envelopes only to online registered Hosts.
    if (req.method === 'POST' && reqUrl.pathname === '/v1/relay/rpc') {
      if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'payload_too_large' }));
        return;
      }
      const chunks = [];
      let total = 0;
      for await (const c of req) {
        total += c.length;
        if (total > MAX_BODY_BYTES) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'payload_too_large' }));
          return;
        }
        chunks.push(c);
      }
      const rawText = Buffer.concat(chunks).toString('utf8');
      onWireFrame?.('c2h_rpc', rawText);

      let body;
      try {
        body = JSON.parse(rawText);
        if (!body?.envelope || typeof body.envelope !== 'object')
          throw new Error('invalid_envelope');
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_json' }));
        return;
      }

      const hostEntry = hostEntries.get(body.targetHostId);
      if (!hostEntry || hostEntry.ws.readyState !== hostEntry.ws.OPEN) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'host_offline' }));
        return;
      }

      totals.rpcCount++;
      totals.bytesRelayed += total;
      hostEntry.rpcCount++;
      hostEntry.bytesRelayed += total;
      hostEntry.lastSeenAt = Date.now();
      const deviceId = body.deviceId ?? body.envelope?.deviceId;
      touchDevice(deviceId, body.targetHostId, { rpc: true });
      analytics.record(
        'rpc',
        body.targetHostId,
        deviceId,
        total,
        uaHint(req.headers['user-agent']),
      );

      const reqId = randomUUID();
      try {
        const result = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pendingRpcs.delete(reqId);
            reject(Object.assign(new Error('relay_timeout'), { status: 504 }));
          }, 20_000);
          pendingRpcs.set(reqId, { resolve, reject, timer, host: hostEntry.ws });
          send(
            hostEntry.ws,
            JSON.stringify({
              kind: 'rpc_req',
              reqId,
              clientIp: ip,
              envelope: body.envelope,
            }),
          );
        });
        const outText = JSON.stringify({ envelope: result.envelope });
        const outBytes = Buffer.byteLength(outText);
        totals.bytesRelayed += outBytes;
        hostEntry.bytesRelayed += outBytes;
        analytics.record(null, body.targetHostId, deviceId, outBytes);
        onWireFrame?.('h2c_rpc', outText);
        res.writeHead(result.status ?? 200, { 'content-type': 'application/json' });
        res.end(outText);
      } catch (err) {
        res.writeHead(err?.status ?? 502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message ?? 'relay_failed' }));
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  };

  function handle(req, res) {
    requestHandler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }
  const server = tls ? createHttpsServer(tls, handle) : createHttpServer(handle);

  const registration = Symbol('host registration');
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_BODY_BYTES,
    // Let ws validate the handshake before a new Host ID can occupy a slot.
    verifyClient({ req }, done) {
      const host = req[registration];
      if (!host) return done(true);
      const secret = extractToken(req);
      if (tokenMatch(secret, effectiveHostToken)) return done(true);
      try {
        host.grant = tokens.admit(secret, host.hostId);
      } catch {
        console.error('Hub host registration failed while accessing credential storage');
        return done(false, 503);
      }
      if (!host.grant) {
        totals.authRejectedCount++;
        return done(false, 401);
      }
      done(true);
    },
  });
  server.on('upgrade', (req, socket, head) => {
    const reqUrl = URL.parse(req.url ?? '/', 'http://localhost');

    if (!reqUrl) return socket.destroy();
    if (!allowRate(clientIpFrom(req))) return socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
    if (reqUrl.pathname === '/v1/relay/host') {
      const hostId = reqUrl.searchParams.get('hostId');
      if (!hostId || !/^[a-f0-9]{16,64}$/i.test(hostId)) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const ip = clientIpFrom(req);
      req[registration] = { hostId };
      wss.handleUpgrade(req, socket, head, (ws) => {
        const prev = hostEntries.get(hostId);
        if (prev && prev.ws !== ws) {
          try {
            prev.ws.close();
          } catch {}
        }
        const now = Date.now();
        const grant = req[registration].grant;
        const entry = {
          tokenId: grant?.id,
          ws,
          ip,
          alive: true,
          connectedAt: now,
          lastSeenAt: now,
          rpcCount: prev?.rpcCount ?? 0,
          frameCount: prev?.frameCount ?? 0,
          bytesRelayed: prev?.bytesRelayed ?? 0,
          devices: prev?.devices ?? new Map(),
        };
        hostEntries.set(hostId, entry);
        analytics.record('host_online', hostId);

        ws.on('error', () => ws.terminate());
        ws.on('pong', () => {
          entry.alive = true;
          entry.lastSeenAt = Date.now();
        });

        ws.on('message', (raw) => {
          const text = String(raw);
          entry.alive = true;
          entry.lastSeenAt = Date.now();
          onWireFrame?.('host_ws', text);
          let packet;
          try {
            packet = JSON.parse(text);
          } catch {
            return;
          }
          if (!packet || hostEntries.get(hostId)?.ws !== ws) return;
          if (packet.kind === 'ping') {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ kind: 'pong', ts: packet.ts ?? Date.now() }));
            }
            return;
          }
          if (packet.kind === 'pong') {
            return;
          }
          if (packet.kind === 'rpc_res' && packet.reqId) {
            const pending = pendingRpcs.get(packet.reqId);
            if (pending?.host === ws) {
              clearTimeout(pending.timer);
              pendingRpcs.delete(packet.reqId);
              const status =
                Number.isInteger(packet.status) && packet.status >= 200 && packet.status <= 599
                  ? packet.status
                  : 502;
              pending.resolve({ status, envelope: packet.envelope });
            }
            return;
          }
          if (packet.kind === 'stream_frame' && packet.streamId) {
            const client = clientStreams.get(packet.streamId);
            if (client?.host === ws && client.ws.readyState === client.ws.OPEN) {
              const outText = JSON.stringify({ envelope: packet.envelope });
              const outBytes = Buffer.byteLength(outText);
              totals.streamFrameCount++;
              totals.bytesRelayed += outBytes;
              entry.frameCount++;
              entry.bytesRelayed += outBytes;
              analytics.record(null, hostId, client.deviceId, outBytes);
              onWireFrame?.('h2c_stream', outText);
              send(client.ws, outText);
            }
            return;
          }
          if (packet.kind === 'stream_close' && packet.streamId) {
            const client = clientStreams.get(packet.streamId);
            if (client?.host === ws) {
              clientStreams.delete(packet.streamId);
              touchDevice(client.deviceId, hostId, { streamDelta: -1 });
              try {
                client.ws.close();
              } catch {}
            }
          }
        });
        ws.on('close', () => {
          clearTimeout(entry.expiry);
          if (hostEntries.get(hostId)?.ws === ws) hostEntries.delete(hostId);
          analytics.record('host_offline', hostId);
          for (const [id, pending] of pendingRpcs) {
            if (pending.host !== ws) continue;
            pendingRpcs.delete(id);
            clearTimeout(pending.timer);
            pending.reject(Object.assign(new Error('host_offline'), { status: 503 }));
          }
          for (const [sid, st] of [...clientStreams.entries()]) {
            if (st.host === ws) {
              clientStreams.delete(sid);
              touchDevice(st.deviceId, hostId, { streamDelta: -1 });
              try {
                st.ws.close();
              } catch {}
            }
          }
        });
        if (grant) scheduleExpiry(hostId, entry, grant.expiresAt);
      });
      return;
    }

    if (reqUrl.pathname === '/v1/relay/stream') {
      const hostId = reqUrl.searchParams.get('hostId');
      const deviceId = reqUrl.searchParams.get('deviceId') ?? '';
      const hostEntry = hostId ? hostEntries.get(hostId) : null;
      if (!hostEntry || hostEntry.ws.readyState !== hostEntry.ws.OPEN) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }
      const ip = clientIpFrom(req);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const streamId = randomUUID();
        ws.on('error', () => ws.terminate());
        const stream = { ws, hostId, deviceId, host: hostEntry.ws, alive: true };
        clientStreams.set(streamId, stream);
        ws.on('pong', () => {
          stream.alive = true;
        });
        touchDevice(deviceId, hostId, { streamDelta: 1 });
        analytics.record('stream_open', hostId, deviceId, 0, uaHint(req.headers['user-agent']));
        send(hostEntry.ws, JSON.stringify({ kind: 'stream_open', streamId, clientIp: ip }));

        ws.on('message', (raw) => {
          const text = String(raw);
          const bytes = Buffer.byteLength(text);
          totals.streamFrameCount++;
          totals.bytesRelayed += bytes;
          hostEntry.frameCount++;
          hostEntry.bytesRelayed += bytes;
          analytics.record(null, hostId, deviceId, bytes);
          hostEntry.lastSeenAt = Date.now();
          onWireFrame?.('c2h_stream', text);
          try {
            const packet = JSON.parse(text);
            if (hostEntry.ws.readyState === hostEntry.ws.OPEN) {
              send(
                hostEntry.ws,
                JSON.stringify({ kind: 'stream_frame', streamId, envelope: packet.envelope }),
              );
            }
          } catch {}
        });
        ws.on('close', () => {
          if (clientStreams.delete(streamId)) {
            touchDevice(deviceId, hostId, { streamDelta: -1 });
            if (hostEntry.ws.readyState === hostEntry.ws.OPEN) {
              send(hostEntry.ws, JSON.stringify({ kind: 'stream_close', streamId }));
            }
          }
        });
      });
      return;
    }

    socket.destroy();
  });

  const heartbeatTimer =
    heartbeatMs > 0
      ? setInterval(() => {
          for (const stream of clientStreams.values()) {
            if (!stream.alive) stream.ws.terminate();
            else if (stream.ws.readyState === stream.ws.OPEN) {
              stream.alive = false;
              stream.ws.ping();
            }
          }
          for (const [hostId, entry] of [...hostEntries.entries()]) {
            if (!entry.alive) {
              hostEntries.delete(hostId);
              try {
                entry.ws.terminate();
              } catch {}
              continue;
            }
            entry.alive = false;
            try {
              if (entry.ws.readyState === entry.ws.OPEN) entry.ws.ping();
            } catch {
              hostEntries.delete(hostId);
              try {
                entry.ws.terminate();
              } catch {}
            }
          }
        }, heartbeatMs)
      : null;

  heartbeatTimer?.unref();
  await new Promise((resolveListen, reject) => {
    function listenError(error) {
      tokens.close();
      reject(error);
    }
    server.once('error', listenError);
    server.listen(port, host, () => {
      server.off('error', listenError);
      resolveListen();
    });
  });
  const addr = server.address();
  const scheme = tls ? 'https' : 'http';
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  return {
    url: `${scheme}://${displayHost}:${addr.port}`,
    adminUrl: `${scheme}://${displayHost}:${addr.port}/admin`,
    tls: Boolean(tls),
    port: addr.port,
    hostToken: effectiveHostToken || null,
    adminToken: effectiveAdminToken || null,
    logHours: analytics.logHours,
    stats: statsSnapshot,
    async close() {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      for (const p of pendingRpcs.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('hub_closed'));
      }
      pendingRpcs.clear();
      for (const ws of wss.clients) ws.terminate();
      await Promise.all([new Promise((r) => wss.close(r)), new Promise((r) => server.close(r))]);
      tokens.close();
      await analytics.close();
    },
  };
}
