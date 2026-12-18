import type { PiOptions } from '../contract.js';
import type { HistoryPage } from '../pi-history.js';
import { PiRpc, type HostCall } from './pi-rpc.js';

// Reuse the authenticated native CLI for consecutive page reads. Its in-memory session index
// belongs to this driver; keep at most one reader and release it when paging stops.
export class PiHistoryReader {
  private rpc: PiRpc | undefined;
  private version?: string;
  supportsFork = false;
  get activeVersion() {
    return this.rpc?.alive ? this.version : undefined;
  }
  private idle?: ReturnType<typeof setTimeout>;
  private tail: Promise<void> = Promise.resolve();
  private receive: HostCall | undefined;
  private closed = false;
  constructor(private readonly options: PiOptions) {}

  read(id: string, cursor?: string, limit?: number): Promise<HistoryPage> {
    const operation = this.tail.then(async () => {
      if (this.closed) throw new Error('Driver disposed');
      if (!this.options.sessionDir) throw new Error('Pi history requires a session directory');
      clearTimeout(this.idle);
      let result: Omit<HistoryPage, 'messages'> | undefined;
      let failure: string | undefined;
      const messages: HistoryPage['messages'] = [];
      this.receive = async (method, data) => {
        if (method === 'messages') messages.push(...(data as HistoryPage['messages']));
        else if (method === 'history') result = data as typeof result;
        else if (method === 'historyError') failure = String(data);
        else throw new Error('Unexpected Pi history call');
      };
      try {
        if (!this.rpc?.alive) {
          const { rpc, version, supportsFork } = await PiRpc.start(
            this.options,
            this.options.cwd,
            ['--no-session'],
            async (method, data) => {
              if (method === 'bootstrap')
                return {
                  models: [],
                  tools: [],
                  shell: false,
                  history: {
                    cwd: this.options.cwd,
                    directory: this.options.sessionDir,
                    read: true,
                  },
                };
              if (method === 'ready') return;
              if (!this.receive) throw new Error('No active Pi history read');
              return this.receive(method, data);
            },
          );
          this.rpc = rpc;
          this.version = version;
          this.supportsFork = supportsFork;
        }
        if (this.closed) throw new Error('Driver disposed');
        // Pi executes registered slash commands before model selection or inference.
        await this.rpc.request({
          type: 'prompt',
          message: '/hh-history-page ' + JSON.stringify({ id, cursor, limit }),
        });
        if (failure) throw new Error(failure);
        if (!result) throw new Error('Pi history unavailable');
        return { ...result, messages };
      } finally {
        this.receive = undefined;
        if (!this.closed && this.rpc) {
          const reader = this.rpc;
          this.idle = setTimeout(() => {
            this.rpc = undefined;
            this.tail = reader.stop();
            // Idle shutdown has no caller; the next read or close also waits for it.
            void this.tail.catch(() => {});
          }, 20_000);
          this.idle.unref();
        }
      }
    });
    this.tail = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  async close() {
    this.closed = true;
    clearTimeout(this.idle);
    const active = this.rpc;
    await Promise.all([this.tail, active?.stop()]);
    // A child may have finished its startup handshake during close.
    if (this.rpc !== active) await this.rpc?.stop();
    this.rpc = undefined;
  }
}
