/**
 * Client-side wire types and validators for the Host runtime governor channel.
 * The constants and snapshot types mirror the Host protocol; this module
 * carries no Host runtime import so the browser bundle stays independent.
 */

/** RPC channel used by the performance panel. */
export const RUNTIME_GOVERNOR_CHANNEL = '/runtime-governor'
/** RPC method returning the current runtime snapshot. */
export const RUNTIME_GOVERNOR_SNAPSHOT = 'snapshot'
/** RPC method cancelling one active background job. */
export const RUNTIME_GOVERNOR_CANCEL_JOB = 'cancel-job'

/** Available runtime resource modes. */
export type RuntimeMode = 'performance' | 'balanced' | 'memory'

/** Editable fields of the runtime governor configuration entry. */
export interface GovernorConfig {
  mode: RuntimeMode
  memoryBudgetEnabled: boolean
  memoryBudgetMb: number
  rssWatchdogMb: number
  jobConcurrency?: number
  sessionCacheIdleMinutes: number
}

/** Effective mode policy shared with managed resources and diagnostics. */
export interface RuntimePolicy {
  readonly mode: RuntimeMode
  readonly cacheMultiplier: number
  readonly jobConcurrency: number
  readonly jobOutputBytes: number
  readonly jobTotalOutputBytes: number
  readonly jobRetentionMs: number
  readonly sessionCacheIdleMs: number
  readonly gcIntervalMs: number
  readonly concurrencyPenalty: number
}

/** Rebuildable resource kind surfaced by the diagnostics snapshot. */
export type RuntimeResourceKind = 'cache' | 'buffer'

/** One managed resource contribution to diagnostics. */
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

/** Complete Host state rendered by the performance panel. */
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

type JsonObject = Readonly<Record<string, unknown>>

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value)
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isRuntimeMode(value: unknown): value is RuntimeMode {
  return value === 'performance' || value === 'balanced' || value === 'memory'
}

function isRuntimePolicy(value: unknown): value is RuntimePolicy {
  if (!isRecord(value)) return false
  return isRuntimeMode(value.mode)
    && isFiniteNumber(value.cacheMultiplier)
    && isFiniteNumber(value.jobConcurrency)
    && isFiniteNumber(value.jobOutputBytes)
    && isFiniteNumber(value.jobTotalOutputBytes)
    && isFiniteNumber(value.jobRetentionMs)
    && isFiniteNumber(value.sessionCacheIdleMs)
    && isFiniteNumber(value.gcIntervalMs)
    && isFiniteNumber(value.concurrencyPenalty)
}

function isRuntimeResourceStats(value: unknown): value is RuntimeResourceStats {
  if (!isRecord(value)) return false
  return typeof value.id === 'string'
    && (value.kind === 'cache' || value.kind === 'buffer')
    && isFiniteNumber(value.entries)
    && isFiniteNumber(value.pinned)
    && isFiniteNumber(value.bytes)
}

function isRuntimeMemorySnapshot(value: unknown): value is RuntimeMemorySnapshot {
  if (!isRecord(value)) return false
  return isFiniteNumber(value.rssBytes)
    && isFiniteNumber(value.heapTotalBytes)
    && isFiniteNumber(value.heapUsedBytes)
    && isFiniteNumber(value.externalBytes)
    && isFiniteNumber(value.arrayBufferBytes)
    && isFiniteNumber(value.heapLimitBytes)
    && isOptionalFiniteNumber(value.constrainedMemoryBytes)
}

function isRuntimeBudgetStage(value: unknown): value is RuntimeBudgetStage {
  return value === 'normal' || value === 'trimmed' || value === 'reduced'
}

function isRuntimeBudgetSnapshot(value: unknown): value is RuntimeBudgetSnapshot {
  if (!isRecord(value)) return false
  return typeof value.enabled === 'boolean'
    && isOptionalFiniteNumber(value.limitBytes)
    && isRuntimeBudgetStage(value.stage)
    && isFiniteNumber(value.concurrencyPenalty)
    && isOptionalFiniteNumber(value.overSince)
}

function isRuntimeWatchdogSnapshot(value: unknown): value is RuntimeWatchdogSnapshot {
  if (!isRecord(value)) return false
  return isFiniteNumber(value.thresholdBytes)
    && typeof value.triggered === 'boolean'
    && isOptionalFiniteNumber(value.lastWarningAt)
}

function isRuntimeGcSnapshot(value: unknown): value is RuntimeGcSnapshot {
  if (!isRecord(value)) return false
  return typeof value.available === 'boolean'
    && isOptionalFiniteNumber(value.lastAt)
    && isOptionalString(value.reason)
}

function isRuntimeJobStatus(value: unknown): value is RuntimeJobSnapshot['status'] {
  return value === 'running' || value === 'stopping' || value === 'completed'
    || value === 'killed' || value === 'failed'
}

function isRuntimeJobSnapshot(value: unknown): value is RuntimeJobSnapshot {
  if (!isRecord(value)) return false
  return typeof value.id === 'string'
    && isOptionalString(value.owner)
    && typeof value.kind === 'string'
    && typeof value.label === 'string'
    && isRuntimeJobStatus(value.status)
    && isFiniteNumber(value.startedAt)
    && isOptionalString(value.progress)
}

function isRuntimeProviderSnapshot(value: unknown): value is RuntimeProviderSnapshot {
  if (!isRecord(value)) return false
  return typeof value.provider === 'string' && isFiniteNumber(value.active)
}

function isRuntimeTurnSnapshot(value: unknown): value is RuntimeTurnSnapshot {
  if (!isRecord(value)) return false
  return isFiniteNumber(value.samples)
    && isOptionalFiniteNumber(value.p50Ms)
    && isOptionalFiniteNumber(value.p95Ms)
}

/**
 * Validate one wire snapshot from the Host runtime governor.
 * @param value - decoded RPC result value.
 * @returns whether every required field and closed union matches.
 */
export function isRuntimeSnapshot(value: unknown): value is RuntimeSnapshot {
  if (!isRecord(value)) return false
  if (!isFiniteNumber(value.collectedAt) || !isRuntimeMode(value.mode)) return false
  if (!isRuntimePolicy(value.policy) || !isRuntimeMemorySnapshot(value.memory)) return false
  if (!isRuntimeBudgetSnapshot(value.budget) || !isRuntimeWatchdogSnapshot(value.watchdog)) return false
  if (!isRuntimeGcSnapshot(value.gc) || !isRuntimeTurnSnapshot(value.turns)) return false
  if (!isFiniteNumber(value.cacheIdleMs)) return false
  if (!Array.isArray(value.resources) || !value.resources.every(isRuntimeResourceStats)) return false
  if (!isRecord(value.jobs)) return false
  if (!Array.isArray(value.jobs.active) || !value.jobs.active.every(isRuntimeJobSnapshot)) return false
  if (!isFiniteNumber(value.jobs.activeCount)) return false
  if (!isRecord(value.llm)) return false
  if (!isFiniteNumber(value.llm.active)) return false
  if (!Array.isArray(value.llm.byProvider) || !value.llm.byProvider.every(isRuntimeProviderSnapshot)) return false
  return true
}

/**
 * Validate one cancellation result from the Host runtime governor.
 * @param value - decoded RPC result value.
 * @returns whether the outcome and embedded snapshot are valid.
 */
export function isCancelJobResult(value: unknown): value is CancelJobResult {
  if (!isRecord(value)) return false
  return (value.outcome === 'requested' || value.outcome === 'already-finished')
    && isRuntimeSnapshot(value.snapshot)
}

/**
 * Parse one wire snapshot from the Host runtime governor.
 * @param value - decoded RPC result value.
 * @returns the validated snapshot, or undefined for an invalid response.
 */
export function parseRuntimeSnapshot(value: unknown): RuntimeSnapshot | undefined {
  return isRuntimeSnapshot(value) ? value : undefined
}

/**
 * Parse one cancellation result from the Host runtime governor.
 * @param value - decoded RPC result value.
 * @returns the validated result, or undefined for an invalid response.
 */
export function parseCancelJobResult(value: unknown): CancelJobResult | undefined {
  return isCancelJobResult(value) ? value : undefined
}
