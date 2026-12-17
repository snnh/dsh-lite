---
description: "Host runtime modes, rebuildable-resource trimming, an optional two-stage memory budget, an RSS watchdog, and diagnostics for the performance panel."
kind: "package-reference"
---

# @deepseek-ai/dsh-runtime-governor

English | [中文](README.zh.md)

## Summary

The runtime governor is the Host service behind the Web performance panel. It owns the live performance, balanced, and memory modes, applies mode caps to resources registered by other plugins, samples process memory every minute, escalates an optional memory budget through cache trimming and forced concurrency, triggers guarded full GC on a mode cadence and above the RSS watchdog threshold, and exposes a read-only diagnostics snapshot over an authenticated RPC channel. It changes only rebuildable caches, buffers, and execution concurrency; it does not change sandbox, approval, or persistence behavior.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service through the base or Web composition, or a profile row. All editable fields are volatile and can be changed live through Settings or the performance panel without remounting the plugin.

```yaml
- id: runtime-governor
  name: '@deepseek-ai/dsh-runtime-governor'
  config:
    mode: balanced
    memoryBudgetEnabled: false
    memoryBudgetMb: 2048
    rssWatchdogMb: 1536
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `mode` | `balanced` | Live product mode: `performance`, `balanced`, or `memory`. |
| `memoryBudgetEnabled` | `false` | Enables two-stage high-water memory-budget escalation. |
| `memoryBudgetMb` | `2048` | RSS budget in MiB, 512 to 32768. |
| `rssWatchdogMb` | `1536` | RSS watchdog threshold in MiB; `0` disables the watchdog. |
| `jobConcurrency` | mode value | Optional background-job concurrency override, 1 to 8; omission uses the mode value. |
| `sessionCacheIdleMinutes` | `10` | Idle-eviction minutes, 0 to 1440. `performance` ignores it and never evicts by idle time; `balanced` uses the value and `0` disables eviction; `memory` caps it at three minutes and treats `0` as three. |

The mode matrix is fixed product policy:

| Policy | performance | balanced | memory |
|---|---|---|---|
| Rebuildable cache multiplier | 1.7 | 1.0 | 0.6 |
| Background jobs per owner | 4 | 2 | 1 |
| Per-job output ring cap | 256 KiB | 128 KiB | 64 KiB |
| Total job output budget | 8 MiB | 4 MiB | 2 MiB |
| Settled job retention | 60 minutes | 30 minutes | 10 minutes |
| Session-observation idle eviction (default) | off | 10 minutes | 3 minutes |
| Full-GC cadence | 5 minutes | 3 minutes | 1 minute |

On every configuration update the governor immediately applies the new caps to all registered resources and sweeps eligible entries; caches shrink without backfill, and job concurrency applies to subsequent starts.

### Memory budget and RSS watchdog

When the memory budget is enabled and RSS exceeds its limit, the governor first sweeps idle entries and trims over-cap entries through every resource and attempts one guarded full GC. If RSS is still above the limit after 30 seconds, it sets background-job concurrency to one, clears rebuildable entries while keeping pinned data, and attempts GC again. Below 90 percent of the budget it restores the mode policy and concurrency. Full GC attempts are throttled to at most one per minute. The limit is a high-water safety net; V8 does not guarantee immediate RSS reclamation.

Independently, on each minute evaluation while RSS exceeds `rssWatchdogMb`, the governor attempts one guarded full GC (subject to the same one-minute throttle) and logs a warning at most once every ten minutes when RSS remains above the threshold after the GC attempt. The snapshot reports `watchdog.triggered` from the latest evaluation and never terminates the process. The GC trigger resolves the runtime callable without requiring `--expose-gc`; when no callable is available, the snapshot reports `gc.available: false` and the reason, and governance continues without forced collection.

### Managed resources

Plugins register rebuildable resources through `ctx.runtimeGovernor.registerResource(resource)` and release them through the returned disposer in a Cordis effect. A resource reports entries, pinned count, and estimated bytes, applies mode policy immediately, runs periodic sweep (returning the evicted count so the governor can trigger GC after eviction), and clears all rebuildable entries under sustained pressure. Pinned data, such as active observation leases and running jobs, must survive trimming and clearing. The jobs registry registers `jobs` (per-job output caps, total output budget, completion TTL, and settled-task eviction) and the session-query observation cache registers `sessionQuery.observations`.

### Performance diagnostics

The authenticated `/runtime-governor` RPC channel exposes `snapshot` and `cancel-job`. A snapshot carries the effective policy, process memory, budget and watchdog state, GC availability and last attempt, resource statistics, active background jobs, in-flight model requests grouped by provider, and nearest-rank p50/p95 durations of recent completed turns. `cancel-job` requires owner access and cancels the named active job through its owning session before returning a fresh snapshot. The Web performance panel polls `snapshot` while live monitoring is enabled.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The service reads volatile configuration references and re-applies policy on `loader/volatile-update`, then sweeps and re-evaluates the memory budget immediately. One 60-second process timer owns memory sampling, budget escalation, resource cleanup, periodic GC, and watchdog evaluation; it is cleared on disposal. GC attempts are throttled to one per minute. Job activity comes from the registry's all-owner event stream, turn timing from `session/event` turn boundaries, and model concurrency from a `llm/stream` waterfall listener that counts a request until its iterator completes.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `RuntimeGovernor` service, timers, budget and watchdog evaluation, RPC, metrics |
| [`src/config.ts`](src/config.ts) | Volatile configuration schema and bounds |
| [`src/policy.ts`](src/policy.ts) | Mode matrix and effective policy resolution |
| [`src/memory.ts`](src/memory.ts) | Process-memory sampling, guarded GC trigger, percentile helper |
| [`src/protocol.ts`](src/protocol.ts) | Wire types and RPC channel constants |
| [`src/resources.ts`](src/resources.ts) | `RuntimeResource` contract |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Runtime governor subsystem](../../../docs/subsystems/runtime-governor.md) — service contract, mode policy, and managed resource API.
- [Performance panel Client plugin](../../client/ui-runtime-governor/README.md) — live diagnostics and mode controls.
- [Jobs subsystem](../../../docs/subsystems/jobs.md) — background-job retention and concurrency semantics.
- [Session query subsystem](../../../docs/subsystems/session-query.md) — prepared observation caching.
- [Generated configuration catalog](../../../docs/config-catalog.md) — every accepted config field.

<a id="model-experience"></a>
## Model Experience

None, as runtime modes, memory budgets, and diagnostics observe process state without adding model context or Session events.

#### KV Cache effect

No request prefix or model-visible input changes; mode changes affect only resource retention and execution concurrency.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No symbol-index cache** — the repository has no symbol-index subsystem in this composition, so no symbol-index cache or listener is governed.
- **Provider queue depth is not tracked** — DSH has no central provider queue; diagnostics report in-flight model streams per provider only.
- **Forced GC is best-effort** — RSS is a high-water measurement and full GC does not guarantee immediate reclamation, so a sustained over-budget state remains at the reduced stage until RSS falls below 90 percent.
- **Budget RSS is Host-process RSS** — the memory budget covers only the Host process RSS; browser heap remains outside the budget and is reported only by the panel.
- **Job concurrency is capped by the mode** — the balanced mode caps each owner at two concurrent background jobs unless `jobConcurrency` overrides it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
