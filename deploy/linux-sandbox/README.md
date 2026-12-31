# Run a Linux sandbox

Run one Runtime per trusted administrator. The macOS desktop can switch between this service and its local Runtime. This container runs tools with access to the same files and environment as the service. Only run trusted workloads.

## Private network

From the repository root, build for the Docker host. Both linux/amd64 and linux/arm64 use the official Node image. For a cross-build, substitute the target platform below. The build installs Codex and verifies the Antigravity archive for that architecture.

```sh
docker buildx build --platform linux/arm64 --load -t hh-sandbox:local .
cd deploy/linux-sandbox
export LAN_IP=192.168.1.10
export HH_API_TOKEN="$(openssl rand -hex 32)"
export HH_CREDENTIAL_KEY="$(openssl rand -hex 32)"
docker compose up -d --no-build
curl --noproxy '*' "http://$LAN_IP:8080/healthz"
```

Replace LAN_IP with the host's private address and use that same IP in the desktop URL. Compose sets `HH_PUBLIC_URL` to `http://${LAN_IP}:8080`; a different hostname will fail the Host check. Generate secrets once, save both separately in a secret manager and reuse them after a restart. The API token grants installation and execution privileges. Keep plain HTTP on an isolated trusted network or inside an encrypted tunnel. Restrict inbound traffic with a firewall.

In Settings → Environments, add the host URL (for example, `http://192.168.1.10:8080`) and the API token. Check HTTP and WebSocket connectivity, then switch to the service. From a new chat or Gateway settings, sign in to Codex by pasting the browser authorization code or callback URL. In the separate model section you can test and save a Responses endpoint, API key and model ID. For Antigravity, open the Google link and paste the callback URL or code into the desktop. Both CLIs save credentials on the remote host. No SSH session or published callback port is required. Check the selected executor and model before starting a chat.

## Outbound proxy

For outbound traffic, set these variables before starting Compose (also supported by the multi-box example). Leave them unset for direct connections.

```sh
export HTTP_PROXY=http://proxy.example.com:3128
export HTTPS_PROXY=http://proxy.example.com:3128
export NO_PROXY=api.example.com
```

The sandbox accepts lowercase names too. Uppercase proxy URLs take precedence. A single URL covers both protocols. Alternatively set `HH_OUTBOUND_PROXY` as a fallback, or set it to `off` or `none` to disable proxies. The entrypoint merges both bypass lists and always excludes loopback addresses for health checks and sign-in callbacks. It enables Node's environment proxy support for Runtime fetch when configured. Restart by recreating the container after changes. Tools can read these variables, so keep credentials out of shared configuration.

## HTTPS reverse proxy

Set HH_GATEWAY_EXPOSURE to `trusted-proxy` and HH_PUBLIC_URL to the exact external origin, such as https://hh.example.com, without a path or trailing slash. Forward the original Host and WebSocket upgrades. Keep port 8080 private. Only the proxy should be reachable from the internet.

For two services, build the image above and enter `multi-box`. Replace both example domains in the Compose file and Caddyfile, point DNS at the proxy and allow ports 80 and 443. Supply independent TOKEN_A, TOKEN_B, KEY_A and KEY_B values and run `docker compose up -d`. Each service needs its own volume.

## Storage and recovery

The image runs as node (UID 1000). Use the named volume or provide a private writable /data mount owned by that UID. Never share a live volume between replicas. Back up the volume and the encryption key. The entrypoint initializes the configuration and executor profiles on first use.

Without explicitly supplied secrets, the entrypoint generates keys/api-token and the credential store creates keys/master on first write under /data. A key on the same volume cannot protect against theft of that volume. AES-256-GCM covers the credential store, including existing plaintext entries on their next write. It does not cover CLI login files or SQLite.
