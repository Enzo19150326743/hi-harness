import type { AcpSessionDriverOptions } from '@hi-harness/harness-adapter/driver-acp';

export interface WorkBuddyOptions extends AcpSessionDriverOptions {
  /** Version of the bundled CLI verified during discovery. */
  cliVersion?: string;
  /** Opaque source key. Only the host may resolve it to a trusted, verified installation. */
  cliSource?: string;
  findCliSource?(
    source: string,
  ): Promise<{ command: string; args: string[]; version: string } | undefined>;
  /** A compatible CLI can be detected without logging in or opening a session. */
  onCliReady?: () => void;
  /** Lifetime of a noninteractive account check. */
  probeSignal?: AbortSignal;
  /** Only a user-initiated setup probe can start an interactive login. */
  login?: { onUrl(url: string): void; signal: AbortSignal };
}
export type HarnessConfiguration = WorkBuddyOptions;
export interface PluginOptions {}
export interface PluginResults {}
