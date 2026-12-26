import {
  AcpMcpHttpBridge,
  AcpRpcError,
  AcpSessionDriver,
  AcpTransportError,
  asAcpRecord,
  extractAcpModels,
  fetchGeminiApiModels,
  type AcpInitializeResult,
  type AcpMcpBridgeOptions,
  type AcpModeInfo,
  type AcpSessionResult,
} from '@hi-harness/harness-adapter/driver-acp';
import type { HarnessModel, RunFailureReason, Snapshot } from '@hi-harness/harness-adapter/driver';
import type { GeminiOptions } from '@hi-harness/harness-driver-gemini/contract';
export type { GeminiOptions } from '@hi-harness/harness-driver-gemini/contract';
import { sanitizeGeminiToolSchema } from './mcp-server.js';

const MCP_SERVER_NAME = 'hh';

function mergeDiscoveredModels(
  acpModels: HarnessModel[],
  apiModels: HarnessModel[],
): HarnessModel[] {
  if (!apiModels.length) return acpModels;
  const byId = new Map<string, HarnessModel>();
  for (const model of acpModels) byId.set(model.id, model);
  for (const model of apiModels) {
    if (!byId.has(model.id)) {
      byId.set(model.id, model);
    }
  }
  return Array.from(byId.values());
}

/** External Gemini CLI (`gemini --acp`) over ACP stdio JSON-RPC + loopback HTTP MCP bridge. */
export class GeminiDriver extends AcpSessionDriver {
  static readonly customModelProtocols = [] as const;

  private readonly requireAuthenticatedCatalog: boolean;

  constructor(options: GeminiOptions) {
    super('gemini', options, 'gemini', 'Gemini');
    this.requireAuthenticatedCatalog = options.requireAuthenticatedCatalog === true;
  }

  protected override buildStartArgs(context: { hasTools: boolean; modelId?: string }): string[] {
    const extra = this.options.commandArgs ?? [];
    const hasAcpFlag = extra.includes('--acp') || extra.includes('--experimental-acp');
    const args = hasAcpFlag ? [...extra] : ['--acp', ...extra];
    if (
      context.modelId &&
      !args.some((arg) => arg === '--model' || arg === '-m' || arg.startsWith('--model='))
    ) {
      args.push('--model', context.modelId);
    }
    return args;
  }

  protected override selectsModelAtLaunch(): boolean {
    return true;
  }

  protected override mcpBridgeOptions(): AcpMcpBridgeOptions {
    return {
      serverName: 'hi-harness-gemini',
      callIdPrefix: 'gemini-mcp-',
      transformInputSchema: sanitizeGeminiToolSchema,
    };
  }

  protected override isHostMcpToolCall(
    update: Record<string, unknown>,
    tools: Snapshot['tools'],
  ): boolean {
    // Structured identity takes precedence over legacy display names.
    const meta = asAcpRecord(asAcpRecord(update._meta)?.['gemini-cli']);
    if (meta && 'mcp' in meta) {
      const mcp = asAcpRecord(meta.mcp);
      return (
        mcp?.server_name === MCP_SERVER_NAME && tools.some((tool) => tool.name === mcp.tool_name)
      );
    }
    if (update.name === 'call_mcp_tool') {
      const args = asAcpRecord(update.args) ?? asAcpRecord(update.rawInput);
      return (
        args?.ServerName === MCP_SERVER_NAME && tools.some((tool) => tool.name === args.ToolName)
      );
    }
    return tools.some(
      (tool) =>
        update.name === `mcp__${MCP_SERVER_NAME}__${tool.name}` ||
        update.name === `${MCP_SERVER_NAME}__${tool.name}`,
    );
  }

  protected override mapPermissionMode(
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
  ): string {
    const ids = new Set((availableModes ?? []).map((mode) => mode.id));
    if (permission === 'full') {
      if (ids.has('yolo')) return 'yolo';
      if (ids.has('auto')) return 'auto';
      return ids.size ? 'default' : 'yolo';
    }
    if (permission === 'auto') {
      if (ids.has('autoEdit')) return 'autoEdit';
      if (ids.has('auto_edit')) return 'auto_edit';
      if (ids.has('auto')) return 'auto';
      return 'default';
    }
    return 'default';
  }

  protected override mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof AcpTransportError) return error.reason;
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AcpRpcError ? error.code : undefined;
    if (code === 401 || code === 403 || /unauth|forbidden|login|api key/i.test(message))
      return 'model_authorization_failed';
    if (/quota|exhausted|billing|credit|limit:\s*0\b/i.test(message))
      return 'model_quota_exhausted';
    if (code === 429 || /rate.?limit|too many requests/i.test(message)) return 'model_rate_limited';
    if (code === 503 || /high demand|service unavailable|overloaded/i.test(message))
      return 'model_service_unavailable';
    if (code === 404 || /no longer available|unsupported model/i.test(message))
      return 'model_request_rejected';
    if (
      /ref loops|invalid[_ ]json[_ ]schema|invalid[_ ]function[_ ]parameters|parametersjsonschema/i.test(
        message,
      )
    ) {
      return 'model_tool_schema_invalid';
    }
    if (/context|token.?limit|too long/i.test(message)) return 'model_context_exceeded';
    if (/timeout|timed out/i.test(message)) return 'runtime_timeout';
    return 'runtime_failed';
  }

  protected override supportsNativeSystemPromptAppend(
    capabilities: AcpInitializeResult['agentCapabilities'],
  ): boolean {
    return Boolean(asAcpRecord(asAcpRecord(capabilities?._meta?.gemini)?.systemPrompt)?.append);
  }

  protected override selectResumeMethod(
    capabilities: AcpInitializeResult['agentCapabilities'],
  ): 'session/resume' | 'session/load' {
    return capabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
  }

  protected override allowPromptFallbackOnMissingResume(): boolean {
    return true;
  }

  protected override async resolveDiscoveredModels(
    created: AcpSessionResult,
    env: NodeJS.ProcessEnv,
  ): Promise<{ models: HarnessModel[]; cacheable: boolean }> {
    const { models: apiModels, cacheable } = await fetchGeminiApiModels(
      env.GEMINI_API_KEY,
      env.GEMINI_API_BASE_URL,
    );
    if (this.requireAuthenticatedCatalog && !apiModels.length) {
      return { models: [], cacheable: false };
    }
    const models = mergeDiscoveredModels(extractAcpModels(created), apiModels);
    return {
      models,
      cacheable: cacheable && models.length > 0,
    };
  }

  protected override isExpectedAuthDiscoveryError(error: AcpRpcError): boolean {
    return (
      this.mapFailureReason(error) === 'model_authorization_failed' ||
      /code assist|google_cloud_project|authentication/i.test(error.message)
    );
  }
}

export { AcpMcpHttpBridge };
