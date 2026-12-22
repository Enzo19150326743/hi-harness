import type { ConfigurableChannel, PackageChannel, PluginDefinition } from './api.js';

export type {
  ChannelPluginContext,
  ChannelSetupContext,
  ConfigurableChannel,
  PackageChannel,
  PluginDefinition,
  PluginHostContext,
  PluginLifecycle,
  PluginMigration,
} from './api.js';
export { ChannelError } from '@hi-harness/contracts/channel';
export type { ChannelAuthorization } from './channel-deployment.js';
export type {
  AuthorizationStatus,
  ChannelAdapter,
  ChannelDiscovery,
  ChannelPresentation,
  Event,
  JsonValue,
  PluginManifest,
} from '@hi-harness/contracts';

/** Supply contextual types while preserving the plugin object's own exports. */
export function defineExtension<T extends PluginDefinition & { manifest: { kind: 'extension' } }>(
  plugin: T,
): T {
  return plugin;
}

export function defineChannel<
  T extends (PackageChannel | ConfigurableChannel) & { manifest: { kind: 'channel' } },
>(plugin: T): T {
  return plugin;
}
