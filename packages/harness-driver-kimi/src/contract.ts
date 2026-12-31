import type { AcpDriverOptions } from '@hi-harness/harness-adapter/driver-acp';

/** Configuration for the local Kimi Code CLI (`kimi acp`) driver. */
export interface KimiOptions extends AcpDriverOptions {
  /** Verify the ACP initialize handshake without opening a session to probe models. */
  probeOnly?: boolean;
}

export type HarnessConfiguration = KimiOptions;
export interface PluginOptions {}
export interface PluginResults {}
