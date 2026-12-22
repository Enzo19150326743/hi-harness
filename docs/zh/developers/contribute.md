# 提交改动

一次改动集中解决一个问题，并说明你怎样验证了结果。

## 开始开发

根据[贡献指南](https://github.com/hi-harness/hi-harness/blob/main/CONTRIBUTING.md#branching-and-release-workflow)和[版本计划](https://github.com/hi-harness/hi-harness/milestones)确定目标分支。

将 `<your-branch>` 替换为新建的工作分支名，`<target-branch>` 替换为目标分支名。这里的 `upstream` 指向 hi harness 官方仓库。

```sh
git fetch upstream
git switch -c "<your-branch>" "upstream/<target-branch>"
```

提交 PR 时，将 **base** 选为同一目标分支。

## 找到负责的模块

找到维护该行为的包，阅读 README、导出接口、实现和测试。需要了解打包时的选择，可以从发行配置入手。新增文件或迁移目录时，参照[工程文件结构](file-layout.md)选择位置并验证入口。

## 验证改动

运行相关测试和 `pnpm check`。涉及桌面或原生能力时，注明验证平台，以及是否操作过实际应用。

## 说明结果

在合并请求中写清用户可以观察到的变化、修改位置和复现验证的步骤。

## 找到负责的接口

产品记录由 `packages/contracts` 维护，客户端操作在 `packages/client-sdk`，插件宿主契约在 `packages/plugin-sdk`。运行时专属配置归对应驱动。对外行为发生变化时，在同一次改动中更新中英文指南和示例。截图使用虚构账户及来源数据。

## 记录验证依据

说明你做的是契约检查、使用受控提供方的集成测试，还是实际连接服务的运行验证。连接器授权流程的一次修改可能需要三者。留下其他贡献者能安全复现的环境条件和步骤。
