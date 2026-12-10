import type { RequestContext } from '@hh/contracts';
import type {
  Harness,
  HarnessOptions,
  RunResult,
  TokenUsage,
  ShellEnvironment,
} from '@hh/harness-adapter';
import type {
  RuntimeHostOptions,
  RuntimeProfileConfiguration as HostProfile,
  ConfiguredRuntimeHost,
} from '@hh/runtime';

type BuiltDriver<K extends string> = K extends keyof HarnessOptions
  ? { kind: K; options: Omit<HarnessOptions[K], 'bridge'> }
  : never;

/** Trusted distribution settings; raw vendor options never enter Runtime Host. */
export interface RuntimeProfileConfiguration
  extends Omit<
    HostProfile,
    | 'create'
    | 'nativeInference'
    | 'resourceEndpoint'
    | 'artifactRoot'
    | 'desktopDefaultConnection'
    | 'boundToolOrigin'
  > {
  requireConnection?: boolean;
  /** Awaited before connecting to a background-starting local managed harness. */
  waitUntilReady?(): Promise<void>;
  /** True while a background-starting local managed harness has not finished booting yet. */
  isStarting?(): boolean;
  driver:
    | {
        /** Adapter supplied by trusted application composition. */
        kind: 'registered';
        create(
          context: RequestContext,
          tools: import('@hh/harness-adapter').Snapshot['tools'],
          nativeSession: boolean,
        ): Harness;
      }
    | (BuiltDriver<'pi'> & { historyDirectory?: string })
    | BuiltDriver<'antigravity'>
    | BuiltDriver<'claude-code'>
    | (BuiltDriver<'codex'> & {
        /** Trusted host override for the history reader only. */
        historyHome?: string;
      })
    | BuiltDriver<'openclaw' | 'opencode' | 'dsh'>;
}
export interface RuntimeHarnessOptions extends RuntimeHostOptions {
  harnessInstallations?: import('./api.js').RuntimeServiceDependencies['harnessInstallations'];
  profiles: readonly RuntimeProfileConfiguration[];
  shellEnvironment?: (context: RequestContext) => ShellEnvironment;
  completeInference(
    harness: Harness,
    input: {
      prompt: string;
      signal: AbortSignal;
      model?: string;
      provider?: string;
      reasoningEffort?: string;
    },
    onUsage: (usage: TokenUsage) => void,
  ): Promise<RunResult>;
}
export type RuntimeHarnessHost = ConfiguredRuntimeHost & {
  registerHarnessProfile(profile: RuntimeProfileConfiguration): void;
  isProfileStarting?(profileId: string): boolean;
};
export interface NativeRuntimeConnection {
  definition: import('@hh/runtime').RuntimeExtensionDefinition;
  url: string;
  token: string;
  agentId?: string;
  bindingsDirectory: string;
  registeredTools?: import('@hh/runtime').RuntimeExtensionDefinition['tools'];
  openClawBridge?: import('@hh/harness-adapter').BridgeConnection;
  openCodeBridge?: import('@hh/harness-adapter').BridgeConnection;
}
