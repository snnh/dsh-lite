import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { ConnectionRpcResult, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as applyNode } from '../src/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'
import { RUNTIME_GOVERNOR_CANCEL_JOB, RUNTIME_GOVERNOR_CHANNEL, type GovernorConfig, type RuntimeSnapshot } from '../src/client/protocol.ts'
import type { RuntimeGovernorInjected } from '../src/client/RuntimeGovernorPanel.tsx'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

function snapshot(): RuntimeSnapshot {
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
    resources: [],
    jobs: { active: [{ id: 'job-1', owner: 'owner-1', kind: 'bash', label: 'pnpm test', status: 'running', startedAt: 10 }], activeCount: 1 },
    llm: { active: 0, byProvider: [] },
    turns: { samples: 1, p95Ms: 500 },
    cacheIdleMs: 1_800_000,
  }
}

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: { 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' } },
  } as never, () => null)
  const connectionState = createSnapshotStore<ConnectionState | undefined>('connected')
  const call = vi.fn<(
    channel: string,
    method: string,
    payload: unknown,
    signal: AbortSignal,
  ) => Promise<ConnectionRpcResult<unknown>>>(async () => ({ ok: true, value: snapshot() }))
  const settings = stubConfigForm<GovernorConfig>()
  const config: GovernorConfig = {
    mode: 'balanced', memoryBudgetEnabled: false, memoryBudgetMb: 2048, rssWatchdogMb: 1536,
    sessionCacheIdleMinutes: 10,
  }
  settings.publish({ status: 'ready', value: config, revision: 5, writable: true })
  const getConfigForm = vi.fn(() => settings.scope)
  let unregistered = false
  let definition: SidebarRightTabDefinition | undefined
  const register = vi.fn((next: SidebarRightTabDefinition) => {
    definition = next
    return () => { unregistered = true }
  })
  ctx.provide('connection', { state: connectionState, rpc: { call } } as never)
  ctx.provide('configForms', { get: getConfigForm } as never)
  ctx.provide('sidebarRight', {} as never)
  ctx.provide('sidebarRightTabs', { register } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  ctx.locale.setLocale('zh')
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const entry = ctx.slots.entries('sidebar.right.pane.tab')
    .find(candidate => candidate.options.key === '@deepseek-ai/dsh-client-ui-runtime-governor')
  const face = (entry?.inject as (() => RuntimeGovernorInjected) | undefined)?.()
  return {
    ctx, fiber, call, connectionState, settings, config, getConfigForm, definition, register, entry, face,
    isUnregistered: () => unregistered,
  }
}

describe('ui-runtime-governor browser half', () => {
  it('declares the required services and requests the runtime-governor configuration entry', async () => {
    const { getConfigForm, fiber } = await bench()
    expect(inject).toEqual(['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'connection', 'configForms'])
    expect(getConfigForm).toHaveBeenCalledWith('runtime-governor')
    await fiber.dispose()
  })

  it('registers the right-sidebar tab type, guide entry, and keyed body with typed copy thunks', async () => {
    const { ctx, fiber, definition, entry, isUnregistered } = await bench()
    expect(definition).toMatchObject({
      id: '@deepseek-ai/dsh-client-ui-runtime-governor',
      kind: 'runtime-governor',
      priority: 'builtin',
    })
    expect(definition?.title('sidebar://runtime-governor')).toBe(zh.title)
    expect(definition?.guide).toHaveLength(1)
    expect(definition?.guide?.[0]).toMatchObject({
      id: 'runtime-governor', order: 40, icon: IconGaugeOutlineRegular,
    })
    expect(definition?.guide?.[0]?.title()).toBe(zh.title)
    expect(definition?.guide?.[0]?.description?.()).toBe(zh.guide)
    ctx.locale.setLocale('en')
    expect(definition?.title('sidebar://runtime-governor')).toBe(en.title)
    expect(definition?.guide?.[0]?.description?.()).toBe(en.guide)
    expect(entry).toBeDefined()
    expect(entry?.locale).toBe(NS)
    await fiber.dispose()
    expect(isUnregistered()).toBe(true)
    expect(ctx.slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
  })

  it('registers all eight dictionaries under its namespace and releases them with the fiber', async () => {
    const { ctx, fiber } = await bench()
    const translate = ctx.locale.bind(NS)
    expect(translate('title')).toBe(zh.title)
    ctx.locale.setLocale('en')
    expect(translate('title')).toBe(en.title)
    await fiber.dispose()
    expect(translate('title')).not.toBe(en.title)
  })

  it('keeps English and every shipped dictionary key-identical to the English source of truth', async () => {
    const locales = await import('../src/client/locales.ts')
    const keys = Object.keys(locales.en).sort()
    for (const language of ['zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const) {
      expect(Object.keys(locales[language]).sort()).toEqual(keys)
    }
  })

  it('wires settings mutations, live toggles, refresh, attachment, and cancellation through the injected face', async () => {
    const { ctx, fiber, face, settings, call, connectionState } = await bench()
    expect(face).toBeDefined()
    expect(face?.hooks.monitor).toBeDefined()
    expect(face?.hooks.settings).toBe(settings.scope)
    expect(face?.hooks.connection).toBe(connectionState)
    expect(face?.hooks.locale).toBe(ctx.locale)
    await expect(face!.applySetting({ field: 'mode', value: 'memory' }, 5)).resolves.toBe(true)
    await expect(face!.applySetting({ field: 'memoryBudgetEnabled', value: true }, 5)).resolves.toBe(true)
    await expect(face!.applySetting({ field: 'jobConcurrency', value: undefined }, 5)).resolves.toBe(true)
    await expect(face!.applySetting({ field: 'sessionCacheIdleMinutes', value: 25 }, 5)).resolves.toBe(true)
    expect(settings.mutate.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [[{ op: 'set', path: ['mode'], value: 'memory' }], 5],
      [[{ op: 'set', path: ['memoryBudgetEnabled'], value: true }], 5],
      [[{ op: 'unset', path: ['jobConcurrency'] }], 5],
      [[{ op: 'set', path: ['sessionCacheIdleMinutes'], value: 25 }], 5],
    ])
    const detach = face!.attach()
    await vi.waitFor(() => {
      expect(face?.hooks.monitor.getSnapshot().snapshot).toEqual(snapshot())
    })
    face!.refresh()
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
    face!.setLive(false)
    expect(face?.hooks.monitor.getSnapshot()).toMatchObject({ live: false, status: 'paused' })
    face!.setLive(true)
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(3) })
    call.mockResolvedValueOnce({
      ok: true, value: { outcome: 'requested', snapshot: snapshot() },
    })
    await expect(face!.cancelJob('job-1', 'owner-1')).resolves.toBe(true)
    expect(call.mock.calls.at(-1)?.slice(0, 3)).toEqual([
      RUNTIME_GOVERNOR_CHANNEL, RUNTIME_GOVERNOR_CANCEL_JOB, { id: 'job-1', owner: 'owner-1' },
    ])
    call.mockResolvedValueOnce({ ok: true, value: { outcome: 'already-finished', snapshot: snapshot() } })
    await expect(face!.cancelJob('job-2')).resolves.toBe(true)
    expect(call.mock.calls.at(-1)?.[2]).toEqual({ id: 'job-2' })
    detach()
    await fiber.dispose()
  })
})

describe('ui-runtime-governor node half', () => {
  it('contributes no host behavior', () => {
    expect(applyNode).not.toThrow()
  })
})
