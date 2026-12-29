import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { ApplicationError, isHhHistory, type RequestContext } from '@hi-harness/contracts';
import {
  isLocalDirectoryEmptyOrMissing,
  isLocalExecutableFile,
  localDirectoryHasEntries,
} from '@hi-harness/fs';
import { createHarness, type Harness } from '@hi-harness/harness-adapter';
import {
  nativeReferences,
  type RuntimeProfileConfiguration as HostProfile,
} from '@hi-harness/runtime';
import type { RuntimeHarnessOptions, RuntimeProfileConfiguration } from './harnesses-api.js';
import { localHarnessEnvironment } from './launch/environment.js';
import { readSavedGeminiApiKey } from './install/gemini-setup.js';

type Driver = Exclude<RuntimeProfileConfiguration['driver'], { kind: 'registered' }>;
type Source = NonNullable<HostProfile['referenceSource']>;

interface ReaderSetup {
  profile: RuntimeProfileConfiguration;
  nativeHistory: boolean;
  geminiRoot: string | undefined;
  installations: RuntimeHarnessOptions['harnessInstallations'];
  piSessionDir(context: RequestContext): string;
  entry(
    kind: Exclude<Driver['kind'], 'openclaw'>,
    native: { command?: string; commandArgs?: readonly string[]; env?: NodeJS.ProcessEnv },
    missingCliError: () => Error,
  ): Promise<{
    env: NodeJS.ProcessEnv;
    command?: string;
    commandArgs?: string[];
    entryIdentity?: string | null;
  }>;
}

interface Registration<D> {
  label: string;
  iconUrl: string;
  access: 'profile' | 'hostFiles';
  projects?: true;
  pageSize?: number;
  enabled?(driver: D, nativeHistory: boolean): boolean;
  available?(driver: D, setup: ReaderSetup, context: RequestContext): Promise<boolean>;
  useConversationTranscript?(driver: D): boolean;
  open(driver: D, setup: ReaderSetup, context: RequestContext): ReturnType<Source['open']>;
}

const missingReader = () =>
  new ApplicationError('harness_cli_missing', 'Reference CLI is unavailable');

async function hasCommand(
  kind: 'pi' | 'codex' | 'dsh' | 'opencode' | 'kimi',
  options: { command?: string; env?: NodeJS.ProcessEnv },
  { installations }: ReaderSetup,
) {
  const command = options.command ?? kind;
  if (isAbsolute(command)) return isLocalExecutableFile(command);
  if (installations && command === kind) {
    if (installations.hasEntry) return installations.hasEntry(kind);
    return !!(await installations.discover(
      kind,
      true,
      undefined,
      kind === 'opencode' ? 'acp' : undefined,
    ));
  }
  const env = await localHarnessEnvironment(options.env);
  const name =
    process.platform === 'win32' && !command.endsWith('.exe') ? command + '.exe' : command;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (isAbsolute(dir) && (await isLocalExecutableFile(join(dir, name)))) return true;
  }
  return false;
}

// Keep each reader's access policy and history capabilities beside its factory.
const registry: {
  [K in Driver['kind']]: Registration<Extract<Driver, { kind: K }>> | null;
} = {
  // WorkBuddy verifies bound sessions for resume, but cannot browse native history.
  workbuddy: null,
  codex: {
    label: 'Codex',
    iconUrl: '/source-codex.png',
    access: 'profile',
    projects: true,
    available: ({ options }, setup) => hasCommand('codex', options, setup),
    async open({ options, historyHome }, { entry }) {
      const args = options.commandArgs ?? [];
      const native = {
        ...(options.command ? { command: options.command } : {}),
        cwd: options.cwd,
        ...(historyHome
          ? { env: { ...(options.env ?? process.env), CODEX_HOME: historyHome } }
          : options.env
            ? { env: options.env }
            : {}),
        commandArgs: historyHome && !args.includes('--no-daemon') ? [...args, '--no-daemon'] : args,
      };
      const selected = await entry(
        'codex',
        native,
        () => new ApplicationError('harness_cli_missing', 'No usable Codex installation was found'),
      );
      let reader: Harness | undefined;
      try {
        reader = createHarness('codex', {
          ...native,
          ...selected,
          preserveNativeSession: true,
          excludeHistory: isHhHistory,
        });
        if ((await reader.describe()).availability === 'ready') return reader;
      } catch {
        // Driver startup errors can contain private command lines and paths.
      }
      await reader?.dispose();
      throw new ApplicationError(
        'harness_startup_failed',
        'Codex reference reader could not start',
      );
    },
  },
  pi: {
    label: 'Pi',
    iconUrl: '/source-pi.svg',
    access: 'profile',
    pageSize: 10,
    enabled: (driver, nativeHistory) => nativeHistory && !!driver.historyDirectory,
    async available({ options }, setup, context) {
      const hasLog = await localDirectoryHasEntries(
        setup.piSessionDir(context),
        (entry) => entry.isFile() && entry.name.endsWith('.jsonl'),
      );
      return hasLog && hasCommand('pi', options, setup);
    },
    async open({ options }, { entry, piSessionDir }, context) {
      const sessionDir = piSessionDir(context);
      if (await isLocalDirectoryEmptyOrMissing(sessionDir))
        throw new ApplicationError('not_found', 'No native Pi history');
      return createHarness('pi', {
        ...options,
        sessionDir,
        ...(await entry('pi', options, missingReader)),
      });
    },
  },
  opencode: {
    label: 'OpenCode',
    iconUrl: '/source-opencode.png',
    access: 'profile',
    enabled: ({ options }, nativeHistory) => options.transport !== 'acp' || nativeHistory,
    async available({ options }, setup) {
      return options.transport !== 'acp' || hasCommand('opencode', options, setup);
    },
    useConversationTranscript: ({ options }) => options.transport === 'acp',
    async open({ options }, { entry, profile }) {
      if (options.transport === 'acp')
        return createHarness('opencode', {
          ...options,
          ...(await entry('opencode', options, missingReader)),
        });
      await profile.waitUntilReady?.();
      return createHarness('opencode', options);
    },
  },
  kimi: {
    label: 'Kimi Code CLI',
    iconUrl: '/source-kimi.svg',
    access: 'profile',
    enabled: (_, nativeHistory) => nativeHistory,
    available: ({ options }, setup) => hasCommand('kimi', options, setup),
    useConversationTranscript: () => true,
    async open({ options }, { entry }) {
      const { entryIdentity: _identity, ...resolved } = await entry('kimi', options, missingReader);
      return createHarness('kimi', { ...options, ...resolved });
    },
  },
  dsh: {
    label: 'DeepSeek Harness',
    iconUrl: '/source-deepseek.svg',
    access: 'profile',
    enabled: (_, nativeHistory) => nativeHistory,
    async available({ options }, setup) {
      const env = options.env ?? process.env;
      const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
      const root = resolve(options.cwd, env.DSH_HOME || join(home, '.dsh'));
      return (
        (await localDirectoryHasEntries(join(root, 'sessions'), (entry) => entry.isDirectory())) &&
        hasCommand('dsh', options, setup)
      );
    },
    async open({ options }, { entry }) {
      const { entryIdentity: _identity, ...resolved } = await entry('dsh', options, missingReader);
      return createHarness('dsh', { ...options, ...resolved });
    },
  },
  'claude-code': {
    label: 'Claude Code',
    iconUrl: '/source-claude.svg',
    access: 'hostFiles',
    open: ({ options }) => createHarness('claude-code', { ...options, historyOnly: true }),
  },
  antigravity: {
    label: 'Antigravity',
    iconUrl: '/source-antigravity.svg',
    access: 'hostFiles',
    open: ({ options }) => createHarness('antigravity', { ...options, historyOnly: true }),
  },
  gemini: {
    label: 'Gemini CLI',
    iconUrl: '/source-gemini.svg',
    access: 'hostFiles',
    async open({ options }, { geminiRoot }) {
      const managedHome =
        geminiRoot && (await readSavedGeminiApiKey(geminiRoot, 'gemini'))
          ? join(geminiRoot, 'harnesses', 'gemini-home')
          : undefined;
      return createHarness('gemini', {
        ...options,
        historyOnly: true,
        ...(managedHome && { env: { GEMINI_CLI_HOME: managedHome } }),
      });
    },
  },
  'qwen-code': {
    label: 'Qwen Code',
    iconUrl: '/source-qwen.svg',
    access: 'profile',
    // Qwen Code native session transcript references are not implemented yet.
    enabled: () => false,
    open: async ({ options }) => createHarness('qwen-code', options),
  },
  trae: {
    label: 'TRAE CLI',
    iconUrl: '/source-trae.svg',
    access: 'profile',
    // TRAE CLI native session transcript references are not implemented yet.
    enabled: () => false,
    open: async ({ options }) => createHarness('trae', options),
  },
  openclaw: {
    label: 'OpenClaw',
    iconUrl: '/source-openclaw.svg',
    access: 'profile',
    async open({ options }, { profile }) {
      await profile.waitUntilReady?.();
      return createHarness('openclaw', options);
    },
  },
};

export function usesHostHistory({ driver }: RuntimeProfileConfiguration) {
  return driver.kind !== 'registered' && registry[driver.kind]?.access === 'hostFiles';
}

export function referenceSource<K extends Driver['kind']>(
  driver: Extract<Driver, { kind: K }>,
  setup: ReaderSetup,
): Source | undefined {
  const registration = registry[driver.kind];
  if (!registration) return;
  if (registration.enabled && !registration.enabled(driver, setup.nativeHistory)) return;
  const { label, iconUrl, projects, pageSize } = registration;
  const { profileId } = setup.profile;
  const isAvailable: NonNullable<Source['isAvailable']> = async (context, resource) => {
    try {
      if (registration.access === 'hostFiles') {
        const reader = await resource();
        return (await reader.describe()).availability === 'ready';
      }
      return (await registration.available?.(driver, setup, context)) ?? true;
    } catch (error) {
      // One inaccessible history directory must not hide the other sources.
      if (
        ['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        return false;
      throw error;
    }
  };
  const source = { id: driver.kind + ':' + profileId, label, iconUrl, searchable: true };
  const open: Source['open'] = (context) => registration.open(driver, setup, context);
  if (projects) return { ...source, isAvailable, open };
  const flat = { ...source, profileId, crossProfile: true };
  return {
    ...flat,
    isAvailable,
    open,
    provider: (resource, readTranscript) =>
      nativeReferences(flat, resource, {
        ...(registration.useConversationTranscript?.(driver) && { readTranscript }),
        ...(pageSize && { pageSize }),
      }),
  };
}
