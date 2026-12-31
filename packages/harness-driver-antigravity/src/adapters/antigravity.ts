import {
  AcpRpcError,
  AcpSessionDriver,
  extractAcpModels,
  fetchGeminiApiModels,
  findAcpModelConfig,
  AcpClient,
  type AcpConnection,
  type AcpInitializeResult,
  type AcpModeInfo,
  type AcpSessionResult,
  type AcpStartOptions,
} from '@hi-harness/harness-adapter/driver-acp';
import type { RunFailureReason, Snapshot, TokenUsage } from '@hi-harness/harness-adapter/driver';
import type { AntigravityOptions } from '@hi-harness/harness-driver-antigravity/contract';
import {
  networkFailure,
  missingPlanModel,
  isStaleModelError,
} from './antigravity-executor-error.js';
import { observeSubagents } from './antigravity-hooks.js';
import { AntigravityKeySettings } from './antigravity-settings.js';
export type { AntigravityOptions } from '@hi-harness/harness-driver-antigravity/contract';

function supportsAntigravitySteer(
  version: string | undefined,
  caps: AcpInitializeResult['agentCapabilities'] | undefined,
): boolean {
  const agyMeta = caps?._meta?.antigravity;
  if (typeof agyMeta?.steer === 'boolean') return agyMeta.steer;
  if (!agyMeta) return false;
  const match = version?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/);
  if (!match) return false;
  const [, major, minor, patch, prerelease] = match;
  if (Number(major) !== 1) return Number(major) > 1;
  return Number(minor) > 5 || (Number(minor) === 5 && (Number(patch) > 0 || !prerelease));
}

/** External Antigravity CLI (`agy acp`) over ACP stdio JSON-RPC + loopback HTTP MCP bridge. */
export class AntigravityDriver extends AcpSessionDriver {
  static readonly customModelProtocols = [] as const;

  private readonly keySettings = new AntigravityKeySettings();
  private readonly useGeminiApiKey: boolean;
  private readonly requireAuthenticatedCatalog: boolean;

  constructor(options: AntigravityOptions) {
    super('antigravity', options, 'agy', 'Antigravity');
    this.useGeminiApiKey = options.useGeminiApiKey === true;
    this.requireAuthenticatedCatalog = options.requireAuthenticatedCatalog === true;
  }

  protected override buildStartArgs(context: { hasTools: boolean; modelId?: string }): string[] {
    const extra = this.options.commandArgs ?? [];
    const args = extra.includes('acp') ? [...extra] : ['acp', ...extra];
    if (context.hasTools && !args.includes('--process-per-session')) {
      args.push('--process-per-session');
    }
    return args;
  }

  protected override readonly modelStartupDiagnostic = missingPlanModel;
  protected override readonly terminalFailure = networkFailure;

  protected override isExpectedAuthDiscoveryError(error: AcpRpcError): boolean {
    return error.code === -32000 && error.message.trim() === 'Authentication required';
  }

  protected override isStaleModelError(error: unknown, requested: string): boolean {
    return error instanceof AcpRpcError && isStaleModelError(error.message, requested);
  }

  override async prepareRun(nativeId: string): Promise<void> {
    await this.prepareModelRecovery(nativeId);
    await super.prepareRun(nativeId);
  }

  protected override mapFailureReason(error: unknown): RunFailureReason {
    const reason = super.mapFailureReason(error);
    if (reason !== 'runtime_failed') return reason;
    const message = error instanceof Error ? error.message : String(error);
    if (/advertises an invalid parameter schema|jsonschema validation failed/i.test(message)) {
      return 'model_tool_schema_invalid';
    }
    return reason;
  }

  private childActivity(client?: AcpClient) {
    // Bind at connect time. A late frame cannot refresh a subsequent turn.
    const session = [...this.sessions.values()].find((s) => s.client === client);
    const run = session?.run;
    return (root: string) => {
      if (!session || !run || session.run !== run || this.sessions.get(root) !== session) return;
      if (client?.alive && !session.quarantined && !run.finished && !run.cancelled)
        run.childActivity();
    };
  }

  protected override async launchClient(options: AcpStartOptions) {
    const settings =
      this.useGeminiApiKey || this.requireAuthenticatedCatalog
        ? await this.keySettings.prepare(options, this.requireAuthenticatedCatalog)
        : undefined;
    let client: AcpClient | undefined;
    const observer =
      options.managedWorkspace && !this.requireAuthenticatedCatalog
        ? await observeSubagents(options.cwd, () => this.childActivity(client))
        : undefined;
    try {
      const started = await AcpClient.start({
        ...options,
        ...(settings && { args: settings.args }),
        ...(observer && { env: { ...options.env, ...observer.env } }),
      });
      client = started.client;
      if (settings) client.disposeOnClose(settings.close);
      if (observer) client.disposeOnClose(observer.close);
      return started;
    } catch (error) {
      await observer?.close();
      await settings?.close();
      throw error;
    }
  }

  protected override supportsCurrentRunSteer(
    version: string | undefined,
    capabilities: AcpInitializeResult['agentCapabilities'] | undefined,
  ): boolean {
    return supportsAntigravitySteer(version, capabilities);
  }

  protected override mapUsage(raw: unknown): TokenUsage | undefined {
    const usage = super.mapUsage(raw);
    if (!usage) return undefined;
    // Antigravity ACP reports uncached inputTokens separately from cachedReadTokens.
    const cachedInputTokens = usage.cachedInputTokens ?? 0;
    const inputTokens = usage.inputTokens + cachedInputTokens;
    return {
      ...usage,
      inputTokens,
      totalTokens: Math.max(usage.totalTokens, inputTokens + usage.outputTokens),
    };
  }

  protected override mapPermissionMode(
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
  ): string {
    if (permission === 'auto') return 'accept-edits';
    // Full approves individual requests in the ACP client. Native Auto is optional.
    if (
      permission === 'full' &&
      (!availableModes?.length || availableModes.some((mode) => mode.id === 'auto'))
    )
      return 'auto';
    return 'default';
  }

  protected override async applySessionMode(
    client: AcpConnection,
    nativeId: string,
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
    currentModeId?: string,
  ): Promise<void> {
    try {
      await super.applySessionMode(client, nativeId, permission, availableModes, currentModeId);
    } catch (error) {
      // A resumed peer can omit the mode list, or revoke Auto if the OS sandbox is unavailable.
      if (
        permission !== 'full' ||
        this.mapPermissionMode(permission, availableModes) !== 'auto' ||
        !(error instanceof AcpRpcError) ||
        error.code !== -32602
      )
        throw error;
      await super.applySessionMode(client, nativeId, 'ask', availableModes, currentModeId);
    }
  }

  protected override async resolveDiscoveredModels(
    created: AcpSessionResult,
    env: NodeJS.ProcessEnv,
    client: AcpConnection,
  ) {
    const models = extractAcpModels(created);
    const { models: catalog, cacheable } = await fetchGeminiApiModels(
      env.GEMINI_API_KEY,
      env.GOOGLE_GEMINI_BASE_URL,
    );
    if (this.requireAuthenticatedCatalog) return { models: catalog, cacheable: false };
    if (!catalog.length) return { models, cacheable: cacheable && models.length > 0 };

    // agy can expose effort variants instead of the API's base model ID.
    const byId = new Map(catalog.map((model) => [model.id, model]));
    const nativeIds = new Set<string>();
    for (const model of models) {
      const base = model.id.replace(/-(?:off|none|minimal|low|medium|high|xhigh|max|ultra)$/, '');
      nativeIds.add(model.id);
      nativeIds.add(base);
      const match = byId.get(model.id) ?? byId.get(base);
      if (!model.description && match?.description) model.description = match.description;
    }

    // An API key can list IDs that agy refuses. Only probe the disposable discovery session.
    const deadline = Date.now() + 5_000;
    const configId = findAcpModelConfig(created)?.id;
    for (const model of byId.values()) {
      if (nativeIds.has(model.id)) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { models, cacheable: false };
      try {
        await this.applySessionModel(
          client,
          created.sessionId,
          model.id,
          configId,
          !created.models?.availableModels?.length,
          remaining,
        );
        models.push(model);
      } catch (error) {
        if (error instanceof AcpRpcError && error.code === -32602) continue;
        return { models, cacheable: false };
      }
    }
    return { models, cacheable: cacheable && models.length > 0 };
  }
}
