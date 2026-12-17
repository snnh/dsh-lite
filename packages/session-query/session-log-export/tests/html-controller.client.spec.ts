// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionHtmlDownloadController, sessionHtmlFilename } from '../src/client/html-controller.ts'

const SID = 'session-html-controller' as SessionId
const OTHER = 'session-html-other' as SessionId

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SessionHtmlDownloadController', () => {
  it('runs a HEAD preflight with the active language and hands the GET route to the browser', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response('html', { status: 200 }))
    const save = vi.fn()
    const controller = new SessionHtmlDownloadController(fetcher, save)

    await controller.download(SID, 'zh')

    expect(fetcher).toHaveBeenCalledOnce()
    const [route, init] = fetcher.mock.calls[0]!
    expect(String(route)).toBe(`api/session.html?sessionId=${SID}&lang=zh`)
    expect(init?.method).toBe('HEAD')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(save).toHaveBeenCalledWith(String(route), 'session-session-html-controller.html')
    expect(controller.store.getSnapshot().bySession[SID]).toEqual({ status: 'success', error: null })
    expect(controller.store.getSnapshot().notice).toBeNull()
  })

  it('joins concurrent gestures and keeps the originally captured language', async () => {
    const response = Promise.withResolvers<Response>()
    const fetcher = vi.fn((_input: string | URL, _init?: RequestInit) => response.promise)
    const save = vi.fn()
    const controller = new SessionHtmlDownloadController(fetcher, save)

    const first = controller.download(SID, 'en')
    const second = controller.download(SID, 'ja')
    expect(first).toBe(second)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]?.[0]).toBe(`api/session.html?sessionId=${SID}&lang=en`)
    response.resolve(new Response('html', { status: 200 }))
    await first
    expect(save).toHaveBeenCalledOnce()

    await controller.download(SID, 'de')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1]?.[0]).toBe(`api/session.html?sessionId=${SID}&lang=de`)
  })

  it('publishes HTTP and transport failures and clears notices on dismissal or retry', async () => {
    const http = new SessionHtmlDownloadController(
      async () => new Response('backend unavailable', { status: 500 }), vi.fn(),
    )
    await http.download(SID, 'en')
    expect(http.store.getSnapshot().bySession[SID]).toEqual({
      status: 'error', error: 'Export failed: HTTP 500 backend unavailable',
    })
    expect(http.store.getSnapshot().notice).toEqual({ kind: 'failed', seq: 1 })
    http.dismiss()
    expect(http.store.getSnapshot().notice).toBeNull()
    http.dismiss()
    http.dismiss()

    const transport = new SessionHtmlDownloadController(async () => { throw 'offline' }, vi.fn())
    await transport.download(SID, 'en')
    expect(transport.store.getSnapshot().bySession[SID]).toEqual({ status: 'error', error: 'offline' })
    expect(transport.store.getSnapshot().notice).toEqual({ kind: 'failed', seq: 1 })

    const emptyDetail = new SessionHtmlDownloadController(
      async () => new Response('', { status: 503 }),
      vi.fn(),
    )
    await emptyDetail.download(SID, 'en')
    expect(emptyDetail.store.getSnapshot().bySession[SID]?.error).toBe('Export failed: HTTP 503')

    const gate = Promise.withResolvers<Response>()
    let calls = 0
    const retried = new SessionHtmlDownloadController(() => {
      calls += 1
      return calls === 1 ? Promise.resolve(new Response('', { status: 500 })) : gate.promise
    }, vi.fn())
    await retried.download(OTHER, 'en')
    const pending = retried.download(OTHER, 'en')
    expect(retried.store.getSnapshot().notice).toBeNull()
    expect(retried.store.getSnapshot().bySession[OTHER]).toEqual({ status: 'downloading', error: null })
    gate.resolve(new Response('ok'))
    await pending
  })

  it('sanitizes the browser filename', () => {
    expect(sessionHtmlFilename('a/b' as SessionId)).toBe('session-a_b.html')
    expect(sessionHtmlFilename('../x' as SessionId)).toBe('session-___x.html')
  })

  it('aborts active preflights on disposal and rejects later requests', async () => {
    let signal: AbortSignal | undefined
    const fetcher = vi.fn((_input: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal = init?.signal ?? undefined
      signal?.addEventListener('abort', () => {
        reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
      }, { once: true })
    }))
    const controller = new SessionHtmlDownloadController(fetcher, vi.fn())
    const pending = controller.download(SID, 'en')

    await controller.dispose()

    await expect(pending).resolves.toBeUndefined()
    expect(signal?.aborted).toBe(true)
    expect(controller.store.getSnapshot()).toEqual({ bySession: {}, notice: null })
    await expect(controller.download(SID, 'en')).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledOnce()
    await controller.dispose()
  })

  it('waits for every aborted preflight and never saves a late successful response', async () => {
    const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>()
    const signals: AbortSignal[] = []
    const save = vi.fn()
    const fetcher = vi.fn((_input: string | URL, init?: RequestInit) => {
      if (init?.signal === undefined || init.signal === null) throw new Error('Missing cancellation signal')
      signals.push(init.signal)
      return signals.length === 1 ? first.promise : second.promise
    })
    const controller = new SessionHtmlDownloadController(fetcher, save)
    const a = controller.download(SID, 'en')
    const b = controller.download(OTHER, 'en')
    let disposed = false
    const disposal = controller.dispose().then(() => { disposed = true })
    expect(signals.every(signal => signal.aborted)).toBe(true)
    first.resolve(new Response('late HTML'))
    await a
    expect(disposed).toBe(false)
    second.reject(new Error('aborted second preflight'))
    await b
    await disposal
    expect(disposed).toBe(true)
    expect(save).not.toHaveBeenCalled()
    expect(controller.store.getSnapshot()).toEqual({ bySession: {}, notice: null })
  })

  it('uses the document-relative default carrier and browser download anchor', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response('html'))
    vi.stubGlobal('fetch', fetcher)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const controller = new SessionHtmlDownloadController()

    await controller.download(SID, 'pt')

    expect(fetcher.mock.calls[0]?.[0]).toBe(`api/session.html?sessionId=${SID}&lang=pt`)
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'HEAD' })
    expect(click).toHaveBeenCalledOnce()
    const anchor = click.mock.instances[0] as HTMLAnchorElement
    expect(anchor.getAttribute('href')).toBe(`api/session.html?sessionId=${SID}&lang=pt`)
    expect(anchor.download).toBe('session-session-html-controller.html')
  })
})
