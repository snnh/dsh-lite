/** Rebuildable runtime resources managed by the Host runtime governor. */

import type { RuntimePolicy, RuntimeResourceKind, RuntimeResourceStats } from './protocol.ts'

/**
 * A plugin-owned cache, buffer, or index whose retained memory is rebuildable.
 * Pinned data, such as active observations or live job work, must survive
 * trimming and clearing.
 */
export interface RuntimeResource {
  readonly id: string
  readonly kind: RuntimeResourceKind
  /** Report retained entries, pinned entries, and an estimated retained byte count. */
  stats(): RuntimeResourceStats
  /** Apply mode-scaled caps immediately, evicting over-cap unpinned entries. */
  applyPolicy(policy: RuntimePolicy): void
  /** Run periodic idle eviction and completion-retention cleanup. @returns number of evicted entries or records. */
  sweep(now: number, policy: RuntimePolicy): number
  /** Drop every rebuildable entry under sustained memory pressure while keeping pinned data. @returns number evicted. */
  clear(): number
}
