import { createHash } from 'node:crypto';
import {
  AcpRpcError,
  AcpSessionDriver,
  AcpTransportError,
  asAcpRecord,
  type AcpInitializeResult,
  type AcpMcpBridgeOptions,
  type AcpModeInfo,
  type AcpModelInfo,
} from '@hi-harness/harness-adapter/driver-acp';
import type {
  ModelSelection,
  RunFailureReason,
  Snapshot,
} from '@hi-harness/harness-adapter/driver';
import type { QwenCodeOptions } from '@hi-harness/harness-driver-qwen-code/contract';
export type { QwenCodeOptions } from '@hi-harness/harness-driver-qwen-code/contract';

function qwenModelProvider(model: AcpModelInfo): string | undefined {
  const meta = asAcpRecord(model._meta);
  if (!meta) return undefined;
  const authType = typeof meta.authType === 'string' && meta.authType ? meta.authType : undefined;
  if (!authType) return undefined;
  const digest =
    typeof meta.channelBaseUrlDigest === 'string' && meta.channelBaseUrlDigest
      ? meta.channelBaseUrlDigest
      : undefined;
  const baseUrl = typeof meta.baseUrl === 'string' && meta.baseUrl ? meta.baseUrl : undefined;
  const endpoint =
    digest ??
    (baseUrl ? 'sha256:' + createHash('sha256').update(baseUrl).digest('hex') : 'default');
  const envKey = typeof meta.envKey === 'string' && meta.envKey ? meta.envKey : '';
  return `qwen:${authType}:${endpoint}${envKey ? `:${envKey}` : ''}`;
}

/** External Qwen Code CLI (`qwen --acp`) over ACP stdio JSON-RPC + loopback HTTP MCP bridge. */
export class QwenCodeDriver extends AcpSessionDriver {
  static readonly customModelProtocols = [] as const;

  constructor(options: QwenCodeOptions) {
    super('qwen-code', options, 'qwen', 'Qwen Code');
  }

  protected override buildStartArgs(_context: { hasTools: boolean; modelId?: string }): string[] {
    const extra = [...(this.options.commandArgs ?? [])];
    if (extra.includes('--acp')) return extra;
    // Managed npm installs run a Node script: node <script> --acp.
    const first = extra[0];
    if (first !== undefined && !first.startsWith('-')) {
      return [first, '--acp', ...extra.slice(1)];
    }
    return ['--acp', ...extra];
  }

  protected override mcpBridgeOptions(): AcpMcpBridgeOptions {
    return {
      serverName: 'hi-harness-qwen-code',
      callIdPrefix: 'qwen-mcp-',
    };
  }

  protected override modelProvider(model: AcpModelInfo): string | undefined {
    return qwenModelProvider(model);
  }

  protected override matchModelSelection(model: AcpModelInfo, selection: ModelSelection): boolean {
    const provider = this.modelProvider(model);
    if (selection.provider !== undefined) {
      if (provider !== selection.provider) return false;
      if (model.modelId === selection.id) return true;
      const meta = asAcpRecord(model._meta);
      const baseModelId = typeof meta?.baseModelId === 'string' ? meta.baseModelId : undefined;
      const authType = typeof meta?.authType === 'string' ? meta.authType : undefined;
      return Boolean(baseModelId && authType && selection.id === `${baseModelId}(${authType})`);
    }
    return model.modelId === selection.id;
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
      if (ids.has('auto-edit')) return 'auto-edit';
      if (ids.has('auto')) return 'auto';
      return 'default';
    }
    return 'default';
  }

  protected override mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof AcpTransportError) return error.reason;
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AcpRpcError ? error.code : undefined;
    if (
      code === 401 ||
      code === 403 ||
      /unauth|forbidden|login|api key|authentication/i.test(message)
    )
      return 'model_authorization_failed';
    if (/quota|exhausted|billing|credit|limit:\s*0\b/i.test(message))
      return 'model_quota_exhausted';
    if (code === 429 || /rate.?limit|too many requests/i.test(message)) return 'model_rate_limited';
    if (code === 503 || /service unavailable|overloaded|high demand/i.test(message))
      return 'model_service_unavailable';
    if (code === 404 || /model.*not found|unsupported model|no longer available/i.test(message))
      return 'model_request_rejected';
    if (/context|token.?limit|too long/i.test(message)) return 'model_context_exceeded';
    if (/timeout|timed out/i.test(message)) return 'runtime_timeout';
    return 'runtime_failed';
  }

  protected override supportsNativeSystemPromptAppend(
    _capabilities: AcpInitializeResult['agentCapabilities'],
  ): boolean {
    return false;
  }

  protected override selectResumeMethod(
    capabilities: AcpInitializeResult['agentCapabilities'],
  ): 'session/resume' | 'session/load' {
    return capabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
  }

  protected override allowPromptFallbackOnMissingResume(): boolean {
    return true;
  }

  protected override isExpectedAuthDiscoveryError(error: AcpRpcError): boolean {
    return (
      this.mapFailureReason(error) === 'model_authorization_failed' ||
      /authentication required|use \/auth|sign in/i.test(error.message)
    );
  }
}
