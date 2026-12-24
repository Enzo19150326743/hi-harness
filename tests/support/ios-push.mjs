import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import { createLocalCaAndLeafCert } from './local-cert.mjs';

// This fixture owns only the Runtime-to-sender contract. GoRush and APNs
// transport coverage lives with the independent hi-harness-push-service.
export async function localPushService(t) {
  const { caPem, leafCertPem: cert, leafKeyPem: key } = createLocalCaAndLeafCert();
  const token = randomBytes(32).toString('hex');
  const issued = [],
    reads = [],
    traces = [],
    hosts = new Set();
  const server = createServer({ key, cert }, async (req, res) => {
    const reply = (status, result = { accepted: false }) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    try {
      const h = req.headers;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks),
        body = JSON.parse(bytes.toString());
      const host = h['x-hh-push-key'],
        source = h['x-hh-push-source'],
        traceId = h['x-hh-push-trace'];
      const message = [
        'hh-push-v1',
        'POST',
        origin,
        req.url,
        host,
        h['x-hh-push-time'],
        h['x-hh-push-nonce'],
        source,
        traceId,
        createHash('sha256').update(bytes).digest('hex'),
      ].join('\n');
      const publicKey = createPublicKey({
        key: { kty: 'OKP', crv: 'Ed25519', x: host },
        format: 'jwk',
      });
      if (
        req.method !== 'POST' ||
        h.authorization ||
        !hosts.has(host) ||
        !verify(
          null,
          Buffer.from(message),
          publicKey,
          Buffer.from(h['x-hh-push-signature'], 'base64url'),
        )
      )
        return reply(401);
      if (req.url === '/v1/push/read') {
        if (
          source !== 'read' ||
          Object.keys(body).length ||
          !traces.some((item) => item.traceId === traceId)
        )
          return reply(400);
        reads.push(traceId);
        return reply(200, { accepted: true });
      }
      if (body.token !== token) return reply(403);
      if (issued.length) return reply(429);
      traces.push({ source, traceId });
      issued.push({ path: req.url, body });
      reply(200, { accepted: true });
    } catch {
      reply(400);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'https://127.0.0.1:' + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { caPem, token, issued, traces, reads, hosts, env: { HH_PUSH_SERVICE_URL: origin } };
}
