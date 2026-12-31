import type {
  VoiceCallProviderDescriptor,
  VoiceCallSettings,
  VoiceCallSettingsUpdate,
} from '@hi-harness/contracts';

export interface VoiceCallDraftState {
  phoneInput: string;
  selectedProviderId: string;
  configDrafts: Record<string, string>;
  secretDrafts: Record<string, string>;
}

export function initialVoiceCallDrafts(
  settings: VoiceCallSettings,
  providers: readonly VoiceCallProviderDescriptor[],
): VoiceCallDraftState {
  return {
    phoneInput: settings.phoneNumber ?? '',
    selectedProviderId: settings.provider?.id ?? providers[0]?.id ?? '',
    configDrafts: settings.provider ? { ...settings.provider.config } : {},
    secretDrafts: {},
  };
}

export function applyVoiceCallUpdateToDrafts(
  current: VoiceCallDraftState,
  update: VoiceCallSettingsUpdate,
  saved: VoiceCallSettings,
  providers: readonly VoiceCallProviderDescriptor[],
): VoiceCallDraftState {
  let next = current;
  if ('phoneNumber' in update) {
    next = { ...next, phoneInput: saved.phoneNumber ?? '' };
  }
  if ('provider' in update) {
    next = {
      ...next,
      selectedProviderId: saved.provider?.id ?? providers[0]?.id ?? '',
      configDrafts: saved.provider ? { ...saved.provider.config } : {},
      secretDrafts: {},
    };
  }
  return next;
}
