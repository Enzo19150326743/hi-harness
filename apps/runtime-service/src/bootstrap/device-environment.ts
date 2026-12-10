import { resolve } from 'node:path';
import { hostTimezone } from '@hh/contracts';
import { readLocalConfigText } from '@hh/fs';

function languageTag(value: unknown) {
  if (typeof value !== 'string') return undefined;
  try {
    const locale = new Intl.Locale(value);
    return locale.language && locale.language !== 'und' ? locale.toString() : undefined;
  } catch {
    return undefined;
  }
}

function timeZone(value: unknown) {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

// Device metadata must come from the desktop, never from the server's locale.
async function readSnapshot(path: string) {
  try {
    const text = await readLocalConfigText(path, { optional: true, maxBytes: 2048 });
    const raw: unknown = text ? JSON.parse(text) : null;
    if (!raw || typeof raw !== 'object') return;
    const env: {
      interfaceLanguage?: unknown;
      systemLanguage?: unknown;
      timeZone?: unknown;
      operatingSystem?: unknown;
    } = raw;
    // The Windows WebView can reload in the new language without restarting its Runtime.
    // Read the same preference used to render the page, inside the existing snapshot deadline.
    if (env.operatingSystem === 'Windows') {
      const saved = await readLocalConfigText(resolve(path, '../../desktop-language'), {
        optional: true,
        maxBytes: 2048,
      });
      env.interfaceLanguage = saved === 'en' ? 'en' : 'zh-CN';
    }
    return env;
  } catch {
    return;
  }
}

async function deviceEnvironment(path?: string) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  return path
    ? await Promise.race([
        readSnapshot(path),
        new Promise<undefined>((resolve) => {
          deadline = setTimeout(() => resolve(undefined), 3000);
        }),
      ]).finally(() => clearTimeout(deadline))
    : undefined;
}

function displayLanguage(
  env: Awaited<ReturnType<typeof deviceEnvironment>>,
): 'en' | 'zh-CN' | undefined {
  return env?.interfaceLanguage === 'en' || env?.interfaceLanguage === 'zh-CN'
    ? env.interfaceLanguage
    : undefined;
}

export async function readAppDisplayLanguage(path: string) {
  return displayLanguage(await deviceEnvironment(path)) ?? 'en';
}

function chineseDay(day: number) {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (day <= 10) return '初' + (day === 10 ? '十' : digits[day]!);
  if (day < 20) return '十' + (day === 10 ? '' : digits[day - 10]!);
  if (day === 20) return '二十';
  if (day < 30) return '廿' + digits[day - 20]!;
  return '三十';
}

/**
 * Numeric UTC offset for the rendered instant, e.g. UTC+08:00. The tag always
 * carries it so a host-local fallback (headless runtime, missing or invalid
 * device snapshot) is never read as the user's own wall-clock time.
 */
function utcOffset(timezone: string, instant: Date) {
  let name: string | undefined;
  try {
    name = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'longOffset',
    })
      .formatToParts(instant)
      .find((part) => part.type === 'timeZoneName')?.value;
  } catch {
    name = undefined;
  }
  return !name || name === 'GMT' ? 'UTC+00:00' : 'UTC' + name.replace(/^GMT/, '');
}

/**
 * Render the compact wall-clock tag injected once per agent loop by the runtime.
 * Seconds are omitted to keep the tag small, and the lunar date keeps Chinese
 * users aligned with the calendar used in everyday conversation. The numeric
 * UTC offset makes the rendered zone explicit even without a device snapshot.
 */
export async function renderCurrentTime(path?: string, now = Date.now()) {
  const env = await deviceEnvironment(path);
  let timezone = timeZone(env?.timeZone) ?? hostTimezone();
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    timezone = 'UTC';
  }
  const instant = new Date(now);
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
  const systemLanguage = languageTag(env?.systemLanguage);
  const chinese = env?.interfaceLanguage === 'zh-CN' || systemLanguage?.startsWith('zh');
  const weekday = new Intl.DateTimeFormat(chinese ? 'zh-CN' : 'en-US', {
    timeZone: timezone,
    weekday: 'short',
  }).format(instant);
  const offset = utcOffset(timezone, instant);
  if (!chinese) return `<current_time>${stamp} ${weekday} ${offset}</current_time>`;
  const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
    timeZone: timezone,
    month: 'long',
    day: 'numeric',
  }).formatToParts(instant);
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = Number(parts.find((part) => part.type === 'day')?.value ?? 0);
  return `<current_time>${stamp} ${weekday} 农历${month}${chineseDay(day)} ${offset}</current_time>`;
}

export async function renderDeviceEnvironment(path?: string, mainConversationId?: string) {
  const env = await deviceEnvironment(path);
  const interfaceLanguage = displayLanguage(env);
  const systemLanguage = languageTag(env?.systemLanguage);
  const timezone = timeZone(env?.timeZone);
  const appField =
    interfaceLanguage &&
    'app display language: ' + (interfaceLanguage === 'en' ? 'English' : 'Simplified Chinese');
  const systemField = systemLanguage && 'System language: ' + systemLanguage;
  const fields = [
    appField,
    systemField,
    timezone && 'Time zone: ' + timezone,
    (env?.operatingSystem === 'macOS' || env?.operatingSystem === 'Windows') &&
      'Operating system: ' + env.operatingSystem,
    mainConversationId && 'Owning main conversation ID: ' + mainConversationId,
  ].filter(Boolean);
  return { fields: fields.join(' · '), languageField: appField || systemField };
}
