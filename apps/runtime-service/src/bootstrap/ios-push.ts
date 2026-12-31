import { createHash, randomUUID } from 'node:crypto';
import type { RuntimeServiceConfig } from '../api.js';
import type { PushProvider, PushSigner, PushSource } from './push-registry.js';

// This protocol uses the public key already authenticated during Direct/Hub pairing.
// The signing domain is prepended inside the host, never accepted from the network.
export function createIosPush(config: NonNullable<RuntimeServiceConfig['iosPush']>): PushProvider {
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.origin !== config.origin)
    throw new Error('Expected an HTTPS push service origin');
  async function post(
    signer: PushSigner,
    path: string,
    source: PushSource | 'read',
    traceId: string,
    data: object,
  ) {
    const body = JSON.stringify(data),
      timestamp = String(Math.floor(Date.now() / 1000)),
      nonce = randomUUID();
    const message = [
      'POST',
      origin.origin,
      path,
      signer.publicKey,
      timestamp,
      nonce,
      source,
      traceId,
      createHash('sha256').update(body).digest('hex'),
    ].join('\n');
    const response = await fetch(new URL(path, origin), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body,
      headers: {
        'content-type': 'application/json',
        'x-hh-push-key': signer.publicKey,
        'x-hh-push-time': timestamp,
        'x-hh-push-nonce': nonce,
        'x-hh-push-source': source,
        'x-hh-push-trace': traceId,
        'x-hh-push-signature': signer.sign(message),
      },
    }).catch((error: unknown) => {
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      // DNS and connect failures precede transmission. Other failures can follow acceptance.
      if (
        code &&
        ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
      )
        return null;
      throw error;
    });
    if (!response) return 0;
    if (response.status === 202) {
      const result = (await response.json()) as { muted?: boolean };
      return result?.muted === true ? 202 : 502;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return response.status;
    }
    const result = (await response.json()) as { accepted?: boolean };
    return result?.accepted === true ? 200 : 502;
  }
  const send: PushProvider = async ({ target, binding, source, traceId, signer, thread }) => {
    const manual = source === 'mac_test' || source === 'ios_test';
    if (!manual && !config.automatic) return 403;
    return post(signer, manual ? '/v1/push/test' : '/v1/push/notice', source, traceId, {
      token: target.token,
      binding,
      ...(thread ? { thread } : {}),
      appId: 'v' in target ? target.appId : 'com.hiharness.mobile',
      ...(!manual ? { kind: source, id: traceId } : {}),
      ...(!manual && 'v' in target && target.kinds ? { legacyKinds: target.kinds } : {}),
    });
  };
  send.reportRead = (signer, traceId) => post(signer, '/v1/push/read', 'read', traceId, {});
  return send;
}
