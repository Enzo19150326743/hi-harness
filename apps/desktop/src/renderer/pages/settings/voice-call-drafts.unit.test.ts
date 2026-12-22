import assert from 'node:assert/strict';
import test from 'node:test';
import type { VoiceCallProviderDescriptor, VoiceCallSettings } from '@hi-harness/contracts';
import { applyVoiceCallUpdateToDrafts, initialVoiceCallDrafts } from './voice-call-drafts.js';

const providers: VoiceCallProviderDescriptor[] = [
  {
    id: 'twilio',
    name: 'Twilio',
    description: 'Twilio programmable voice',
    supportsStatusPolling: true,
    fields: [
      { key: 'accountSid', label: 'Account SID', kind: 'text', required: true },
      { key: 'fromNumber', label: 'From Number', kind: 'tel', required: true },
      { key: 'authToken', label: 'Auth Token', kind: 'secret', required: true },
    ],
  },
  {
    id: 'webhook',
    name: 'HTTP Webhook',
    description: 'Custom HTTP webhook',
    supportsStatusPolling: true,
    fields: [
      { key: 'url', label: 'Webhook URL', kind: 'url', required: true },
      { key: 'signingSecret', label: 'Signing Secret', kind: 'secret', required: false },
    ],
  },
];

const baseSettings: VoiceCallSettings = {
  enabled: false,
  phoneNumber: '+14155550199',
  phoneNumberVerified: true,
  verifiedAt: '2026-12-16T00:00:00.000Z',
  locale: 'en',
  provider: {
    id: 'twilio',
    config: { accountSid: 'AC11111111111111111111111111111111', fromNumber: '+15550001111' },
    configuredSecrets: { authToken: true },
    supportsStatusPolling: true,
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

test('saving locale or other unrelated settings preserves unsaved provider and phone drafts', () => {
  const initial = initialVoiceCallDrafts(baseSettings, providers);
  const edited = {
    ...initial,
    phoneInput: '+14155550999',
    selectedProviderId: 'webhook',
    configDrafts: { url: 'https://voice.example.test/call' },
    secretDrafts: { signingSecret: 'draft-secret' },
  };

  const afterLocaleSave = applyVoiceCallUpdateToDrafts(
    edited,
    { locale: 'zh-CN' },
    { ...baseSettings, locale: 'zh-CN' },
    providers,
  );

  assert.deepEqual(afterLocaleSave, edited);
});

test('saving provider resets only provider drafts and preserves unsaved phone edits', () => {
  const edited = {
    phoneInput: '+14155550999',
    selectedProviderId: 'webhook',
    configDrafts: { url: 'https://voice.example.test/call' },
    secretDrafts: { signingSecret: 'draft-secret' },
  };

  const saved: VoiceCallSettings = {
    ...baseSettings,
    phoneNumberVerified: false,
    provider: {
      id: 'webhook',
      config: { url: 'https://voice.example.test/call' },
      configuredSecrets: { signingSecret: true },
      supportsStatusPolling: true,
    },
  };

  const afterProviderSave = applyVoiceCallUpdateToDrafts(
    edited,
    {
      provider: {
        id: 'webhook',
        config: { url: 'https://voice.example.test/call' },
        secrets: { signingSecret: 'draft-secret' },
      },
    },
    saved,
    providers,
  );

  assert.equal(afterProviderSave.phoneInput, '+14155550999');
  assert.equal(afterProviderSave.selectedProviderId, 'webhook');
  assert.deepEqual(afterProviderSave.configDrafts, { url: 'https://voice.example.test/call' });
  assert.deepEqual(afterProviderSave.secretDrafts, {});
});

test('saving phone number resets only phone input and preserves unsaved provider drafts', () => {
  const edited = {
    phoneInput: ' +14155550999 ',
    selectedProviderId: 'webhook',
    configDrafts: { url: 'https://voice.example.test/call' },
    secretDrafts: { signingSecret: 'draft-secret' },
  };

  const afterPhoneSave = applyVoiceCallUpdateToDrafts(
    edited,
    { phoneNumber: '+14155550999' },
    { ...baseSettings, phoneNumber: '+14155550999', phoneNumberVerified: false },
    providers,
  );

  assert.equal(afterPhoneSave.phoneInput, '+14155550999');
  assert.equal(afterPhoneSave.selectedProviderId, 'webhook');
  assert.deepEqual(afterPhoneSave.configDrafts, { url: 'https://voice.example.test/call' });
  assert.deepEqual(afterPhoneSave.secretDrafts, { signingSecret: 'draft-secret' });
});
