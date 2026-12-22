import semver from 'semver';
import { ApplicationError, PluginInstallError } from '@hi-harness/contracts';

/** Version of the plugin-facing host API, independent of the app and npm SDK releases. */
export const pluginRuntimeApiVersion = '1.1.0';

export class PluginRuntimeCompatibilityError extends PluginInstallError {
  constructor(readonly required: string) {
    super(
      'conflict',
      `Plugin requires Runtime API ${required}; this Runtime provides ${pluginRuntimeApiVersion}.`,
      {
        error: 'incompatible_runtime',
        requiredRuntimeApi: required,
        runtimeApiVersion: pluginRuntimeApiVersion,
      },
    );
  }
}

export function checkPluginRuntimeApi(required: unknown): void {
  if (required === undefined) return;
  if (
    typeof required !== 'string' ||
    required.length > 256 ||
    !required.trim() ||
    !semver.validRange(required)
  )
    throw new ApplicationError('invalid_request', 'Expected a SemVer range in hhPlugin.runtimeApi');
  if (!semver.satisfies(pluginRuntimeApiVersion, required))
    throw new PluginRuntimeCompatibilityError(required);
}
