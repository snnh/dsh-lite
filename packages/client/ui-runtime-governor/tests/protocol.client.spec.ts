import { describe, expect, it } from 'vitest'
import {
  parseCancelJobResult, parseRuntimeSnapshot, RUNTIME_GOVERNOR_CANCEL_JOB, RUNTIME_GOVERNOR_CHANNEL,
  RUNTIME_GOVERNOR_SNAPSHOT, type RuntimeSnapshot,
} from '../src/client/protocol.ts'

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    collectedAt: 1_700_000_000_000,
    mode: 'balanced',
    policy: {
      mode: 'balanced',
      cacheMultiplier: 1,
      jobConcurrency: 4,
      jobOutputBytes: 128 * 1024,
      jobTotalOutputBytes: 4 * 1024 * 1024,
      jobRetentionMs: 600_000,
      sessionCacheIdleMs: 1_800_000,
      gcIntervalMs: 60_000,
      concurrencyPenalty: 0,
    },
    memory: {
      rssBytes: 512 * 1024 * 1024,
      heapTotalBytes: 256 * 1024 * 1024,
      heapUsedBytes: 128 * 1024 * 1024,
      externalBytes: 16 * 1024 * 1024,
      arrayBufferBytes: 8 * 1024 * 1024,
      heapLimitBytes: 4096 * 1024 * 1024,
    },
    budget: { enabled: true, limitBytes: 2048 * 1024 * 1024, stage: 'normal', concurrencyPenalty: 0 },
    watchdog: { thresholdBytes: 1536 * 1024 * 1024, triggered: false },
    gc: { available: true, lastAt: 1_700_000_000_000 },
    resources: [{ id: 'session-cache', kind: 'cache', entries: 3, pinned: 1, bytes: 4096 }],
    jobs: {
      active: [{ id: 'job-1', owner: 'owner-1', kind: 'bash', label: 'pnpm test', status: 'running', startedAt: 10, progress: '50%' }],
      activeCount: 1,
    },
    llm: { active: 1, byProvider: [{ provider: 'deepseek', active: 1 }] },
    turns: { samples: 4, p50Ms: 100, p95Ms: 900 },
    cacheIdleMs: 1_800_000,
    ...overrides,
  }
}

describe('runtime governor client protocol', () => {
  it('duplicates the Host channel constants', () => {
    expect(RUNTIME_GOVERNOR_CHANNEL).toBe('/runtime-governor')
    expect(RUNTIME_GOVERNOR_SNAPSHOT).toBe('snapshot')
    expect(RUNTIME_GOVERNOR_CANCEL_JOB).toBe('cancel-job')
  })

  it('accepts a complete snapshot and optional fields', () => {
    const valid = snapshot({
      memory: { ...snapshot().memory, constrainedMemoryBytes: 1024 },
      budget: { enabled: false, stage: 'reduced', concurrencyPenalty: 2, overSince: 5 },
      watchdog: { thresholdBytes: 0, triggered: true, lastWarningAt: 7 },
      gc: { available: false, reason: 'unavailable' },
      jobs: { active: [], activeCount: 0 },
      llm: { active: 0, byProvider: [] },
      turns: { samples: 0 },
    })
    expect(isSnapshot(parseRuntimeSnapshot(valid))).toBe(true)
  })

  it('rejects malformed snapshots and non-objects', () => {
    expect(parseRuntimeSnapshot(null)).toBeUndefined()
    expect(parseRuntimeSnapshot('snapshot')).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ mode: 'turbo' as never }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ collectedAt: Number.NaN }))).toBeUndefined()
    expect(parseRuntimeSnapshot({ ...snapshot(), resources: {} })).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({
      jobs: { activeCount: 1, active: [{ ...snapshot().jobs.active[0]!, status: 'unknown' as never }] },
    }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ policy: { ...snapshot().policy, jobConcurrency: Number.POSITIVE_INFINITY } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ policy: { ...snapshot().policy, jobOutputBytes: 'big' as never } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ policy: { ...snapshot().policy, jobTotalOutputBytes: Number.NaN } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ memory: { ...snapshot().memory, constrainedMemoryBytes: 'x' as never } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ budget: { ...snapshot().budget, stage: 'panic' as never } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ watchdog: { ...snapshot().watchdog, lastWarningAt: 'x' as never } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ gc: { ...snapshot().gc, reason: 1 as never } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ llm: { active: 0, byProvider: [{ provider: 1 as never, active: 0 }] } }))).toBeUndefined()
    expect(parseRuntimeSnapshot(snapshot({ turns: { samples: 1, p95Ms: 'slow' as never } }))).toBeUndefined()
  })

  it('validates cancellation results', () => {
    const valid = { outcome: 'requested', snapshot: snapshot() }
    expect(parseCancelJobResult(valid)).toEqual(valid)
    expect(parseCancelJobResult({ outcome: 'already-finished', snapshot: snapshot() })).toBeDefined()
    expect(parseCancelJobResult({ outcome: 'queued', snapshot: snapshot() })).toBeUndefined()
    expect(parseCancelJobResult({ outcome: 'requested', snapshot: { ...snapshot(), mode: 'x' } })).toBeUndefined()
    expect(parseCancelJobResult(null)).toBeUndefined()
  })
})

function isSnapshot(value: RuntimeSnapshot | undefined): value is RuntimeSnapshot {
  return value !== undefined
}
