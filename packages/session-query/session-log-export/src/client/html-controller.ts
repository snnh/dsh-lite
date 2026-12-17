/**
 * Browser controller for the Session Header's standalone HTML share-page
 * download. Each Session has at most one in-flight HEAD preflight; a repeated
 * gesture joins it, disposal aborts active preflights, and a failed preflight
 * publishes a visible failure notice for the root overlay toast.
 * @module
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SESSION_HTML_EXPORT_ROUTE } from '../routes.ts'
import { downloadUrl } from './controller.ts'

/** Whether the latest HTML export attempt is pending, started, or failed. */
export type SessionHtmlDownloadStatus = 'downloading' | 'success' | 'error'

/** One Session's current HTML download state. */
export interface SessionHtmlDownloadEntry {
  /** Current phase of the download preflight. */
  readonly status: SessionHtmlDownloadStatus
  /** Failure detail retained for diagnostics when the preflight failed. */
  readonly error: string | null
}

/** One settled HTML export failure notice; `seq` keys the toast so a repeat failure restarts it. */
export interface SessionHtmlDownloadNotice {
  /** Notice category; only preflight failures publish a notice. */
  readonly kind: 'failed'
  /** Monotonic notice sequence. */
  readonly seq: number
}

/** HTML download state shared by Header rows and the root overlay toast. */
export interface SessionHtmlDownloadState {
  /** Per-Session download state keyed by Session id. */
  bySession: Record<string, SessionHtmlDownloadEntry | undefined>
  /** Latest settled failure notice, or null while none shows. */
  notice: SessionHtmlDownloadNotice | null
}

/** HTTP carrier for the HTML download route. */
type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>
type Save = (url: string, filename: string) => void

const INITIAL: SessionHtmlDownloadState = { bySession: {}, notice: null }

/**
 * Collapse an untrusted Session id into the filename convention owned by the host endpoint.
 * @param sessionId - Session whose HTML share page is downloaded.
 * @returns one safe browser download filename of the form `session-<safe>.html`.
 */
export function sessionHtmlFilename(sessionId: SessionId): string {
  return `session-${String(sessionId).replace(/[^A-Za-z0-9_-]/gu, '_')}.html`
}

/** Owns one in-flight HTML download preflight per Session and publishes failure notices. */
export class SessionHtmlDownloadController {
  /** Stable snapshot source for the menu availability and root overlay toast. */
  readonly store: SnapshotStore<SessionHtmlDownloadState> = createSnapshotStore(INITIAL)

  private readonly active = new Map<SessionId, { readonly abort: AbortController; readonly done: Promise<void> }>()
  private disposed = false
  private noticeSeq = 0

  /**
   * @param fetcher - HTTP carrier used to run the HEAD preflight.
   * @param save - browser save operation that starts the GET download.
   */
  constructor(
    private readonly fetcher: Fetch = (input, init) => fetch(input, init),
    private readonly save: Save = downloadUrl,
  ) {}

  /**
   * Download one Session's HTML share page in the requested interface language.
   * Concurrent gestures for the same Session join the pending operation and keep
   * its originally captured language.
   * @param sessionId - Session captured by the click.
   * @param lang - active interface locale at click time, forwarded as the `lang` query.
   * @returns after the browser save starts, a failure state and notice are published, or a late post-disposal request is ignored.
   */
  download(sessionId: SessionId, lang: string): Promise<void> {
    const existing = this.active.get(sessionId)
    if (existing !== undefined) return existing.done
    if (this.disposed) return Promise.resolve()
    const abort = new AbortController()
    const done = this.run(sessionId, lang, abort.signal).finally(() => {
      this.active.delete(sessionId)
    })
    this.active.set(sessionId, { abort, done })
    return done
  }

  /** Clear the shown failure toast without affecting a pending preflight. */
  dismiss(): void {
    if (this.store.getSnapshot().notice === null) return
    this.store.update((state) => { state.notice = null })
  }

  /**
   * Abort active preflights, suppress late saves and notices, and reach quiescence.
   * @returns after every active operation settles.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const active = [...this.active.values()]
    for (const operation of active) operation.abort.abort()
    await Promise.allSettled(active.map(operation => operation.done))
    this.store.set(INITIAL)
  }

  private async run(sessionId: SessionId, lang: string, signal: AbortSignal): Promise<void> {
    this.publish(sessionId, { status: 'downloading', error: null })
    this.store.update((state) => { state.notice = null })
    try {
      const query = new URLSearchParams({ sessionId, lang })
      const route = `${SESSION_HTML_EXPORT_ROUTE}?${query.toString()}`
      const response = await this.fetcher(route, { method: 'HEAD', signal })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw /* plain-error: the controller catches this preflight failure and publishes a localized download toast. */ new Error(`Export failed: HTTP ${String(response.status)}${detail === '' ? '' : ` ${detail}`}`)
      }
      if (signal.aborted) return
      this.save(route, sessionHtmlFilename(sessionId))
      this.publish(sessionId, { status: 'success', error: null })
    } catch (error: unknown) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      this.publish(sessionId, { status: 'error', error: message })
      this.store.update((state) => {
        state.notice = { kind: 'failed', seq: ++this.noticeSeq }
      })
    }
  }

  private publish(sessionId: SessionId, entry: SessionHtmlDownloadEntry): void {
    this.store.update((state) => {
      state.bySession = { ...state.bySession, [String(sessionId)]: entry }
    })
  }
}
