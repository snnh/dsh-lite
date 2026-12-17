/** Resolved and input configuration for the Host runtime governor. */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'
import type { RuntimeMode } from './protocol.ts'
import { DEFAULT_SESSION_CACHE_IDLE_MINUTES } from './policy.ts'

/** Default runtime mode. */
export const DEFAULT_RUNTIME_MODE: RuntimeMode = 'balanced'
/** Default optional memory budget when enabled. */
export const DEFAULT_MEMORY_BUDGET_MB = 2048
/** Default RSS watchdog threshold; zero disables the watchdog. */
export const DEFAULT_RSS_WATCHDOG_MB = 1536
/** Lower memory-budget bound in MiB. */
export const MIN_MEMORY_BUDGET_MB = 512
/** Upper memory-budget bound in MiB. */
export const MAX_MEMORY_BUDGET_MB = 32768
/** Upper RSS watchdog bound in MiB. */
export const MAX_RSS_WATCHDOG_MB = 1_048_576
/** Upper background-job concurrency override. */
export const MAX_JOB_CONCURRENCY = 8
/** Upper session-cache idle-eviction override in minutes; zero disables eviction. */
export const MAX_SESSION_CACHE_IDLE_MINUTES = 1440

/** Raw validated configuration accepted by the governor. */
export interface ConfigInput {
  mode?: RuntimeMode
  memoryBudgetEnabled?: boolean
  memoryBudgetMb?: number
  rssWatchdogMb?: number
  jobConcurrency?: number
  sessionCacheIdleMinutes?: number
}

/** Resolved configuration whose editable fields are live volatile references. */
export interface Config {
  /** Live product mode: performance, balanced, or memory. */
  readonly mode: Volatile<RuntimeMode>
  /** Whether the two-stage memory budget is enforced. */
  readonly memoryBudgetEnabled: Volatile<boolean>
  /** RSS memory-budget limit in MiB. */
  readonly memoryBudgetMb: Volatile<number>
  /** RSS watchdog threshold in MiB; zero disables the watchdog. */
  readonly rssWatchdogMb: Volatile<number>
  /** Optional background-job concurrency override, 1 to 8; omission uses the mode value. */
  readonly jobConcurrency: Volatile<number | undefined>
  /** Session-cache idle-eviction minutes, 0 to 1440; performance disables it and memory caps it at three. */
  readonly sessionCacheIdleMinutes: Volatile<number>
}

/** Schemastery schema for the governor configuration. */
export const ConfigSchema = z.object({
  mode: z.union(['performance', 'balanced', 'memory'] as const).default(DEFAULT_RUNTIME_MODE).volatile(),
  memoryBudgetEnabled: z.boolean().default(false).volatile(),
  memoryBudgetMb: z.number()
    .step(1)
    .min(MIN_MEMORY_BUDGET_MB)
    .max(MAX_MEMORY_BUDGET_MB)
    .default(DEFAULT_MEMORY_BUDGET_MB)
    .volatile(),
  rssWatchdogMb: z.number()
    .step(1)
    .min(0)
    .max(MAX_RSS_WATCHDOG_MB)
    .default(DEFAULT_RSS_WATCHDOG_MB)
    .volatile(),
  jobConcurrency: z.number()
    .step(1)
    .min(1)
    .max(MAX_JOB_CONCURRENCY)
    .volatile(),
  sessionCacheIdleMinutes: z.number()
    .step(1)
    .min(0)
    .max(MAX_SESSION_CACHE_IDLE_MINUTES)
    .default(DEFAULT_SESSION_CACHE_IDLE_MINUTES)
    .volatile(),
})
