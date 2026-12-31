import {
  AcpSessionDriver,
  AcpRpcError,
  asAcpRecord,
  extractAcpModels,
  type AcpConnection,
  type AcpConfigOption,
  type AcpModeInfo,
  type AcpSessionResult,
  type AcpStartOptions,
  type AcpInitializeResult,
} from '@hi-harness/harness-adapter/driver-acp';
import type {
  ModelSelection,
  Snapshot,
  RunFailureReason,
} from '@hi-harness/harness-adapter/driver';
import type { WorkBuddyOptions } from './contract.js';
import { isAuto, WorkBuddyClient, WorkBuddyModelError } from './http-client.js';

export type { WorkBuddyOptions };

function choices(option?: AcpConfigOption) {
  return (
    option?.options
      ?.flatMap((v) => ('options' in v ? v.options : [v]))
      .map((v) => v.value)
      .filter((v) => typeof v === 'string' && v.length > 0) ?? []
  );
}
function option(options: AcpSessionResult['configOptions'], id: string) {
  return options?.find((v) => v.id === id && v.type === 'select');
}
async function select(client: WorkBuddyClient, sessionId: string, configId: string, value: string) {
  await client.request('session/set_config_option', { sessionId, configId, value }, 15000);
  // A later config update may already have superseded the reply.
  if (option(client.config, configId)?.currentValue !== value)
    throw new Error('WorkBuddy configuration change unconfirmed');
}

// The CLI can briefly serve a cached online Lite catalog, then return offline
// options from session/new. Refresh only the model config, never the session or prompt.
async function refreshOfflineOptions(client: WorkBuddyClient, id: string, requested?: string) {
  const config = option(client.config, 'model');
  if (client.catalogHasAuto || !choices(config).some(isAuto)) return false;
  const enabled = await client.waitForCatalog();
  const current = config?.currentValue;
  // Only discovery and legacy Auto selections can use the account default.
  const model =
    requested ?? (current && enabled.has(current) ? current : enabled.values().next().value);
  if (!model || !enabled.has(model))
    throw new WorkBuddyModelError(-32602, 'WorkBuddy model unavailable');
  await select(client, id, 'model', model);
  const refreshed = choices(option(client.config, 'model'));
  if (!refreshed.includes(model) || (!client.catalogHasAuto && refreshed.some(isAuto)))
    throw new WorkBuddyModelError(-32602, 'WorkBuddy model unavailable');
  return true;
}

export class WorkBuddyDriver extends AcpSessionDriver {
  constructor(private readonly settings: WorkBuddyOptions) {
    super('workbuddy', settings, 'codebuddy', 'WorkBuddy');
  }
  protected override async buildEnv(
    signal: AbortSignal | undefined,
    env: Snapshot['env'],
    cwd: string,
  ) {
    const shell = await this.settings.shellEnvironment?.prepare(
      signal ?? new AbortController().signal,
      env,
      cwd,
    );
    // An isolated installation probe must not inherit the Runtime's account or credentials.
    return { ...(this.settings.env ?? process.env), ...shell, ...env };
  }
  protected override modelSelectionProperties() {
    return { ...super.modelSelectionProperties(), reasoningEffort: { type: 'string' } };
  }
  protected override buildStartArgs() {
    return [...(this.settings.commandArgs ?? [])];
  }
  private readonly expected = new Map<string, string>();
  sessionVersion(id: string) {
    const client = this.sessions.get(id)?.client;
    return client instanceof WorkBuddyClient
      ? client.sessionVersion(id)
      : this.retired.get(id)?.version;
  }
  expectSessionVersion(id: string, version: string) {
    if (!/^wb1:[a-f0-9]{64}:(?:[a-f0-9]{64})?$/.test(version))
      throw new Error('runtime_session_validation_unavailable');
    this.expected.set(id, version);
  }
  protected override async launchClient(options: AcpStartOptions) {
    const id = options.resumeId;
    if (!id) return WorkBuddyClient.start(options, this.settings);
    const expected = this.expected.get(id) ?? this.sessionVersion(id);
    const source = expected?.split(':')[2];
    const connect = async (launch: AcpStartOptions, settings: WorkBuddyOptions) => {
      const started = await WorkBuddyClient.start(launch, settings);
      let verified = false;
      try {
        verified = await started.client.verifyHistory(id, expected);
        if (verified) return started;
      } finally {
        if (!verified) await started.client.stop();
      }
    };
    const current = await connect(options, this.settings);
    if (current) return current;
    // Only an explicit history miss permits looking up the original installation.
    // Never retry a load or prompt, or execute a path from a saved receipt.
    if (source && source !== this.settings.cliSource) {
      const previous = await this.settings.findCliSource?.(source);
      if (previous) {
        const restored = await connect(
          { ...options, command: previous.command, args: previous.args },
          { ...this.settings, cliSource: source, cliVersion: previous.version },
        );
        if (restored) return restored;
      }
    }
    if (expected || this.settings.cliSource)
      throw new Error('runtime_session_validation_unavailable');
    throw new AcpRpcError(404, 'WorkBuddy session not found in this workspace');
  }
  protected override supportsNativeSystemPromptAppend() {
    return false;
  }
  protected override mapPermissionMode(
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
  ) {
    const preferred =
      permission === 'full' ? 'fullAccess' : permission === 'auto' ? 'auto' : 'default';
    if (!availableModes?.length || availableModes.some((m) => m.id === preferred)) return preferred;
    return 'default';
  }
  protected override async applySessionMode(
    client: AcpConnection,
    nativeId: string,
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
    currentModeId?: string,
  ) {
    if (!(client instanceof WorkBuddyClient)) throw new Error('Invalid WorkBuddy connection');
    const target = this.mapPermissionMode(permission, availableModes);
    currentModeId = client.currentModeId ?? currentModeId;
    try {
      await super.applySessionMode(client, nativeId, permission, availableModes, currentModeId);
    } catch (error) {
      // A resumed session can omit modes or reject a mode it previously advertised.
      if (target === 'default' || !(error instanceof AcpRpcError)) throw error;
      const unsupported =
        error.message === 'WorkBuddy mode unavailable' ||
        (error.message === 'WorkBuddy ACP request failed' &&
          (error.code === -32602 || error.code === -32601));
      if (!unsupported) throw error;
      await super.applySessionMode(client, nativeId, 'ask', availableModes, client.currentModeId);
      client.requireMode('default');
      return;
    }
    client.requireMode(target);
  }
  protected override selectResumeMethod(caps: AcpInitializeResult['agentCapabilities']) {
    return caps?.sessionCapabilities?.resume
      ? ('session/resume' as const)
      : ('session/load' as const);
  }
  protected override isHostMcpToolCall(update: Record<string, unknown>, tools: Snapshot['tools']) {
    const name = asAcpRecord(update._meta)?.['codebuddy.ai/toolName'];
    return tools.some((tool) => name === 'mcp__hh__' + tool.name);
  }
  // Keep only the configuration of a retired connection. Never replay a prompt.
  private readonly retired = new Map<string, { snapshot: Snapshot; version: string | undefined }>();

  override async resume(id: string, snapshot: Snapshot) {
    const previous = this.sessions.get(id);
    const version = this.sessionVersion(id);
    try {
      if (version && this.expected.has(id) && this.expected.get(id) !== version)
        throw new Error('runtime_session_validation_unavailable');
      if (previous) this.retired.set(id, { snapshot: previous.snapshot, version });
      await super.resume(id, snapshot);
      this.retired.delete(id);
    } finally {
      this.expected.delete(id);
    }
  }

  override async prepareRun(id: string) {
    const previous = this.sessions.get(id);
    if (!previous?.client.alive || previous.quarantined) {
      const snapshot = previous?.snapshot ?? this.retired.get(id)?.snapshot;
      if (!snapshot) throw new Error('Native session not bound');
      await this.resume(id, snapshot);
    }
    const session = this.sessions.get(id);
    if (!session || !(session.client instanceof WorkBuddyClient))
      throw new Error('Native session not bound');
    const permission = session.snapshot.permission ?? 'ask';
    if (session.activePermission !== permission || !session.client.modeConfirmed) {
      session.allowedKinds.clear();
      await this.applySessionMode(session.client, id, permission, session.availableModes);
      session.activePermission = permission;
    }
    await super.prepareRun(id);
  }
  override async setModel(id: string, model?: ModelSelection) {
    await this.prepareRun(id);
    return super.setModel(id, model);
  }
  override async setSystemPrompt(id: string, systemPrompt: string) {
    const snapshot = this.sessions.get(id)?.snapshot ?? this.retired.get(id)?.snapshot;
    if (!snapshot) throw new Error('Native session not bound');
    await this.resume(id, { ...snapshot, systemPrompt });
  }
  override async run(...args: Parameters<AcpSessionDriver['run']>) {
    const [id] = args;
    const session = this.sessions.get(id);
    const version = this.sessionVersion(id);
    const result = await super.run(...args);
    // Cancellation may time out and quarantine the transport, or be acknowledged
    // before the turn drains. Reopen only on the next explicit operation.
    if (result.status === 'cancelled' && session && !this.disposed) {
      this.retired.set(id, { snapshot: session.snapshot, version });
      await super.close(id);
    }
    return result;
  }
  override async close(id: string) {
    this.retired.delete(id);
    await super.close(id);
  }
  override async dispose() {
    this.expected.clear();
    this.retired.clear();
    await super.dispose();
  }
  protected override mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof WorkBuddyModelError) return error.reason;
    return super.mapFailureReason(error);
  }
  protected override async resolveDiscoveredModels(
    result: AcpSessionResult,
    _env: NodeJS.ProcessEnv,
    client: AcpConnection,
  ) {
    if (!(client instanceof WorkBuddyClient)) throw new Error('Invalid WorkBuddy connection');
    if (
      (await refreshOfflineOptions(client, result.sessionId)) ||
      result.models?.availableModels?.some((model) => isAuto(model.modelId))
    )
      result = { sessionId: result.sessionId, configOptions: client.config ?? [] };
    const models = extractAcpModels(result).filter((model) => client.canSelectModel(model.id));
    // Only touch the disposable discovery session. Effort choices depend on the active model.
    const deadline = Date.now() + 10000;
    const available = [];
    for (const model of models) {
      if (Date.now() >= deadline) break;
      if (option(client.config, 'model')?.currentValue !== model.id) {
        try {
          await select(client, result.sessionId, 'model', model.id);
        } catch (error) {
          if (!(error instanceof WorkBuddyModelError)) throw error;
          continue;
        }
      }
      const thought = option(client.config, 'thought_level');
      const efforts = choices(thought);
      if (efforts.length) {
        model.reasoningEfforts = efforts;
        if (thought?.currentValue && efforts.includes(thought.currentValue))
          model.defaultReasoningEffort = thought.currentValue;
      }
      available.push(model);
    }
    // ACP can still report "auto" as current after its available models have updated.
    if (available.length && !available.some((model) => model.isDefault))
      available[0]!.isDefault = true;
    return { models: available, cacheable: false };
  }
  protected override async applySelection(
    client: AcpConnection,
    id: string,
    target: ModelSelection,
  ) {
    if (!(client instanceof WorkBuddyClient)) throw new Error('Invalid WorkBuddy connection');
    const before = option(client.config, 'model')?.currentValue;
    const previous = option(client.config, 'thought_level')?.currentValue;
    const apply = async (requested: string, effort?: string) => {
      // Older Main chats may have persisted Lite's placeholder as their default.
      // Never substitute another model for a concrete user selection.
      const explicit = isAuto(requested) ? undefined : requested;
      await refreshOfflineOptions(client, id, explicit);
      const config = option(client.config, 'model');
      const ids = choices(config).filter((id) => client.canSelectModel(id));
      const current = config?.currentValue;
      const model = explicit ?? (current && ids.includes(current) ? current : ids[0]);
      if (!model || !ids.includes(model))
        throw new WorkBuddyModelError(-32602, 'WorkBuddy model unavailable');
      if (current !== model) await select(client, id, 'model', model);
      const thought = option(client.config, 'thought_level');
      if (!thought && !effort) return;
      const value =
        effort ?? (choices(thought).includes('enabled') ? 'enabled' : thought?.currentValue);
      if (!value || !choices(thought).includes(value))
        throw new WorkBuddyModelError(-32602, 'WorkBuddy reasoning effort unavailable');
      if (thought?.currentValue !== value) await select(client, id, 'thought_level', value);
      if (option(client.config, 'model')?.currentValue !== model)
        throw new Error('WorkBuddy model change unconfirmed');
    };
    try {
      await apply(target.id, target.reasoningEffort);
    } catch (error) {
      if (before && client.alive) {
        try {
          await apply(before, previous);
        } catch {
          await client.stop();
        }
      }
      throw error;
    }
  }
}
