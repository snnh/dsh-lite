/**
 * Polling controller for the runtime governor snapshot, live toggle, and job
 * cancellation. One instance lives on the browser plugin fiber; panels attach
 * while mounted, and teardown aborts every in-flight Host call.
 */

import type { ConnectionHandle, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  parseCancelJobResult, parseRuntimeSnapshot,
  RUNTIME_GOVERNOR_CANCEL_JOB, RUNTIME_GOVERNOR_CHANNEL, RUNTIME_GOVERNOR_SNAPSHOT,
  type CancelJobRequest, type CancelJobResult, type RuntimeSnapshot,
} from './protocol.ts'

/** Delay between settled snapshot reads. */
export const RUNTIME_GOVERNOR_POLL_INTERVAL_MS = 2000

/** Coarse lifecycle state rendered by the panel. */
export type RuntimeMonitorStatus = 'idle' | 'loading' | 'ready' | 'paused' | 'offline' | 'error'

/** Classified read failure rendered with localized copy. */
export type RuntimeMonitorError = 'failed' | 'invalid' | 'forbidden'

/** Last failed job cancellation. */
export interface RuntimeCancelFailure {
  readonly jobId: string
  readonly code: string | undefined
}

/** Last accepted job cancellation outcome. */
export interface RuntimeCancelOutcome {
  readonly jobId: string
  readonly outcome: CancelJobResult['outcome']
}

/** Snapshot published to the panel through the injected monitor hook. */
export interface RuntimeMonitorState {
  readonly live: boolean
  readonly status: RuntimeMonitorStatus
  readonly snapshot: RuntimeSnapshot | undefined
  readonly updatedAt: number | undefined
  readonly error: RuntimeMonitorError | undefined
  readonly errorCode: string | undefined
  readonly cancelling: readonly string[]
  readonly cancelFailure: RuntimeCancelFailure | undefined
  readonly cancelOutcome: RuntimeCancelOutcome | undefined
}

/** Live monitoring, snapshot, and cancellation face owned by the plugin instance. */
export interface RuntimeMonitor {
  /** Observable state bound as the panel `useMonitor` hook. */
  readonly state: ObservableSnapshot<RuntimeMonitorState>
  /** Hold polling active for one mounted panel; the returned function releases it. */
  attach(): () => void
  /** Enable or pause live polling; pausing aborts every in-flight request. */
  setLive(live: boolean): void
  /** Read one snapshot immediately while monitoring is eligible. */
  refresh(): void
  /** Cancel one active job and apply the returned snapshot. */
  cancelJob(job: { readonly id: string; readonly owner?: string }): Promise<boolean>
  /** Release the connection subscription and abort every in-flight request. */
  dispose(): void
}

const INITIAL_STATE: RuntimeMonitorState = {
  live: true,
  status: 'idle',
  snapshot: undefined,
  updatedAt: undefined,
  error: undefined,
  errorCode: undefined,
  cancelling: [],
  cancelFailure: undefined,
  cancelOutcome: undefined,
}

/** Classify one RPC failure for localization. */
function classifyFailure(code: string): { error: RuntimeMonitorError; errorCode: string | undefined } {
  if (code === 'runtime-governor/forbidden') return { error: 'forbidden', errorCode: code }
  return { error: 'failed', errorCode: code === '' ? undefined : code }
}

/**
 * Create the plugin-owned monitor over the Connection service.
 * @param connection - Connection handle exposing the state source and RPC caller.
 * @returns the monitor driven by the plugin apply closure.
 */
export function createRuntimeMonitor(connection: Pick<ConnectionHandle, 'state' | 'rpc'>): RuntimeMonitor {
  const store = createSnapshotStore<RuntimeMonitorState>(INITIAL_STATE)
  let attached = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pollController: AbortController | undefined
  let stateEpoch = 0
  const actionControllers = new Set<AbortController>()

  const update = (patch: Partial<RuntimeMonitorState>): void => {
    store.set({ ...store.getSnapshot(), ...patch })
  }

  const isDisposed = (): boolean => disposed

  const isConnected = (): boolean => connection.state.getSnapshot() === 'connected'

  const eligible = (): boolean => {
    return !disposed && attached > 0 && store.getSnapshot().live && isConnected()
  }

  const stopPolling = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const controller = pollController
    pollController = undefined
    controller?.abort()
  }

  const abortActions = (): void => {
    for (const controller of actionControllers) controller.abort()
    actionControllers.clear()
  }

  const scheduleNextPoll = (): void => {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void poll()
    }, RUNTIME_GOVERNOR_POLL_INTERVAL_MS)
  }

  async function poll(): Promise<void> {
    if (!eligible() || pollController !== undefined) return
    const controller = new AbortController()
    pollController = controller
    const epoch = stateEpoch
    const before = store.getSnapshot()
    if (before.status !== 'error') {
      const nextStatus = before.status === 'offline' || before.status === 'paused' || before.status === 'idle'
        ? (before.snapshot === undefined ? 'loading' : 'ready')
        : before.status
      if (nextStatus !== before.status) update({ status: nextStatus })
    }
    let outcome: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string } | undefined
    try {
      const result = await connection.rpc.call(
        RUNTIME_GOVERNOR_CHANNEL, RUNTIME_GOVERNOR_SNAPSHOT, {}, controller.signal,
      )
      if (result.ok) outcome = { ok: true, value: result.value }
      else outcome = { ok: false, code: result.error.code }
    } catch {
      // Transport cancellation is expected on pause, disconnect, and teardown.
      if (!controller.signal.aborted) outcome = { ok: false, code: '' }
    }
    if (pollController === controller) {
      pollController = undefined
      if (eligible()) scheduleNextPoll()
    }
    if (outcome === undefined || disposed || controller.signal.aborted || stateEpoch !== epoch) return
    if (outcome.ok) {
      const snapshot = parseRuntimeSnapshot(outcome.value)
      if (snapshot === undefined) {
        update({ status: 'error', error: 'invalid', errorCode: undefined })
      } else {
        update({ status: 'ready', snapshot, updatedAt: Date.now(), error: undefined, errorCode: undefined })
      }
      return
    }
    const failure = classifyFailure(outcome.code)
    update({ status: 'error', error: failure.error, errorCode: failure.errorCode })
  }

  const startIfEligible = (): void => {
    if (!eligible() || timer !== undefined || pollController !== undefined) return
    void poll()
  }

  const syncConnection = (): void => {
    if (disposed) return
    const current = store.getSnapshot()
    if (!isConnected()) {
      stopPolling()
      abortActions()
      const nextStatus: RuntimeMonitorStatus = current.live ? 'offline' : 'paused'
      if (current.status !== nextStatus || current.cancelling.length > 0) {
        update({ status: nextStatus, cancelling: [] })
      }
      return
    }
    if (!current.live) {
      if (current.status !== 'paused') update({ status: 'paused' })
      return
    }
    if (current.status === 'offline' || current.status === 'paused' || current.status === 'idle') {
      update({ status: current.snapshot === undefined ? 'loading' : 'ready' })
    }
    startIfEligible()
  }

  const unsubscribe = connection.state.subscribe(syncConnection)

  return {
    state: store,
    attach(): () => void {
      if (disposed) return () => {}
      attached += 1
      if (attached === 1) {
        const current = store.getSnapshot()
        if (current.live && isConnected() && current.status !== 'error') {
          update({ status: current.snapshot === undefined ? 'loading' : 'ready' })
        }
        startIfEligible()
      }
      let released = false
      return () => {
        if (released) return
        released = true
        if (disposed) return
        attached = Math.max(0, attached - 1)
        if (attached > 0) return
        stopPolling()
        abortActions()
        if (store.getSnapshot().cancelling.length > 0) update({ cancelling: [] })
      }
    },
    setLive(live: boolean): void {
      if (disposed) return
      const current = store.getSnapshot()
      if (current.live === live) return
      if (!live) {
        stopPolling()
        abortActions()
        update({ live: false, status: 'paused', cancelling: [] })
        return
      }
      const nextStatus: RuntimeMonitorStatus = !isConnected()
        ? 'offline'
        : current.snapshot === undefined ? 'loading' : 'ready'
      update({ live: true, status: nextStatus })
      startIfEligible()
    },
    refresh(): void {
      if (!eligible()) return
      stopPolling()
      void poll()
    },
    async cancelJob(job: { readonly id: string; readonly owner?: string }): Promise<boolean> {
      if (disposed) return false
      const current = store.getSnapshot()
      if (current.cancelling.includes(job.id)) return false
      const controller = new AbortController()
      actionControllers.add(controller)
      update({
        cancelling: [...current.cancelling, job.id],
        cancelFailure: undefined,
        cancelOutcome: undefined,
      })
      const request: CancelJobRequest = job.owner === undefined
        ? { id: job.id }
        : { id: job.id, owner: job.owner }
      try {
        const result = await connection.rpc.call(
          RUNTIME_GOVERNOR_CHANNEL, RUNTIME_GOVERNOR_CANCEL_JOB, request, controller.signal,
        )
        if (isDisposed() || controller.signal.aborted || !actionControllers.has(controller)) return false
        const latest = store.getSnapshot()
        const cancelling = latest.cancelling.filter(id => id !== job.id)
        if (result.ok) {
          const parsed = parseCancelJobResult(result.value)
          if (parsed === undefined) {
            update({ cancelling, cancelFailure: { jobId: job.id, code: undefined } })
            return false
          }
          stateEpoch += 1
          update({
            snapshot: parsed.snapshot,
            updatedAt: Date.now(),
            status: latest.live ? 'ready' : 'paused',
            error: undefined,
            errorCode: undefined,
            cancelling,
            cancelOutcome: { jobId: job.id, outcome: parsed.outcome },
          })
          return true
        }
        const failure = classifyFailure(result.error.code)
        update({
          cancelling,
          cancelFailure: { jobId: job.id, code: failure.errorCode ?? result.error.code },
        })
        return false
      } catch {
        if (isDisposed() || controller.signal.aborted || !actionControllers.has(controller)) return false
        const latest = store.getSnapshot()
        update({
          cancelling: latest.cancelling.filter(id => id !== job.id),
          cancelFailure: { jobId: job.id, code: undefined },
        })
        return false
      } finally {
        actionControllers.delete(controller)
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      attached = 0
      unsubscribe()
      stopPolling()
      abortActions()
    },
  }
}

/** Re-export for tests and panels that only need the connection state union. */
export type { ConnectionState }
