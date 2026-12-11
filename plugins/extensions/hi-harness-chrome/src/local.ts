import type {
  OutputService,
  RequestContext,
  Task,
  ToolOrigin,
  ToolInvocation,
} from '@hi-harness/contracts';
import type { SqliteStorageHandle } from '@hi-harness/storage';
import { fileModifiedAt } from '@hi-harness/fs';
import {
  CorruptPairingFileError,
  readPairingFile,
  resetCorruptPairingFile,
} from './pairing-file.js';
import type { BrowserOperations } from './operations.js';
import type { createBrowserCompanion } from './companion.js';
import type { createBrowserActions } from './actions.js';

type TaskEdit = { before: Task; task: Task; origin: ToolOrigin };
type Ports = Omit<BrowserOperations, 'actions'> & {
  storage: Pick<SqliteStorageHandle, 'transaction' | 'tasks'>;
};
export const localChromeConnection = {
  open(root: string, ports: Ports, pairingFile: string) {
    let companion: ReturnType<typeof createBrowserCompanion> | undefined;
    let journal: ReturnType<typeof createBrowserActions> | undefined;
    let loading: Promise<NonNullable<typeof companion>> | undefined;
    let startup: Promise<void> | undefined;
    let authorizationRead: Promise<void> | undefined;
    let restored = false;
    let failedAt: number | null | undefined;
    let closed = false;
    const effects = new Set<Promise<void>>();
    function load() {
      return (loading ??= Promise.all([import('./companion.js'), import('./actions.js')])
        .then(([{ createBrowserCompanion }, { createBrowserActions }]) => {
          journal ??= createBrowserActions(ports.storage);
          return (companion = createBrowserCompanion(
            root,
            { ...ports, actions: journal },
            pairingFile,
          ));
        })
        .catch((e) => {
          loading = undefined;
          throw e;
        }));
    }
    function restore(retry = false) {
      if (retry && failedAt !== undefined) {
        startup = undefined;
        failedAt = undefined;
      }
      if (startup) return startup;
      let publishAuthorization!: () => void;
      authorizationRead = new Promise<void>((resolve) => {
        publishAuthorization = resolve;
      });
      startup = (async () => {
        const saved = await readPairingFile(pairingFile);
        if (saved && !closed) {
          const backend = await load();
          if (!closed) await backend.restore(saved, publishAuthorization);
        }
        restored = true;
      })()
        .catch(async (e) => {
          if (closed) return;
          failedAt = (await fileModifiedAt(pairingFile))?.getTime() ?? null;
          throw e;
        })
        .finally(publishAuthorization);
      return startup;
    }
    return {
      restore,
      paired: (ctx: RequestContext) => !closed && (companion?.live.paired(ctx) ?? false),
      async invoke(ctx: RequestContext, call: ToolInvocation) {
        const { invokeBrowserTool } = await import('./tool-plugin.js');
        return invokeBrowserTool(closed ? undefined : companion?.live, ctx, call);
      },
      async state(ctx: RequestContext) {
        const repaired =
          failedAt !== undefined &&
          ((await fileModifiedAt(pairingFile))?.getTime() ?? null) !== failedAt;
        try {
          await restore(repaired);
        } catch (error) {
          if (!(error instanceof CorruptPairingFileError)) throw error;
          return { corrupt: true, waiting: false, connected: false, ready: false };
        }
        return companion?.state(ctx) ?? { waiting: false, connected: false, ready: false };
      },
      async issue(ctx: RequestContext, bearer: string, language: 'en' | 'zh-CN') {
        await restore(true);
        const backend = await load();
        if (closed) throw Error('browser_closed');
        return backend.issue(ctx, bearer, language);
      },
      async revoke(ctx: RequestContext, repair = false) {
        if (repair) {
          try {
            await restore(true);
          } catch (error) {
            if (!(error instanceof CorruptPairingFileError)) throw error;
            await resetCorruptPairingFile(pairingFile);
            await restore(true);
          }
          return;
        }
        await restore(true);
        await companion?.revoke(ctx);
      },
      async taskReceiptKey(ctx: RequestContext, task: Task) {
        if (restored && !companion?.state(ctx).authorized) return;
        try {
          // A normal output can race recovery. Its deduplication key only needs the indexed task link.
          const { browserTaskReceiptKey } = await import('./actions.js');
          return await browserTaskReceiptKey(ports.storage, ctx, task);
        } catch (error) {
          ports.maintenanceError?.(error);
        }
      },
      taskEdited(
        ctx: RequestContext,
        edit: TaskEdit,
        outputs: Pick<OutputService, 'request' | 'observePresence'>,
      ) {
        if (
          closed ||
          edit.origin.freshBackground ||
          edit.task.worker !== 'agent' ||
          !['done', 'awaiting_confirmation'].includes(edit.task.state) ||
          (restored && !companion?.state(ctx).authorized)
        )
          return;
        const effect = (async () => {
          if (!restored) {
            void restore().catch((error) => ports.maintenanceError?.(error));
            await authorizationRead;
          }
          const backend = companion;
          if (!journal || !backend?.state(ctx).authorized) return;
          // Main already owns this task. Only broadcasting to a browser needs the live transport.
          const { deliverBrowserTaskEdit } = await import('./actions.js');
          await deliverBrowserTaskEdit(ctx, edit, journal, outputs, (owner, receipt) =>
            backend.live.paired(owner) ? backend.taskChanged(owner, receipt) : Promise.resolve([]),
          );
        })().catch((e) => ports.maintenanceError?.(e));
        effects.add(effect);
        void effect.finally(() => effects.delete(effect));
      },
      async close() {
        closed = true;
        companion?.cancelRestore();
        await startup?.catch(() => {});
        await loading?.catch(() => {});
        await Promise.all(effects);
        await companion?.close();
      },
    };
  },
};
