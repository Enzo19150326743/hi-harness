import { AcpDriver } from '@hi-harness/harness-adapter/driver-acp';
import type {
  HarnessInfo,
  HarnessModel,
  RunFailureReason,
  Snapshot,
} from '@hi-harness/harness-adapter/driver';
import type { TraeOptions } from '@hi-harness/harness-driver-trae/contract';

export type { TraeOptions } from '@hi-harness/harness-driver-trae/contract';

/** Agent name reported by `traecli acp serve` during ACP `initialize`. */
export const TRAE_ACP_AGENT_NAME = 'traecli-acp';

const traeAuthRequiredMessage =
  'TRAE CLI authentication required. Run `traecli login` on the Runtime host and verify your account has CLI access.';

function isTraeAuthError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : '';
  return (
    code === -32000 ||
    /authentication required|auth_required|not logged in|login required|unauthorized/i.test(message)
  );
}

function rethrowTraeAuthError(error: unknown): never {
  if (isTraeAuthError(error)) {
    const authError = new Error(traeAuthRequiredMessage, { cause: error }) as Error & {
      code: number;
      reason: 'model_authorization_failed';
    };
    authError.code = -32000;
    authError.reason = 'model_authorization_failed';
    throw authError;
  }
  throw error;
}

/** Local TRAE CLI (`traecli acp serve`) over ACP v1 stdio JSON-RPC. */
export class TraeDriver extends AcpDriver {
  static readonly customModelProtocols = [] as const;
  protected override readonly modelSpecificEfforts = true;
  private readonly probeOnly: boolean;
  private cachedModels: readonly HarnessModel[] | undefined;

  override get capabilities() {
    return { ...super.capabilities, permission: true };
  }

  constructor(options: TraeOptions) {
    const { probeOnly: _probeOnly, ...driverOptions } = options;
    const extra = [...(driverOptions.commandArgs ?? [])];
    const args =
      extra[0] === 'acp' || extra.includes('--acp') || extra.includes('serve')
        ? extra
        : extra.length === 0
          ? ['acp', 'serve']
          : extra[0] !== undefined && !extra[0].startsWith('-')
            ? [extra[0], '--acp', ...extra.slice(1)]
            : ['--acp', ...extra];
    super(
      'trae',
      {
        ...driverOptions,
        command: driverOptions.command ?? 'traecli',
        commandArgs: args,
      },
      TRAE_ACP_AGENT_NAME,
      [],
    );
    this.probeOnly = options.probeOnly === true;
  }

  override async describe(): Promise<HarnessInfo> {
    const info = await super.describe();
    if (this.probeOnly || info.availability !== 'ready') return info;
    try {
      const models = await this.listModels();
      if (!models.length) {
        return {
          ...info,
          availability: 'unavailable',
          unavailableReason: 'No TRAE CLI models available',
        };
      }
      return info;
    } catch (error) {
      return {
        ...info,
        availability: 'unavailable',
        unavailableReason: isTraeAuthError(error)
          ? traeAuthRequiredMessage
          : 'TRAE CLI models unavailable',
      };
    }
  }

  override async listModels(): Promise<readonly HarnessModel[]> {
    if (this.cachedModels?.length) return this.cachedModels;
    try {
      const models = await super.listModels();
      if (models.length) this.cachedModels = models;
      return models;
    } catch (error) {
      rethrowTraeAuthError(error);
    }
  }

  override async create(snapshot: Snapshot) {
    try {
      return await super.create(snapshot);
    } catch (error) {
      rethrowTraeAuthError(error);
    }
  }

  override async resume(id: string, snapshot: Snapshot) {
    try {
      return await super.resume(id, snapshot);
    } catch (error) {
      rethrowTraeAuthError(error);
    }
  }

  protected override requestFailureReason(
    code: number,
    data: unknown,
  ): RunFailureReason | undefined {
    const inherited = super.requestFailureReason(code, data);
    if (inherited) return inherited;
    const text =
      typeof data === 'string'
        ? data
        : data && typeof data === 'object'
          ? JSON.stringify(data)
          : '';
    if (/auth|login|unauth|forbidden/i.test(text)) return 'model_authorization_failed';
    if (/quota|exhausted|billing|credit|limit:\s*0\b/i.test(text)) return 'model_quota_exhausted';
    if (/rate.?limit|too many requests/i.test(text)) return 'model_rate_limited';
    if (/service unavailable|overloaded|high demand/i.test(text))
      return 'model_service_unavailable';
    if (/context|token.?limit|too long/i.test(text)) return 'model_context_exceeded';
    if (/timeout|timed out/i.test(text)) return 'runtime_timeout';
    return undefined;
  }

  override async dispose() {
    this.cachedModels = undefined;
    await super.dispose();
  }
}
