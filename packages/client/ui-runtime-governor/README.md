---
description: "Right Sidebar performance panel for runtime modes, memory budget, active jobs, and Host diagnostics."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-runtime-governor

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-runtime-governor` adds a Runtime governor tab to the right Sidebar. The panel reads Host diagnostics over the `/runtime-governor` RPC channel, shows Host memory, active jobs, in-flight model requests, turn p95, and browser FPS median, p95, dropped frames, and heap readings from a sliding 300-frame window, lets the user cancel active background jobs, and edits the `runtime-governor` settings entry with immediate Host application.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the plugin through the web-app manifest. It requires the `slots`, `locale`, `sidebarRight`, `sidebarRightTabs`, `connection`, and `configForms` client services and the Host `@deepseek-ai/dsh-runtime-governor` plugin for diagnostics and configuration writes. The tab registers under kind `runtime-governor` with a guide entry titled Runtime governor. The setup steps for tab types and client services live with [the right Sidebar](../ui-sidebar-right/README.md) and [the settings service](../ui-settings/README.md).

Live monitoring polls `snapshot` on `/runtime-governor` every 2000 ms while the tab is mounted and the connection is connected. Pausing monitoring, unmounting the tab, disconnecting, or unloading the plugin aborts the in-flight call. The panel shows localized disconnected, loading, invalid-snapshot, forbidden, and read-failure states while retaining the last snapshot for inspection.

The Configuration section edits `mode`, `memoryBudgetEnabled`, `memoryBudgetMb` (512–32768), `rssWatchdogMb` (0 disables the watchdog), `sessionCacheIdleMinutes` (0–1440, default 10), and the advanced `jobConcurrency` override (1–8) through `ctx.configForms.get("runtime-governor")` with the accepted namespace revision. Performance mode ignores the idle limit (no eviction), balanced uses the configured value (0 disables eviction), and memory caps it at three minutes (0 is treated as three). A rejected write reloads the saved settings and offers Retry; a transport failure reports an error status. The Active background jobs list sends `cancel-job` with the job id and optional owner, then applies the returned snapshot.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The browser half registers its dictionaries, right-sidebar tab type, and keyed `sidebar.right.pane.tab` body through fiber effects, so unloading removes every contribution. One plugin-owned monitor subscribes to the connection state and coordinates polling, cancellation, and panel mount lifetime. FPS sampling uses a 300-interval sliding window: `requestAnimationFrame` timestamps feed the last 300 frame intervals, yielding median (`fps50`) and p95 frame rates, cumulative dropped frames for intervals over 33 ms, and the window sample count, published to the UI once per second. Browser heap reads guarded `performance.memory`, and DOM node counts use `document.getElementsByTagName("*").length`.

| File | Role |
| --- | --- |
| `src/client/index.ts` | Service injection, dictionaries, tab type and body registration, and configuration mutation wiring |
| `src/client/protocol.ts` | Client-side wire constants, snapshot types, and RPC response validators |
| `src/client/monitor.ts` | Polling lifecycle, connection gating, cancellation, and stale-snapshot protection |
| `src/client/metrics.ts` | Sliding-window frame-interval sampler, browser heap and DOM reads, and display formatting |
| `src/client/RuntimeGovernorPanel.tsx` | Panel sections, hot-applied configuration form, and conflict retry |
| `src/client/NumberSettingField.tsx` | Localized whole-number input committing on blur or Enter |
| `src/client/locales.ts` | The `runtimeGovernor` namespace copy in eight languages |

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders Host diagnostics and configuration controls for a human and registers no prompt, message, schema, stream, or tool result.

#### KV Cache effect

None; this package neither assembles nor sends provider requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Browser heap availability depends on the engine** — `performance.memory` is Chromium-specific; other engines show the localized heap-unavailable text while DOM and FPS readings continue.
- **FPS sampling requires the mounted panel** — the frame-interval sampler tracks the last 300 intervals and cumulative dropped frames only while the panel is mounted and live monitoring is enabled, and background tabs may throttle animation frames.
- **Host diagnostics require owner access** — the Host rejects non-owner calls with `runtime-governor/forbidden`, and the panel shows the localized error with its code.
- **Provider counts are in-flight only** — DSH has no central provider queue, so the provider section reports current request counts rather than queued work.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
