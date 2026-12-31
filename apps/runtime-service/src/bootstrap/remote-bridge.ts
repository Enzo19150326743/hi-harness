import { redactDevicePayload } from '@hi-harness/gateway';
import type { HostOptions } from '@hi-harness/secure-transport';
export function bridge(
  origin: string,
  credential: (id: string) => string,
): Pick<HostOptions, 'dispatchRpc' | 'openUpstreamSync'> {
  return {
    async dispatchRpc(input) {
      const token = credential(input.deviceId);
      // Only the fixed listener receives the local credential. Never inherit caller auth, Host or redirects.
      if (
        typeof input.path !== 'string' ||
        /[\x00-\x20\\#]/.test(input.path) ||
        !input.path.startsWith('/v1/') ||
        !['GET', 'POST'].includes(input.method)
      )
        throw Object.assign(new Error('invalid_request'), { status: 400 });
      const url = new URL(input.path, origin);
      if (
        url.origin !== origin ||
        url.pathname !== input.path.split('?')[0] ||
        /%(?:25|2f|5c|3f|23)/i.test(url.pathname)
      )
        throw Object.assign(new Error('invalid_path'), { status: 400 });
      const headers = new Headers({ authorization: 'Bearer ' + token });
      for (const [name, value] of Object.entries(input.headers ?? {})) {
        if (['content-type', 'x-agent-id', 'x-attachment-name'].includes(name.toLowerCase()))
          headers.set(name, value);
      }
      const body =
        input.bodyBase64 !== undefined
          ? Buffer.from(input.bodyBase64, 'base64')
          : (input.bodyText ?? JSON.stringify(input.body));
      if (input.body !== undefined) headers.set('content-type', 'application/json');
      const response = await fetch(url, {
        method: input.method,
        headers,
        redirect: 'error',
        ...(body !== undefined ? { body } : {}),
      });
      const status = response.status;
      if (
        input.raw ||
        input.responseType ||
        input.bodyBase64 !== undefined ||
        input.bodyText !== undefined
      ) {
        const headers: Record<string, string> = {};
        for (const name of ['content-type', 'content-disposition', 'content-length']) {
          const value = response.headers.get(name);
          if (value) headers[name] = value;
        }
        return {
          status,
          headers,
          ...(input.responseType === 'base64'
            ? { bodyBase64: Buffer.from(await response.arrayBuffer()).toString('base64') }
            : { bodyText: await response.text() }),
        };
      }
      const text = await response.text();
      if (!response.ok) throw Object.assign(new Error('gateway_http_' + status), { status });
      return text ? JSON.parse(text) : null;
    },
    openUpstreamSync({ executor, deviceId, cursor, agentId, mode, onEvent, onClose }) {
      const token = credential(deviceId);
      const path = executor ? '/v1/devices/executor' : '/v1/sync';
      const socket = new WebSocket(origin.replace(/^http/, 'ws') + path);
      socket.onopen = () => {
        const fields = executor
          ? {
              version: 1,
              adapter: executor.adapter,
              platform: executor.platform,
              name: executor.name,
            }
          : { cursor, mode };
        socket.send(JSON.stringify({ type: 'auth', token, agentId, ...fields }));
      };
      socket.onmessage = (event) => {
        try {
          const frame = JSON.parse(String(event.data));
          onEvent(executor ? frame : redactDevicePayload(frame));
        } catch {
          socket.close();
        }
      };
      socket.onclose = onClose;
      socket.onerror = onClose;
      return {
        close: () => socket.close(),
        ...(executor && { send: (message: string) => socket.send(message) }),
      };
    },
  };
}
