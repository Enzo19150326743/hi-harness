type Listener = (logo: string) => void;
type Request = {
  pluginId: string;
  key: string;
  listeners: Set<Listener>;
  logo?: string;
  retry?: ReturnType<typeof setTimeout>;
  attempts: number;
};

const retryDelays = [1000, 3000];
// Leave connections free for catalog requests while the user changes filters.
const concurrency = 4;

// A card and its open detail share one request. Only mounted consumers own
// retries; the Runtime owns the persistent cache and the URL allowlist.
export function createApplicationLogos(
  load: (pluginId: string, key: string) => Promise<{ logo: string }>,
) {
  const requests = new Map<string, Request>();
  const queue = new Set<Request>();
  let active = 0;

  function pump() {
    while (active < concurrency && queue.size) {
      const request = queue.values().next().value!;
      queue.delete(request);
      active++;
      void run(request);
    }
  }

  async function run(request: Request) {
    try {
      // A transient transport failure and a missing image both leave the
      // original placeholder in place while the catalog stays usable.
      const result = await load(request.pluginId, request.key).catch(() => undefined);
      if (!request.listeners.size) return;
      if (result?.logo) {
        request.logo = result.logo;
        for (const notify of request.listeners) notify(result.logo);
      } else {
        const delay = retryDelays[request.attempts++];
        if (delay !== undefined) {
          request.retry = setTimeout(() => {
            queue.add(request);
            pump();
          }, delay);
        }
      }
    } finally {
      active--;
      pump();
    }
  }

  return (pluginId: string, key: string, notify: Listener) => {
    const id = JSON.stringify([pluginId, key]);
    let request = requests.get(id);
    if (!request) {
      request = { pluginId, key, listeners: new Set(), attempts: 0 };
      requests.set(id, request);
      queue.add(request);
    }
    request.listeners.add(notify);
    if (request.logo) notify(request.logo);
    pump();
    return () => {
      request.listeners.delete(notify);
      if (request.listeners.size) return;
      clearTimeout(request.retry);
      queue.delete(request);
      requests.delete(id);
    };
  };
}
