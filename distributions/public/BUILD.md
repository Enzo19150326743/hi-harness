# hi harness 构建

本工程从根目录的 `distribution.json` 选择发行。桌面和 Runtime 共用 `distributions/public/plugin-packages.json`。搭建开发环境需要 Node 22.19 或更新版本和 pnpm 10.32.1。

```sh
pnpm install --frozen-lockfile
pnpm check:full
```

`pnpm check:full` 校验工程边界、格式和类型，构建后运行单元、集成、端到端与平台测试。原生能力的覆盖取决于运行平台。桌面开发使用 `pnpm dev`。

Apple Silicon macOS 打包需要官方独立 Node 22.22.3 或更新的 22.x、Xcode Command Line Tools 和 PATH 中的 Swift 6.2 或更新版本。运行以下命令构建本地验证用的 DMG 和 SHA-256 文件。

```sh
pnpm package:mac:unsigned
```

产物位于 `.runtime/macos-dist/unsigned/`，DMG 文件名为 `hi-harness-<版本>-<架构>.dmg`。需要 Developer ID 签名时，配置签名身份后运行 `pnpm package:mac:signed`，并按发布流程公证。基础版本、构建号和更新方式在 `distributions/public/config/desktop-release.json` 中维护。默认通过独立安装包更新。维护者提供正式 HTTPS 更新服务后，可移除 `manualUpdates` 并配置 `manifestURL`，同时将该 HTTPS origin 加入发行选择文件的 `updateOrigins`。发布方可通过 `HH_RELEASE_AUDIT_POLICY` 指定独立的 JSON 审计文件，使用 `blockedDomains` 与 `blockedPackagePrefixes` 检查实际部署内容。桌面预置模型处于关闭状态，用户可在首次配置时选择自己的服务。安装默认来源在同目录的 `desktop-ingestion.json` 中声明。

macOS 本地验证包和 Developer ID 签名包都在签名前合并 JavaScript 依赖和插件，保留运行时按路径读取的资源。

### Universal 2 安装包

在 macOS 构建机上运行 `pnpm package:mac:universal`。命令分别编译 Intel 与 Apple Silicon 桌面启动程序，下载与构建机 Node 相同版本的两份官方 macOS Node 发行包并按 SHA-256 校验，合并后签名。输出位于 `.runtime/macos-dist/universal/`，DMG 文件名以 `-universal.dmg` 结尾。默认使用本地签名，设置 `IDENTITY` 可执行 Developer ID 签名；公证仍沿用现有流程。原有单架构构建命令继续可用。

Runtime 根据当前 Node 进程架构下载 Codex，同一用户可以并存 Intel 和 ARM 的受管 CLI。已有单架构安装会在兼容时复用。Intel 本地向量模型仍遵循现有支持范围。

### Windows Test 安装包

在最新的 `main` 的干净工作区，使用 [Windows 打包环境](../../apps/desktop/README.md#windows-11-x64-安装版)和 Windows 自带的 `tar.exe`。构建机当前用户的个人证书库须有带私钥的 `CN=HH Desktop Local Test` 代码签名证书，构建账号须已信任该证书以便校验签名。

```powershell
pnpm install --frozen-lockfile
$env:HH_MSIX_PUBLISHER = 'CN=HH Desktop Local Test'
$env:HH_MSIX_CERT_SHA1 = '<测试签名证书的指纹>'
pnpm package:win:exe --test-zip
```

在 `.runtime/windows-dist/` 取 `hi-harness-Setup-<版本>-x64-TEST.zip` 和同名 `.sha256` 文件。ZIP 内只有已签名的 Test EXE。安装器内置公开证书，设备尚未信任它时会显示证书确认并请求 UAC 授权，批准后将证书导入本机「受信任的人」证书库。此流程用于测试分发。正式官网包使用正式签名并运行 `pnpm package:win:exe`。

### 准备 GitHub Release 资产

在发布机上选定已签名和公证的 Apple Silicon DMG、已签名的 Windows x64 测试 EXE 和 Android ARM APK。在仓库根目录执行下面的命令，把示例路径换成实际文件。目标目录必须尚未创建。

```sh
node scripts/release/prepare-assets.mjs release-assets \
  /path/mac-arm64.dmg /path/windows-x64-TEST.exe /path/android.apk
```

脚本只复制文件并生成校验值。发布人需确认来源、架构和签名。Windows 自签名测试包只供测试设备使用。改用正式签名时，需同步调整测试版标记及官网链接。

将输出目录中的四个文件一起上传到对应版本的 Release。官网与脚本共用 [安装包文件名](../../scripts/release/asset-names.json)。官网使用 `https://github.com/hi-harness/hi-harness/releases/latest/download/` 加以下文件名。版本号保留在 Release 标签中。发布说明中的链接则使用 `releases/download/<tag>/` 指向本次版本。

- `hi-harness-macos-arm64.dmg`
- `hi-harness-windows-x64-TEST.exe`
- `hi-harness-android.apk`
- `SHA256SUMS.txt`
