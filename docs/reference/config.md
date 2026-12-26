# Configuration and data

Use the setting owned by the component you want to change. For example, changing a chat model and enabling event decisions affect different operations.

| Setting                        | Where to look                                             | What it affects                                                                                                       |
| ------------------------------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Conversation runtime and model | Desktop runtime and model settings                        | The selected execution environment and provider. Check the choice in the conversation you intend to use.              |
| Source authorization           | Connector settings for the assistant and provider account | Which external information the source can collect. The upstream account and granted scopes still apply.               |
| Event handling                 | **Settings → Models → Event handling**                    | New accounts use the Main Chat model by default. You can choose a dedicated model or collect events only.             |
| Service state                  | `storage.dataRoot` in `hh.json`                           | Base directory for managed service state. Keep test state separate from your personal installation.                   |
| Runtime profiles               | `runtimeConfigPath` in service configuration              | Runtime connection profiles. Relative file paths resolve using the owning configuration’s path rules.                 |
| Distribution settings          | `distributions/public/config/` and `plugin-packages.json` | Default sources, release settings and installed plugins. A selected source can still require setup and authorization. |

## Trace a setting to its owner

For file path resolution and supported overrides, inspect `apps/runtime-service/src/config-paths.js`. For default build settings, start with `distributions/public/distribution.json`. Model and source credentials belong to the corresponding settings flow. Avoid copying credentials into exported configuration examples or bug reports.

## Runtime installation administrators

In a standalone Runtime, set `manageHarnesses` on a provisioned credential in `hh.json` or `HH_ACCOUNTS_JSON` to allow downloads, Codex updates, executable selection and access to machine-specific Codex login status. For example, configure the following entry in `accounts`, replacing the token with a private random value.

```json
{
  "tenantId": "team",
  "accountId": "operator",
  "token": "<private random token>",
  "manageHarnesses": true
}
```

Existing provisioned credentials without this setting retain account access and have no installation privileges. Authenticated accounts can check which tools are available and connect an installed OpenCode or OpenClaw to their own Agent. Ordinary external endpoint profiles continue to use their configured endpoint. The installed Desktop uses its existing private device credential for machine operations on its owned local Runtime, including after signing in with SSO. A client connected to a separate Runtime uses the permissions of its account on that Runtime.

## Connect a standalone desktop

The desktop connection is a private JSON file. Set `url` to the service address and `token` to the provisioned account credential. For macOS notification collection, also set `connectionId` and `deviceId` from the paired channel. The desktop uses the operating system's certificate trust.

## Serve the Runtime over HTTPS

For direct TLS termination, set `gateway.host` to the listening address, `gateway.port` to the service port, and `gateway.publicUrl` to the HTTPS origin. Set `gateway.tls.certFile` and `gateway.tls.keyFile` to the server certificate and private key paths. Provide explicit account credentials on the service host and keep the desktop connection file private.

## Assistant reply preferences

In **Settings → General → Agent response style**, choose a base voice and override individual characteristics. **Follow base style** removes that override. Settings persist for the selected PA and change its Main replies. For example, selecting Professional and then choosing more emoji keeps the professional voice. If the service cannot confirm the style during onboarding, setup continues and a warning directs you to check it in Settings.

A managed agent can call `manage_config_variable`. Start with `{"action":"list"}` to see the top-level namespaces, then pass a dotted `prefix` such as `agent.main` to see its immediate children. Use `{"action":"get","key":"agent.main.expression_style.emoji"}` for the stored value and its allowed options. To save a lasting preference, use `set` with the key, value, and the user's exact request in `userQuote`. For emoji, `every_sentence` uses emoji in every conversational reply and aims for one per sentence. A null value restores the base style. The same tool uses `user.communication.reply_language` for a standing language preference.
