import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionRpcResult, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createRuntimeMonitor, RUNTIME_GOVERNOR_POLL_INTERVAL_MS, type RuntimeMonitor } from '../src/client/monitor.ts'
import {
  RUNTIME_GOVERNOR_CANCEL_JOB, RUNTIME_GOVERNOR_CHANNEL, RUNTIME_GOVERNOR_SNAPSHOT, type RuntimeSnapshot,
} from '../src/client/protocol.ts'

type Call = (channel: string, method: string, payload: unknown, signal?: AbortSignal) => Promise<ConnectionRpcResult<unknown>>

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    collectedAt: 1_700_000_000_000,
    mode: 'balanced',
    policy: {
      mode: 'balanced', cacheMultiplier: 1, jobConcurrency: 4, jobOutputBytes: 128 * 1024,
      jobTotalOutputBytes: 4 * 1024 * 1024, jobRetentionMs: 600_000,
      sessionCacheIdleMs: 1_800_000, gcIntervalMs: 60_000, concurrencyPenalty: 0,
    },
    memory: {
      rssBytes: 512 * 1024 * 1024, heapTotalBytes: 256 * 1024 * 1024, heapUsedBytes: 128 * 1024 * 1024,
      externalBytes: 16 * 1024 * 1024, arrayBufferBytes: 8 * 1024 * 1024, heapLimitBytes: 4096 * 1024 * 1024,
    },
    budget: { enabled: true, limitBytes: 2048 * 1024 * 1024, stage: 'normal', concurrencyPenalty: 0 },
    watchdog: { thresholdBytes: 1536 * 1024 * 1024, triggered: false },
    gc: { available: true },
    resources: [{ id: 'cache', kind: 'cache', entries: 2, pinned: 0, bytes: 1024 }],
    jobs: {
      active: [{ id: 'job-1', owner: 'owner-1', kind: 'bash', label: 'pnpm test', status: 'running', startedAt: 10 }],
      activeCount: 1,
    },
    llm: { active: 0, byProvider: [] },
    turns: { samples: 2, p50Ms: 100, p95Ms: 500 },
    cacheIdleMs: 1_800_000,
    ...overrides,
  }
}

const monitors: RuntimeMonitor[] = []

afterEach(() => {
  for (const monitor of monitors.splice(0)) monitor.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function bench(initial: ConnectionState | undefined = 'connected') {
  const state = createSnapshotStore<ConnectionState | undefined>(initial)
  const calls: { channel: string; method: string; payload: unknown; signal: AbortSignal | undefined }[] = []
  const call = vi.fn<Call>(async (channel, method, payload, signal) => {
    calls.push({ channel, method, payload, signal })
    return { ok: true, value: snapshot() }
  })
  const monitor = createRuntimeMonitor({ state, rpc: { call } })
  monitors.push(monitor)
  return { state, call, calls, monitor }
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('runtime governor monitor', () => {
  it('polls immediately on attach, repeats every 2000 ms, and stops on detach', async () => {
    vi.useFakeTimers()
    const { monitor, call, calls } = bench()
    const detach = monitor.attach()
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    expect(calls[0]).toMatchObject({ channel: RUNTIME_GOVERNOR_CHANNEL, method: RUNTIME_GOVERNOR_SNAPSHOT, payload: {} })
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal)
    expect(monitor.state.getSnapshot().status).toBe('ready')
    expect(monitor.state.getSnapshot().snapshot).toEqual(snapshot())
    expect(monitor.state.getSnapshot().updatedAt).toBeTypeOf('number')
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    detach()
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS * 2)
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('reference-counts multiple panel attachments', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    const first = monitor.attach()
    await settle()
    const second = monitor.attach()
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    first()
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    second()
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS * 2)
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('pausing aborts the in-flight call and resuming polls immediately', async () => {
    vi.useFakeTimers()
    const { monitor, calls, call } = bench()
    call.mockImplementation((channel, method, payload, signal) => {
      calls.push({ channel, method, payload, signal })
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    })
    const detach = monitor.attach()
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    monitor.setLive(false)
    expect(calls[0]?.signal?.aborted).toBe(true)
    expect(monitor.state.getSnapshot()).toMatchObject({ live: false, status: 'paused', cancelling: [] })
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    monitor.setLive(true)
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    detach()
    expect(calls[1]?.signal?.aborted).toBe(true)
  })

  it('stops on disconnect, reports offline, and polls again after reconnect', async () => {
    vi.useFakeTimers()
    const { monitor, state, call } = bench()
    const detach = monitor.attach()
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    state.set('disconnected')
    await settle()
    expect(monitor.state.getSnapshot().status).toBe('offline')
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    state.set('connected')
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    expect(monitor.state.getSnapshot().status).toBe('ready')
    detach()
  })

  it('keeps initial state quiet while disconnected and without attachments', async () => {
    vi.useFakeTimers()
    const { monitor, state, call } = bench()
    state.set(undefined)
    const detach = monitor.attach()
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    expect(call).not.toHaveBeenCalled()
    expect(monitor.state.getSnapshot().status).toBe('offline')
    state.set('connecting')
    await settle()
    expect(monitor.state.getSnapshot().status).toBe('offline')
    state.set('connected')
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    monitor.setLive(false)
    state.set('disconnected')
    await settle()
    expect(monitor.state.getSnapshot().status).toBe('paused')
    detach()
  })

  it('classifies forbidden, failed, invalid, and transport errors, then clears them on success', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    const forbidden: ConnectionRpcResult<unknown> = {
      ok: false, error: { code: 'runtime-governor/forbidden', message: 'no', details: {} },
    }
    call.mockResolvedValueOnce(forbidden)
    const detach = monitor.attach()
    await settle()
    expect(monitor.state.getSnapshot()).toMatchObject({
      status: 'error', error: 'forbidden', errorCode: 'runtime-governor/forbidden',
    })
    call.mockResolvedValueOnce({ ok: false, error: { code: 'runtime-governor/request-failed', message: 'boom', details: {} } })
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(monitor.state.getSnapshot()).toMatchObject({
      status: 'error', error: 'failed', errorCode: 'runtime-governor/request-failed',
    })
    call.mockResolvedValueOnce({ ok: true, value: { broken: true } })
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(monitor.state.getSnapshot()).toMatchObject({ status: 'error', error: 'invalid', errorCode: undefined })
    call.mockRejectedValueOnce(new Error('transport down'))
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(monitor.state.getSnapshot()).toMatchObject({ status: 'error', error: 'failed', errorCode: undefined })
    call.mockResolvedValueOnce({ ok: true, value: snapshot() })
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
    await settle()
    expect(monitor.state.getSnapshot()).toMatchObject({
      status: 'ready', error: undefined, errorCode: undefined, snapshot: snapshot(),
    })
    detach()
  })

  it('refreshes immediately while eligible and ignores refresh while paused', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    const detach = monitor.attach()
    await settle()
    expect(call).toHaveBeenCalledTimes(1)
    monitor.refresh()
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    monitor.setLive(false)
    monitor.refresh()
    await settle()
    expect(call).toHaveBeenCalledTimes(2)
    detach()
  })

  it('cancels a job with id and owner, applies the returned snapshot, and ignores duplicate clicks', async () => {
    vi.useFakeTimers()
    const { monitor, call, calls } = bench()
    const refreshed = snapshot({ collectedAt: 2, jobs: { active: [], activeCount: 0 } })
    call.mockImplementation(async (channel, method, payload) => {
      calls.push({ channel, method, payload, signal: undefined })
      if (method === RUNTIME_GOVERNOR_CANCEL_JOB) return { ok: true, value: { outcome: 'requested', snapshot: refreshed } }
      return { ok: true, value: snapshot() }
    })
    const detach = monitor.attach()
    await settle()
    let release: (value: ConnectionRpcResult<unknown>) => void = () => {}
    call.mockImplementationOnce(async (channel, method, payload) => {
      calls.push({ channel, method, payload, signal: undefined })
      return new Promise<ConnectionRpcResult<unknown>>((resolve) => { release = resolve })
    })
    const pending = monitor.cancelJob({ id: 'job-1', owner: 'owner-1' })
    expect(monitor.state.getSnapshot().cancelling).toEqual(['job-1'])
    await expect(monitor.cancelJob({ id: 'job-1', owner: 'owner-1' })).resolves.toBe(false)
    expect(call).toHaveBeenCalledTimes(2)
    const cancelCall = calls.at(-1)
    expect(cancelCall).toMatchObject({ channel: RUNTIME_GOVERNOR_CHANNEL, method: RUNTIME_GOVERNOR_CANCEL_JOB, payload: { id: 'job-1', owner: 'owner-1' } })
    release({ ok: true, value: { outcome: 'requested', snapshot: refreshed } })
    await expect(pending).resolves.toBe(true)
    expect(monitor.state.getSnapshot().snapshot).toEqual(refreshed)
    expect(monitor.state.getSnapshot().cancelling).toEqual([])
    expect(monitor.state.getSnapshot().cancelOutcome).toEqual({ jobId: 'job-1', outcome: 'requested' })
    await expect(monitor.cancelJob({ id: 'job-2' })).resolves.toBe(true)
    expect(calls.at(-1)?.payload).toEqual({ id: 'job-2' })
    detach()
  })

  it('reports cancellation failures without losing the last snapshot', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    const detach = monitor.attach()
    await settle()
    call.mockResolvedValueOnce({ ok: false, error: { code: 'runtime-governor/job-not-found', message: 'missing', details: {} } })
    await expect(monitor.cancelJob({ id: 'job-1' })).resolves.toBe(false)
    expect(monitor.state.getSnapshot().cancelFailure).toEqual({ jobId: 'job-1', code: 'runtime-governor/job-not-found' })
    expect(monitor.state.getSnapshot().snapshot).toEqual(snapshot())
    call.mockResolvedValueOnce({ ok: true, value: { outcome: 'requested', snapshot: { bad: true } } })
    await expect(monitor.cancelJob({ id: 'job-1' })).resolves.toBe(false)
    expect(monitor.state.getSnapshot().cancelFailure).toEqual({ jobId: 'job-1', code: undefined })
    call.mockRejectedValueOnce(new Error('transport'))
    await expect(monitor.cancelJob({ id: 'job-1' })).resolves.toBe(false)
    expect(monitor.state.getSnapshot().cancelFailure).toEqual({ jobId: 'job-1', code: undefined })
    expect(monitor.state.getSnapshot().cancelling).toEqual([])
    detach()
  })

  it('aborts a pending cancellation on unmount and prevents a stale poll from overwriting a cancel result', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    const refreshed = snapshot({ collectedAt: 2, jobs: { active: [], activeCount: 0 } })
    const detach = monitor.attach()
    await settle()
    let releasePoll: (value: ConnectionRpcResult<unknown>) => void = () => {}
    let pollSignal: AbortSignal | undefined
    call.mockImplementationOnce((_channel, _method, _payload, signal) => {
      pollSignal = signal
      return new Promise<ConnectionRpcResult<unknown>>((resolve) => { releasePoll = resolve })
    })
    monitor.refresh()
    await settle()
    call.mockResolvedValueOnce({ ok: true, value: { outcome: 'already-finished', snapshot: refreshed } })
    await expect(monitor.cancelJob({ id: 'job-1' })).resolves.toBe(true)
    releasePoll({ ok: true, value: snapshot({ collectedAt: 1 }) })
    await settle()
    expect(monitor.state.getSnapshot().snapshot).toEqual(refreshed)
    expect(pollSignal?.aborted).toBe(false)
    let cancelSignal: AbortSignal | undefined
    call.mockImplementationOnce((_channel, _method, _payload, signal) => {
      cancelSignal = signal
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    })
    const pending = monitor.cancelJob({ id: 'job-2' })
    detach()
    expect(cancelSignal?.aborted).toBe(true)
    await expect(pending).resolves.toBe(false)
    expect(monitor.state.getSnapshot().cancelling).toEqual([])
  })

  it('disposes cleanly and rejects late work after disposal', async () => {
    vi.useFakeTimers()
    const { monitor, call } = bench()
    monitor.attach()
    await settle()
    monitor.dispose()
    monitor.dispose()
    await expect(monitor.cancelJob({ id: 'job-1' })).resolves.toBe(false)
    monitor.setLive(false)
    monitor.setLive(true)
    monitor.refresh()
    const detach = monitor.attach()
    detach()
    await vi.advanceTimersByTimeAsync(RUNTIME_GOVERNOR_POLL_INTERVAL_MS * 2)
    expect(call).toHaveBeenCalledTimes(1)
  })
})
