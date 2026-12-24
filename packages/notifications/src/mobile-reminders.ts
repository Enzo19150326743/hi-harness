import { createHash, randomBytes } from 'node:crypto';
import {
  dataScopeKey,
  mobileReminderDeviceLimit,
  type MobileNotice,
  type MobileReminderSettings,
  type OutputInput,
  type Task,
  type RequestContext,
} from '@hi-harness/contracts';
import type { StorageService, StorageTransaction } from '@hi-harness/storage';
import { hasAttentionReceipt } from './read-receipts.js';

const lifetime = 5 * 60_000;
const cooldown = 30_000;
function reminderTiming(settings: MobileReminderSettings, kind: MobileNotice['kind']) {
  return settings.enabled === false ? 'off' : settings[kind];
}
type Pending = {
  notice: MobileNotice;
  due: number;
  devices: string[];
  expires?: number;
  attempts?: Record<string, number>;
};
type Delivery = { accepted: string[]; retry: string[] };
type Link = {
  traceId: string;
  devices: string[];
  notices: MobileNotice[];
  expires: number;
  read?: boolean;
  accepted?: string[];
};
const links = 'mobile-reminder-links';
const expires = (row: Pending) => row.expires ?? row.due + lifetime;
function compatible(a: MobileNotice, b: MobileNotice) {
  return (
    a.kind === b.kind &&
    (a.kind !== 'speak' || (b.kind === 'speak' && a.conversationId === b.conversationId))
  );
}
function due(box: Inbox, row: Pending) {
  const first = Math.min(...row.devices.map((id) => box.after?.[id] ?? 0));
  return Math.min(expires(row), Math.max(row.due, first));
}
function wake(box?: Inbox) {
  return box?.pending.length ? Math.min(...box.pending.map((row) => due(box, row))) : undefined;
}
type Inbox = {
  settings: MobileReminderSettings;
  pending: Pending[];
  after?: Record<string, number>;
  // An explicit opt-out survives token replacement and temporary loss of registration.
  disabledDeviceIds?: string[];
};
type Outcome = 'read' | 'muted' | 'claimed';
const inboxes = 'mobile-reminder-settings',
  outcomes = 'mobile-reminder-outcomes';
const initial = (): Inbox => ({
  settings: {
    speak: 'normal',
    progress: 'normal',
    todo: 'normal',
    delaySeconds: 15,
    deviceIds: [],
  },
  pending: [],
});
const key = (ctx: RequestContext, n: MobileNotice) =>
  createHash('sha256')
    .update(JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId, n.kind, n.id]))
    .digest('hex');
const scopeKey = (ctx: RequestContext) =>
  JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId]);

export interface MobileReminderDependencies {
  storage: StorageService;
  pairedDevices?: (ctx: RequestContext) => string[];
  registeredDevices?: (ctx: RequestContext) => string[];
  // Resolve active sessions before the final read check. No external send occurs here.
  prepare?: (
    ctx: RequestContext,
    devices: string[],
  ) => Promise<(notice: MobileNotice, devices: string[], id: string) => Promise<Delivery | void>>;
  reportRead?: (ctx: RequestContext, traceId: string, devices: string[]) => Promise<void>;
  trace?: (event: string, fields: Record<string, string | number>) => void;
  now?: () => number;
  onError: (error: unknown) => void;
}

// The source list owns content. Only references and the original target set are queued.
// A terminal claim precedes network I/O. A crash can lose a reminder, never replay it.
export function createMobileReminders(deps: MobileReminderDependencies) {
  const now = deps.now ?? Date.now;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  const reports = new Set<Promise<void>>();
  let closed = false;
  const transaction = <T>(ctx: RequestContext, f: (t: StorageTransaction) => Promise<T>) =>
    deps.storage.transaction(ctx, f);
  const get = async (t: StorageTransaction, ctx: RequestContext) =>
    t.get<Inbox>(inboxes, ctx.principalId);
  // Pairing determines selection. A token is only required at delivery time.
  function resolve(ctx: RequestContext, box = initial()) {
    if (!deps.pairedDevices) return box;
    const paired = new Set(deps.pairedDevices(ctx));
    const disabled = new Set(box.disabledDeviceIds);
    const selected = new Set(box.settings.deviceIds.filter((id) => paired.has(id)));
    for (const id of paired) {
      if (selected.size >= mobileReminderDeviceLimit) break;
      if (!disabled.has(id)) selected.add(id);
    }
    box.settings.deviceIds = [...selected];
    return box;
  }
  async function done(t: StorageTransaction, ctx: RequestContext, n: MobileNotice, state: Outcome) {
    const id = key(ctx, n);
    const old = await t.get<Outcome>(outcomes, id);
    if (old && (state !== 'read' || old.value === 'read')) return false;
    await t.put(outcomes, { id, expectedRevision: old?.revision ?? null, value: state });
    deps.trace?.(state, { traceId: id, source: n.kind });
    return true;
  }
  async function change<T>(
    ctx: RequestContext,
    op: (box: Inbox, t: StorageTransaction) => Promise<T>,
  ) {
    const result = await transaction(ctx, async (t) => {
      const row = await get(t, ctx),
        box = resolve(ctx, row?.value);
      const before = JSON.stringify(box);
      const value = await op(box, t);
      if (before !== JSON.stringify(box))
        await t.put(inboxes, {
          id: ctx.principalId,
          expectedRevision: row?.revision ?? null,
          value: box,
        });
      return { value, due: wake(box) };
    });
    arm(ctx, result.due);
    return result.value;
  }
  function arm(ctx: RequestContext, due: number | undefined) {
    const id = scopeKey(ctx);
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (closed || due === undefined || !deps.prepare) return;
    const handle = setTimeout(
      () => {
        timers.delete(id);
        void drain(ctx).catch((error) => {
          deps.onError(error);
          if (!timers.has(id)) arm(ctx, now() + 5000);
        });
      },
      Math.max(0, Math.min(due - now(), 60000)),
    );
    handle.unref();
    timers.set(id, handle);
  }
  function drain(ctx: RequestContext) {
    const id = scopeKey(ctx);
    const current = running.get(id);
    if (current) return current;
    const work = processDue(ctx).finally(() => running.delete(id));
    running.set(id, work);
    return work;
  }
  async function seen(t: StorageTransaction, ctx: RequestContext, notice: MobileNotice) {
    if (notice.kind === 'speak')
      return hasAttentionReceipt(t, ctx, notice.conversationId, notice.id);
    return (await t.get<Outcome>(outcomes, key(ctx, notice)))?.value === 'read';
  }
  async function claim(ctx: RequestContext, first: Pending) {
    return change(ctx, async (box, t) => {
      const at = now();
      const eligible = (r: Pending) =>
        r.devices.filter((d) => box.settings.deviceIds.includes(d) && (box.after?.[d] ?? 0) <= at);
      const devices = eligible(first);
      const keep: Pending[] = [],
        batch: Pending[] = [];
      for (const row of box.pending) {
        if (expires(row) <= at) {
          await done(t, ctx, row.notice, 'muted');
          deps.trace?.('expired', { source: row.notice.kind, traceId: key(ctx, row.notice) });
          continue;
        }
        if (expires(first) <= at || due(box, row) > at || !compatible(row.notice, first.notice)) {
          keep.push(row);
          continue;
        }
        row.devices = row.devices.filter((d) => box.settings.deviceIds.includes(d));
        if (!row.devices.length || reminderTiming(box.settings, row.notice.kind) === 'off') {
          await done(t, ctx, row.notice, 'muted');
          continue;
        }
        const ready = eligible(row);
        if (
          !devices.length ||
          ready.length !== devices.length ||
          !ready.every((d) => devices.includes(d))
        ) {
          keep.push(row);
          continue;
        }
        if (await seen(t, ctx, row.notice)) {
          await done(t, ctx, row.notice, 'read');
          continue;
        }
        const rest = row.devices.filter((d) => !ready.includes(d));
        if (rest.length) keep.push({ ...row, devices: rest });
        // Remove only the selected recipients before I/O. An ambiguous outcome stays terminal.
        await done(t, ctx, row.notice, 'claimed');
        batch.push({ ...row, devices: ready });
      }
      box.pending = keep;
      if (!batch.length) return;
      const traceId = randomBytes(32).toString('hex');
      const old = await t.get<Link[]>(links, ctx.principalId);
      const value = (old?.value ?? []).filter((l) => l.expires > at).slice(-127);
      value.push({
        traceId,
        devices,
        notices: batch.map((r) => r.notice),
        expires: at + 7 * 86400_000,
      });
      await t.put(links, { id: ctx.principalId, expectedRevision: old?.revision ?? null, value });
      deps.trace?.('batch', { traceId, source: first.notice.kind, count: batch.length });
      return { batch, devices, traceId };
    });
  }
  async function settle(ctx: RequestContext, traceId: string, batch: Pending[], result: Delivery) {
    const completed = await change(ctx, async (box, t) => {
      // Reads can arrive while the provider is in flight. Only report them after acceptance.
      const stored = await t.get<Link[]>(links, ctx.principalId);
      const link = stored?.value.find((l) => l.traceId === traceId);
      if (stored && link) {
        link.accepted = result.accepted;
        await t.put(links, {
          id: ctx.principalId,
          expectedRevision: stored.revision,
          value: stored.value,
        });
      }
      const at = now();
      const after = new Map(Object.entries(box.after ?? {}).filter(([, until]) => until > at));
      for (const id of [...result.accepted, ...result.retry]) after.set(id, at + cooldown);
      box.after = Object.fromEntries(after);
      if (!result.retry.length) return link?.read;
      for (const row of batch) {
        const devices = row.devices.filter(
          (d) =>
            result.retry.includes(d) &&
            (row.attempts?.[d] ?? 0) < 2 &&
            !result.accepted.includes(d) &&
            box.settings.deviceIds.includes(d),
        );

        if (
          !devices.length ||
          at + cooldown >= expires(row) ||
          reminderTiming(box.settings, row.notice.kind) === 'off' ||
          (await seen(t, ctx, row.notice))
        )
          continue;
        const waiting = box.pending.find(
          (r) => r.notice.kind === row.notice.kind && r.notice.id === row.notice.id,
        );
        const attempts = Object.fromEntries(devices.map((d) => [d, (row.attempts?.[d] ?? 0) + 1]));
        if (waiting) {
          waiting.devices.push(...devices);
          waiting.attempts = { ...waiting.attempts, ...attempts };
        } else if (box.pending.length < 256)
          box.pending.push({ ...row, expires: expires(row), devices, attempts });
        else continue;
        deps.trace?.('deferred', {
          source: row.notice.kind,
          traceId: key(ctx, row.notice),
          recipients: devices.length,
        });
      }
      return link?.read;
    });
    if (completed) report(ctx, traceId, result.accepted);
  }
  async function processDue(ctx: RequestContext) {
    const prepare = deps.prepare;
    if (!prepare || closed) return;
    while (!closed) {
      const box = await transaction(ctx, async (t) => (await get(t, ctx))?.value);
      const next = box?.pending.find((r) => due(box, r) <= now());
      if (!next) {
        arm(ctx, wake(box));
        return;
      }
      const dispatch = expires(next) > now() ? await prepare(ctx, next.devices) : undefined;
      if (closed) return;
      const claimed = await claim(ctx, next);
      if (!claimed || closed || !dispatch) continue;
      const { batch, devices, traceId } = claimed;
      try {
        const result = await dispatch(batch.at(-1)!.notice, devices, traceId);
        if (result) await settle(ctx, traceId, batch, result);
      } catch (error) {
        deps.onError(error);
      }
    }
  }
  async function trackRead(
    ctx: RequestContext,
    kind: MobileNotice['kind'],
    ids: string[],
    conversationId?: string,
  ) {
    if (!deps.prepare || closed) return;
    const read = new Set(ids);
    const matches = (n: MobileNotice) =>
      n.kind === kind &&
      read.has(n.id) &&
      (n.kind !== 'speak' || conversationId === n.conversationId);
    const completed = await change(ctx, async (box, t) => {
      const row = await t.get<Link[]>(links, ctx.principalId);
      if (kind !== 'speak' && (box.settings.deviceIds.length || row)) {
        for (const id of read) await done(t, ctx, { kind, id }, 'read');
      }
      box.pending = box.pending.filter((r) => !matches(r.notice));
      const changes: Link[] = [];
      if (!row) return changes;
      for (const link of row.value) {
        if (link.read || link.expires <= now() || !link.notices.some(matches)) continue;
        if ((await Promise.all(link.notices.map((n) => seen(t, ctx, n)))).every(Boolean)) {
          link.read = true;
          changes.push(link);
        }
      }
      if (changes.length)
        await t.put(links, {
          id: ctx.principalId,
          expectedRevision: row.revision,
          value: row.value,
        });
      return changes;
    });
    for (const { traceId, accepted } of completed) if (accepted) report(ctx, traceId, accepted);
  }
  function report(ctx: RequestContext, traceId: string, devices: string[]) {
    if (!deps.reportRead || !devices.length || closed) return;
    if (reports.size >= 8) {
      deps.trace?.('read_skipped', { traceId });
      return;
    }
    const pending = deps
      .reportRead(ctx, traceId, devices)
      .catch(deps.onError)
      .finally(() => reports.delete(pending));
    reports.add(pending);
  }
  async function published(ctx: RequestContext, notice: MobileNotice) {
    if (!deps.prepare || closed || ctx.principalId !== ctx.scope.accountId) return;
    try {
      await change(ctx, async (box, t) => {
        const timing = reminderTiming(box.settings, notice.kind);
        const registered = deps.registeredDevices?.(ctx);
        const devices = box.settings.deviceIds.filter(
          (id) => !registered || registered.includes(id),
        );
        if (
          timing === 'off' ||
          !devices.length ||
          (await t.get(outcomes, key(ctx, notice))) ||
          box.pending.some((e) => e.notice.kind === notice.kind && e.notice.id === notice.id)
        )
          return;
        if (box.pending.length >= 256) {
          await done(t, ctx, notice, 'muted');
          return;
        }
        deps.trace?.('queued', {
          traceId: key(ctx, notice),
          source: notice.kind,
          delaySeconds: timing === 'urgent' ? 0 : box.settings.delaySeconds,
        });
        box.pending.push({
          notice,
          devices,
          expires: now() + lifetime,
          due: now() + (timing === 'urgent' ? 0 : box.settings.delaySeconds * 1000),
        });
        box.pending.sort((a, b) => a.due - b.due);
      });
    } catch (error) {
      deps.onError(error);
    }
  }

  // Translate committed business events into references. Never enqueue message content.
  const events = {
    async onTaskCreated(ctx: RequestContext, task: Pick<Task, 'taskId' | 'worker' | 'state'>) {
      if (task.worker === 'human' && task.state === 'open')
        await published(ctx, { kind: 'todo', id: task.taskId });
    },
    onProgressCreated: (ctx: RequestContext, id: string) =>
      published(ctx, { kind: 'progress', id }),
    async onMessageWritten(
      ctx: RequestContext,
      conversationId: string,
      id: string,
      reason: OutputInput['reason'],
    ) {
      if (reason !== 'direct_reply') await published(ctx, { kind: 'speak', conversationId, id });
    },
  };

  return {
    events,
    published,
    async resolveNotices(ctx: RequestContext, deviceId: string, ids: string[]) {
      const requested = new Set(ids);
      return transaction(ctx, async (t) => {
        const row = await t.get<Link[]>(links, ctx.principalId);
        const result: { reference: string; notice: MobileNotice; read: boolean }[] = [];
        for (const link of row?.value ?? []) {
          const reference = createHash('sha256').update(link.traceId).digest('hex');
          if (
            !requested.has(reference) ||
            link.expires <= now() ||
            !link.devices.includes(deviceId)
          )
            continue;
          let notice = link.notices.at(-1)!;
          let read = true;
          for (const n of [...link.notices].reverse()) {
            if (!(await seen(t, ctx, n))) {
              notice = n;
              read = false;
              break;
            }
          }
          result.push({ reference, notice, read });
        }
        return result;
      });
    },
    markConversation: (ctx: RequestContext, conversationId: string, ids: string[]) =>
      trackRead(ctx, 'speak', ids, conversationId),
    async settings(ctx: RequestContext) {
      return {
        settings: await transaction(
          ctx,
          async (t) => resolve(ctx, (await get(t, ctx))?.value).settings,
        ),
        deliveryEnabled: !!deps.prepare,
      };
    },
    async configure(ctx: RequestContext, settings: MobileReminderSettings) {
      await change(ctx, async (box, t) => {
        const disabled = new Set(box.disabledDeviceIds);
        for (const id of box.settings.deviceIds)
          if (!settings.deviceIds.includes(id)) disabled.add(id);
        for (const id of settings.deviceIds) disabled.delete(id);
        box.disabledDeviceIds = [...disabled];
        box.settings = settings;
        const keep: Pending[] = [];
        for (const row of box.pending) {
          row.devices = row.devices.filter((d) => settings.deviceIds.includes(d));
          if (reminderTiming(settings, row.notice.kind) === 'off' || !row.devices.length)
            await done(t, ctx, row.notice, 'muted');
          else keep.push(row);
        }
        box.pending = keep;
      });
      return { settings, deliveryEnabled: !!deps.prepare };
    },
    mark: (ctx: RequestContext, kind: 'progress' | 'todo', ids: string[]) =>
      trackRead(ctx, kind, ids),
    async resume(ctx: RequestContext) {
      if (!closed && deps.prepare)
        arm(ctx, await transaction(ctx, async (t) => wake((await get(t, ctx))?.value)));
    },
    drain,
    async close() {
      closed = true;
      for (const h of timers.values()) clearTimeout(h);
      timers.clear();
      await Promise.allSettled(running.values());
      await Promise.allSettled(reports);
    },
  };
}
