import { createHash, createHmac } from 'node:crypto';
import {
  ApplicationError,
  E164_PHONE_PATTERN,
  VOICE_CALL_PROVIDER_ID_PATTERN,
  type VoiceCallEventCategory,
  type VoiceCallLocale,
  type VoiceCallProviderDescriptor,
} from '@hi-harness/contracts';
import { escapeXmlText, twilioVoiceLanguage } from './templates.js';

export interface VoiceCallDispatchInput {
  callId: string;
  idempotencyKey: string;
  toPhoneNumber: string;
  kind: 'verification' | 'alert' | 'test';
  category: VoiceCallEventCategory | 'verification';
  locale: VoiceCallLocale;
  spokenText: string;
}

export interface VoiceCallDispatchResult {
  state: 'placed' | 'failed' | 'unknown_outcome';
  providerCallId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface VoiceCallStatusResult {
  state: 'placed' | 'answered' | 'unanswered' | 'failed';
  errorCode?: string;
  errorMessage?: string;
}

export interface VoiceCallProvider<TResolved = unknown> {
  readonly descriptor: VoiceCallProviderDescriptor;
  validateConfig(rawConfig: Readonly<Record<string, string>>): Record<string, string>;
  targetFingerprint(config: Readonly<Record<string, string>>): string;
  supportsStatusPolling?(config: Readonly<Record<string, string>>): boolean;
  resolveCredentials(
    config: Readonly<Record<string, string>>,
    readSecret: (fieldKey: string) => Promise<string | null>,
  ): Promise<TResolved | null>;
  placeCall(
    resolved: TResolved,
    input: VoiceCallDispatchInput,
    signal: AbortSignal,
  ): Promise<VoiceCallDispatchResult>;
  fetchStatus?(
    resolved: TResolved,
    providerCallId: string,
    signal: AbortSignal,
  ): Promise<VoiceCallStatusResult | null>;
}

export interface VoiceCallProviderRegistry {
  register(provider: VoiceCallProvider): () => void;
  get(id: string): VoiceCallProvider | undefined;
  list(): readonly VoiceCallProviderDescriptor[];
}

export function createVoiceCallProviderRegistry(
  initial: readonly VoiceCallProvider[] = [],
): VoiceCallProviderRegistry {
  const providers = new Map<string, VoiceCallProvider>();

  function register(provider: VoiceCallProvider): () => void {
    const id = provider.descriptor.id;
    if (!VOICE_CALL_PROVIDER_ID_PATTERN.test(id)) {
      throw new ApplicationError('invalid_request', `Invalid voice provider id: "${id}"`);
    }
    providers.set(id, provider);
    return () => {
      if (providers.get(id) === provider) providers.delete(id);
    };
  }

  for (const provider of initial) {
    register(provider);
  }

  return {
    register,
    get: (id) => providers.get(id),
    list: () => [...providers.values()].map((provider) => provider.descriptor),
  };
}

export function providerSecretFields(provider: VoiceCallProvider): readonly string[] {
  return provider.descriptor.fields.filter((field) => field.kind === 'secret').map((f) => f.key);
}

const DEFAULT_TWILIO_BASE_URL = 'https://api.twilio.com';
const REQUEST_TIMEOUT_MS = 15_000;

function withTimeout(signal: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === 'AbortError') return 'Request timed out or aborted';
  return fallback;
}

function assertHttpUrl(value: string, label: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApplicationError('invalid_request', `${label} must be a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ApplicationError('invalid_request', `${label} must use http:// or https://`);
  }
  if (parsed.username || parsed.password) {
    throw new ApplicationError('invalid_request', `${label} must not embed credentials in the URL`);
  }
  return trimmed;
}

function fingerprintParts(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

function mapTwilioStatus(raw: string): VoiceCallStatusResult['state'] {
  const status = raw.toLowerCase();
  if (status === 'completed' || status === 'in-progress') return 'answered';
  if (status === 'busy' || status === 'no-answer' || status === 'canceled') return 'unanswered';
  if (status === 'failed') return 'failed';
  return 'placed';
}

function mapWebhookStatus(raw: string): VoiceCallStatusResult['state'] | null {
  const status = raw.trim().toLowerCase();
  if (status === 'answered' || status === 'completed' || status === 'in-progress') {
    return 'answered';
  }
  if (
    status === 'unanswered' ||
    status === 'no-answer' ||
    status === 'no_answer' ||
    status === 'busy' ||
    status === 'canceled' ||
    status === 'cancelled'
  ) {
    return 'unanswered';
  }
  if (status === 'failed' || status === 'rejected' || status === 'error') {
    return 'failed';
  }
  if (status === 'placed' || status === 'queued' || status === 'ringing' || status === 'pending') {
    return 'placed';
  }
  return null;
}

interface ResolvedTwilioConfig {
  accountSid: string;
  fromNumber: string;
  baseUrl: string;
  authToken: string;
}

export function createTwilioVoiceCallProvider(
  fetchImpl: typeof fetch = globalThis.fetch,
): VoiceCallProvider<ResolvedTwilioConfig> {
  const descriptor: VoiceCallProviderDescriptor = {
    id: 'twilio',
    name: 'Twilio Voice',
    description: 'Place voice alerts through Twilio Programmable Voice with inline TwiML.',
    supportsStatusPolling: true,
    localization: {
      'zh-CN': {
        name: 'Twilio Voice',
        description: '通过 Twilio Programmable Voice 内联 TwiML 拨打语音提醒电话。',
      },
    },
    fields: [
      {
        key: 'accountSid',
        kind: 'text',
        required: true,
        label: 'Account SID',
        placeholder: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      },
      {
        key: 'fromNumber',
        kind: 'tel',
        required: true,
        label: 'From number (E.164)',
        placeholder: '+14155550100',
        localization: {
          'zh-CN': { label: '主叫号码（E.164）' },
        },
      },
      {
        key: 'authToken',
        kind: 'secret',
        required: true,
        label: 'Auth Token',
      },
      {
        key: 'baseUrl',
        kind: 'url',
        required: false,
        label: 'API Base URL',
        placeholder: 'https://api.twilio.com',
        localization: {
          'zh-CN': { label: 'API 基础地址（可选）' },
        },
      },
    ],
  };

  return {
    descriptor,
    validateConfig(rawConfig) {
      const accountSid = (rawConfig.accountSid ?? '').trim();
      if (!accountSid || accountSid.length > 128) {
        throw new ApplicationError('invalid_request', 'Twilio Account SID is required');
      }
      const fromNumber = (rawConfig.fromNumber ?? '').trim();
      if (!E164_PHONE_PATTERN.test(fromNumber)) {
        throw new ApplicationError(
          'invalid_request',
          'Twilio From number must be in E.164 format (for example +14155550100)',
        );
      }
      const rawBaseUrl = (rawConfig.baseUrl ?? '').trim();
      const baseUrl = rawBaseUrl
        ? assertHttpUrl(rawBaseUrl, 'Twilio Base URL').replace(/\/+$/, '')
        : undefined;
      return {
        accountSid,
        fromNumber,
        ...(baseUrl ? { baseUrl } : {}),
      };
    },
    targetFingerprint(config) {
      const baseUrl = (config.baseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, '');
      return fingerprintParts([
        'twilio',
        config.accountSid ?? '',
        config.fromNumber ?? '',
        baseUrl,
      ]);
    },
    supportsStatusPolling: () => true,
    async resolveCredentials(config, readSecret) {
      const authToken = await readSecret('authToken');
      if (!authToken) return null;
      return {
        accountSid: config.accountSid!,
        fromNumber: config.fromNumber!,
        baseUrl: (config.baseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, ''),
        authToken,
      };
    },
    async placeCall(resolved, input, signal) {
      const url = `${resolved.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(resolved.accountSid)}/Calls.json`;
      const twiml = `<Response><Say language="${twilioVoiceLanguage(input.locale)}">${escapeXmlText(input.spokenText)}</Say></Response>`;
      const form = new URLSearchParams({
        To: input.toPhoneNumber,
        From: resolved.fromNumber,
        Twiml: twiml,
      });
      const auth = Buffer.from(`${resolved.accountSid}:${resolved.authToken}`, 'utf8').toString(
        'base64',
      );
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Idempotency-Key': input.idempotencyKey,
          },
          body: form.toString(),
          redirect: 'error',
          signal: withTimeout(signal),
        });
      } catch (error) {
        return {
          state: 'unknown_outcome',
          errorCode: 'network_error',
          errorMessage: safeErrorMessage(error, 'Unable to reach voice call provider'),
        };
      }
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const providerCode =
          typeof payload?.code === 'number' || typeof payload?.code === 'string'
            ? `twilio_${String(payload.code)}`
            : `http_${response.status}`;
        return {
          state: response.status >= 500 ? 'unknown_outcome' : 'failed',
          errorCode: providerCode,
          errorMessage: `Provider rejected call request (HTTP ${response.status})`,
        };
      }
      const sid =
        typeof payload?.sid === 'string' && payload.sid.trim() ? payload.sid.trim() : undefined;
      return {
        state: 'placed',
        ...(sid ? { providerCallId: sid } : {}),
      };
    },
    async fetchStatus(resolved, providerCallId, signal) {
      const url = `${resolved.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(resolved.accountSid)}/Calls/${encodeURIComponent(providerCallId)}.json`;
      const auth = Buffer.from(`${resolved.accountSid}:${resolved.authToken}`, 'utf8').toString(
        'base64',
      );
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers: { Authorization: `Basic ${auth}` },
          redirect: 'error',
          signal: withTimeout(signal),
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        return null;
      }
      const status = typeof payload?.status === 'string' ? payload.status : null;
      if (!status) return null;
      const mapped = mapTwilioStatus(status);
      return {
        state: mapped,
        ...(mapped === 'failed' ? { errorCode: `twilio_status_${status.toLowerCase()}` } : {}),
      };
    },
  };
}

interface ResolvedWebhookConfig {
  endpointUrl: string;
  statusUrl?: string;
  authToken?: string;
  signingSecret?: string;
}

export function createWebhookVoiceCallProvider(
  fetchImpl: typeof fetch = globalThis.fetch,
): VoiceCallProvider<ResolvedWebhookConfig> {
  const descriptor: VoiceCallProviderDescriptor = {
    id: 'webhook',
    name: 'Custom HTTP Webhook',
    description:
      'POST privacy-safe JSON call payloads to your own voice bridge or telecom gateway.',
    supportsStatusPolling: true,
    localization: {
      'zh-CN': {
        name: '自定义 HTTP Webhook',
        description: '向自建语音网关或第三方语音桥接服务发送脱敏 JSON 外呼请求。',
      },
    },
    fields: [
      {
        key: 'endpointUrl',
        kind: 'url',
        required: true,
        label: 'Webhook URL',
        placeholder: 'https://voice.example.com/call',
        localization: {
          'zh-CN': { label: 'Webhook 地址' },
        },
      },
      {
        key: 'statusUrl',
        kind: 'url',
        required: false,
        label: 'Status URL (optional)',
        placeholder: 'https://voice.example.com/calls/{providerCallId}',
        localization: {
          'zh-CN': { label: '状态查询地址（可选）' },
        },
      },
      {
        key: 'authToken',
        kind: 'secret',
        required: false,
        label: 'Bearer token',
        localization: {
          'zh-CN': { label: 'Bearer Token（可选）' },
        },
      },
      {
        key: 'signingSecret',
        kind: 'secret',
        required: false,
        label: 'HMAC signing secret',
        localization: {
          'zh-CN': { label: 'HMAC 签名密钥（可选）' },
        },
      },
    ],
  };

  return {
    descriptor,
    validateConfig(rawConfig) {
      const endpointUrl = assertHttpUrl(rawConfig.endpointUrl ?? '', 'Webhook URL');
      const rawStatusUrl = (rawConfig.statusUrl ?? '').trim();
      let statusUrl: string | undefined;
      if (rawStatusUrl) {
        const probe = assertHttpUrl(
          rawStatusUrl.replaceAll('{providerCallId}', 'placeholder'),
          'Webhook Status URL',
        );
        const parsedProbe = new URL(probe);
        if (parsedProbe.host.includes('placeholder')) {
          throw new ApplicationError(
            'invalid_request',
            'Webhook Status URL must not place {providerCallId} in the host',
          );
        }
        statusUrl = rawStatusUrl;
      }
      return {
        endpointUrl,
        ...(statusUrl ? { statusUrl } : {}),
      };
    },
    targetFingerprint(config) {
      return fingerprintParts(['webhook', config.endpointUrl ?? '', config.statusUrl ?? '']);
    },
    supportsStatusPolling: (config) => Boolean(config.statusUrl),
    async resolveCredentials(config, readSecret) {
      const [authToken, signingSecret] = await Promise.all([
        readSecret('authToken'),
        readSecret('signingSecret'),
      ]);
      return {
        endpointUrl: config.endpointUrl!,
        ...(config.statusUrl ? { statusUrl: config.statusUrl } : {}),
        ...(authToken ? { authToken } : {}),
        ...(signingSecret ? { signingSecret } : {}),
      };
    },
    async placeCall(resolved, input, signal) {
      const body = JSON.stringify({
        callId: input.callId,
        idempotencyKey: input.idempotencyKey,
        to: input.toPhoneNumber,
        kind: input.kind,
        category: input.category,
        locale: input.locale,
        message: input.spokenText,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Idempotency-Key': input.idempotencyKey,
      };
      if (resolved.authToken) {
        headers.Authorization = `Bearer ${resolved.authToken}`;
      }
      if (resolved.signingSecret) {
        const digest = createHmac('sha256', resolved.signingSecret).update(body).digest('hex');
        headers['X-Hi-Harness-Signature-256'] = `sha256=${digest}`;
      }
      let response: Response;
      try {
        response = await fetchImpl(resolved.endpointUrl, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          signal: withTimeout(signal),
        });
      } catch (error) {
        return {
          state: 'unknown_outcome',
          errorCode: 'network_error',
          errorMessage: safeErrorMessage(error, 'Unable to reach voice webhook endpoint'),
        };
      }
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        return {
          state: response.status >= 500 ? 'unknown_outcome' : 'failed',
          errorCode: `http_${response.status}`,
          errorMessage: `Voice webhook rejected call request (HTTP ${response.status})`,
        };
      }
      const providerCallId =
        typeof payload?.providerCallId === 'string' && payload.providerCallId.trim()
          ? payload.providerCallId.trim()
          : typeof payload?.callId === 'string' && payload.callId.trim()
            ? payload.callId.trim()
            : undefined;
      return {
        state: 'placed',
        ...(providerCallId ? { providerCallId } : {}),
      };
    },
    async fetchStatus(resolved, providerCallId, signal) {
      if (!resolved.statusUrl) return null;
      const url = resolved.statusUrl.includes('{providerCallId}')
        ? resolved.statusUrl.replaceAll('{providerCallId}', encodeURIComponent(providerCallId))
        : `${resolved.statusUrl}${resolved.statusUrl.includes('?') ? '&' : '?'}providerCallId=${encodeURIComponent(providerCallId)}`;
      const headers: Record<string, string> = {};
      if (resolved.authToken) {
        headers.Authorization = `Bearer ${resolved.authToken}`;
      }
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: withTimeout(signal),
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        return null;
      }
      const rawStatus =
        typeof payload?.status === 'string'
          ? payload.status
          : typeof payload?.state === 'string'
            ? payload.state
            : null;
      if (!rawStatus) return null;
      const mapped = mapWebhookStatus(rawStatus);
      if (!mapped) return null;
      const errorCode =
        typeof payload?.errorCode === 'string' && payload.errorCode.trim()
          ? payload.errorCode.trim()
          : undefined;
      const errorMessage =
        typeof payload?.errorMessage === 'string' && payload.errorMessage.trim()
          ? payload.errorMessage.trim().slice(0, 200)
          : undefined;
      return {
        state: mapped,
        ...(errorCode ? { errorCode } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };
    },
  };
}
