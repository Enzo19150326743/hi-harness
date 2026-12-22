import type { ChatProfile } from '@hi-harness/contracts';
import { desktopIdentity } from '../../host/account-client.js';
import { client } from '../../host/chat-client.js';

export async function checkRuntimeReady(
  profile: ChatProfile,
  options: {
    useReadyPi?: boolean;
    probe?(): Promise<ChatProfile[]>;
    onDefault?(status: ChatProfile): void;
  } = {},
) {
  const identity = desktopIdentity();
  if (profile.desktopDefaultConnection) {
    if (profile.availability === 'ready') return true;
    const status = await client.startDesktopDefault(false);
    if (identity !== desktopIdentity()) return false;
    options.onDefault?.(status);
    return status.profileId === profile.profileId && status.availability === 'ready';
  }
  // Settings has already probed Pi. A lightweight selection directory has not.
  if (options.useReadyPi && profile.kind === 'pi') return profile.availability === 'ready';
  // A targeted profileId requires a Gateway view. The main view probes capabilities.
  const items = await (options.probe?.() ?? client.profiles(profile.kind, true, profile.profileId));
  return (
    identity === desktopIdentity() &&
    items.some((item) => item.profileId === profile.profileId && item.availability === 'ready')
  );
}

export async function checkCodexHealth() {
  const identity = desktopIdentity();
  const { codex } = await client.harnessInstallation('codex');
  if (identity !== desktopIdentity()) return false;
  if (!codex) window.dispatchEvent(new Event('hh-codex-health-changed'));
  return codex;
}
