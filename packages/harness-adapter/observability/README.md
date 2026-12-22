# 观测

已提供只读 `Diagnostic` 回调与 OpenTelemetry Trace；SDK 仅依赖 API，导出组件由宿主选择。

## 职责与目标

在 API、原生控制调用和工具/Hook 回调边界提供可选只读切面。宿主配置 Provider、上下文、采样和导出，并负责 flush/shutdown。SDK 不重置或关闭共享观测设施，不持有上报凭据。

API 返回与 Run 结束分别计时，会话仅作关联。异步和跨进程只使用受支持的元数据或真实调用绑定；缺失上下文标明缺口，不向 Prompt、工具参数或共享环境变量塞入 Trace。Trace 不授予业务权限。

## 验收

- 并行会话、工具回调及多观察者关联正确，不重复计算原生执行；超时、取消、工具失败和最终结果分别记录，重启对账不伪造连续 Span。
- 观测关闭、异常、拥塞或导出失败不改变业务结果与执行次数；资源有界，不阻塞业务等待上报。
- 复用宿主配置，内存捕获验证结构，真实 OTLP 接收验证导出，分别报告证据；无 Trace 不推断为未执行。
- 默认不记录 Prompt、消息、工具正文、完整载荷或凭据，异常信息同样过滤；不污染 stdio 协议输出。
- 只记录可观察的事实，不虚构原生内部 Span、Token 或耗时；Trace 不替代执行账本。

[共同验收](../README.md#共同验收)

## 调用

默认复用全局 Tracer；也可显式传入宿主 Tracer，`tracer: false` 关闭 Trace。原有只读回调参数仍可使用。

```ts
const sdk = new Harness(driver, { tracer: provider.getTracer('my-app'), observe });
const codex = createCodexPlugin(extension, { tracer });
const opencode = createOpenCodePlugin(extension, { tracer });
const openclaw = createOpenClawPlugin(extension, { observation: { tracer } });
```

一次调用的实际可见边界：

```text
api.run.start（返回 Handle 即结束）
└─ run（持续到结果或 unknown）
   ├─ hook.run.before
   ├─ native.run
   │  └─ tool（按真实 callId 去重后执行）
   │     ├─ hook.tool.before
   │     └─ hook.tool.after
   └─ hook.run.after
```

Span 名以 `harness.` 开头，仅含入口类型、SDK/native 身份与 `hh.outcome`；工具 span 的 `hh.tool.name` 标识已绑定的工具，不记录参数或结果。`describe/getRun/releaseRun/interrupt/steer/respondApproval` 分别记录 API 调用；控制回执另记 `hh.control.status`，accepted 不当作执行完成。兼容入口 `run()` 的 `api.run` 等到结果返回；不能与其内部执行 Span 相加作为模型耗时。API 返回、原生可见执行、工具和 Hook 分别计时，不汇总成重复的模型耗时。`unknown/cancelled` 保持独立状态；对账创建新的调用 Span，不补造已经丢失的执行链。未派发的 API 错误与派发后原生结果未知也分别记录。

控制回调按真实运行绑定父 Span，支持异步桥回调；独立插件只记录自己可观察的工具和 Hook，通过原生身份关联，不虚构跨进程父子关系，也不导出原生内部推理、网络、Token 数据。业务代码的自动埋点上下文仍由宿主 ContextManager 管理。

宿主导出示例（OpenTelemetry SDK 3）：

```ts
import { TracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

const provider = new TracerProvider({
  spanProcessors: [
    new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({ url: 'http://127.0.0.1:4318/v1/traces' }),
      maxQueueSize: 2048,
    }),
  ],
});
// Pass provider.getTracer(...) to SDK. Host flushes/shuts down on its own lifecycle.
```

[观测单元测试](../tests/observation.unit.test.mjs) 验证关闭或损坏的追踪器不会重派或改变执行结果。[OTLP/HTTP 集成测试](../tests/trace-export.integration.test.mjs) 运行真实接收器，核对导出的调用信息和载荷隐私。

依赖边界遵循 [OpenTelemetry 库接入指南](https://github.com/open-telemetry/opentelemetry-js/blob/main/api/README.md)。

## 如何读调度耗时

从调用 Driver 开始，`dispatch.accept` 计时到 `DriverExecution.started`，`dispatch.first_text` 计时到首段非空文本。文本可来自 `text.delta`、`text.replace` 或最终结果 `final_result`。两个区间共用起点，不能相加。缺少对应事件时保留 `unknown`。

Runtime Trace 用父区间减去可见直接子区间在其中覆盖的时间，重叠部分只算一次。例如父区间为 0–100 ms，两个子区间为 10–60 ms 和 40–80 ms，合计覆盖 70 ms，未覆盖 30 ms。未覆盖时间可以帮助定位采集缺口。判断哪一步拖慢了首段文本或最终结果，还需要确认调用方在等待什么。

关联原生事件时，先限定账号、助手和主体，再核对原生会话与执行时间。无法唯一匹配的事件保留在原生会话时间线上。客户端发送完成、原生执行开始和服务端收到请求各有独立的时间边界。缺少服务端时间戳时，无法分拆网络传输、服务端排队和模型处理耗时。
