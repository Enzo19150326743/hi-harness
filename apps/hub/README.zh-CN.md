# @hi-harness/hub

[English](README.md) · **简体中文**

Hub 服务需要 Node.js 22 或更高版本，在已配对的客户端和 Runtime 之间转发加密请求与同步事件。主机主动连接 Hub，只有主机可以签发配对邀请。

## 先确定由谁提供 HTTPS

| 部署方式               | 证书和私钥放在哪里                                         | Runtime 的 HH_HUB_RELAY_URL                   |
| ---------------------- | ---------------------------------------------------------- | --------------------------------------------- |
| Hub 直接提供 HTTPS/WSS | 将两个 PEM 文件的路径传给 Hub 进程                         | `https://hub.example.com:8443`                |
| 同机反向代理提供 HTTPS | 在代理上配置证书和私钥。Hub 只在本机回环地址提供 HTTP/WS。 | 代理监听 443 时填写 `https://hub.example.com` |

请把示例域名、端口和路径替换为自己的配置。Runtime 的 HH_HUB_RELAY_URL 填写对外提供服务的地址，不带 `/admin` 或 API 路径。静态网页客户端地址另填。

## 1. 设置两个不同的令牌

命令行启动需要同时提供两个环境变量。Runtime 的 `HH_HUB_RELAY_TOKEN` 可填写单独签发的 Host Token 或原有的全局 `HUB_HOST_TOKEN`。运维人员使用 `HUB_ADMIN_TOKEN` 登录 `/admin`。不要把这两个令牌写入配对链接或 Web 构建产物。

临时测试时，可以在装有 OpenSSL 的终端中执行一次以下命令，分别生成两个随机值。

```sh
export HUB_HOST_TOKEN="$(openssl rand -hex 32)"
export HUB_ADMIN_TOKEN="$(openssl rand -hex 32)"
```

长期部署时，请通过服务的密钥管理配置保存并注入这两个值，重启时沿用。重复执行上面的命令会更换两个令牌。命令行也支持 `--host-token` 和 `--admin-token`，但参数值可能出现在进程列表中。

### 分发独立的 Host Token

用 Admin Token 登录 `/admin/tokens`，点击「生成 Host Token」，填写备注、Runtime 数量上限（1 至 1000，默认 1）和本地到期时间（留空长期有效）。完整令牌只显示一次。把 Hub 地址和 Host Token 交给用户。在桌面端打开「设置 → 多端连接」，点「Hub 远程中继」旁的「配置」，填入地址和令牌，点「保存并启用」。连接成功后，选择「添加新设备 → 异地远程（Hub）」。手机使用一次性配对码连接。

首次连接会绑定 Runtime 提交的 Host ID，离线仍占用名额。上限按不同 Host ID 计数，无法识别物理设备。禁用或到期会断开连接，保留绑定供重新启用或续期。解绑会释放名额，并阻止该 Host ID 用同一枚令牌自动重连。吊销会永久作废令牌并释放全部绑定。原有的全局令牌不受这些限制，请勿分发给用户。

配置 `HUB_DATA_DIR` 后，私有文件 `host-tokens.sqlite` 保存令牌摘要、备注、上限、时间和 Host ID。未配置数据目录时，重启将清空独立令牌和绑定。

## 2A. Hub 直接提供 HTTPS 和 WSS

准备一张覆盖对外域名的证书，把下面的路径改为服务账号能读取的实际文件路径。限制私钥文件的访问权限，仅允许服务账号读取。

```sh
pnpm hub:start \
  --host 0.0.0.0 --port 8443 \
  --cert /etc/hi-harness/tls/fullchain.pem \
  --key /etc/hi-harness/tls/privkey.pem \
  --data-dir ./hub-data --log-retention 1d
```

- `--cert` 指向 PEM 格式的证书链，服务器证书在前，中间证书依次在后。`--key` 指向配套的 PEM 私钥。两个参数都填写文件路径。
- 也可以把上述路径分别写入环境变量 `HUB_TLS_CERT` 和 `HUB_TLS_KEY`，然后省略这两个命令行参数。同名配置以命令行参数为准。只提供其中一个文件时，服务会拒绝启动。
- 启动日志应显示 `HTTPS/WSS`。Hub 启动时读取证书文件，证书续期后需要重启 Hub。

在另一个终端用对外地址检查服务，保留证书校验。

```sh
curl -fsS https://hub.example.com:8443/healthz
```

## 2B. 反向代理提供 HTTPS

如果公网证书已配置在反向代理上，在同一台机器启动 Hub 时省略 TLS 参数，先清除当前终端中可能遗留的证书环境变量。

```sh
unset HUB_TLS_CERT HUB_TLS_KEY
pnpm hub:start \
  --host 127.0.0.1 --port 8787 \
  --data-dir ./hub-data --log-retention 1d
```

代理上游填写 `http://127.0.0.1:8787`。转发时保留原始路径、查询参数和认证头。为 `/v1/relay/host` 和 `/v1/relay/stream` 启用 WebSocket 升级，允许 `/v1/relay/rpc` 的 POST 和 OPTIONS 请求通过。代理需允许 40 MiB 的请求体和 WebSocket 帧。避免记录查询参数、凭据和请求体。此时 Hub 启动日志应显示 `HTTP/WS`。

Hub 默认忽略 `X-Real-IP`。如需按客户端 IP 限流，仅在代理从 `127.0.0.1` 连接，且用客户端地址覆盖 HTTP 和 WebSocket 请求的 `X-Real-IP` 时，设置 `HUB_TRUST_LOOPBACK_PROXY=1`（Nginx 使用 `proxy_set_header X-Real-IP $remote_addr;`）。

```sh
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS https://hub.example.com/healthz
```

## 3. 验证连接

检查 /healthz 返回 HTTP 200。在 Runtime 设置 HH_HUB_RELAY_URL 和 HH_HUB_RELAY_TOKEN 后启动服务。在 /admin/analysis 确认主机在线，并用已配对的客户端打开会话。

- **证书报错** — 在实际提供 HTTPS 的一端检查域名、中间证书链、证书与私钥是否匹配，以及进程能否读取文件。
- **主机注册返回 HTTP 401** — 检查主机令牌及代理转发设置。管理令牌不能用于主机注册。
- **健康检查成功但无法同步** — 健康检查只覆盖 HTTP。请检查两条 WebSocket 路径的升级配置。

## 命令行参数

| 参数              | 环境变量            | 作用                                                                                           |
| ----------------- | ------------------- | ---------------------------------------------------------------------------------------------- |
| `--host`          | `HUB_HOST`          | 本机监听地址。默认 `0.0.0.0`，监听所有 IPv4 接口。                                             |
| `--port`          | `HUB_PORT`          | 本机监听端口，默认 `8787`。是否启用 TLS 取决于证书和私钥，单改端口不会切换协议。               |
| `--data-dir`      | `HUB_DATA_DIR`      | 私有可写目录，用于保存 `hourly-analytics.json`、`recent-events.json` 和 `host-tokens.sqlite`。 |
| `--log-retention` | `HUB_LOG_RETENTION` | 近期事件最多保留 5,000 条。时长用正整数加单位表示，例如 `6h`、`7d`，默认 `1d`。                |
| `--log-hours`     | `HUB_LOG_HOURS`     | 未指定保留时长时使用的小时数。                                                                 |
| `--stats-file`    | `HUB_STATS_FILE`    | 覆盖小时统计文件路径。未设置数据目录时，近期事件只保留在内存中。                               |

UTC 小时汇总不会自动过期。未指定数据目录或统计文件时，统计数据只保留在内存中。中继记录路由 ID、字节数及未经验证的设备提示，不持久化原始 IP 和 User-Agent 字符串。设备昵称和消息内容保持加密。

## 管理大盘与查询分析

在 `/admin` 查看实时连接、本次运行计数和全局趋势。大盘和查询分析跟随浏览器所在设备的系统时区。可选 6 或 12 个小时，默认 12 个，含尚未结束的当前小时。点击指标切换趋势图。时段内按 Host ID 和设备 ID 分别去重，Host 活动包括上下线。在线设备按有活跃流的有效设备 ID 去重。本次运行计数在重启后归零。

在 `/admin/analysis`「查询分析」中输入完整的 Host ID、设备 ID 或同时输入两者。「查看全部」恢复全局分析、在线 Host 管理和最近活跃的 100 台设备。小时统计可查看 24 小时、7 天或 30 天，近期明细使用独立保留期。反向代理需保留三个管理页面及管理 API 的路径。页面内导航共用内存中的管理令牌，刷新页面后需重新输入。

原统计文件可继续使用。新记录按 Host 汇总，并记录各设备在该 Host 上的使用量。旧版小时数据仍计入全局和设备统计。旧版主机集合无法确定设备与 Host 的对应关系，按 Host 拆分时仅统计有确切归属的部分，升级当小时也遵循此规则。页面会标出缺口，不根据设备最后关联的 Host 倒推。已有近期事件仍可按当时记录的路由查询。

## API 与库调用

- 使用管理员 Bearer 令牌调用 `GET /api/host-tokens` 查看列表，`POST /api/host-tokens` 创建令牌并一次性获取明文。`PATCH /api/host-tokens/:id` 可修改 `note`、`maxHosts`、`expiresAt`（Unix 毫秒时间戳或 `null`）和 `disabled`。向 `POST /api/host-tokens/:id/unbind` 提交 `{"hostId":"…"}` 解绑，调用 `POST /api/host-tokens/:id/revoke` 吊销。

- `GET /v1/relay/host-status?hostId=...` 向 Web 客户端返回主机 ID 和在线状态。
- `GET /api/stats`、`POST /api/hosts/:id/disconnect` 和所有分析接口都需要管理员 Bearer 令牌。`/api/stats?view=summary` 省略主机和设备列表。
- 分析接口支持可选的 `hostId` 和 `deviceId`，均精确匹配 16 至 64 位十六进制 ID。同时提供时取交集。
- `GET /api/analytics/hourly?hours=24` 包含 RPC 和流的双向字节数、时段汇总 `totals` 和缺少主机归属的小时 `incompleteHours`。仅按设备查询时，缺口只影响主机数。
- `GET /api/analytics/recent?hours=24&limit=200` 按时间倒序返回保留期内的事件。RPC 事件只统计入站请求字节数。
- `GET /api/analytics/summary?days=7` 返回热力图、当日和近七日活跃情况、次日及第七日留存率。可选参数 `timeZone` 接受 IANA 时区名（如 `Asia/Shanghai`），省略时使用 UTC。已存的小时汇总按起始时刻归入当地日期和小时，夏令时回拨时重复的小时合并到同一格。目标日从该时区的零点开始计入分母，在目标日当天活跃才算留存，空分组返回 null。指定 Host 时，首次活动和回访均须能归属到该 Host，未指定时跨 Host 计算。`incomplete` 标识活跃统计或热力图单元格缺少主机归属，`legacyCohort` 表示该 Host 存在可能影响留存计算的旧数据。

```js
import { startHubRelayServer } from '@hi-harness/hub';

const relay = await startHubRelayServer({
  host: '127.0.0.1',
  port: 8787,
  hostToken: process.env.HUB_HOST_TOKEN,
  adminToken: process.env.HUB_ADMIN_TOKEN,
});
// Later, await relay.close().
```

以库方式调用时，省略的令牌会分别生成临时随机值。在仓库根目录执行 `pnpm --filter @hi-harness/hub test`。
