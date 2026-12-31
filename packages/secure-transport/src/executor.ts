type Message = Record<string, unknown>;

export interface ExecutorOptions {
  adapter: string;
  platform: string;
  name: string;
  onRequest(action: Message, signal: AbortSignal): Promise<Message>;
  onReady?(): void;
  onClose(): void;
}

export function createExecutorReceiver(
  options: Pick<ExecutorOptions, 'onRequest' | 'onReady' | 'onClose'>,
  send: (frame: Message) => void,
) {
  let current: { id: string; controller: AbortController } | undefined;
  let ready = false;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    current?.controller.abort();
    options.onClose();
  }
  return {
    close,
    message(frame: unknown) {
      if (closed) return;
      if (!frame || typeof frame !== 'object') return close();
      const { version, id, type, action, cancel } = frame as Message;
      if (version !== 1) return close();
      if (!ready) {
        if (type !== 'ready') return close();
        ready = true;
        return options.onReady?.();
      }
      if (typeof cancel === 'string') {
        if (current?.id === cancel) {
          current.controller.abort();
          current = undefined;
        }
        return;
      }
      if (
        current ||
        typeof id !== 'string' ||
        !action ||
        typeof action !== 'object' ||
        Array.isArray(action)
      )
        return close();
      const controller = new AbortController();
      current = { id, controller };
      void options
        .onRequest(action as Message, controller.signal)
        .catch(() => ({ ok: false, error: 'device_action_failed' }))
        .then((result) => {
          if (controller.signal.aborted) return;
          current = undefined;
          send({ version, id, result });
        })
        .catch(close);
    },
  };
}
