import { Context } from '@deepseek-ai/cordis'
import type { JobHandle, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry, { type Config as JobsConfig } from '@deepseek-ai/dsh-jobs-local'
import type { RuntimePolicy, RuntimeResource } from '@deepseek-ai/dsh-runtime-governor'
import { describe, expect, it, vi } from 'vitest'

/** Build a policy with the fields the runtime governor provides to managed resources. */
function governorPolicy(overrides: Partial<RuntimePolicy> = {}): RuntimePolicy {
  return {
    mode: 'balanced',
    cacheMultiplier: 1,
    jobConcurrency: 10,
    jobOutputBytes: 128 * 1024,
    jobTotalOutputBytes: 4 * 1024 * 1024,
    jobRetentionMs: 30 * 60_000,
    sessionCacheIdleMs: 10 * 60_000,
    gcIntervalMs: 3 * 60_000,
    concurrencyPenalty: 0,
    ...overrides,
  }
}

/** Provide a controllable runtime governor service matching the methods jobs-local calls. */
function installGovernor(ctx: Context, initial: RuntimePolicy = governorPolicy()) {
  let policy = initial
  let registered: RuntimeResource | undefined
  const unregister = vi.fn<() => void>()
  const registerResource = vi.fn((resource: RuntimeResource): (() => void) => {
    registered = resource
    return () => {
      unregister()
      if (registered === resource) registered = undefined
    }
  })
  const remove = ctx.provide('runtimeGovernor', {
    registerResource,
    jobConcurrencyLimit: (configured: number): number =>
      Math.max(1, Math.min(configured, policy.jobConcurrency) - policy.concurrencyPenalty),
    jobOutputBytesLimit: (configured: number): number =>
      Math.max(1, Math.min(configured, policy.jobOutputBytes)),
    jobTotalOutputBytesLimit: (): number => policy.jobTotalOutputBytes,
    scaleCacheBytes: (configured: number): number =>
      Math.max(1, Math.floor(configured * policy.cacheMultiplier)),
    policy: () => policy,
  } as never)
  return {
    remove,
    registerResource,
    unregister,
    resource: () => {
      if (registered === undefined) throw new Error('jobs resource is not registered')
      return registered
    },
    policy: () => policy,
    setPolicy: (next: RuntimePolicy) => { policy = next },
  }
}

interface ProducerFixture {
  readonly spec: JobSpec
  readonly handle: () => JobHandle
  readonly settle: (outcome: JobOutcome) => void
}

/** A controllable producer with one running job and a settlement function. */
function producer(label = 'work'): ProducerFixture {
  let settle!: (outcome: JobOutcome) => void
  let started: JobHandle | undefined
  const done = new Promise<JobOutcome>((resolve) => { settle = resolve })
  const spec: JobSpec = {
    kind: 'bash',
    label,
    run: (job) => {
      started = job
      return {
        cancel() {},
        done,
      }
    },
  }
  return {
    spec,
    handle: () => {
      if (started === undefined) throw new Error('producer not started')
      return started
    },
    settle,
  }
}

/** Let the settlement continuation (a done.then) run. */
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

async function createRegistry(config: JobsConfig = {}) {
  const ctx = new Context()
  const fiber = await ctx.plugin(LocalJobRegistry, config)
  ctx.jobs.attachController('test-controller')
  return { ctx, fiber }
}

async function governedRegistry(config: JobsConfig = {}, policy: RuntimePolicy = governorPolicy()) {
  const registry = await createRegistry(config)
  const governor = installGovernor(registry.ctx, policy)
  await vi.waitFor(() => { expect(governor.registerResource).toHaveBeenCalledOnce() })
  return { ...registry, governor }
}

describe('LocalJobRegistry runtime governor integration', () => {
  it('registers its resource when the governor loads later and unregisters on disposal', async () => {
    const { ctx, fiber } = await createRegistry()
    expect(ctx.get('runtimeGovernor')).toBeUndefined()
    const governor = installGovernor(ctx)
    await vi.waitFor(() => { expect(governor.registerResource).toHaveBeenCalledOnce() })
    expect(governor.resource()).toMatchObject({ id: 'jobs', kind: 'buffer' })

    await fiber.dispose()
    expect(governor.unregister).toHaveBeenCalledOnce()
    governor.remove()
  })

  it('keeps configured concurrency and ring caps unchanged without a governor', async () => {
    const { ctx } = await createRegistry({ maxConcurrentJobsPerOwner: 2, retainBytes: 8, settledRetainBytes: 4 })
    expect(ctx.get('runtimeGovernor')).toBeUndefined()

    const first = producer('first')
    const second = producer('second')
    const firstId = ctx.jobs.start(first.spec)
    const secondId = ctx.jobs.start(second.spec)
    expect(() => ctx.jobs.start(producer('third').spec)).toThrow('background job limit reached for this owner (limit: 2)')

    first.handle().append('aaaa')
    first.handle().append('bbbb')
    first.handle().append('cccc')
    expect(ctx.jobs.readAt(firstId, 0)).toMatchObject({
      lossy: true,
      chunks: [{ at: 4, text: 'bbbb' }, { at: 8, text: 'cccc' }],
    })

    first.settle({ status: 'completed' })
    await tick()
    expect(ctx.jobs.get(firstId).output).toEqual({ total: 12, earliest: 4 })
    ctx.jobs.read(firstId)
    expect(ctx.jobs.get(firstId).output).toEqual({ total: 12, earliest: 8 })

    const third = producer('third')
    const thirdId = ctx.jobs.start(third.spec)
    third.handle().append('zzzz')
    third.settle({ status: 'completed' })
    await tick()
    expect(ctx.jobs.list().map(job => job.id)).toEqual([firstId, secondId, thirdId])
  })

  it('applies the governor concurrency limit on each start and restores the base limit on unload', async () => {
    const { ctx } = await createRegistry({ maxConcurrentJobsPerOwner: 5 })
    const governor = installGovernor(ctx, governorPolicy({ jobConcurrency: 2 }))
    await vi.waitFor(() => { expect(governor.registerResource).toHaveBeenCalledOnce() })

    const first = producer('first')
    const second = producer('second')
    const blocked = producer('blocked')
    ctx.jobs.start(first.spec)
    ctx.jobs.start(second.spec)
    expect(() => ctx.jobs.start(blocked.spec)).toThrow('background job limit reached for this owner (limit: 2)')
    expect(() => ctx.jobs.start(blocked.spec))
      .toThrow(expect.objectContaining({ name: 'JobError', code: 'JOB_LIMIT_REACHED' }))

    governor.setPolicy(governorPolicy({ jobConcurrency: 1 }))
    expect(() => ctx.jobs.start(blocked.spec)).toThrow('(limit: 1)')

    governor.remove()
    await vi.waitFor(() => { expect(ctx.get('runtimeGovernor')).toBeUndefined() })
    expect(() => ctx.jobs.start(blocked.spec)).not.toThrow()
  })

  it('caps the default live ring at the balanced 128KiB job output budget', async () => {
    const { ctx } = await governedRegistry()
    const job = producer()
    const id = ctx.jobs.start(job.spec)
    job.handle().append('a'.repeat(150 * 1024))
    expect(ctx.jobs.get(id).output).toEqual({ total: 150 * 1024, earliest: 22 * 1024 })
  })

  it('applies governor live and settled ring caps on each ring operation', async () => {
    const { ctx, governor } = await governedRegistry(
      { retainBytes: 100, settledRetainBytes: 20 },
      governorPolicy({ jobOutputBytes: 60, cacheMultiplier: 0.6 }),
    )

    const scaled = producer('scaled')
    const scaledId = ctx.jobs.start(scaled.spec)
    scaled.handle().append('a'.repeat(70))
    expect(ctx.jobs.get(scaledId).output).toEqual({ total: 70, earliest: 10 })

    governor.setPolicy(governorPolicy({ jobOutputBytes: 50, cacheMultiplier: 0.5 }))
    scaled.handle().append('b'.repeat(10))
    expect(ctx.jobs.get(scaledId).output).toEqual({ total: 80, earliest: 70 })
    scaled.settle({ status: 'completed' })
    await tick()
    expect(ctx.jobs.get(scaledId).output).toEqual({ total: 80, earliest: 70 })
    ctx.jobs.read(scaledId)
    expect(ctx.jobs.get(scaledId).output).toEqual({ total: 80, earliest: 70 })

    const consumed = producer('consumed')
    const consumedId = ctx.jobs.start(consumed.spec)
    consumed.handle().append('c'.repeat(50))
    consumed.settle({ status: 'completed' })
    await tick()
    expect(ctx.jobs.get(consumedId).output).toEqual({ total: 50, earliest: 0 })
    ctx.jobs.read(consumedId)
    expect(ctx.jobs.get(consumedId).output).toEqual({ total: 50, earliest: 40 })
    expect(ctx.jobs.readAt(consumedId, 0).chunks).toEqual([
      { at: 40, text: 'c'.repeat(10), gapBefore: true },
    ])

    governor.setPolicy(governorPolicy({ jobOutputBytes: 1_000_000, cacheMultiplier: 0.5 }))
    const expanded = producer('expanded')
    const expandedId = ctx.jobs.start(expanded.spec)
    expanded.handle().append('d'.repeat(150))
    expect(ctx.jobs.get(expandedId).output).toEqual({ total: 150, earliest: 50 })
  })

  it('trims active and settled rings when the governor applies a policy', async () => {
    const { ctx, governor } = await governedRegistry({ retainBytes: 100, settledRetainBytes: 20 })

    const active = producer('active')
    const activeId = ctx.jobs.start(active.spec)
    active.handle().append('a'.repeat(100))

    const consumed = producer('consumed')
    const consumedId = ctx.jobs.start(consumed.spec)
    consumed.handle().append('b'.repeat(100))
    ctx.jobs.read(consumedId)
    consumed.settle({ status: 'completed' })

    const unconsumed = producer('unconsumed')
    const unconsumedId = ctx.jobs.start(unconsumed.spec)
    unconsumed.handle().append('c'.repeat(100))
    unconsumed.settle({ status: 'completed' })
    await tick()

    expect(ctx.jobs.get(activeId).output).toEqual({ total: 100, earliest: 0 })
    expect(ctx.jobs.get(consumedId).output).toEqual({ total: 100, earliest: 80 })
    expect(ctx.jobs.get(unconsumedId).output).toEqual({ total: 100, earliest: 0 })

    const policy = governorPolicy({ jobOutputBytes: 60, cacheMultiplier: 0.6 })
    governor.setPolicy(policy)
    governor.resource().applyPolicy(policy)

    expect(ctx.jobs.get(activeId).output).toEqual({ total: 100, earliest: 40 })
    expect(ctx.jobs.get(consumedId).output).toEqual({ total: 100, earliest: 88 })
    expect(ctx.jobs.get(unconsumedId).output).toEqual({ total: 100, earliest: 0 })

    ctx.jobs.read(unconsumedId)
    expect(ctx.jobs.get(unconsumedId).output).toEqual({ total: 100, earliest: 88 })
  })

  it('evicts oldest settled jobs when appends exceed the total output budget and keeps active work', async () => {
    const { ctx, governor } = await governedRegistry(
      { retainBytes: 100, settledRetainBytes: 100 },
      governorPolicy({ jobTotalOutputBytes: 100 }),
    )
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000)
      const oldest = producer('oldest')
      const oldestId = ctx.jobs.start(oldest.spec)
      oldest.handle().append('a'.repeat(40))
      oldest.settle({ status: 'completed' })
      await tick()

      now.mockReturnValue(2_000)
      const middle = producer('middle')
      const middleId = ctx.jobs.start(middle.spec)
      middle.handle().append('b'.repeat(40))
      middle.settle({ status: 'completed' })
      await tick()
      expect(ctx.jobs.list().map(job => job.id)).toEqual([oldestId, middleId])

      const active = producer('active')
      const activeId = ctx.jobs.start(active.spec)
      active.handle().append('c'.repeat(40))
      expect(ctx.jobs.list().map(job => job.id)).toEqual([middleId, activeId])
      expect(ctx.jobs.get(activeId).output).toEqual({ total: 40, earliest: 0 })

      active.handle().append('d'.repeat(40))
      expect(ctx.jobs.list().map(job => job.id)).toEqual([activeId])
      expect(ctx.jobs.get(activeId).output).toEqual({ total: 80, earliest: 0 })

      const tight = governorPolicy({ jobTotalOutputBytes: 40 })
      governor.setPolicy(tight)
      governor.resource().applyPolicy(tight)
      expect(ctx.jobs.list().map(job => job.id)).toEqual([activeId])
      expect(ctx.jobs.get(activeId).output).toEqual({ total: 80, earliest: 0 })

      active.settle({ status: 'completed' })
      await tick()
      expect(ctx.jobs.list()).toEqual([])
    } finally {
      now.mockRestore()
    }
  })

  it('evicts oldest settled jobs when applyPolicy lowers the total output budget', async () => {
    const { ctx, governor } = await governedRegistry(
      { retainBytes: 100, settledRetainBytes: 100 },
      governorPolicy({ jobTotalOutputBytes: 1_000 }),
    )
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000)
      const first = producer('first')
      const firstId = ctx.jobs.start(first.spec)
      first.handle().append('a'.repeat(40))
      first.settle({ status: 'completed' })
      await tick()

      now.mockReturnValue(2_000)
      const second = producer('second')
      const secondId = ctx.jobs.start(second.spec)
      second.handle().append('b'.repeat(40))
      second.settle({ status: 'completed' })
      await tick()

      const active = producer('active')
      const activeId = ctx.jobs.start(active.spec)
      active.handle().append('c'.repeat(40))
      expect(ctx.jobs.list().map(job => job.id)).toEqual([firstId, secondId, activeId])

      const policy = governorPolicy({ jobTotalOutputBytes: 80 })
      governor.setPolicy(policy)
      governor.resource().applyPolicy(policy)
      expect(ctx.jobs.list().map(job => job.id)).toEqual([secondId, activeId])
      expect(ctx.jobs.get(activeId).output).toEqual({ total: 40, earliest: 0 })
    } finally {
      now.mockRestore()
    }
  })

  it('reports entries, pinned jobs, and retained ring bytes through the resource', async () => {
    const { ctx, governor } = await governedRegistry({ retainBytes: 100 })

    const running = producer('running')
    ctx.jobs.start(running.spec)
    running.handle().append('abcde')

    const stopping = producer('stopping')
    const stoppingId = ctx.jobs.start(stopping.spec)
    stopping.handle().append('12')
    ctx.jobs.kill(stoppingId)

    const settled = producer('settled')
    const settledId = ctx.jobs.start(settled.spec)
    settled.handle().append('1234567')
    settled.settle({ status: 'completed' })
    await tick()
    expect(ctx.jobs.get(settledId).status).toBe('completed')

    expect(governor.resource().stats()).toEqual({
      id: 'jobs',
      kind: 'buffer',
      entries: 3,
      pinned: 2,
      bytes: 14,
    })
  })

  it('sweeps settled jobs past the completion-retention window, returns the evicted count, and keeps active jobs', async () => {
    const { ctx, governor } = await governedRegistry({}, governorPolicy({ jobRetentionMs: 1_000 }))
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000_000)
      const expired = producer('expired')
      const expiredId = ctx.jobs.start(expired.spec)
      expired.settle({ status: 'completed' })
      await tick()

      now.mockReturnValue(1_002_000)
      const fresh = producer('fresh')
      const freshId = ctx.jobs.start(fresh.spec)
      fresh.settle({ status: 'completed' })
      await tick()

      const active = producer('active')
      const activeId = ctx.jobs.start(active.spec)

      const resource = governor.resource()
      const policy = governor.policy()
      expect(resource.sweep(1_000_999, policy)).toBe(0)
      expect(ctx.jobs.list().map(job => job.id)).toEqual([expiredId, freshId, activeId])

      expect(resource.sweep(1_001_000, policy)).toBe(1)
      expect(ctx.jobs.list().map(job => job.id)).toEqual([freshId, activeId])

      expect(resource.sweep(1_003_000, policy)).toBe(1)
      expect(ctx.jobs.list().map(job => job.id)).toEqual([activeId])
    } finally {
      now.mockRestore()
    }
  })

  it('drops every settled job on clear, returns the evicted count, and preserves active work', async () => {
    const { ctx, governor } = await governedRegistry()

    const consumed = producer('consumed')
    ctx.jobs.start(consumed.spec)
    consumed.handle().append('a')
    // The settled record keeps its shape regardless of consumption or result state.
    consumed.settle({ status: 'completed' })

    const unconsumed = producer('unconsumed')
    ctx.jobs.start(unconsumed.spec)
    unconsumed.handle().append('bb')
    unconsumed.settle({ status: 'completed' })

    const pendingResult = producer('pending-result')
    ctx.jobs.start(pendingResult.spec)
    pendingResult.handle().append('c')
    pendingResult.settle({ status: 'completed', result: 'answer' })

    const deliveredResult = producer('delivered-result')
    const deliveredResultId = ctx.jobs.start(deliveredResult.spec)
    deliveredResult.settle({ status: 'completed', result: 'sent' })

    const running = producer('running')
    const runningId = ctx.jobs.start(running.spec)
    running.handle().append('run')

    const stopping = producer('stopping')
    const stoppingId = ctx.jobs.start(stopping.spec)
    stopping.handle().append('stop')
    ctx.jobs.kill(stoppingId)
    await tick()
    expect(ctx.jobs.read(deliveredResultId).result).toBe('sent')
    expect(ctx.jobs.list()).toHaveLength(6)

    const resource = governor.resource()
    expect(resource.clear()).toBe(4)
    expect(ctx.jobs.list().map(job => job.id)).toEqual([runningId, stoppingId])
    expect(ctx.jobs.get(runningId).status).toBe('running')
    expect(ctx.jobs.get(stoppingId).status).toBe('stopping')
  })

  it('contains removed-event listener failures while clearing settled jobs', async () => {
    const { ctx, governor } = await governedRegistry()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type === 'removed') throw new Error('observer boom')
    })
    const first = producer('first')
    ctx.jobs.start(first.spec)
    first.settle({ status: 'completed' })
    const second = producer('second')
    ctx.jobs.start(second.spec)
    second.settle({ status: 'completed' })
    await tick()

    let evicted = 0
    expect(() => { evicted = governor.resource().clear() }).not.toThrow()
    expect(evicted).toBe(2)
    expect(ctx.jobs.list()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('observer boom'))
    warn.mockRestore()
  })
})
