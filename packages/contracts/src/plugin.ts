import { z } from 'zod';
import { ApplicationError } from './errors.js';
import type { JsonValue, RequestContext } from './common.js';
import type { RunOwner } from './domain.js';

export type PluginCapability =
  | 'hooks:listen'
  | 'tools:register'
  | 'events:read'
  | 'channels:deliver'
  | 'channels:invoke'
  | 'channels:manage'
  | 'ideas:register'
  | 'http:register'
  | 'conversation:push'
  | 'prompt:transform'
  | 'storage:read'
  | 'storage:write'
  | 'storage:intercept'
  | 'secrets:manage';

export const pluginLocaleTagSchema = z
  .string()
  .max(64)
  .regex(/^[a-z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);
export const pluginDisplayLocalizationSchema = z.strictObject({
  defaultLocale: pluginLocaleTagSchema,
  translations: z
    .record(
      pluginLocaleTagSchema,
      z.strictObject({
        name: z.string().max(100).optional(),
        description: z.string().max(1000).optional(),
      }),
    )
    .optional(),
});
export interface PluginDisplayLocalization {
  /** Language of the base name and description. */
  defaultLocale: string;
  translations?: Readonly<Record<string, { name?: string; description?: string }>>;
}

export type PluginManifest = ExecutablePluginManifest | import('./pet.js').PetPluginManifest;
export interface ExecutablePluginManifest {
  id: string;
  kind: 'channel' | 'runtime' | 'decision' | 'extension' | 'agent-definition' | 'storage';
  version: string;
  contractVersion: number;
  implementation: 'scaffold' | 'experimental' | 'implemented';
  capabilities?: readonly PluginCapability[];
  name?: string;
  description?: string;
  localization?: PluginDisplayLocalization;
  ui?: PluginUiDefinition;
}

export type PluginPlatform = 'desktop' | 'ios' | 'android';
/** Safe, serializable settings metadata. Never includes code or credentials. */
export interface DesktopDecisionContribution {
  providerId: string;
  label: string;
  description: string;
  labels?: Readonly<Record<string, string>>;
  authentication: 'token' | 'account' | 'none';
  loginProviderId?: string;
  /** Older installations saved this preset using a different provider and model. */
  previousPreset?: { providerId: string; model: string; keepEmptyForModel: string };
  defaultModel: string;
  defaultEndpoint?: string;
  modelOptional?: boolean;
}
export interface PluginUiContribution {
  id: string;
  label: string;
  labels?: Readonly<Record<string, string>>;
  kind: 'page' | 'slot';
  target: string;
  mode: 'append' | 'replace';
  replaces?: string;
  order?: number;
  layout?: 'document' | 'workspace';
  /** Built-in symbol or an allowlisted local plugin asset. */
  icon?: string;
}
export interface PluginUiDefinition {
  contractVersion: 1;
  /** Language of the default contribution labels, when declared. */
  defaultLocale?: string;
  /** Separate browser bundles per supported client; absence means unsupported. */
  entries: Readonly<Partial<Record<PluginPlatform, string>>>;
  /** Complete resource allowlist; hashes bind every asset to this installed version. */
  files: readonly { path: string; sha256: string }[];
  contributions: readonly PluginUiContribution[];
}
export interface PluginCatalogEntry {
  manifest: PluginManifest;
  enabledByConfiguration: boolean;
  configurationSource: 'file' | 'host';
  removable?: boolean;
  packageName?: string;
  installation?: {
    state: 'unloaded' | 'loaded' | 'error';
    error?: string;
  };
}
export interface PluginUiView {
  pluginId: string;
  version: string;
  activationId: string;
  definition: Omit<PluginUiDefinition, 'entries'> & { entry: string };
}
export interface PluginUiSnapshot {
  ideas?: readonly import('./ideas.js').IdeaView[];
  revision: string;
  items: readonly PluginUiView[];
}

export interface PluginView {
  manifest: PluginManifest;
  state: 'registered' | 'enabling' | 'enabled' | 'disabling' | 'error';
  desiredEnabled: boolean;
  configurationSource: 'runtime' | 'file';
  removable?: boolean;
  packageName?: string;
  config: Readonly<Record<string, JsonValue>>;
  grants: readonly PluginCapability[];
  storageCollections: readonly string[];
  routes: readonly { method: 'GET' | 'POST'; path: string }[];
  error?: string;
}

export interface PluginPrompt {
  /** Host-selected input for recall in an outer conversation, including event material. */
  recallInput?: { messageId: string; text: string };
  id: string;
  version: string;
  text: string;
  owner: RunOwner;
}
/** Retrieved data kept separate from user text until the host applies one injection budget. */
export interface PromptMemoryRecall {
  source: string;
  items: readonly {
    content: string;
    title?: string | undefined;
    readPath?: string | undefined;
    memoryId?: string | undefined;
    confidence?: number | undefined;
    /** Local date (YYYY-MM-DD) when the remembered matter happened or was mentioned. */
    occurredAt?: string | undefined;
  }[];
  partial: boolean;
  reason?: string | undefined;
}
export interface PluginPromptTransformResult {
  text: string;
  memoryRecall?: PromptMemoryRecall;
}
export interface PluginPromptResult extends PluginPrompt {
  memoryRecalls?: readonly PromptMemoryRecall[];
  applied: readonly { pluginId: string; version: string }[];
}
export interface PluginHttpRequest {
  context: RequestContext;
  query: Readonly<Record<string, string>>;
  body: JsonValue;
}
export interface PluginHttpResponse {
  status?: number;
  body: JsonValue;
}
/** Reserved contracts only. No registration or execution path exists in MVP. */
export interface FuturePluginHookMap {
  'goal.beforeExecute': { goalId: string; goalSessionId: string; generation: number };
  'run.beforeDispatch': { requestKey: string; owner: RunOwner; runtimeProfileId: string };
}

/** A registry package, optionally pinned to one exact version. No npm aliases, URLs or paths. */
export function pluginPackageSpec(value: string) {
  if (value.length > 300) return;
  const match =
    /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?))?$/.exec(
      value,
    );
  if (!match || match[1]!.length > 214 || ['node_modules', 'favicon.ico'].includes(match[1]!))
    return;
  return { name: match[1]!, version: match[2] };
}

/** Match only a whole, directly submitted command. Never extract commands from quoted material. */
export function pluginInstallCommand(text: string) {
  const match =
    /^(?:hh install |(?:请)?(?:帮我)?安装[ \t]*(?:npm[ \t]*)?插件[ \t]*|(?:please )?install (?:the )?(?:npm )?plugin )([^\s]+)$/iu.exec(
      text.trim(),
    );
  return match && pluginPackageSpec(match[1]!) ? match[1] : undefined;
}

export interface PluginInstallation {
  name: string;
  version: string;
  pluginId: string;
  state: 'enabled';
}

// Installation grants are scoped to one package. Collection access is never a wildcard.
export class PluginPermissionError extends ApplicationError {
  constructor(readonly permissions: string[]) {
    super(
      'forbidden',
      'Required permissions: ' +
        permissions.join(',') +
        '. Review before granting with --allow=' +
        permissions.join(','),
    );
  }
}
export const pluginPermissionSchema = z.union([
  z.enum([
    'http:register',
    'tools:register',
    'storage:read',
    'storage:write',
    'prompt:transform',
    'hooks:listen',
    'channel:register',
    'channels:invoke',
    'channels:deliver',
    'channels:manage',
    'events:read',
    'secrets:manage',
  ]),
  z
    .string()
    .regex(/^storage:intercept:[a-z][a-z0-9_-]{0,79}$/)
    .refine((value) => value !== 'storage:intercept:plugin_registry_v1'),
]);
export const pluginPermissionsSchema = z
  .array(pluginPermissionSchema)
  .min(1)
  .max(32)
  .refine((items) => new Set(items).size === items.length);
function permissions(arg: string) {
  if (!arg.startsWith('--allow=')) return;
  return pluginPermissionsSchema.safeParse(arg.slice(8).split(',')).data;
}
export function pluginInstallOptions(text: string) {
  const spec = pluginInstallCommand(text);
  if (spec) return { spec };
  const [cli, command, target, flag, ...extra] = text.trim().split(/[ \t]+/);
  if (
    cli !== 'hh' ||
    command !== 'install' ||
    !target ||
    !pluginPackageSpec(target) ||
    !flag ||
    extra.length
  )
    return;
  const allow = permissions(flag);
  if (allow) return { spec: target, allow };
}

export interface PluginUpdateOptions {
  allow?: string[];
  name?: string;
  checkOnly?: boolean;
}

/** The installed version is the version observed before this command. */
export interface PluginUpdateResult {
  name: string;
  pluginId: string;
  currentVersion: string;
  latestVersion?: string;
  status: 'current' | 'available' | 'updated' | 'failed';
  error?: 'check_failed' | 'update_failed' | 'approval_required' | 'restore_failed';
  requiredPermissions?: string[];
}

export interface PluginUninstallResult {
  name: string;
  pluginId: string;
  version: string;
  status: 'uninstalled';
}

export function pluginUpdateOptions(args: readonly string[]): PluginUpdateOptions | undefined {
  const options: PluginUpdateOptions = {};
  for (const arg of args) {
    if (arg === '--check' && !options.checkOnly) options.checkOnly = true;
    else if (!options.name && pluginPackageSpec(arg)?.name === arg) options.name = arg;
    else if (!options.allow && arg.startsWith('--allow=')) {
      const allow = permissions(arg);
      if (!allow) return;
      options.allow = allow;
    } else return;
  }
  if (options.allow && (!options.name || options.checkOnly)) return;
  return options;
}

export function pluginUpdateCommand(text: string) {
  const [cli, command, ...args] = text.trim().split(/[ \t]+/);
  if (cli === 'hh' && command === 'update') return pluginUpdateOptions(args);
}

export function pluginUninstallOptions(args: readonly string[]) {
  if (args.length !== 1) return;
  const target = args[0]!.trim();
  if (!target || target.length > 214 || /\s/.test(target)) return;
  if (pluginPackageSpec(target)?.name === target || /^[a-z][a-z0-9-]{0,63}$/.test(target))
    return { target };
}

export function pluginUninstallCommand(text: string) {
  const [cli, command, ...args] = text.trim().split(/[ \t]+/);
  if (cli === 'hh' && command === 'uninstall') return pluginUninstallOptions(args);
}
