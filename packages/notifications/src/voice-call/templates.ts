import type {
  OutputSettings,
  VoiceCallEventCategory,
  VoiceCallLocale,
  VoiceCallQuietHours,
} from '@hi-harness/contracts';

/**
 * Curated, privacy-safe voice scripts. Never interpolate chat text, tool arguments,
 * or task details so sensitive content cannot leak over phone audio or voicemail.
 */
const alertScripts: Record<VoiceCallLocale, Record<VoiceCallEventCategory, string>> = {
  en: {
    approval_pending:
      'This is hi harness. A task is waiting for your approval. Open hi harness to review it.',
    urgent_alert:
      'This is hi harness. You have an urgent alert waiting for your attention. Open hi harness to review it.',
    task_attention:
      'This is hi harness. A task needs your attention. Open hi harness to review it.',
  },
  'zh-CN': {
    approval_pending:
      '你好，这里是 hi harness。有一项任务正在等待你的审批，请打开 hi harness 查看处理。',
    urgent_alert: '你好，这里是 hi harness。你有一条紧急提醒需要尽快处理，请打开 hi harness 查看。',
    task_attention: '你好，这里是 hi harness。有一项任务需要你的关注，请打开 hi harness 查看。',
  },
};

const testScripts: Record<VoiceCallLocale, string> = {
  en: 'This is hi harness. Your urgent phone call notifications are configured and working.',
  'zh-CN': '你好，这里是 hi harness。你的紧急电话通知已配置成功并可正常接通。',
};

export function renderAlertSpokenText(
  category: VoiceCallEventCategory,
  locale: VoiceCallLocale,
): string {
  return alertScripts[locale][category];
}

export function renderTestSpokenText(locale: VoiceCallLocale): string {
  return testScripts[locale];
}

export function renderVerificationSpokenText(code: string, locale: VoiceCallLocale): string {
  const spaced = code.split('').join(', ');
  if (locale === 'zh-CN') {
    return `你好，这里是 hi harness。你的手机号码验证码是 ${spaced}。请重复一遍，${spaced}。`;
  }
  return `This is hi harness. Your phone verification code is ${spaced}. Again, your code is ${spaced}.`;
}

export function maskPhoneNumber(phoneNumber: string): string {
  const trimmed = phoneNumber.trim();
  if (trimmed.length <= 6) return '***';
  const prefix = trimmed.slice(0, Math.min(3, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}${'*'.repeat(Math.max(3, trimmed.length - prefix.length - suffix.length))}${suffix}`;
}

export function isWithinQuietWindow(
  now: Date,
  window: Pick<OutputSettings, 'quietStart' | 'quietStartMinute' | 'quietEnd' | 'quietEndMinute'>,
): boolean {
  const minute = now.getHours() * 60 + now.getMinutes();
  const start = window.quietStart * 60 + window.quietStartMinute;
  const end = window.quietEnd * 60 + window.quietEndMinute;
  if (start === end) return false;
  return start > end ? minute >= start || minute < end : minute >= start && minute < end;
}

export function isVoiceCallQuiet(
  now: Date,
  quietHours: VoiceCallQuietHours,
  outputSettings?: Pick<
    OutputSettings,
    'quietEnabled' | 'quietStart' | 'quietStartMinute' | 'quietEnd' | 'quietEndMinute'
  >,
): boolean {
  if (quietHours.mode === 'off') return false;
  if (quietHours.mode === 'inherit') {
    if (!outputSettings?.quietEnabled) return false;
    return isWithinQuietWindow(now, outputSettings);
  }
  return isWithinQuietWindow(now, quietHours);
}

export function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function twilioVoiceLanguage(locale: VoiceCallLocale): string {
  return locale === 'zh-CN' ? 'zh-CN' : 'en-US';
}
