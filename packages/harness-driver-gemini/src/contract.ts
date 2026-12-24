import type { ShellEnvironment } from '@hi-harness/harness-adapter/driver';

export interface GeminiOptions {
  cwd: string;
  command?: string;
  commandArgs?: string[];
  /** Complete child process environment when provided by the executing Runtime. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Maximum wait for an ACP turn or startup handshake, excluding interactive approvals. */
  timeoutMs?: number;
  /** Setup probes require an authenticated API catalog, not just the CLI's built-in list. */
  requireAuthenticatedCatalog?: boolean;
  model?: string;
  /** Host-owned environment, prepared for this driver lifecycle. */
  shellEnvironment?: ShellEnvironment;
}

export type HarnessConfiguration = GeminiOptions & {
  /** Only read local session logs. Never start the CLI. */
  historyOnly?: boolean;
};
export interface PluginOptions {}
export interface PluginResults {}
