/** Product mode table and effective-policy construction for the runtime governor. */

import type { RuntimeMode, RuntimePolicy } from './protocol.ts'

const MINUTE_MS = 60_000

/** Default session-cache idle-eviction minutes before mode caps apply. */
export const DEFAULT_SESSION_CACHE_IDLE_MINUTES = 10

/** One mode's fixed product policy before user overrides. */
export interface ModePolicy {
  readonly cacheMultiplier: number
  readonly jobConcurrency: number
  readonly jobOutputBytes: number
  readonly jobTotalOutputBytes: number
  readonly jobRetentionMs: number
  readonly sessionCacheIdleMs: number
  readonly gcIntervalMs: number
}

/**
 * Runtime-mode policy matrix. Balanced keeps cache capacities at their configured
 * values; performance and memory scale rebuildable capacities and release cadence.
 */
export const MODE_POLICIES: Readonly<Record<RuntimeMode, ModePolicy>> = Object.freeze({
  performance: Object.freeze({
    cacheMultiplier: 1.7,
    jobConcurrency: 4,
    jobOutputBytes: 256 * 1024,
    jobTotalOutputBytes: 8 * 1024 * 1024,
    jobRetentionMs: 60 * MINUTE_MS,
    sessionCacheIdleMs: 0,
    gcIntervalMs: 5 * MINUTE_MS,
  }),
  balanced: Object.freeze({
    cacheMultiplier: 1,
    jobConcurrency: 2,
    jobOutputBytes: 128 * 1024,
    jobTotalOutputBytes: 4 * 1024 * 1024,
    jobRetentionMs: 30 * MINUTE_MS,
    sessionCacheIdleMs: 10 * MINUTE_MS,
    gcIntervalMs: 3 * MINUTE_MS,
  }),
  memory: Object.freeze({
    cacheMultiplier: 0.6,
    jobConcurrency: 1,
    jobOutputBytes: 64 * 1024,
    jobTotalOutputBytes: 2 * 1024 * 1024,
    jobRetentionMs: 10 * MINUTE_MS,
    sessionCacheIdleMs: 3 * MINUTE_MS,
    gcIntervalMs: MINUTE_MS,
  }),
})

/** Inputs that resolve one effective runtime policy. */
export interface RuntimePolicyInput {
  readonly mode: RuntimeMode
  readonly jobConcurrency?: number
  readonly sessionCacheIdleMinutes?: number
  readonly concurrencyPenalty: number
}

/**
 * Resolve the effective session-cache idle timeout. Performance mode disables
 * idle eviction; balanced uses the configured value; memory never exceeds three
 * minutes and treats zero as the three-minute default. A configured zero in
 * balanced disables eviction.
 * @param mode - selected runtime mode.
 * @param configuredMinutes - configured idle-eviction minutes.
 * @returns effective idle timeout in milliseconds, or zero when eviction is disabled.
 */
export function resolveSessionCacheIdleMs(mode: RuntimeMode, configuredMinutes: number): number {
  if (mode === 'performance') return 0
  if (mode === 'memory') return Math.min(configuredMinutes > 0 ? configuredMinutes : 3, 3) * MINUTE_MS
  return Math.max(0, configuredMinutes) * MINUTE_MS
}

/**
 * Combine a mode with live overrides and memory-pressure concurrency penalty.
 * @param input - mode, optional overrides, and current concurrency penalty.
 * @returns the effective policy consumed by the governor and its resources.
 */
export function buildRuntimePolicy(input: RuntimePolicyInput): RuntimePolicy {
  const base = MODE_POLICIES[input.mode]
  return {
    mode: input.mode,
    cacheMultiplier: base.cacheMultiplier,
    jobConcurrency: input.jobConcurrency ?? base.jobConcurrency,
    jobOutputBytes: base.jobOutputBytes,
    jobTotalOutputBytes: base.jobTotalOutputBytes,
    jobRetentionMs: base.jobRetentionMs,
    sessionCacheIdleMs: resolveSessionCacheIdleMs(input.mode, input.sessionCacheIdleMinutes ?? DEFAULT_SESSION_CACHE_IDLE_MINUTES),
    gcIntervalMs: base.gcIntervalMs,
    concurrencyPenalty: input.concurrencyPenalty,
  }
}
