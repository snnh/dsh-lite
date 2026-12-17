# 运行时治理

[English](runtime-governor.md) | 中文

[运行时治理插件](../../packages/host/runtime-governor/README.zh.md)负责 performance、balanced、memory 三档实时模式、可选两级内存预算、RSS 看门狗，以及[性能面板](../../packages/client/ui-runtime-governor/README.zh.md)背后的 Host 诊断。其服务对已注册的可重建资源应用模式上限，每分钟采样一次进程内存，每分钟清扫空闲缓存与已完成任务，按模式节奏（最多每分钟一次）及看门狗阈值尝试受保护的 full GC，并通过需认证的 `/runtime-governor` RPC 通道提供快照与仅限 owner 的任务取消。

受管资源实现 `RuntimeResource`：报告条目数、pinned 数量与估算字节数，应用 `RuntimePolicy`，清扫空闲或过期记录并返回驱逐数量，在持续压力下清空可重建条目但保留 pinned 数据。`RuntimePolicy` 包含模式、缓存倍率、任务并发、单任务输出上限、后台任务输出总预算、已结束任务保留、会话缓存空闲超时、GC 节奏，以及内存压力二级阶段将并发强制为 1 的并发惩罚。`RuntimeSnapshot` 包含生效策略、进程内存、预算与看门狗状态、GC 状态、资源统计、活跃任务、在途模型请求与最近轮次百分位。协议类型位于 [protocol.ts](../../packages/host/runtime-governor/src/protocol.ts)，资源注册契约位于 [resources.ts](../../packages/host/runtime-governor/src/resources.ts)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxruntimegovernor--runtimegovernor"></a>

### `ctx.runtimeGovernor` — `RuntimeGovernor`

Host runtime governor. Applies a live runtime mode to registered rebuildable resources, samples process memory, enforces an optional two-stage memory budget, triggers guarded full GC, and exposes diagnostics for the Client performance panel.

```ts cordis-catalog
/**
 * Register a rebuildable resource owned by another plugin.
 * @param resource - resource to manage until its disposer runs.
 * @returns disposer removing the resource from governance.
 * @throws when another live resource already uses the same id.
 */
registerResource(resource: RuntimeResource): () => void

/**
 * Read the selected runtime mode.
 * @returns the selected runtime mode.
 */
mode(): RuntimeMode

/**
 * Resolve the effective policy, including live overrides and memory-pressure penalty.
 * @returns current effective runtime policy.
 */
policy(): RuntimePolicy

/**
 * Cap one background-job owner's concurrency by the effective mode override,
 * the owner's configured limit, and the current memory-pressure penalty.
 * @param configured - configured per-owner concurrency limit.
 * @returns effective positive concurrency limit.
 */
jobConcurrencyLimit(configured: number): number

/**
 * Cap one background job's live output ring by the mode profile and the
 * owner's configured ring size.
 * @param configured - configured live ring cap in bytes.
 * @returns effective live ring cap in bytes.
 */
jobOutputBytesLimit(configured: number): number

/**
 * Read the mode's total background-job output budget.
 * @returns total live and settled output bytes allowed across all jobs.
 */
jobTotalOutputBytesLimit(): number

/**
 * Scale an entry-count cache capacity by the current mode multiplier.
 * @param configured - base capacity from plugin configuration.
 * @returns effective capacity, at least one entry.
 */
scaleCacheCapacity(configured: number): number

/**
 * Scale a byte-bounded buffer by the current mode multiplier.
 * @param configured - base byte cap from plugin configuration.
 * @returns effective byte cap, at least one byte.
 */
scaleCacheBytes(configured: number): number

/**
 * Read a fresh Host diagnostics snapshot.
 * @returns memory, policy, resources, active jobs, model concurrency, and turn timing.
 */
snapshot(): RuntimeSnapshot
```

Source: [`packages/host/runtime-governor/src/index.ts`](../../packages/host/runtime-governor/src/index.ts)
<!-- END GENERATED cordis-surface -->
