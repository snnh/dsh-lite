# Runtime governor

English | [中文](runtime-governor.zh.md)

The [runtime governor plugin](../../packages/host/runtime-governor/README.md) owns live performance, balanced, and memory modes, an optional two-stage memory budget, an RSS watchdog, and the Host diagnostics behind the [performance panel](../../packages/client/ui-runtime-governor/README.md). Its service applies mode caps to registered rebuildable resources, samples process memory every minute, sweeps idle caches and completed jobs every minute, attempts guarded full GC on the mode cadence (throttled to one attempt per minute) and above the watchdog threshold, and serves snapshots plus owner-only job cancellation over the authenticated `/runtime-governor` RPC channel.

A managed resource implements `RuntimeResource`: it reports entries, pinned count, and an estimated byte count, applies `RuntimePolicy`, sweeps idle or expired records and returns how many it evicted, and clears rebuildable entries under sustained pressure while keeping pinned data. `RuntimePolicy` carries the mode, cache multiplier, job concurrency, per-job output cap, total job output budget, settled-job retention, session-cache idle timeout, GC cadence, and the memory-pressure concurrency penalty that forces concurrency to one in the second budget stage. `RuntimeSnapshot` carries the effective policy, process memory, budget and watchdog state, GC state, resource statistics, active jobs, in-flight model requests, and recent turn percentiles. The wire types live in [protocol.ts](../../packages/host/runtime-governor/src/protocol.ts) and resource registration lives in [resources.ts](../../packages/host/runtime-governor/src/resources.ts).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
