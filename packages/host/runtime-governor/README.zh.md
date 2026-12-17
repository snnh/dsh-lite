---
description: "Host 运行模式、可重建资源裁剪、可选两级内存预算、RSS 看门狗以及性能面板诊断。"
kind: "package-reference"
---

# @deepseek-ai/dsh-runtime-governor

[English](README.md) | 中文

## 摘要

运行时治理服务是 Web 性能面板背后的 Host 服务。它负责 performance、balanced、memory 三档实时模式，对其他插件注册的资源应用模式上限，每分钟采样一次进程内存，在可选内存预算下通过缓存裁剪与强制并发逐级降级，按模式节奏及 RSS 阈值触发受保护的 full GC，并通过需认证的 RPC 通道提供只读诊断快照。它只调整可重建缓存、缓冲区和执行并发，不改变沙箱、审批或持久化行为。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

通过 base 或 Web 组合挂载本服务，或在 profile 中单独添加行。所有可编辑字段均为 volatile，可通过设置页或性能面板实时修改，无需重新挂载插件。

```yaml
- id: runtime-governor
  name: '@deepseek-ai/dsh-runtime-governor'
  config:
    mode: balanced
    memoryBudgetEnabled: false
    memoryBudgetMb: 2048
    rssWatchdogMb: 1536
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mode` | `balanced` | 实时模式：`performance`、`balanced` 或 `memory`。 |
| `memoryBudgetEnabled` | `false` | 启用两级高水位内存预算升级。 |
| `memoryBudgetMb` | `2048` | RSS 预算，单位 MiB，范围 512 到 32768。 |
| `rssWatchdogMb` | `1536` | RSS 看门狗阈值，单位 MiB；`0` 关闭。 |
| `jobConcurrency` | 模式值 | 可选后台任务并发覆盖，范围 1 到 8；缺省使用模式值。 |
| `sessionCacheIdleMinutes` | `10` | 空闲淘汰分钟数，范围 0 到 1440。`performance` 忽略该值且不按空闲时间淘汰；`balanced` 使用该值且 `0` 关闭淘汰；`memory` 最多三分钟，`0` 按三分钟处理。 |

模式矩阵是固定产品策略：

| 策略 | performance | balanced | memory |
|---|---|---|---|
| 可重建缓存倍率 | 1.7 | 1.0 | 0.6 |
| 每个所有者后台任务并发 | 4 | 2 | 1 |
| 单任务输出环上限 | 256 KiB | 128 KiB | 64 KiB |
| 后台任务输出总预算 | 8 MiB | 4 MiB | 2 MiB |
| 已结束任务保留 | 60 分钟 | 30 分钟 | 10 分钟 |
| 会话观察空闲淘汰（默认） | 关闭 | 10 分钟 | 3 分钟 |
| full GC 节奏 | 5 分钟 | 3 分钟 | 1 分钟 |

每次配置更新都会立即对所有已注册资源应用新上限并清扫可淘汰条目；缓存直接裁剪且不回填，任务并发仅影响后续任务启动。

### 内存预算与 RSS 看门狗

启用内存预算且 RSS 超过上限时，服务先通过每个资源清扫空闲条目、裁剪超限条目并尝试一次受保护的 full GC；30 秒后仍超过上限时，将后台任务并发设为 1、清空可重建条目（保留 pinned 数据）并再次尝试 GC；低于预算的 90% 后恢复模式策略与并发。full GC 尝试最多每分钟一次。该上限是高水位安全网，V8 不保证 RSS 立即回落。

独立地，每分钟评估时若 RSS 超过 `rssWatchdogMb`，服务尝试一次受保护的 full GC（同样受每分钟一次节流），GC 尝试后仍超阈值时以最多每十分钟一次的频率记录告警。快照的 `watchdog.triggered` 反映最近一次评估是否超阈值，且不会终止进程。GC 触发会解析运行时调用而无需启动时携带 `--expose-gc`；不可用时快照报告 `gc.available: false` 及原因，治理继续运行但不强制回收。

### 受管资源

插件通过 `ctx.runtimeGovernor.registerResource(resource)` 注册可重建资源，并在 Cordis effect 中调用返回的 disposer 释放。资源报告条目数、pinned 数量和估算字节数，立即应用模式策略，执行周期清扫（返回驱逐数量供服务在驱逐后触发 GC），并在持续压力下清空全部可重建条目。活跃观察租约、运行中的任务等 pinned 数据必须在裁剪和清空后继续保留。任务注册表注册 `jobs`（单任务输出上限、总输出预算、完成态保留与已结算任务淘汰），会话查询观察缓存注册 `sessionQuery.observations`。

### 性能诊断

需认证的 `/runtime-governor` RPC 通道提供 `snapshot` 与 `cancel-job`。快照包含生效策略、进程内存、预算与看门狗状态、GC 可用性与最近一次尝试、资源统计、活跃后台任务、按 provider 分组的在途模型请求，以及最近已完成轮次的 nearest-rank p50/p95 耗时。`cancel-job` 需要 owner 权限，通过所属会话取消指定活跃任务并返回新快照。Web 性能面板在实时监控开启时轮询 `snapshot`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

服务读取 volatile 配置引用，并在 `loader/volatile-update` 时重新应用策略，随后立即清扫并重新评估内存预算。单个 60 秒进程定时器统一负责内存采样、预算升级、资源清扫、周期 GC 与看门狗评估，销毁时清除。GC 尝试最多每分钟一次。任务活动来自注册表的全所有者事件流，轮次耗时来自 `session/event` 的轮次边界，模型并发来自 `llm/stream` waterfall 监听器，请求从进入计数直到迭代器完成。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `RuntimeGovernor` 服务、定时器、预算与看门狗评估、RPC、指标 |
| [`src/config.ts`](src/config.ts) | volatile 配置 schema 与边界 |
| [`src/policy.ts`](src/policy.ts) | 模式矩阵与生效策略解析 |
| [`src/memory.ts`](src/memory.ts) | 进程内存采样、受保护 GC 触发、百分位工具 |
| [`src/protocol.ts`](src/protocol.ts) | 协议类型与 RPC 通道常量 |
| [`src/resources.ts`](src/resources.ts) | `RuntimeResource` 契约 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [运行治理子系统](../../../docs/subsystems/runtime-governor.zh.md) — 服务契约、模式策略与受管资源接口。
- [性能面板客户端插件](../../client/ui-runtime-governor/README.zh.md) — 实时诊断与模式控制。
- [任务子系统](../../../docs/subsystems/jobs.zh.md) — 后台任务保留与并发语义。
- [会话查询子系统](../../../docs/subsystems/session-query.zh.md) — 预处理观察缓存。
- [生成的配置目录](../../../docs/config-catalog.zh.md) — 所有可接受配置字段。

<a id="model-experience"></a>
## 模型体验

无，因为运行模式、内存预算和诊断只观察进程状态，不增加模型上下文或 Session 事件。

#### KV Cache effect

无；请求前缀和模型可见输入不变，模式切换只影响资源保留和执行并发。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **不含符号索引缓存** — 当前组合没有符号索引子系统，因此不治理符号索引缓存或监听器。
- **不跟踪 provider 排队深度** — DSH 没有中心化 provider 队列；诊断只报告每个 provider 的在途模型流。
- **强制 GC 为尽力而为** — RSS 是高水位指标，full GC 不保证立即回收，因此持续超预算时会在 RSS 降到 90% 以下前保持降级阶段。
- **预算 RSS 为 Host 进程 RSS** — 内存预算只覆盖 Host 进程的 RSS；浏览器堆不计入预算，仅由面板单独报告。
- **任务并发受模式上限约束** — 除非通过 `jobConcurrency` 覆盖，balanced 模式将每个所有者的后台任务并发限制为两个。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
