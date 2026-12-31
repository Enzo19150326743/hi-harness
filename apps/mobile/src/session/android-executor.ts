import type { DeviceGrantSource } from '@hi-harness/contracts';
import type { MobileAuthenticatedTransport } from '../transport/direct-tls-core';

interface ComputerUseModule {
  execute(action: string): Promise<string>;
  reset(): void;
}

export function attachAndroidExecutor(
  transport: MobileAuthenticatedTransport,
  source: DeviceGrantSource | undefined,
  name: string,
) {
  const { openExecutor } = transport;
  if (source !== 'pairing' || !openExecutor) return;
  const native = globalThis.expo?.modules?.HhComputerUse as ComputerUseModule | undefined;
  if (!native?.execute) return;

  let stopped = false;
  let stream: { close(): void } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;

  const connect = () => {
    stream = openExecutor({
      adapter: 'hi-cua',
      platform: 'android',
      name,
      onReady() {
        delay = 1000;
      },
      async onRequest(action, signal) {
        const cancel = () => native.reset();
        if (action.type !== 'status') signal.addEventListener('abort', cancel);
        try {
          return JSON.parse(await native.execute(JSON.stringify(action)));
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      },
      onClose(retryable = true) {
        native.reset();
        stream = undefined;
        if (stopped || !retryable) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 60_000);
      },
    });
  };

  connect();
  return () => {
    stopped = true;
    if (retry !== undefined) clearTimeout(retry);
    stream?.close();
  };
}
