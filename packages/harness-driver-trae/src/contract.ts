import type { AcpDriverOptions } from '@hi-harness/harness-adapter/driver-acp';

export interface TraeOptions extends AcpDriverOptions {
  /** Skip model discovery while probing CLI availability. */
  probeOnly?: boolean;
}

export type HarnessConfiguration = TraeOptions;
export interface PluginOptions {}
export interface PluginResults {}
