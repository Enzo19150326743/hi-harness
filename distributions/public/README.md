# @hi-harness/distribution-public

hi harness 通过 `package.json` 的 `hhDesktopAnalytics` 选择[桌面埋点适配器](src/desktop-analytics.ts)和欧盟接收地址，适配器向 [Mixpanel 插件](../../plugins/observability/mixpanel/README.md)传入项目令牌。插件只在构建桌面前端时引入，独立 Runtime 无需安装该 SDK。

公版仅预装小嗨，`plugin-packages.json.desktop.defaultPetId` 指定小嗨为默认外观。用户可在「设置 → 宠物」导入并使用其他宠物，重启后保留选择。升级后若原选中的内置宠物不可用，回退到小嗨，保留原偏好。新增 Pet 只需加入资源包依赖与清单；不向 desktop/runtime-service 添加具体实现依赖。步骤见 [Pet 插件指南](../../docs/zh/developers/plugin.md)。

hi harness 选择插件包、构建安装清单，并启动通用 Runtime Service 和桌面宿主。这里拥有具体插件依赖；端和服务只依赖 SDK 及安装清单。

`plugin-packages.json` 是受信部署输入；清单中的模块路径基于发行包，随 pnpm deploy 一起移动。`src/runtime.ts` / `src/desktop.ts` 选择本发行清单；`hh.json.pluginCatalog` 可显式替换服务清单。账号登录与账号模型通过 RuntimeServiceDependencies 注入，不依赖来源连接。

开发模式的 `--local-plugin` 使用发行入口 `src/index.ts` 导出的 `pluginCatalog` 和 `launchRuntime(start, catalog)`。正式启动和试装共用发行提供的启动函数。试装时开发脚本传入临时合并清单，在保留发行账号、浏览器及其他注入的同时，为临时插件登记隔离状态。正式入口仍拒绝开发参数。

验收包括工作区边界、未选插件不加载、独立登录和实际部署闭包检查。

构建输入 distributions/public/config/desktop-ingestion.json 选择初次安装的来源；macos 的空对象表示由插件生成本机标识，飞书的空对象表示随包安装官方 CLI，用户首次连接时创建应用并授权。Gmail 通过 Composio 连接。删除安装默认项不会删除已存配置。

独立构建、测试及安装包操作见 [构建说明](BUILD.md)。桌面默认配置和发布版本位于本目录的 config 中。macOS 的 Application Support 和 Windows 的 LocalAppData 均以 `hiharness` 为应用的数据根目录。Windows 的通知和 Pet 导入使用 `hiharness-public://` 唤起应用。

通用 JEV 协议和默认小嗨形象随应用发布。登录表单根据已安装提供方声明的独占策略展示邮箱切换入口；默认使用邮箱。

本仓提供 @hi-harness/memory-access 的后端接口与工具适配，供发行按需接入。默认插件清单保持独立。
