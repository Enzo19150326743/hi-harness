# @hi-harness/plugin-sdk

Author an npm plugin for hi harness with typed access to the Runtime. Install with `npm install @hi-harness/plugin-sdk`.

```ts
import { defineExtension } from '@hi-harness/plugin-sdk';

export default defineExtension({
  manifest: {
    id: 'example-clock',
    kind: 'extension',
    version: '1.0.0',
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['tools:register'],
  },
  async create(ctx) {
    ctx.tools.register(
      { name: 'utc_now', description: 'Read UTC time', inputSchema: { type: 'object' } },
      async () => ({ utc: new Date().toISOString() }),
    );
  },
});
```

Set `hhPlugin.kind` to `extension` and `hhPlugin.entry` to the compiled JavaScript entry in your plugin's `package.json`. Match the package and manifest versions. Use `defineChannel` for a channel and import `PluginUiModule` as a type from `@hi-harness/plugin-sdk/browser` for a UI. The helpers return the supplied definition unchanged. Plain JavaScript plugins can continue to export the definition directly.

Set the optional `hhPlugin.runtimeApi` range (for example `^1.0.0`) for the Runtime plugin API your package supports. From a hi harness source checkout, use `pnpm runtime:dev --local-plugin <directory-or-.tgz>` to test it before publishing.

For channel configuration in Connections, target Runtime API `^1.1.0`. A channel may provide `setup({ config, signal, secrets, http })` returning `{ create, authorization? }`. Declare `channel:register` in package permissions and request any needed `secrets:manage` and `http:register` grants in both package permissions and manifest capabilities. Use `presentation.setupBeforeConnect` and append a desktop slot to `connections.detail.<your-plugin-id>`. Existing channels can keep their top-level `create`.

Before publishing, run `hh plugin validate .` in your built plugin directory, then run `hh plugin validate <file.tgz>` on the result of `npm pack`. The host CLI checks the files offline without executing your plugin. Use only the SDK root and `/browser` for hi harness APIs. Test dynamic definitions and side effects in a development Runtime. Trial records and credentials are cleared when that Runtime restarts.

See the [plugin author guide](https://github.com/hi-harness/hi-harness/blob/main/docs/developers/plugin.md) for installation, permissions and lifecycle examples.
