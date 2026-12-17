/** Runtime governor policy, resource registry, budget, and watchdog behavior. */

import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import RuntimeGovernor from '@deepseek-ai/dsh-runtime-governor'
import type { RuntimeResource, RuntimeResourceStats, RuntimeSnapshot } from '@deepseek-ai/dsh-runtime-governor'
import type { ConnectionRpcHandler } from '@deepseek-ai/dsh-client-connection'
import {
  buildRuntimePolicy,
  createGcTrigger,
  MODE_POLICIES,
  percentile,
  resolveSessionCacheIdleMs,
} from '@deepseek-ai/dsh-runtime-governor'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

const MIB = 1024 * 1024

function memoryUsage(rssMb: number): NodeJS.MemoryUsage {
  return {
    rss: rssMb * MIB,
    heapTotal: 100 * MIB,
    heapUsed: 80 * MIB,
    external: 10 * MIB,
    arrayBuffers: 5 * MIB,
  }
}

function fakeResource(id = 'fake'): RuntimeResource & {
  applyPolicy: ReturnType<typeof vi.fn<RuntimeResource['applyPolicy']>>
  sweep: ReturnType<typeof vi.fn<RuntimeResource['sweep']>>
  clear: ReturnType<typeof vi.fn<RuntimeResource['clear']>>
} {
  const stats: RuntimeResourceStats = { id, kind: 'cache', entries: 2, pinned: 1, bytes: 128 }
  return {
    id,
    kind: 'cache',
    stats: () => stats,
    applyPolicy: vi.fn<RuntimeResource['applyPolicy']>(),
    sweep: vi.fn<RuntimeResource['sweep']>(() => 0),
    clear: vi.fn<RuntimeResource['clear']>(() => 0),
  }
}

async function mount(config: Record<string, unknown> = {}): Promise<{ ctx: Context; governor: RuntimeGovernor }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(RuntimeGovernor, config)
  return { ctx, governor: ctx.runtimeGovernor }
}

it('resolves mode policies, idle overrides, and percentiles', () => {
  expect(MODE_POLICIES.performance.cacheMultiplier).toBe(1.7)
  expect(MODE_POLICIES.memory.jobConcurrency).toBe(1)
  expect(MODE_POLICIES.balanced.jobOutputBytes).toBe(128 * 1024)
  expect(MODE_POLICIES.memory.jobTotalOutputBytes).toBe(2 * 1024 * 1024)
  expect(resolveSessionCacheIdleMs('performance', 20)).toBe(0)
  expect(resolveSessionCacheIdleMs('balanced', 10)).toBe(10 * 60_000)
  expect(resolveSessionCacheIdleMs('balanced', 0)).toBe(0)
  expect(resolveSessionCacheIdleMs('memory', 10)).toBe(3 * 60_000)
  expect(resolveSessionCacheIdleMs('memory', 1)).toBe(60_000)
  expect(resolveSessionCacheIdleMs('memory', 0)).toBe(3 * 60_000)
  expect(buildRuntimePolicy({ mode: 'memory', concurrencyPenalty: 1 })).toMatchObject({
    mode: 'memory',
    cacheMultiplier: 0.6,
    jobConcurrency: 1,
    jobOutputBytes: 64 * 1024,
    jobTotalOutputBytes: 2 * 1024 * 1024,
    concurrencyPenalty: 1,
  })
  expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30)
  expect(percentile([10, 20, 30, 40, 50], 0.95)).toBe(50)
  expect(percentile([], 0.95)).toBeUndefined()
})

it('registers resources, applies mode caps, and exposes stats', async () => {
  const { ctx, governor } = await mount({ mode: 'memory' })
  const resource = fakeResource()
  const dispose = governor.registerResource(resource)
  expect(resource.applyPolicy).toHaveBeenCalledOnce()
  expect(resource.applyPolicy.mock.calls[0]?.[0]).toMatchObject({
    mode: 'memory',
    cacheMultiplier: 0.6,
    jobConcurrency: 1,
  })
  expect(governor.jobConcurrencyLimit(10)).toBe(1)
  expect(governor.jobOutputBytesLimit(1024 * 1024)).toBe(64 * 1024)
  expect(governor.jobTotalOutputBytesLimit()).toBe(2 * 1024 * 1024)
  expect(governor.scaleCacheCapacity(5)).toBe(3)
  expect(governor.scaleCacheBytes(256)).toBe(153)
  expect(governor.snapshot().resources).toEqual([{ id: 'fake', kind: 'cache', entries: 2, pinned: 1, bytes: 128 }])
  expect(() => governor.registerResource(fakeResource())).toThrow('already registered')
  dispose()
  expect(governor.snapshot().resources).toEqual([])
  await ctx.fiber.dispose()
  expect(governor.snapshot().resources).toEqual([])
})

it('applies live volatile mode changes without remounting', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const live = await liveConfig(ctx, RuntimeGovernor, { mode: 'performance' })
  const governor = ctx.runtimeGovernor
  const resource = fakeResource()
  governor.registerResource(resource)
  expect(resource.applyPolicy.mock.calls.at(-1)?.[0]).toMatchObject({ mode: 'performance', cacheMultiplier: 1.7 })
  await live.update({ mode: 'memory', sessionCacheIdleMinutes: 20 })
  expect(governor.policy()).toMatchObject({
    mode: 'memory',
    cacheMultiplier: 0.6,
    sessionCacheIdleMs: 3 * 60_000,
  })
  expect(resource.applyPolicy).toHaveBeenCalledTimes(2)
  expect(resource.applyPolicy.mock.calls.at(-1)?.[0]).toMatchObject({ mode: 'memory', cacheMultiplier: 0.6 })
  await live.update({ jobConcurrency: 6, sessionCacheIdleMinutes: 0 })
  expect(governor.policy()).toMatchObject({ jobConcurrency: 6, sessionCacheIdleMs: 3 * 60_000 })
  expect(governor.jobConcurrencyLimit(4)).toBe(4)
  await live.update({ mode: 'balanced', sessionCacheIdleMinutes: 0 })
  expect(governor.policy().sessionCacheIdleMs).toBe(0)
})

it('escalates the memory budget in two stages and recovers below ninety percent', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const usage = vi.spyOn(process, 'memoryUsage')
  onTestFinished(() => { usage.mockRestore() })
  let rssMb = 600
  usage.mockImplementation(() => memoryUsage(rssMb))
  const { ctx, governor } = await mount({
    mode: 'balanced',
    memoryBudgetEnabled: true,
    memoryBudgetMb: 512,
    rssWatchdogMb: 0,
  })
  onTestFinished(() => ctx.fiber.dispose())
  const resource = fakeResource()
  governor.registerResource(resource)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().budget.stage).toBe('trimmed')
  expect(resource.sweep).toHaveBeenCalled()
  expect(resource.clear).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().budget).toMatchObject({ stage: 'reduced', concurrencyPenalty: 1 })
  expect(resource.clear).toHaveBeenCalledOnce()
  expect(governor.jobConcurrencyLimit(10)).toBe(1)
  rssMb = 400
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().budget).toMatchObject({ stage: 'normal', concurrencyPenalty: 0 })
  expect(governor.jobConcurrencyLimit(10)).toBe(2)
  await ctx.fiber.dispose()
})

it('reports RSS above the watchdog threshold and throttles warnings', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const usage = vi.spyOn(process, 'memoryUsage')
  onTestFinished(() => { usage.mockRestore() })
  let rssMb = 700
  usage.mockImplementation(() => memoryUsage(rssMb))
  const { ctx, governor } = await mount({
    mode: 'balanced',
    memoryBudgetEnabled: false,
    rssWatchdogMb: 512,
  })
  onTestFinished(() => ctx.fiber.dispose())
  await vi.advanceTimersByTimeAsync(60_000)
  const first = governor.snapshot()
  expect(first.watchdog.triggered).toBe(true)
  expect(first.watchdog.lastWarningAt).toBe(Date.now())
  expect(first.gc.lastAt).toBe(Date.now())
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().watchdog.lastWarningAt).toBe(first.watchdog.lastWarningAt)
  rssMb = 400
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().watchdog.triggered).toBe(false)
  await ctx.fiber.dispose()
})

it('sweeps resources on the cleanup cadence and invokes GC at mode cadence', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const usage = vi.spyOn(process, 'memoryUsage')
  onTestFinished(() => { usage.mockRestore() })
  usage.mockImplementation(() => memoryUsage(100))
  const { ctx, governor } = await mount({ mode: 'memory', rssWatchdogMb: 0 })
  onTestFinished(() => ctx.fiber.dispose())
  const resource = fakeResource()
  resource.sweep.mockReturnValueOnce(2).mockReturnValue(0)
  governor.registerResource(resource)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(governor.snapshot().gc.lastAt).toBeUndefined()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(resource.sweep).toHaveBeenCalled()
  expect(governor.snapshot().gc.lastAt).toBe(Date.now())
  await vi.advanceTimersByTimeAsync(60_000)
  expect(governor.snapshot().gc.lastAt).toBe(Date.now())
  await ctx.fiber.dispose()
})

it('provides a full GC trigger in the Node test runtime', () => {
  const trigger = createGcTrigger()
  expect(trigger.available).toBe(true)
  expect(trigger.trigger()).toBe(true)
})

it('serves snapshots and owner-only job cancellation over the RPC channel', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  let handler: ConnectionRpcHandler | undefined
  const kill = vi.fn(() => 'requested' as const)
  ctx.provide('connection', {
    rpc: {
      handle: (_channel: string, registered: ConnectionRpcHandler) => {
        handler = registered
        return () => {}
      },
    },
  } as never)
  ctx.provide('webServer', {} as never)
  ctx.provide('jobs', { kill } as never)
  await ctx.plugin(RuntimeGovernor, { mode: 'performance' })
  expect(handler).toBeTypeOf('function')
  if (handler === undefined) throw new Error('RPC handler was not registered')
  const signal = new AbortController().signal
  const owner = { principal: { kind: 'owner' } } as never
  const guest = { principal: { kind: 'guest' } } as never
  const snapshot = await handler('snapshot', undefined, signal, owner)
  expect(snapshot.ok).toBe(true)
  if (snapshot.ok) expect((snapshot.value as RuntimeSnapshot).mode).toBe('performance')
  await expect(handler('snapshot', undefined, signal, guest)).resolves.toMatchObject({
    ok: false,
    error: { code: 'runtime-governor/forbidden' },
  })
  const cancelled = await handler('cancel-job', { id: 'bash-123', owner: 'sess-1' }, signal, owner)
  expect(cancelled.ok).toBe(true)
  expect(kill).toHaveBeenCalledWith('bash-123', 'sess-1', 'cancelled from the performance panel')
  await expect(handler('unknown', undefined, signal, owner)).resolves.toMatchObject({
    ok: false,
    error: { code: 'runtime-governor/unknown-method' },
  })
  await ctx.fiber.dispose()
})
