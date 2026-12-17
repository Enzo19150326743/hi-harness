import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AcpDriver,
  type AcpClientApp,
  type AcpSessionUpdate,
  type AcpTurnUsage,
  type AcpContentBlock,
} from '@hi-harness/harness-adapter/driver-acp';
import {
  WorkspaceError,
  type CapabilityContext,
  type SubagentActivity,
  type RunResult,
  customModels,
  nativeModelRef,
  type ModelSelection,
} from '@hi-harness/harness-adapter/driver';
import type { OpenCodeAcpOptions } from '../contract.js';

import {
  childResult,
  childResultsSince,
  historyReference,
  historyPage as readPage,
  turnReceipt,
  restoredInstructions,
  receiptHeader,
  inputHeader,
} from './acp-history.js';

const providerLimit = z.object({
  service: z.literal('session'),
  status: z.literal(429),
  errorName: z.string().startsWith('provider.'),
});

const childStatus = z.object({
  rootSessionId: z.string(),
  parentSessionId: z.string(),
  childSessionId: z.string(),
  type: z.literal('status'),
  status: z.enum(['running', 'completed', 'interrupted', 'failed']),
});
export class OpenCodeAcpDriver extends AcpDriver {
  protected override readonly ephemeralSessions: boolean;
  protected override readonly supportsFork = true;
  protected override readonly modelSpecificEfforts = true;
  override get capabilities() {
    return { ...super.capabilities, permission: true };
  }
  private readonly customProviders: Set<string>;

  constructor(private readonly nativeOptions: OpenCodeAcpOptions) {
    const options = nativeOptions;
    const env = { ...(options.env ?? process.env) };
    const models = customModels(options.customModels);
    if (models.length) {
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
      const providers = { ...config.providers };
      for (const model of models) {
        providers[model.provider] = {
          name: model.name ?? model.provider,
          package: model.protocol === 'responses' ? '@ai-sdk/openai' : '@ai-sdk/openai-compatible',
          settings: { baseURL: model.baseUrl, ...(model.apiKey && { apiKey: model.apiKey }) },
          models: {
            ...providers[model.provider]?.models,
            [model.id]: {
              name: model.name ?? model.id,
              limit: {
                context: model.contextWindow ?? 131072,
                output: model.maxOutputTokens ?? 8192,
              },
              capabilities: { tools: true },
            },
          },
        };
      }
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, providers });
    }
    super('opencode', { ...options, cwd: options.directory, env }, 'OpenCode');
    this.ephemeralSessions = options.ephemeralSessions === true;
    this.customProviders = new Set(models.map((model) => model.provider));
  }

  private readonly childListeners = new Set<(event: SubagentActivity) => void>();
  protected override readonly clientCapabilities = {
    _meta: { 'opencode/child-session-updates': true },
  };
  protected override configureClient(app: AcpClientApp, ownsSession: (id: string) => boolean) {
    app.onNotification('*', ({ method, params }) => {
      if (method !== 'opencode/session/child_update') return;
      const result = childStatus.safeParse(params);
      if (!result.success) return;
      const { rootSessionId, childSessionId, status } = result.data;
      if (!ownsSession(rootSessionId)) return;
      // ACP repeats the same status tuple across turns and supplies no event ID.
      // Wake the reader for each notification. The persisted idle ID deduplicates results.
      const activityId = randomUUID();
      for (const listener of this.childListeners)
        listener({
          parentThreadId: rootSessionId,
          childThreadId: childSessionId,
          activityId,
          kind:
            status === 'running'
              ? 'started'
              : status === 'interrupted'
                ? 'interrupted'
                : 'completed',
        });
    });
  }
  subscribeSubagents(listener: (event: SubagentActivity) => void) {
    this.childListeners.add(listener);
    return () => {
      this.childListeners.delete(listener);
    };
  }
  readSubagentResultsSince(id: string, afterNativeId: string) {
    return childResultsSince(this.nativeOptions, id, afterNativeId);
  }
  readSubagentResult(id: string): Promise<RunResult | null> {
    return childResult(this.nativeOptions, id);
  }

  protected override instructionHistory(id: string) {
    return { restore: () => restoredInstructions(this.nativeOptions, id) };
  }

  protected override completedCompaction(update: AcpSessionUpdate) {
    if (update.sessionUpdate === 'session_info_update') {
      const result = z
        .object({ status: z.literal('completed'), messageId: z.string() })
        .safeParse(update._meta?.['opencode/compaction']);
      if (result.success) return result.data.messageId;
    }
    return super.completedCompaction(update);
  }

  protected override promptBlocks(
    id: string,
    instructions: string,
    content: AcpContentBlock[],
    userText?: string,
  ): AcpContentBlock[] {
    // Place length-delimited markers inside the native text so host context and literal tags
    // remain distinguishable after OpenCode joins ACP blocks into its stored user message.
    const marked = content.map((block) => {
      if (block.type !== 'text') return block;
      const visible = userText ?? block.text;
      const start = visible ? block.text.lastIndexOf(visible) : -1;
      if (start < 0) return block;
      return {
        ...block,
        text:
          block.text.slice(0, start) + inputHeader(id, visible.length) + block.text.slice(start),
      };
    });
    return [
      { type: 'text', text: receiptHeader(id) },
      ...super.promptBlocks(id, instructions, marked),
    ];
  }

  override async describeCapabilities(context: CapabilityContext = {}) {
    const declaration = await super.describeCapabilities(context);
    const ready = declaration.capabilities['session.create'];
    return {
      ...declaration,
      capabilities: {
        ...declaration.capabilities,
        'history.read': ready,
        'turn.reconcile': ready,
        'turn.reconcilePersisted': ready,
      },
    };
  }
  sessionVersion(id: string) {
    return id;
  }
  expectSessionVersion(id: string, version: string) {
    if (id !== version) throw new WorkspaceError('rejected', 'OpenCode session identity changed');
  }
  protected override historyVersion(item: { sessionId: string }) {
    return item.sessionId;
  }
  override async listHistorySessions(input: Parameters<AcpDriver['listHistorySessions']>[0] = {}) {
    // ACP cursors point to a native page. Remember the last returned ID if HH requested a smaller page.
    const { cursor, limit, ...query } = input;
    let pageCursor = cursor;
    let after: string | undefined;
    if (cursor?.startsWith('hh:')) {
      try {
        const saved = z
          .tuple([z.string().nullable(), z.string()])
          .parse(JSON.parse(Buffer.from(cursor.slice(3), 'base64url').toString()));
        pageCursor = saved[0] ?? undefined;
        after = saved[1];
      } catch {
        throw new WorkspaceError('rejected', 'Invalid OpenCode session list cursor');
      }
    }
    const page = await this.historyPage({
      ...query,
      allProjects: true,
      ...(pageCursor && { cursor: pageCursor }),
    });
    const index =
      after === undefined ? -1 : page.items.findIndex((item) => item.nativeSessionId === after);
    if (after !== undefined && index < 0)
      throw new WorkspaceError('rejected', 'Stale OpenCode session list cursor');
    const items = page.items.slice(index + 1, limit === undefined ? undefined : index + 1 + limit);
    const nextCursor =
      index + 1 + items.length < page.items.length && items.length
        ? 'hh:' +
          Buffer.from(
            JSON.stringify([pageCursor ?? null, items[items.length - 1]!.nativeSessionId]),
          ).toString('base64url')
        : page.nextCursor;
    return { items, ...(nextCursor && { nextCursor }) };
  }
  readHistoryReference(id: string) {
    return historyReference(this.nativeOptions, id);
  }
  readHistorySession(id: string, cursor?: string, limit = 100) {
    return readPage(this.nativeOptions, id, cursor, limit);
  }

  async reconcilePersisted(id: string, runId: string) {
    try {
      const { result, compactedAfterTurn, compactionId } = await turnReceipt(
        this.nativeOptions,
        id,
        runId,
      );
      if (compactionId) this.invalidateInstructions(id, compactionId);
      else if (!compactedAfterTurn && result.status !== 'unknown')
        this.confirmInstructions(id, runId);
      return result;
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error;
      return { nativeId: runId, status: 'unknown' as const, text: '' };
    }
  }
  reconcile(id: string, runId: string) {
    return this.reconcilePersisted(id, runId);
  }

  protected override turnUsage(usage: AcpTurnUsage) {
    // OpenCode reports uncached input and visible output separately from their components.
    return {
      ...super.turnUsage(usage),
      inputTokens:
        usage.inputTokens + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
      outputTokens: usage.outputTokens + (usage.thoughtTokens ?? 0),
    };
  }

  protected override requestFailureReason(code: number, data: unknown) {
    if (code === -32603) {
      const limit = providerLimit.safeParse(data);
      if (limit.success)
        return limit.data.errorName === 'provider.free-limit'
          ? 'model_quota_exhausted'
          : 'model_rate_limited';
    }
    return super.requestFailureReason(code, data);
  }

  protected override modelId(model: ModelSelection) {
    return nativeModelRef(model);
  }

  override async listModels() {
    const models = await super.listModels();
    return models.map((model) => {
      // Older selections persisted the picker default even for models with no effort selector.
      const entry = model.reasoningEfforts?.length
        ? model
        : { ...model, defaultReasoningEffort: 'default' };
      const split = model.id.indexOf('/');
      if (split < 1) return entry;
      const provider = model.id.slice(0, split);
      return {
        ...entry,
        provider,
        id: model.id.slice(split + 1),
        source: this.customProviders.has(provider) ? ('custom' as const) : ('native' as const),
      };
    });
  }
}
