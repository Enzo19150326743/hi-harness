import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { client } from '../src/renderer/host/chat-client.js';
import { initializeLanguage, t } from '../src/renderer/i18n/locale.js';
import { VoiceCallSettings } from '../src/renderer/pages/settings/voice-call-settings.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';

const providerCatalog = [
  {
    id: 'twilio',
    name: 'Twilio',
    fields: [
      { key: 'accountSid', label: 'Account SID', kind: 'text', required: true },
      { key: 'fromNumber', label: 'From Number', kind: 'tel', required: true },
      { key: 'authToken', label: 'Auth Token', kind: 'secret', required: true },
    ],
  },
  {
    id: 'webhook',
    name: 'HTTP Webhook',
    localization: { 'zh-CN': { name: 'HTTP Webhook' } },
    fields: [
      {
        key: 'url',
        label: 'Webhook URL',
        kind: 'url',
        required: true,
        localization: { 'zh-CN': { label: 'Webhook URL' } },
      },
      {
        key: 'signingSecret',
        label: 'Signing Secret',
        kind: 'secret',
        required: false,
        localization: { 'zh-CN': { label: '签名密钥' } },
      },
    ],
  },
];

function setNativeInputValue(input, value) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor.set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function findRow(labelText) {
  const row = [...document.querySelectorAll('.settings-form-row')].find(
    (item) => item.querySelector('h3')?.textContent === labelText,
  );
  if (!row) throw new Error('Missing row: ' + labelText);
  return row;
}

async function selectChoice(rowLabel, value) {
  const row = findRow(rowLabel);
  const select = row.querySelector('select');
  if (!select) throw new Error('Missing select in row: ' + rowLabel);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function findFieldInput(labelText) {
  const label = [...document.querySelectorAll('.voice-call-field')].find((el) =>
    el.textContent?.includes(labelText),
  );
  const input = label?.querySelector('input');
  if (!input) throw new Error('Missing field input: ' + labelText);
  return input;
}

function timeTriggerLabel(rowLabel) {
  const trigger = findRow(rowLabel).querySelector('.settings-time-trigger');
  if (!trigger) throw new Error('Missing time trigger in row: ' + rowLabel);
  return trigger.getAttribute('aria-label') ?? '';
}

function stepHour(rowLabel, key) {
  const hour = findRow(rowLabel).querySelector('[role="spinbutton"]');
  if (!hour) throw new Error('Missing hour segment in row: ' + rowLabel);
  hour.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function shownQuietHours(startLabel, endLabel) {
  return timeTriggerLabel(startLabel).slice(-5) + '-' + timeTriggerLabel(endLabel).slice(-5);
}

function findButton(text) {
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === text);
  if (!button) throw new Error('Missing button: ' + text);
  return button;
}

async function verify(language) {
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();

  let savedSettings = {
    enabled: false,
    phoneNumber: '+14155550199',
    phoneNumberVerified: true,
    locale: 'en',
    provider: {
      id: 'twilio',
      config: { accountSid: 'AC11111111111111111111111111111111', fromNumber: '+15550001111' },
      configuredSecrets: { authToken: true },
    },
    events: {
      approvalPending: true,
      approvalDelayMinutes: 10,
      urgentAlert: true,
      taskAttention: false,
    },
    quietHours: {
      mode: 'inherit',
      quietStart: 22,
      quietStartMinute: 0,
      quietEnd: 8,
      quietEndMinute: 0,
    },
  };

  const writes = [];
  const heldResponses = [];
  const heldReads = [];
  let holdResponses = false;
  let holdReads = false;
  let failNextSave = false;
  // The service has applied a write (or taken a read) when it is received; only the
  // response is delayed while held.
  const respond = (held, hold, value) =>
    hold ? new Promise((resolve) => held.push(() => resolve(value))) : value;
  client.voiceCallProviders = async () => providerCatalog;
  client.voiceCallSettings = async () =>
    respond(heldReads, holdReads, structuredClone(savedSettings));
  client.voiceCallRecords = async () => ({ items: [] });
  client.startVoiceCallVerification = async () => ({ maskedPhoneNumber: '+1******0999' });
  client.confirmVoiceCallVerification = async () => {
    savedSettings = { ...savedSettings, phoneNumberVerified: true };
    return respond(heldResponses, holdResponses, structuredClone(savedSettings));
  };
  client.saveVoiceCallSettings = async (update) => {
    if (failNextSave) {
      failNextSave = false;
      throw new Error('Simulated save failure');
    }
    writes.push(structuredClone(update));
    if ('locale' in update && update.locale) {
      savedSettings = { ...savedSettings, locale: update.locale };
    }
    if (update.quietHours) {
      savedSettings = {
        ...savedSettings,
        quietHours: { ...savedSettings.quietHours, ...update.quietHours },
      };
    }
    if ('phoneNumber' in update) {
      savedSettings = {
        ...savedSettings,
        phoneNumber: update.phoneNumber ?? null,
        phoneNumberVerified: false,
      };
    }
    if ('provider' in update && update.provider) {
      const configuredSecrets = {};
      for (const [k, v] of Object.entries(update.provider.secrets ?? {})) {
        if (v) configuredSecrets[k] = true;
      }
      savedSettings = {
        ...savedSettings,
        phoneNumberVerified: false,
        provider: {
          id: update.provider.id,
          config: { ...(update.provider.config ?? {}) },
          configuredSecrets,
        },
      };
    }
    return respond(heldResponses, holdResponses, structuredClone(savedSettings));
  };

  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () => {
      root.render(
        <>
          <VoiceCallSettings />
          <DesktopToastLayer />
        </>,
      );
    });

    // 1. Select a new provider (webhook) and enter unsaved config + secret drafts.
    await selectChoice(t('settings.voiceCall.provider'), 'webhook');

    const urlLabel = 'Webhook URL';
    const secretLabel = language === 'zh-CN' ? '签名密钥' : 'Signing Secret';
    await act(async () => {
      setNativeInputValue(findFieldInput(urlLabel), 'https://voice.example.test/call');
      setNativeInputValue(findFieldInput(secretLabel), 'draft-secret-123');
    });

    // 2. Save a separate setting (call language) BEFORE clicking Save provider.
    await selectChoice(t('settings.voiceCall.locale'), 'zh-CN');

    const providerSelect = findRow(t('settings.voiceCall.provider')).querySelector('select');
    const localeSelect = findRow(t('settings.voiceCall.locale')).querySelector('select');
    if (localeSelect.value !== 'zh-CN') {
      throw new Error('Expected saved locale to update to zh-CN, got ' + localeSelect.value);
    }
    if (providerSelect.value !== 'webhook') {
      throw new Error(
        'Saving locale reset selected provider from webhook to ' + providerSelect.value,
      );
    }
    if (findFieldInput(urlLabel).value !== 'https://voice.example.test/call') {
      throw new Error('Saving locale cleared unsaved provider URL draft');
    }
    if (findFieldInput(secretLabel).value !== 'draft-secret-123') {
      throw new Error('Saving locale cleared unsaved provider secret draft');
    }

    // 3. Edit phone draft without saving it, then click Save provider:
    //    provider secret draft clears, but unsaved phone draft stays intact.
    const phoneInput = document.querySelector(
      `input[aria-label="${t('settings.voiceCall.phoneNumber')}"]`,
    );
    if (!phoneInput) throw new Error('Missing phone input');
    await act(async () => {
      setNativeInputValue(phoneInput, '+14155550999');
    });
    await act(async () => {
      findButton(t('settings.voiceCall.saveProvider')).click();
    });

    if (phoneInput.value !== '+14155550999') {
      throw new Error('Saving provider reset unsaved phone draft: ' + phoneInput.value);
    }
    if (findFieldInput(urlLabel).value !== 'https://voice.example.test/call') {
      throw new Error('Saved provider URL should remain in field');
    }
    if (findFieldInput(secretLabel).value !== '') {
      throw new Error('Saved provider secret draft should clear after saving provider');
    }

    // 4. Switch to twilio, type an unsaved config draft, and click Save phone:
    //    phone saves while unsaved twilio draft stays intact.
    await selectChoice(t('settings.voiceCall.provider'), 'twilio');
    await act(async () => {
      setNativeInputValue(findFieldInput('Account SID'), 'AC99999999999999999999999999999999');
    });
    await act(async () => {
      findButton(t('settings.voiceCall.save')).click();
    });

    if (
      findRow(t('settings.voiceCall.provider')).querySelector('select').value !== 'twilio' ||
      findFieldInput('Account SID').value !== 'AC99999999999999999999999999999999'
    ) {
      throw new Error('Saving phone number reset unsaved provider selection or config draft');
    }

    if (writes.length !== 3) {
      throw new Error('Expected 3 settings saves, got ' + writes.length);
    }

    // 5. Edit the quiet-hour start and then the end before the first save returns:
    //    both edits stay visible, are saved in order, and the stored window keeps both.
    await selectChoice(t('settings.voiceCall.quietMode'), 'custom');
    const startLabel = t('settings.output.start');
    const endLabel = t('settings.output.end');
    const quietWritesFrom = writes.length;
    holdResponses = true;
    await act(async () => stepHour(startLabel, 'ArrowUp'));
    await act(async () => stepHour(endLabel, 'ArrowUp'));
    if (!timeTriggerLabel(startLabel).endsWith(' 23:00')) {
      throw new Error('Pending start edit was not shown: ' + timeTriggerLabel(startLabel));
    }
    if (!timeTriggerLabel(endLabel).endsWith(' 09:00')) {
      throw new Error('Pending end edit was not shown: ' + timeTriggerLabel(endLabel));
    }
    if (writes.length !== quietWritesFrom + 1 || heldResponses.length !== 1) {
      throw new Error('The end-time save should wait for the start-time response');
    }
    await act(async () => heldResponses.shift()());
    if (writes.length !== quietWritesFrom + 2 || heldResponses.length !== 1) {
      throw new Error('The end-time save was not sent after the start-time response');
    }
    if (!timeTriggerLabel(endLabel).endsWith(' 09:00')) {
      throw new Error('An earlier response overwrote the pending end edit');
    }
    await act(async () => heldResponses.shift()());
    holdResponses = false;
    const quietWrites = JSON.stringify(writes.slice(quietWritesFrom));
    const expectedQuietWrites = JSON.stringify([
      { quietHours: { quietStart: 23, quietStartMinute: 0 } },
      { quietHours: { quietEnd: 9, quietEndMinute: 0 } },
    ]);
    if (quietWrites !== expectedQuietWrites) {
      throw new Error('Quiet-hour saves should send only the changed fields: ' + quietWrites);
    }
    const { quietStart, quietStartMinute, quietEnd, quietEndMinute } = savedSettings.quietHours;
    if (quietStart !== 23 || quietStartMinute !== 0 || quietEnd !== 9 || quietEndMinute !== 0) {
      throw new Error(
        'Stored quiet hours lost an edit: ' + JSON.stringify(savedSettings.quietHours),
      );
    }
    if (
      !timeTriggerLabel(startLabel).endsWith(' 23:00') ||
      !timeTriggerLabel(endLabel).endsWith(' 09:00')
    ) {
      throw new Error('Saved quiet hours are not shown after both saves return');
    }

    // 6. A failed save reloads the stored settings. When a newer edit saves before that
    //    recovery read returns, the late read must not replace the newer settings.
    holdReads = true;
    failNextSave = true;
    await act(async () => stepHour(endLabel, 'ArrowUp'));
    if (heldReads.length !== 1) {
      throw new Error('Expected a recovery read after the failed save');
    }
    await act(async () => stepHour(startLabel, 'ArrowDown'));
    holdReads = false;
    if (shownQuietHours(startLabel, endLabel) !== '22:00-09:00') {
      throw new Error('The newer save was not shown: ' + shownQuietHours(startLabel, endLabel));
    }
    await act(async () => heldReads.shift()());
    if (shownQuietHours(startLabel, endLabel) !== '22:00-09:00') {
      throw new Error(
        'A late recovery read replaced newer settings: ' + shownQuietHours(startLabel, endLabel),
      );
    }

    // 7. Confirming verification is ordered with settings saves: a quiet-hour edit made while
    //    the confirmation is in flight is sent after it, and the late confirmation response
    //    does not replace the newer quiet hours.
    await act(async () => findButton(t('settings.voiceCall.sendVerification')).click());
    const codeInput = document.querySelector(
      `input[aria-label="${t('settings.voiceCall.verificationCode')}"]`,
    );
    if (!codeInput) throw new Error('Missing verification code input');
    await act(async () => setNativeInputValue(codeInput, '123456'));
    const writesBeforeConfirm = writes.length;
    holdResponses = true;
    await act(async () => findButton(t('settings.voiceCall.confirmCode')).click());
    await act(async () => stepHour(startLabel, 'ArrowDown'));
    if (writes.length !== writesBeforeConfirm || heldResponses.length !== 1) {
      throw new Error('The quiet-hour save should wait for the verification response');
    }
    await act(async () => heldResponses.shift()());
    if (writes.length !== writesBeforeConfirm + 1 || heldResponses.length !== 1) {
      throw new Error('The quiet-hour save was not sent after the verification response');
    }
    if (shownQuietHours(startLabel, endLabel) !== '21:00-09:00') {
      throw new Error(
        'The verification response replaced the pending quiet-hour edit: ' +
          shownQuietHours(startLabel, endLabel),
      );
    }
    await act(async () => heldResponses.shift()());
    holdResponses = false;
    if (shownQuietHours(startLabel, endLabel) !== '21:00-09:00') {
      throw new Error('Saved quiet hours are not shown: ' + shownQuietHours(startLabel, endLabel));
    }
    if (!document.body.textContent?.includes(t('settings.voiceCall.phoneVerified'))) {
      throw new Error('The confirmed verification is not shown');
    }
  } finally {
    await act(async () => root.unmount());
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
for (const language of ['en', 'zh-CN']) await verify(language);
document.documentElement.dataset.verification = 'passed';
