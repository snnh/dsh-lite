/** Process-memory sampling and guarded full-GC triggers for the runtime governor. */

import { getHeapStatistics, setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import type { RuntimeMemorySnapshot } from './protocol.ts'

/** Guarded full-GC trigger exposed by Node. */
export interface GcTrigger {
  readonly available: boolean
  readonly reason: string | undefined
  /** Run one full GC when available. @returns whether a collection ran. */
  trigger(): boolean
}

/**
 * Resolve a full-GC callable without requiring --expose-gc on the launch
 * command. The flag is enabled once and the callable cached for the process.
 * @returns availability, an unavailable reason, and the guarded trigger.
 */
export function createGcTrigger(): GcTrigger {
  let invoke: (() => void) | undefined
  let reason: string | undefined
  try {
    const existing: unknown = Reflect.get(globalThis, 'gc')
    if (typeof existing === 'function') {
      invoke = existing as () => void
    }
  } catch (error: unknown) {
    reason = error instanceof Error ? error.message : String(error)
  }
  if (invoke === undefined) {
    for (const flag of ['--expose-gc', '--expose_gc']) {
      try {
        setFlagsFromString(flag)
        const candidate: unknown = runInNewContext('gc')
        if (typeof candidate === 'function') {
          invoke = candidate as () => void
          reason = undefined
          break
        }
      } catch (error: unknown) {
        reason = error instanceof Error ? error.message : String(error)
      }
    }
  }
  if (invoke === undefined && reason === undefined) reason = 'Node did not expose a global gc function'
  return {
    available: invoke !== undefined,
    reason,
    trigger: () => {
      if (invoke === undefined) return false
      invoke()
      return true
    },
  }
}

/**
 * Sample current process memory and V8 heap limit.
 * @returns RSS, heap, external, array-buffer, heap-limit, and optional constrained-memory bytes.
 */
export function sampleProcessMemory(): RuntimeMemorySnapshot {
  const usage = process.memoryUsage()
  const constrained = process.constrainedMemory()
  const constrainedMemoryBytes = Number.isSafeInteger(constrained) && constrained > 0 ? constrained : undefined
  return {
    rssBytes: usage.rss,
    heapTotalBytes: usage.heapTotal,
    heapUsedBytes: usage.heapUsed,
    externalBytes: usage.external,
    arrayBufferBytes: usage.arrayBuffers,
    heapLimitBytes: getHeapStatistics().heap_size_limit,
    ...(constrainedMemoryBytes === undefined ? {} : { constrainedMemoryBytes }),
  }
}

/**
 * Nearest-rank percentile of unsorted finite values.
 * @param values - sample values.
 * @param ratio - fraction in (0, 1], such as 0.95 for p95.
 * @returns selected value, or undefined for an empty sample.
 */
export function percentile(values: readonly number[], ratio: number): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1))
  return sorted[index]
}
