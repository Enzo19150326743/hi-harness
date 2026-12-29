import { isAbsolute } from 'node:path';
import type { HarnessInfo, HarnessModel, Snapshot } from '@hi-harness/harness-adapter/driver';
import { AcpDriver, type AcpDriverOptions } from '@hi-harness/harness-adapter/driver-acp';
import type { KimiOptions } from '@hi-harness/harness-driver-kimi/contract';

export type { KimiOptions } from '@hi-harness/harness-driver-kimi/contract';

/** Agent name reported by `kimi acp` during ACP `initialize`. */
export const KIMI_ACP_AGENT_NAME = 'Kimi Code CLI';

const maxTimeoutMs = 2_147_483_647;
const kimiAuthRequiredCode = -32000;
const kimiAuthRequiredMessage =
  'Kimi Code CLI authentication required (model_authorization_failed). Run `kimi login` on the Runtime host and verify your subscription or account access.';

function rethrowKimiAuthError(error: unknown): never {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === kimiAuthRequiredCode
  ) {
    const authError = new Error(kimiAuthRequiredMessage, { cause: error }) as Error & {
      code: number;
      reason: 'model_authorization_failed';
    };
    authError.code = kimiAuthRequiredCode;
    authError.reason = 'model_authorization_failed';
    throw authError;
  }
  throw error;
}

function normalizeKimiOptions(options: KimiOptions): AcpDriverOptions {
  if (!options || typeof options !== 'object') {
    throw new Error('Kimi options must be an object');
  }
  if (typeof options.cwd !== 'string' || !options.cwd.trim() || !isAbsolute(options.cwd)) {
    throw new Error('Kimi cwd must be an absolute path');
  }
  if (
    options.command !== undefined &&
    (typeof options.command !== 'string' || !options.command.trim())
  ) {
    throw new Error('Kimi command must be a non-empty string');
  }
  if (
    options.commandArgs !== undefined &&
    (!Array.isArray(options.commandArgs) ||
      options.commandArgs.some((arg) => typeof arg !== 'string'))
  ) {
    throw new Error('Kimi commandArgs must be an array of strings');
  }
  if (
    options.env !== undefined &&
    (options.env === null || typeof options.env !== 'object' || Array.isArray(options.env))
  ) {
    throw new Error('Kimi env must be an object');
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > maxTimeoutMs)
  ) {
    throw new Error('Invalid Kimi timeout');
  }
  if (options.probeOnly !== undefined && typeof options.probeOnly !== 'boolean') {
    throw new Error('Kimi probeOnly must be a boolean');
  }
  const { probeOnly: _probeOnly, ...driverOptions } = options;
  return {
    ...driverOptions,
    ...(options.commandArgs !== undefined ? { commandArgs: [...options.commandArgs] } : {}),
    ...(options.env !== undefined ? { env: { ...options.env } } : {}),
  };
}

/** Local Kimi Code CLI (`kimi acp`) over ACP v1 stdio JSON-RPC. */
export class KimiDriver extends AcpDriver {
  static readonly customModelProtocols = [] as const;
  protected override readonly modelSpecificEfforts = true;
  private readonly probeOnly: boolean;
  private cachedModels: readonly HarnessModel[] | undefined;

  override get capabilities() {
    return { ...super.capabilities, permission: true };
  }

  constructor(options: KimiOptions) {
    super('kimi', normalizeKimiOptions(options), KIMI_ACP_AGENT_NAME, ['acp']);
    this.probeOnly = options?.probeOnly === true;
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
          unavailableReason: 'No Kimi Code CLI models available',
        };
      }
      return info;
    } catch (error) {
      const authFailed =
        typeof error === 'object' &&
        error !== null &&
        (error as { reason?: unknown }).reason === 'model_authorization_failed';
      return {
        ...info,
        availability: 'unavailable',
        unavailableReason: authFailed
          ? kimiAuthRequiredMessage
          : 'Kimi Code CLI models unavailable',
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
      rethrowKimiAuthError(error);
    }
  }

  override async create(snapshot: Snapshot) {
    try {
      return await super.create(snapshot);
    } catch (error) {
      rethrowKimiAuthError(error);
    }
  }

  override async resume(id: string, snapshot: Snapshot) {
    try {
      return await super.resume(id, snapshot);
    } catch (error) {
      rethrowKimiAuthError(error);
    }
  }

  override async dispose() {
    this.cachedModels = undefined;
    await super.dispose();
  }
}
