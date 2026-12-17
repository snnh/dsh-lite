// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { en } from '../src/client/locales.ts'
import { formatMegabytes, formatTimestamp, useBrowserMetrics } from '../src/client/metrics.ts'
import type { RuntimeMonitorState } from '../src/client/monitor.ts'
import type { GovernorConfig, RuntimeSnapshot } from '../src/client/protocol.ts'
import { RuntimeGovernorPanel, type RuntimeGovernorPanelProps } from '../src/client/RuntimeGovernorPanel.tsx'

const say = makeTranslate(en)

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
    gc: { available: true, lastAt: 1_700_000_000_000 },
    resources: [{ id: 'session-cache', kind: 'cache', entries: 3, pinned: 1, bytes: 4 * 1024 * 1024 }],
    jobs: {
      active: [{ id: 'job-1', owner: 'owner-1', kind: 'bash', label: 'pnpm run test', status: 'running', startedAt: 10, progress: '50%' }],
      activeCount: 1,
    },
    llm: { active: 2, byProvider: [{ provider: 'deepseek', active: 2 }] },
    turns: { samples: 4, p50Ms: 100, p95Ms: 900 },
    cacheIdleMs: 1_800_000,
    ...overrides,
  }
}

function monitorState(overrides: Partial<RuntimeMonitorState> = {}): RuntimeMonitorState {
  return {
    live: true,
    status: 'ready',
    snapshot: snapshot(),
    updatedAt: 1_700_000_000_000,
    error: undefined,
    errorCode: undefined,
    cancelling: [],
    cancelFailure: undefined,
    cancelOutcome: undefined,
    ...overrides,
  }
}

interface SetupOptions {
  readonly monitor?: Partial<RuntimeMonitorState>
  readonly connection?: ConnectionState | undefined
  readonly settings?: Partial<ConfigFormSnapshot<GovernorConfig>>
  readonly config?: GovernorConfig
  readonly writable?: boolean
}

function setup(options: SetupOptions = {}) {
  const monitorStore = createSnapshotStore<RuntimeMonitorState>(monitorState(options.monitor))
  const settingsStub = stubConfigForm<GovernorConfig>()
  const config: GovernorConfig = options.config ?? {
    mode: 'balanced', memoryBudgetEnabled: false, memoryBudgetMb: 2048, rssWatchdogMb: 1536,
    sessionCacheIdleMinutes: 10,
  }
  settingsStub.publish({
    status: 'ready', value: config, revision: 7, writable: options.writable ?? true, ...options.settings,
  })
  const connection = 'connection' in options ? options.connection : 'connected'
  const connectionStore = createSnapshotStore<ConnectionState | undefined>(connection)
  const localeStore = createSnapshotStore({ active: 'en' })
  const detach = vi.fn()
  const attach = vi.fn(() => detach)
  const setLive = vi.fn()
  const refresh = vi.fn()
  const cancelJob = vi.fn(async () => true)
  const applySetting = vi.fn(async () => true)
  const props = {
    t: makeTranslate(en) as RuntimeGovernorPanelProps['t'],
    useMonitor: bindSnapshotSelector(monitorStore),
    useSettings: bindSnapshotSelector(settingsStub.scope),
    useConnection: bindSnapshotSelector(connectionStore),
    useLocale: bindSnapshotSelector(localeStore),
    attach, setLive, refresh, cancelJob, applySetting,
  } as RuntimeGovernorPanelProps
  const view = render(<RuntimeGovernorPanel {...props} />)
  return { view, monitorStore, settingsStub, connectionStore, attach, detach, setLive, refresh, cancelJob, applySetting, config }
}

function installHeap(usedBytes: number, limitBytes: number): void {
  Object.defineProperty(performance, 'memory', {
    configurable: true,
    value: { usedJSHeapSize: usedBytes, jsHeapSizeLimit: limitBytes },
  })
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(performance, 'memory')
  vi.restoreAllMocks()
})

describe('RuntimeGovernorPanel', () => {
  it('renders Host memory, browser metrics, host state, resources, jobs, and providers', () => {
    installHeap(128 * 1024 * 1024, 4096 * 1024 * 1024)
    setup()
    expect(screen.getByRole('heading', { name: en.title })).toBeTruthy()
    expect(screen.getByText(say('kpi.hostRss'))).toBeTruthy()
    expect(screen.getAllByText(`512 ${en['unit.mb']}`).length).toBeGreaterThan(0)
    expect(screen.getByText(say('browser.heapValue', {
      used: formatMegabytes(128 * 1024 * 1024), limit: formatMegabytes(4096 * 1024 * 1024), unit: en['unit.mb'],
    }))).toBeTruthy()
    expect(screen.getByText(new RegExp('^' + en['browser.domValue'].replace('{count}', '\\d+') + '$'))).toBeTruthy()
    expect(screen.getByText(say('kpi.jobsValue', { active: '1', limit: '4' }))).toBeTruthy()
    expect(screen.getByText(`900 ${en['unit.ms']}`)).toBeTruthy()
    expect(screen.getByText(say('kpi.turnSamples', { count: '4' }))).toBeTruthy()
    expect(screen.getAllByText(say('browser.fpsPending'))).toHaveLength(2)
    expect(screen.getByText(say('browser.fpsHint'))).toBeTruthy()
    expect(screen.getByText(say('kpi.droppedFrames'))).toBeTruthy()
    expect(screen.getByText(say('kpi.droppedFramesHint'))).toBeTruthy()
    expect(screen.getByText(say('browser.fpsP95'))).toBeTruthy()
    expect(screen.getByText(say('browser.frameSamples'))).toBeTruthy()
    expect(screen.getByText(say('browser.frameSamplesValue', { count: '0' }))).toBeTruthy()
    expect(screen.getByText(say('memory.heapValue', {
      used: '128', total: '256', unit: en['unit.mb'],
    }))).toBeTruthy()
    expect(screen.getByText(say('memory.resourcesValue', {
      entries: '3', pinned: '1', bytes: '4', unit: en['unit.mb'],
    }))).toBeTruthy()
    expect(screen.getByText('session-cache')).toBeTruthy()
    expect(screen.getByText(say('resource.kind.cache'))).toBeTruthy()
    expect(screen.getByText(say('host.budgetStage.normal'))).toBeTruthy()
    expect(screen.getByText(`2048 ${en['unit.mb']}`)).toBeTruthy()
    expect(screen.getByText(`1536 ${en['unit.mb']}`)).toBeTruthy()
    expect(screen.getByText(say('host.watchdogNotTriggered'))).toBeTruthy()
    expect(screen.getByText(say('host.gcAvailable'))).toBeTruthy()
    expect(screen.getByText(formatTimestamp(1_700_000_000_000, 'en'))).toBeTruthy()
    expect(screen.getByText('pnpm run test')).toBeTruthy()
    expect(screen.getByText(say('jobs.owner', { owner: 'owner-1' }))).toBeTruthy()
    expect(screen.getByText(say('jobs.progress', { progress: '50%' }))).toBeTruthy()
    expect(screen.getByRole('button', { name: say('jobs.cancelAria', { label: 'pnpm run test' }) })).toBeTruthy()
    expect(screen.getByText(say('providers.total', { count: '2' }))).toBeTruthy()
    expect(screen.getByText(say('providers.note'))).toBeTruthy()
    expect(screen.getByText('deepseek')).toBeTruthy()
    expect(screen.getByText(say('updatedAt', { time: formatTimestamp(1_700_000_000_000, 'en') }))).toBeTruthy()
  })

  it('shows the live status, toggles monitoring, and releases its attachment on unmount', () => {
    const { attach, detach, setLive, view } = setup()
    expect(attach).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    const liveSwitch = screen.getByRole('switch', { name: en['live.label'] })
    expect(liveSwitch.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(liveSwitch)
    expect(setLive).toHaveBeenCalledWith(false)
    view.unmount()
    expect(detach).toHaveBeenCalledOnce()
  })

  it('hot-applies mode and switch changes and reports success', async () => {
    const { applySetting } = setup()
    fireEvent.click(screen.getByRole('tab', { name: en['mode.memory'] }))
    await waitFor(() => {
      expect(applySetting).toHaveBeenCalledWith({ field: 'mode', value: 'memory' }, 7)
    })
    await waitFor(() => { expect(screen.getByText(en['config.saved'])).toBeTruthy() })
    fireEvent.click(screen.getByRole('switch', { name: en['config.memoryBudget'] }))
    await waitFor(() => {
      expect(applySetting).toHaveBeenCalledWith({ field: 'memoryBudgetEnabled', value: true }, 7)
    })
  })

  it('shows conflict and transport alerts with Retry using the refreshed revision', async () => {
    const { applySetting, settingsStub } = setup()
    applySetting.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('tab', { name: en['mode.performance'] }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(en['config.conflict'])
    })
    act(() => {
      settingsStub.publish({ revision: 9, value: { ...setupConfig(), mode: 'performance' } })
    })
    fireEvent.click(screen.getByRole('button', { name: en['action.retry'] }))
    await waitFor(() => {
      expect(applySetting).toHaveBeenLastCalledWith({ field: 'mode', value: 'performance' }, 9)
    })
    await waitFor(() => { expect(screen.getByText(en['config.saved'])).toBeTruthy() })
    applySetting.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('switch', { name: en['config.memoryBudget'] }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(en['config.error'])
    })
    fireEvent.click(screen.getByRole('button', { name: en['action.retry'] }))
    await waitFor(() => {
      expect(applySetting).toHaveBeenLastCalledWith({ field: 'memoryBudgetEnabled', value: true }, 9)
    })
  })

  it('validates whole-number fields and commits on blur or Enter', async () => {
    const { applySetting } = setup({ config: {
      mode: 'balanced', memoryBudgetEnabled: false, memoryBudgetMb: 2048, rssWatchdogMb: 1536,
      jobConcurrency: 4, sessionCacheIdleMinutes: 30,
    } })
    const budget = screen.getByLabelText(en['config.memoryBudgetMb'])
    fireEvent.change(budget, { target: { value: '128' } })
    fireEvent.blur(budget)
    expect(screen.getByRole('alert').textContent).toContain(say('config.invalidRequired', { min: 512, max: 32768 }))
    expect(applySetting).not.toHaveBeenCalled()
    fireEvent.change(budget, { target: { value: '4096' } })
    fireEvent.blur(budget)
    await waitFor(() => { expect(applySetting).toHaveBeenCalledWith({ field: 'memoryBudgetMb', value: 4096 }, 7) })
    const watchdog = screen.getByLabelText(en['config.rssWatchdogMb'])
    fireEvent.change(watchdog, { target: { value: '0' } })
    fireEvent.keyDown(watchdog, { key: 'Enter' })
    await waitFor(() => { expect(applySetting).toHaveBeenCalledWith({ field: 'rssWatchdogMb', value: 0 }, 7) })
    const concurrency = screen.getByLabelText(en['config.jobConcurrency'])
    fireEvent.change(concurrency, { target: { value: '12' } })
    fireEvent.blur(concurrency)
    expect(screen.getByRole('alert').textContent).toContain(say('config.invalidOptional', { min: 1, max: 8 }))
    fireEvent.change(concurrency, { target: { value: '' } })
    fireEvent.blur(concurrency)
    await waitFor(() => { expect(applySetting).toHaveBeenCalledWith({ field: 'jobConcurrency', value: undefined }, 7) })
    const idle = screen.getByLabelText(en['config.sessionCacheIdleMinutes'])
    expect(screen.getByText(en['config.sessionCacheIdleMinutes.hint'])).toBeTruthy()
    fireEvent.change(idle, { target: { value: '' } })
    fireEvent.blur(idle)
    expect(screen.getByRole('alert').textContent).toContain(say('config.invalidRequired', { min: 0, max: 1440 }))
    expect(applySetting).not.toHaveBeenCalledWith({ field: 'sessionCacheIdleMinutes', value: undefined }, 7)
    fireEvent.change(idle, { target: { value: '45' } })
    fireEvent.blur(idle)
    await waitFor(() => { expect(applySetting).toHaveBeenCalledWith({ field: 'sessionCacheIdleMinutes', value: 45 }, 7) })
  })

  it('ignores a second commit while a configuration write is pending', async () => {
    const { applySetting } = setup()
    let finish: (accepted: boolean) => void = () => {}
    applySetting.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve }))
    const budget = screen.getByLabelText(en['config.memoryBudgetMb'])
    fireEvent.change(budget, { target: { value: '4096' } })
    fireEvent.blur(budget)
    fireEvent.keyDown(budget, { key: 'Enter' })
    expect(applySetting).toHaveBeenCalledOnce()
    finish(true)
    await waitFor(() => { expect(screen.getByText(en['config.saved'])).toBeTruthy() })
  })

  it('shows loading, unavailable, and read-only configuration states', () => {
    const unavailable = setup({ settings: { status: 'unavailable', value: undefined } })
    expect(screen.getByText(en['config.unavailable'])).toBeTruthy()
    unavailable.view.unmount()
    const readOnly = setup({ writable: false })
    expect(screen.getByText(en['config.readOnly'])).toBeTruthy()
    expect(screen.getByLabelText(en['config.memoryBudgetMb']).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('switch', { name: en['config.memoryBudget'] }).hasAttribute('disabled')).toBe(true)
    readOnly.view.unmount()
    setup({ settings: { status: 'loading', value: undefined } })
    expect(screen.getByText(en['config.loading'])).toBeTruthy()
  })

  it('renders disconnected, paused, connecting, and error states without crashing', () => {
    const disconnected = setup({
      connection: 'disconnected',
      monitor: { snapshot: undefined, status: 'offline', live: true },
    })
    expect(screen.getByText(en['empty.disconnected'])).toBeTruthy()
    expect(screen.getByText(en['status.offline'])).toBeTruthy()
    disconnected.view.unmount()

    const stale = setup({
      connection: 'disconnected',
      monitor: { snapshot: snapshot(), status: 'offline', live: true },
    })
    expect(screen.getByText(en['snapshot.stale'])).toBeTruthy()
    expect(screen.getByText(say('kpi.hostRss'))).toBeTruthy()
    stale.view.unmount()

    const paused = setup({ monitor: { snapshot: undefined, status: 'paused', live: false } })
    expect(screen.getByText(en['empty.paused'])).toBeTruthy()
    expect(screen.getByRole('switch', { name: en['live.label'] }).getAttribute('aria-checked')).toBe('false')
    paused.view.unmount()

    const connecting = setup({ connection: undefined, monitor: { snapshot: undefined, status: 'idle' } })
    expect(screen.getByText(en['empty.loading'])).toBeTruthy()
    expect(screen.getByText(en['status.connecting'])).toBeTruthy()
    connecting.view.unmount()

    const failed = setup({ monitor: {
      snapshot: undefined, status: 'error', error: 'forbidden', errorCode: 'runtime-governor/forbidden',
    } })
    expect(screen.getByRole('alert').textContent).toContain(en['snapshot.forbidden'])
    expect(screen.getByText('runtime-governor/forbidden')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['action.retry'] }))
    expect(failed.refresh).toHaveBeenCalledOnce()
  })

  it('lists empty jobs and providers and cancels an active job without confirmation', async () => {
    const empty = setup({ monitor: { snapshot: snapshot({
      jobs: { active: [], activeCount: 0 },
      llm: { active: 0, byProvider: [] },
      turns: { samples: 0 },
      resources: [],
    }) } })
    expect(screen.getByText(en['jobs.empty'])).toBeTruthy()
    expect(screen.getByText(en['providers.empty'])).toBeTruthy()
    expect(screen.getByText(en['metrics.noSamples'])).toBeTruthy()
    expect(screen.getByText(say('kpi.jobsValue', { active: '0', limit: '4' }))).toBeTruthy()
    empty.view.unmount()

    const full = setup()
    fireEvent.click(screen.getByRole('button', { name: say('jobs.cancelAria', { label: 'pnpm run test' }) }))
    expect(full.cancelJob).toHaveBeenCalledWith('job-1', 'owner-1')
    full.view.unmount()

    const cancelling = setup({ monitor: {
      cancelling: ['job-1'],
      cancelFailure: { jobId: 'job-1', code: 'runtime-governor/job-not-found' },
      cancelOutcome: { jobId: 'job-1', outcome: 'requested' },
    } })
    const cancel = screen.getByRole('button', { name: say('jobs.cancelAria', { label: 'pnpm run test' }) })
    expect(cancel.hasAttribute('disabled')).toBe(true)
    expect(cancel.textContent).toBe(en['jobs.cancelling'])
    expect(screen.getByRole('alert').textContent).toContain(say('jobs.cancelFailed', { label: 'pnpm run test' }))
    expect(screen.getByText(en['jobs.outcome.requested'])).toBeTruthy()
    cancelling.view.unmount()
  })

  it('shows triggered watchdog and non-normal budget stages with warning styling', () => {
    setup({ monitor: { snapshot: snapshot({
      budget: { enabled: false, stage: 'reduced', concurrencyPenalty: 2 },
      watchdog: { thresholdBytes: 0, triggered: true },
      gc: { available: false },
      jobs: { active: [{ id: 'job-2', kind: 'bash', label: 'long task', status: 'stopping', startedAt: 20 }], activeCount: 1 },
    }) } })
    expect(screen.getAllByText(en['host.watchdogDisabled'])).toHaveLength(2)
    expect(screen.getAllByText(en['host.watchdogTriggered'])).toHaveLength(2)
    expect(screen.getAllByText(en['host.budgetDisabled'])).toHaveLength(2)
    expect(screen.getByText(en['host.budgetStage.reduced'])).toBeTruthy()
    expect(screen.getByText(en['host.gcUnavailable'])).toBeTruthy()
    expect(screen.getByText(en['host.gcNever'])).toBeTruthy()
    expect(screen.getByText(en['jobs.status.stopping'])).toBeTruthy()
  })

  it('renders FPS p50, dropped frames, p95, and frame sample count after sampling', () => {
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback)
      return callbacks.length
    })
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})
    const { view } = setup()
    const tick = (timestamp: number): void => {
      const callback = callbacks.shift()
      if (callback !== undefined) act(() => { callback(timestamp) })
    }
    let timestamp = 0
    tick(timestamp)
    for (let frame = 1; frame <= 63; frame += 1) {
      timestamp += frame === 10 ? 50 : 16
      tick(timestamp)
    }
    expect(screen.getAllByText(`63 ${en['unit.fps']}`)).toHaveLength(2)
    expect(screen.getByText('1')).toBeTruthy()
    expect(screen.getByText(say('browser.frameSamplesValue', { count: '61' }))).toBeTruthy()
    expect(screen.queryByText(say('browser.fpsPending'))).toBeNull()
    view.unmount()
  })

  it('samples sliding-window frame intervals and publishes every second while live', () => {
    const callbacks: FrameRequestCallback[] = []
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback)
      return callbacks.length
    })
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})
    function Harness({ live }: { readonly live: boolean }) {
      const metrics = useBrowserMetrics(live)
      return (
        <output>{`${metrics.fps50}/${metrics.fps95}/${metrics.droppedFrames}/${metrics.frameSamples}`}</output>
      )
    }
    const view = render(<Harness live />)
    const tick = (timestamp: number): void => {
      const callback = callbacks.shift()
      if (callback !== undefined) act(() => { callback(timestamp) })
    }
    tick(0)
    for (let frame = 1; frame <= 63; frame += 1) tick(frame * 16)
    expect(view.container.textContent).toBe('63/63/0/63')
    view.rerender(<Harness live={false} />)
    expect(cancel).toHaveBeenCalled()
    expect(raf).toHaveBeenCalled()
    view.unmount()
  })
})

function setupConfig(): GovernorConfig {
  return {
    mode: 'balanced', memoryBudgetEnabled: false, memoryBudgetMb: 2048, rssWatchdogMb: 1536,
    sessionCacheIdleMinutes: 10,
  }
}
