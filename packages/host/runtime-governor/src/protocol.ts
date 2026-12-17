/** Wire and service-level types shared by the runtime governor and its Client panel. */

/** Available runtime resource modes. */
export type RuntimeMode = 'performance' | 'balanced' | 'memory'

/** RPC channel used by the performance panel. */
export const RUNTIME_GOVERNOR_CHANNEL = '/runtime-governor'
/** RPC method returning the current runtime snapshot. */
export const RUNTIME_GOVERNOR_SNAPSHOT = 'snapshot'
/** RPC method cancelling one active background job. */
export const RUNTIME_GOVERNOR_CANCEL_JOB = 'cancel-job'

/** Effective mode policy shared with managed resources and diagnostics. */
export interface RuntimePolicy {
  readonly mode: RuntimeMode
  readonly cacheMultiplier: number
  readonly jobConcurrency: number
  /** Per-job live output-ring byte cap for the active mode. */
  readonly jobOutputBytes: number
  /** Total live and settled output-ring byte cap across all jobs for the active mode. */
  readonly jobTotalOutputBytes: number
  readonly jobRetentionMs: number
  readonly sessionCacheIdleMs: number
  readonly gcIntervalMs: number
  /** One while the memory-budget second stage forces background-job concurrency to one. */
  readonly concurrencyPenalty: number
}

/** Rebuildable resource kind surfaced by the diagnostics snapshot. */
export type RuntimeResourceKind = 'cache' | 'buffer'

/** One managed resource's current contribution to diagnostics. */
export interface RuntimeResourceStats {
  readonly id: string
  readonly kind: RuntimeResourceKind
  readonly entries: number
  readonly pinned: number
  readonly bytes: number
}

/** Process memory sampled by the Host governor. */
export interface RuntimeMemorySnapshot {
  readonly rssBytes: number
  readonly heapTotalBytes: number
  readonly heapUsedBytes: number
  readonly externalBytes: number
  readonly arrayBufferBytes: number
  readonly heapLimitBytes: number
  readonly constrainedMemoryBytes?: number
}

/** Memory-budget escalation stage. */
export type RuntimeBudgetStage = 'normal' | 'trimmed' | 'reduced'

/** Effective memory-budget state. */
export interface RuntimeBudgetSnapshot {
  readonly enabled: boolean
  readonly limitBytes?: number
  readonly stage: RuntimeBudgetStage
  readonly concurrencyPenalty: number
  readonly overSince?: number
}

/** RSS watchdog state. */
export interface RuntimeWatchdogSnapshot {
  readonly thresholdBytes: number
  readonly triggered: boolean
  readonly lastWarningAt?: number
}

/** Full-GC trigger availability and last successful attempt. */
export interface RuntimeGcSnapshot {
  readonly available: boolean
  readonly lastAt?: number
  readonly reason?: string
}

/** Active background job shown by the performance panel. */
export interface RuntimeJobSnapshot {
  readonly id: string
  readonly owner?: string
  readonly kind: string
  readonly label: string
  readonly status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  readonly startedAt: number
  readonly progress?: string
}

/** In-flight model requests grouped by provider. */
export interface RuntimeProviderSnapshot {
  readonly provider: string
  readonly active: number
}

/** Recent completed-turn duration percentiles. */
export interface RuntimeTurnSnapshot {
  readonly samples: number
  readonly p50Ms?: number
  readonly p95Ms?: number
}

/** Complete Host state rendered by the Client performance panel. */
export interface RuntimeSnapshot {
  readonly collectedAt: number
  readonly mode: RuntimeMode
  readonly policy: RuntimePolicy
  readonly memory: RuntimeMemorySnapshot
  readonly budget: RuntimeBudgetSnapshot
  readonly watchdog: RuntimeWatchdogSnapshot
  readonly gc: RuntimeGcSnapshot
  readonly resources: readonly RuntimeResourceStats[]
  readonly jobs: {
    readonly active: readonly RuntimeJobSnapshot[]
    readonly activeCount: number
  }
  readonly llm: {
    readonly active: number
    readonly byProvider: readonly RuntimeProviderSnapshot[]
  }
  readonly turns: RuntimeTurnSnapshot
  readonly cacheIdleMs: number
}

/** Request payload for cancelling one active background job. */
export interface CancelJobRequest {
  readonly id: string
  readonly owner?: string
}

/** Result of a cancellation request plus the refreshed snapshot. */
export interface CancelJobResult {
  readonly outcome: 'requested' | 'already-finished'
  readonly snapshot: RuntimeSnapshot
}
