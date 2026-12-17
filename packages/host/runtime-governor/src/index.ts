/** Host runtime governor: live modes, memory budget, RSS watchdog, and diagnostics. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobEvent, JobId, JobView } from '@deepseek-ai/dsh-jobs'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { ConnectionRpcHandlerResult, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { ConfigSchema, type Config, type ConfigInput } from './config.ts'
import { buildRuntimePolicy } from './policy.ts'
import { createGcTrigger, percentile, sampleProcessMemory } from './memory.ts'
import type { GcTrigger } from './memory.ts'
import type {
  CancelJobRequest,
  CancelJobResult,
  RuntimeBudgetSnapshot,
  RuntimeBudgetStage,
  RuntimeJobSnapshot,
  RuntimeMode,
  RuntimePolicy,
  RuntimeResourceStats,
  RuntimeSnapshot,
  RuntimeTurnSnapshot,
} from './protocol.ts'
import {
  RUNTIME_GOVERNOR_CANCEL_JOB,
  RUNTIME_GOVERNOR_CHANNEL,
  RUNTIME_GOVERNOR_SNAPSHOT,
} from './protocol.ts'
import type { RuntimeResource } from './resources.ts'

const MIB = 1024 * 1024
const SWEEP_INTERVAL_MS = 60_000
const GC_THROTTLE_MS = 60_000
const BUDGET_CONFIRM_MS = 30_000
const WATCHDOG_WARN_INTERVAL_MS = 10 * 60_000
const MAX_TURN_SAMPLES = 200

const cancelJobRequestSchema = zod.object({
  id: zod.string().min(1).max(256),
  owner: zod.string().min(1).max(256).optional(),
}).strict()

declare module '@deepseek-ai/cordis' {
  interface Context {
    runtimeGovernor: RuntimeGovernor
  }
}

/** Format a byte count in MiB for operator-facing messages. */
function formatMiB(bytes: number): string {
  return (bytes / MIB).toFixed(1)
}

/** Convert one active job view into its diagnostics snapshot. */
function jobSnapshot(view: JobView): RuntimeJobSnapshot {
  return {
    id: view.id,
    ...(view.owner === undefined ? {} : { owner: view.owner }),
    kind: view.kind,
    label: view.label,
    status: view.status,
    startedAt: view.startedAt,
    ...(view.progress === undefined ? {} : { progress: view.progress }),
  }
}

/** Summarize recent turn durations with nearest-rank percentiles. */
function turnSnapshot(durations: readonly number[]): RuntimeTurnSnapshot {
  if (durations.length === 0) return { samples: 0 }
  const p50 = percentile(durations, 0.5)
  const p95 = percentile(durations, 0.95)
  return {
    samples: durations.length,
    ...(p50 === undefined ? {} : { p50Ms: p50 }),
    ...(p95 === undefined ? {} : { p95Ms: p95 }),
  }
}

/**
 * Count in-flight model streams from dispatch until their iterator completes.
 * @param options - LLM request options naming the provider.
 * @param next - downstream stream waterfall continuation.
 * @param started - callback invoked once when the request enters the counter.
 * @param finished - callback invoked once when the request leaves it.
 * @returns the downstream stream whose completion releases the counter.
 */
function countedStream(
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
  started: (provider: string) => void,
  finished: (provider: string) => void,
): AsyncIterable<StreamChunk> {
  const provider = options.provider
  started(provider)
  let source: AsyncIterable<StreamChunk>
  try {
    source = next()
  } catch (error: unknown) {
    finished(provider)
    throw error
  }
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    finished(provider)
  }
  return (async function* (): AsyncIterable<StreamChunk> {
    try {
      yield* source
    } finally {
      release()
    }
  })()
}

/**
 * Host runtime governor. Applies a live runtime mode to registered rebuildable
 * resources, samples process memory, enforces an optional two-stage memory
 * budget, triggers guarded full GC, and exposes diagnostics for the Client
 * performance panel.
 */
export class RuntimeGovernor extends Service {
  /** Schemastery schema for the governor configuration. */
  static Config: z<ConfigInput, Config> = ConfigSchema

  /** Resolved configuration owned by this service; editable fields are volatile references. */
  readonly config: Config

  private readonly resources = new Map<string, RuntimeResource>()
  private readonly activeJobs = new Map<JobId, RuntimeJobSnapshot>()
  private readonly llmByProvider = new Map<string, number>()
  private readonly turnStarts = new WeakMap<Session, { turn: number; startedAt: number }>()
  private readonly turnDurations: number[] = []
  private readonly gc: GcTrigger
  private memory = sampleProcessMemory()
  private llmActive = 0
  private budgetStage: RuntimeBudgetStage = 'normal'
  private budgetOverSince: number | undefined
  private concurrencyPenalty = 0
  private watchdogTriggered = false
  private watchdogWarningAt: number | undefined
  private lastGcAt: number | undefined
  private lastGcAttemptAt: number
  private evaluatingBudget = false
  private disposed = false

  /**
   * @param ctx - plugin context owning resources, RPC channel, and timers.
   * @param config - resolved volatile configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'runtimeGovernor')
    this.config = config
    this.gc = createGcTrigger()
    this.lastGcAttemptAt = Date.now()
    if (!this.gc.available) {
      ctx.logger.warn('runtime-governor: full GC trigger unavailable' + (this.gc.reason === undefined ? '' : ': ' + this.gc.reason))
    }
    ctx.on('loader/volatile-update', () => {
      this.refreshPolicy()
      const now = Date.now()
      const evicted = this.sweepResources(now, this.policy())
      if (evicted > 0) this.runGc(now)
      this.evaluateBudget(now)
    })
    ctx.on('session/event', (session, event) => { this.recordTurnEvent(session, event) }, { global: true })
    ctx.on('llm/stream', (options, next) => countedStream(
      options,
      next,
      (provider) => { this.enterLlm(provider) },
      (provider) => { this.leaveLlm(provider) },
    ))
    ctx.inject(['jobs'], (scope) => {
      scope.effect(
        () => scope.jobs.events.subscribe({ owners: 'all' }, (event) => { this.recordJobEvent(event) }),
        'runtime-governor: job tracking',
      )
    })
    ctx.inject(['connection', 'webServer'], (scope) => {
      scope.connection.rpc.handle(
        RUNTIME_GOVERNOR_CHANNEL,
        (method, payload, signal, peer) => Promise.resolve(this.handleRpc(method, payload, signal, peer)),
      )
    })
    ctx.effect(() => {
      const tickTimer = setInterval(() => { this.tick() }, SWEEP_INTERVAL_MS)
      tickTimer.unref()
      return () => {
        this.disposed = true
        clearInterval(tickTimer)
      }
    }, 'runtime-governor: timers')
    this.refreshPolicy()
  }

  /**
   * Register a rebuildable resource owned by another plugin.
   * @param resource - resource to manage until its disposer runs.
   * @returns disposer removing the resource from governance.
   * @throws when another live resource already uses the same id.
   */
  registerResource(resource: RuntimeResource): () => void {
    if (this.resources.has(resource.id)) {
      throw new Error('runtime-governor: resource "' + resource.id + '" is already registered')
    }
    this.resources.set(resource.id, resource)
    this.applyPolicyTo(resource, this.policy())
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.resources.get(resource.id) === resource) this.resources.delete(resource.id)
    }
  }

  /**
   * Read the selected runtime mode.
   * @returns the selected runtime mode.
   */
  mode(): RuntimeMode {
    return this.config.mode.get()
  }

  /**
   * Resolve the effective policy, including live overrides and memory-pressure penalty.
   * @returns current effective runtime policy.
   */
  policy(): RuntimePolicy {
    const jobConcurrency = this.config.jobConcurrency.get()
    const sessionCacheIdleMinutes = this.config.sessionCacheIdleMinutes.get()
    return buildRuntimePolicy({
      mode: this.config.mode.get(),
      ...(jobConcurrency === undefined ? {} : { jobConcurrency }),
      sessionCacheIdleMinutes,
      concurrencyPenalty: this.concurrencyPenalty,
    })
  }

  /**
   * Cap one background-job owner's concurrency by the effective mode override,
   * the owner's configured limit, and the current memory-pressure penalty.
   * @param configured - configured per-owner concurrency limit.
   * @returns effective positive concurrency limit.
   */
  jobConcurrencyLimit(configured: number): number {
    const policy = this.policy()
    if (policy.concurrencyPenalty > 0) return 1
    return Math.max(1, Math.min(configured, policy.jobConcurrency))
  }

  /**
   * Cap one background job's live output ring by the mode profile and the
   * owner's configured ring size.
   * @param configured - configured live ring cap in bytes.
   * @returns effective live ring cap in bytes.
   */
  jobOutputBytesLimit(configured: number): number {
    return Math.max(1, Math.min(configured, this.policy().jobOutputBytes))
  }

  /**
   * Read the mode's total background-job output budget.
   * @returns total live and settled output bytes allowed across all jobs.
   */
  jobTotalOutputBytesLimit(): number {
    return this.policy().jobTotalOutputBytes
  }

  /**
   * Scale an entry-count cache capacity by the current mode multiplier.
   * @param configured - base capacity from plugin configuration.
   * @returns effective capacity, at least one entry.
   */
  scaleCacheCapacity(configured: number): number {
    return Math.max(1, Math.floor(configured * this.policy().cacheMultiplier))
  }

  /**
   * Scale a byte-bounded buffer by the current mode multiplier.
   * @param configured - base byte cap from plugin configuration.
   * @returns effective byte cap, at least one byte.
   */
  scaleCacheBytes(configured: number): number {
    return Math.max(1, Math.floor(configured * this.policy().cacheMultiplier))
  }

  /**
   * Read a fresh Host diagnostics snapshot.
   * @returns memory, policy, resources, active jobs, model concurrency, and turn timing.
   */
  snapshot(): RuntimeSnapshot {
    const policy = this.policy()
    const memory = sampleProcessMemory()
    const active = [...this.activeJobs.values()]
    const byProvider = [...this.llmByProvider.entries()]
      .filter(([, count]) => count > 0)
      .map(([provider, count]) => ({ provider, active: count }))
      .sort((left, right) => left.provider.localeCompare(right.provider))
    const enabled = this.config.memoryBudgetEnabled.get()
    const watchdogMb = this.config.rssWatchdogMb.get()
    const budget: RuntimeBudgetSnapshot = {
      enabled,
      ...(enabled ? { limitBytes: this.config.memoryBudgetMb.get() * MIB } : {}),
      stage: this.budgetStage,
      concurrencyPenalty: this.concurrencyPenalty,
      ...(this.budgetOverSince === undefined ? {} : { overSince: this.budgetOverSince }),
    }
    return {
      collectedAt: Date.now(),
      mode: policy.mode,
      policy,
      memory,
      budget,
      watchdog: {
        thresholdBytes: watchdogMb * MIB,
        triggered: this.watchdogTriggered,
        ...(this.watchdogWarningAt === undefined ? {} : { lastWarningAt: this.watchdogWarningAt }),
      },
      gc: {
        available: this.gc.available,
        ...(this.gc.reason === undefined ? {} : { reason: this.gc.reason }),
        ...(this.lastGcAt === undefined ? {} : { lastAt: this.lastGcAt }),
      },
      resources: this.resourceStats(),
      jobs: { active, activeCount: active.length },
      llm: { active: this.llmActive, byProvider },
      turns: turnSnapshot(this.turnDurations),
      cacheIdleMs: policy.sessionCacheIdleMs,
    }
  }

  private resourceStats(): RuntimeResourceStats[] {
    return [...this.resources.values()].map((resource) => {
      try {
        return resource.stats()
      } catch (error: unknown) {
        this.ctx.logger.warn('runtime-governor: resource "' + resource.id + '" failed to report stats', error)
        return { id: resource.id, kind: resource.kind, entries: 0, pinned: 0, bytes: 0 }
      }
    })
  }

  private refreshPolicy(): void {
    if (this.disposed) return
    const enabled = this.config.memoryBudgetEnabled.get()
    if (!enabled && (this.budgetStage !== 'normal' || this.concurrencyPenalty !== 0)) this.resetBudget()
    const policy = this.policy()
    for (const resource of this.resources.values()) this.applyPolicyTo(resource, policy)
  }

  private applyPolicyTo(resource: RuntimeResource, policy: RuntimePolicy): void {
    try {
      resource.applyPolicy(policy)
    } catch (error: unknown) {
      this.ctx.logger.warn('runtime-governor: resource "' + resource.id + '" failed to apply mode policy', error)
    }
  }

  private forEachResource(action: (resource: RuntimeResource) => void): void {
    for (const resource of this.resources.values()) {
      try {
        action(resource)
      } catch (error: unknown) {
        this.ctx.logger.warn('runtime-governor: resource "' + resource.id + '" failed during memory governance', error)
      }
    }
  }

  private sweepResources(now: number, policy: RuntimePolicy): number {
    let evicted = 0
    for (const resource of this.resources.values()) {
      try {
        evicted += resource.sweep(now, policy)
      } catch (error: unknown) {
        this.ctx.logger.warn('runtime-governor: resource "' + resource.id + '" failed during memory governance', error)
      }
    }
    return evicted
  }

  private tick(): void {
    if (this.disposed) return
    const now = Date.now()
    this.memory = sampleProcessMemory()
    this.evaluateBudget(now)
    const policy = this.policy()
    const evicted = this.sweepResources(now, policy)
    if (evicted > 0 || now - this.lastGcAttemptAt >= policy.gcIntervalMs) this.runGc(now)
    this.checkWatchdog(now)
  }

  private evaluateBudget(now: number): void {
    if (this.evaluatingBudget) return
    this.evaluatingBudget = true
    try {
      if (!this.config.memoryBudgetEnabled.get()) {
        if (this.budgetStage !== 'normal' || this.concurrencyPenalty !== 0) {
          this.resetBudget()
          this.refreshPolicy()
        }
        return
      }
      const limitBytes = this.config.memoryBudgetMb.get() * MIB
      const rss = this.memory.rssBytes
      if (rss > limitBytes) {
        if (this.budgetStage === 'normal') {
          this.budgetStage = 'trimmed'
          this.budgetOverSince = now
          this.sweepResources(now, this.policy())
          this.runGc(now)
          this.ctx.logger.warn('runtime-governor: RSS ' + formatMiB(rss) + ' MiB exceeds memory budget ' + formatMiB(limitBytes) + ' MiB; cleared idle caches')
          return
        }
        if (this.budgetStage === 'trimmed' && this.budgetOverSince !== undefined && now - this.budgetOverSince >= BUDGET_CONFIRM_MS) {
          this.budgetStage = 'reduced'
          this.concurrencyPenalty = 1
          this.forEachResource((resource) => { resource.clear() })
          this.runGc(now)
          this.ctx.logger.warn('runtime-governor: RSS ' + formatMiB(rss) + ' MiB still exceeds memory budget after ' + String(BUDGET_CONFIRM_MS / 1000) + 's; set execution concurrency to 1 and cleared rebuildable caches')
        }
        return
      }
      if (rss < limitBytes * 0.9 && (this.budgetStage !== 'normal' || this.concurrencyPenalty !== 0)) {
        this.resetBudget()
        this.refreshPolicy()
        this.ctx.logger.info('runtime-governor: RSS ' + formatMiB(rss) + ' MiB recovered below the memory-budget threshold')
      }
    } finally {
      this.evaluatingBudget = false
    }
  }

  private checkWatchdog(now: number): void {
    const thresholdMb = this.config.rssWatchdogMb.get()
    if (thresholdMb <= 0) {
      this.watchdogTriggered = false
      return
    }
    const thresholdBytes = thresholdMb * MIB
    const over = this.memory.rssBytes > thresholdBytes
    this.watchdogTriggered = over
    if (!over) return
    const gced = this.runGc(now)
    if (this.memory.rssBytes <= thresholdBytes) return
    if (this.watchdogWarningAt !== undefined && now - this.watchdogWarningAt < WATCHDOG_WARN_INTERVAL_MS) return
    this.watchdogWarningAt = now
    const gcNote = gced
      ? 'triggered full GC but RSS did not fall'
      : this.gc.available ? 'full GC skipped by the 60s throttle' : 'full GC trigger unavailable'
    this.ctx.logger.warn('runtime-governor: RSS ' + formatMiB(this.memory.rssBytes) + ' MiB exceeds the ' + String(thresholdMb)
      + ' MiB watchdog (' + gcNote + '); process is not terminated')
  }

  private resetBudget(): void {
    this.budgetStage = 'normal'
    this.budgetOverSince = undefined
    this.concurrencyPenalty = 0
  }

  private runGc(now: number): boolean {
    if (now - this.lastGcAttemptAt < GC_THROTTLE_MS) return false
    if (!this.gc.trigger()) return false
    this.lastGcAttemptAt = now
    this.lastGcAt = now
    this.memory = sampleProcessMemory()
    return true
  }

  private recordTurnEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/start') {
      this.turnStarts.set(session, { turn: event.data.turn, startedAt: event.time })
      return
    }
    if (event.type !== 'turn/end') return
    const start = this.turnStarts.get(session)
    if (start === undefined || start.turn !== event.data.turn) return
    this.turnStarts.delete(session)
    this.turnDurations.push(Math.max(0, event.time - start.startedAt))
    if (this.turnDurations.length > MAX_TURN_SAMPLES) this.turnDurations.shift()
  }

  private recordJobEvent(event: JobEvent): void {
    if (event.type === 'output') return
    if (event.type === 'removed' || event.type === 'settled') {
      this.activeJobs.delete(event.job.id)
      return
    }
    this.activeJobs.set(event.job.id, jobSnapshot(event.job))
  }

  private enterLlm(provider: string): void {
    this.llmActive += 1
    this.llmByProvider.set(provider, (this.llmByProvider.get(provider) ?? 0) + 1)
  }

  private leaveLlm(provider: string): void {
    this.llmActive = Math.max(0, this.llmActive - 1)
    const remaining = (this.llmByProvider.get(provider) ?? 0) - 1
    if (remaining <= 0) this.llmByProvider.delete(provider)
    else this.llmByProvider.set(provider, remaining)
  }

  private cancelJob(request: CancelJobRequest): CancelJobResult {
    const jobs = this.ctx.get('jobs')
    if (jobs === undefined) throw new Error('runtime-governor: jobs service is unavailable')
    const outcome = jobs.kill(
      brandString<JobId>(request.id),
      request.owner === undefined ? undefined : brandString<SessionId>(request.owner),
      'cancelled from the performance panel',
    )
    return { outcome, snapshot: this.snapshot() }
  }

  private handleRpc(method: string, payload: unknown, signal: AbortSignal, peer: PeerScope): ConnectionRpcHandlerResult {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other plugins can define non-owner principals.
    if (peer.principal.kind !== 'owner') {
      return {
        ok: false,
        error: {
          code: 'runtime-governor/forbidden',
          message: 'Performance diagnostics require owner access.',
          details: {},
        },
      }
    }
    try {
      signal.throwIfAborted()
      if (method === RUNTIME_GOVERNOR_SNAPSHOT) return { ok: true, value: this.snapshot() }
      if (method === RUNTIME_GOVERNOR_CANCEL_JOB) {
        const parsed = cancelJobRequestSchema.parse(payload)
        return {
          ok: true,
          value: this.cancelJob({
            id: parsed.id,
            ...(parsed.owner === undefined ? {} : { owner: parsed.owner }),
          }),
        }
      }
      return {
        ok: false,
        error: {
          code: 'runtime-governor/unknown-method',
          message: 'Unknown runtime governor method "' + method + '".',
          details: {},
        },
      }
    } catch (error: unknown) {
      if (signal.aborted) throw error
      return {
        ok: false,
        error: {
          code: 'runtime-governor/request-failed',
          message: error instanceof Error ? error.message : 'Runtime governor request failed',
          details: {},
        },
      }
    }
  }
}

export default RuntimeGovernor
export { ConfigSchema } from './config.ts'
export type { Config, ConfigInput } from './config.ts'
export { buildRuntimePolicy, MODE_POLICIES, resolveSessionCacheIdleMs } from './policy.ts'
export type { ModePolicy, RuntimePolicyInput } from './policy.ts'
export { createGcTrigger, percentile, sampleProcessMemory } from './memory.ts'
export type { GcTrigger } from './memory.ts'
export type { RuntimeResource } from './resources.ts'
export type * from './protocol.ts'
