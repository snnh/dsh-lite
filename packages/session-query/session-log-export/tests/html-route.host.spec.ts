import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq, SurfaceEvent } from '@deepseek-ai/dsh-session'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/index.ts'
import { SESSION_HTML_EXPORT_PATH } from '../src/routes.ts'

const SESSION_ID = 'session-html-route' as SessionId
const CREATED_AT = Date.UTC(2026, 11, 17, 20, 55, 0)

const HEADER: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: SESSION_ID,
  createdAt: CREATED_AT,
  isSeeded: false,
  cwd: '/workspace',
  delegationDepth: 0,
}

function userEvent(seq: number, value: string): SessionEvent<'user/message'> {
  return {
    type: 'user/message',
    seq: brandNumber<SessionSeq>(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      role: 'user',
      id: brandString<MessageId>(`message-${String(seq)}`),
      source: { kind: 'user' },
      content: [{ type: 'text', text: value }],
    },
  }
}

function assistantEvent(seq: number, value: string): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message',
    seq: brandNumber<SessionSeq>(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: brandString<MessageId>(`message-${String(seq)}`),
        source: { kind: 'model', provider: 'test', model: 'test' },
        content: [{ type: 'text', text: value }],
      },
      stream: [],
    },
  }
}

const EVENTS: SurfaceEvent[] = [
  userEvent(1, 'Route question'),
  assistantEvent(2, 'Route answer'),
]

function missingSessionError(): Error {
  return Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
}

interface QueryOverrides {
  readonly readSurface?: (id: SessionId) => Promise<unknown>
  readonly readTitle?: (id: SessionId, signal?: AbortSignal) => Promise<unknown>
  readonly readSession?: (id: SessionId) => Promise<unknown>
}

function query(overrides: QueryOverrides = {}): unknown {
  return {
    readSurface: overrides.readSurface
      ?? (async () => ({ session: HEADER, inheritedEventCount: 0, capturedThroughSeq: 2, events: EVENTS })),
    readTitle: overrides.readTitle
      ?? (async () => ({ title: 'Route title from readTitle', eventSeq: 1, updatedAt: CREATED_AT })),
    readSession: overrides.readSession
      ?? (async () => { throw new Error('HTML route must read the active surface') }),
  }
}

async function mounted(sessionQuery: unknown): Promise<{
  readonly shared: ReturnType<HostConnectionService['createSharedFetchHandler']>
  readonly connection: HostConnectionService
  readonly dispose: () => Promise<void>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('commands', { register: () => () => {} } as never)
  if (sessionQuery !== undefined) ctx.provide('sessionQuery', sessionQuery as never)
  new ConnectionAuthentication(ctx)
  const connection = new HostConnectionService(ctx, [])
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber
  return {
    shared: connection.createSharedFetchHandler('/api'),
    connection,
    dispose: () => fiber.dispose(),
  }
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://host${path}`, init)
}

function htmlRequest(sessionId: string = SESSION_ID, lang?: string): Request {
  const query = new URLSearchParams({ sessionId })
  if (lang !== undefined) query.set('lang', lang)
  return request(`${SESSION_HTML_EXPORT_PATH}?${query.toString()}`)
}

describe('Session HTML Fetch route', () => {
  it('registers one GET/HEAD route with headers, sanitized filename, and fiber removal', async () => {
    const { shared, connection, dispose } = await mounted(query())
    const unsafeId = 'session/html route'
    const response = await shared.fetch(htmlRequest(unsafeId), connection.browserPeer)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="session-session_html_route.html"')
    const html = await response.text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('<h1>Route title from readTitle</h1>')
    expect(html).toContain('Route question')
    expect(html).toContain('Route answer')

    const head = await shared.fetch(
      request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${encodeURIComponent(unsafeId)}`, { method: 'HEAD' }),
      connection.browserPeer,
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(head.headers.get('content-disposition')).toBe('attachment; filename="session-session_html_route.html"')
    expect(head.body).toBeNull()

    const realHead = await shared.fetch(
      request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { method: 'HEAD' }),
      connection.browserPeer,
    )
    expect(realHead.status).toBe(200)
    expect(realHead.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(realHead.headers.get('content-disposition')).toBe('attachment; filename="session-session-html-route.html"')
    expect(realHead.body).toBeNull()

    await dispose()
    expect((await shared.fetch(htmlRequest(), connection.browserPeer)).status).toBe(404)
  })

  it('renders the active surface and latest title without reading the shadowed raw log', async () => {
    const readSurface = vi.fn(async () => ({
      session: HEADER,
      inheritedEventCount: 0,
      capturedThroughSeq: 12,
      events: [userEvent(11, 'Follow-up question'), assistantEvent(12, 'Second answer')],
    }))
    const readTitle = vi.fn(async (_id: SessionId, _signal?: AbortSignal) => ({
      title: 'Latest title',
      eventSeq: 3,
      updatedAt: CREATED_AT,
    }))
    const readSession = vi.fn(async () => { throw new Error('must not read raw log') })
    const { shared, connection, dispose } = await mounted({ readSurface, readTitle, readSession })

    const response = await shared.fetch(htmlRequest(), connection.browserPeer)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<h1>Latest title</h1>')
    expect(html).toContain('Follow-up question')
    expect(html).toContain('Second answer')
    expect(html).not.toContain('Original question')
    expect(html).not.toContain('Original answer')
    expect(readSurface).toHaveBeenCalledOnce()
    expect(readSurface).toHaveBeenCalledWith(SESSION_ID)
    expect(readTitle).toHaveBeenCalledOnce()
    const [titleId, titleSignal] = readTitle.mock.calls[0]!
    expect(titleId).toBe(SESSION_ID)
    expect(titleSignal).toBeInstanceOf(AbortSignal)
    expect(readSession).not.toHaveBeenCalled()
    await dispose()
  })

  it('validates the query before reporting missing export services', async () => {
    const { shared, connection, dispose } = await mounted(undefined)
    expect((await shared.fetch(request(SESSION_HTML_EXPORT_PATH), connection.browserPeer)).status).toBe(400)
    expect((await shared.fetch(request(`${SESSION_HTML_EXPORT_PATH}?sessionId=`), connection.browserPeer)).status).toBe(400)
    expect((await shared.fetch(request(`${SESSION_HTML_EXPORT_PATH}?sessionId=session-1&lang=xx`), connection.browserPeer)).status).toBe(500)
    expect((await shared.fetch(
      request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { method: 'HEAD' }),
      connection.browserPeer,
    )).status).toBe(500)
    await dispose()
  })

  it('maps a missing Session to 404 and sanitizes every other read failure', async () => {
    const missingSurface = await mounted(query({
      readSurface: async () => { throw missingSessionError() },
    }))
    const surfaceResponse = await missingSurface.shared.fetch(htmlRequest(), missingSurface.connection.browserPeer)
    expect(surfaceResponse.status).toBe(404)
    expect(await surfaceResponse.text()).toBe('session not found')
    await missingSurface.dispose()

    const missingTitle = await mounted(query({
      readTitle: async () => { throw missingSessionError() },
    }))
    const titleResponse = await missingTitle.shared.fetch(htmlRequest(), missingTitle.connection.browserPeer)
    expect(titleResponse.status).toBe(404)
    expect(await titleResponse.text()).toBe('session not found')
    await missingTitle.dispose()

    const brokenSurface = await mounted(query({
      readSurface: async () => { throw new Error('failed at /private/host/session.v4.jsonl') },
    }))
    const brokenSurfaceResponse = await brokenSurface.shared.fetch(htmlRequest(), brokenSurface.connection.browserPeer)
    expect(brokenSurfaceResponse.status).toBe(500)
    const surfaceDetail = await brokenSurfaceResponse.text()
    expect(surfaceDetail).toBe('session html export failed to read the stored log')
    expect(surfaceDetail).not.toContain('/private/host')
    await brokenSurface.dispose()

    const brokenTitle = await mounted(query({
      readTitle: async () => { throw new Error('failed at /private/host/session.v4.jsonl') },
    }))
    const brokenTitleResponse = await brokenTitle.shared.fetch(htmlRequest(), brokenTitle.connection.browserPeer)
    expect(brokenTitleResponse.status).toBe(500)
    const titleDetail = await brokenTitleResponse.text()
    expect(titleDetail).toBe('session html export failed to read the stored log')
    expect(titleDetail).not.toContain('/private/host')
    await brokenTitle.dispose()
  })

  it('uses the validated lang query, localizes output, and downgrades unsupported values', async () => {
    const title = '语言标题'
    const { shared, connection, dispose } = await mounted(query({
      readTitle: async () => ({ title, eventSeq: 1, updatedAt: CREATED_AT }),
    }))
    const zh = await shared.fetch(htmlRequest(SESSION_ID, 'zh'), connection.browserPeer)
    expect(zh.status).toBe(200)
    const zhHtml = await zh.text()
    expect(zhHtml).toContain('<html lang="zh-CN">')
    expect(zhHtml).toContain(`<h1>${title}</h1>`)
    expect(zhHtml).toContain('用户')
    expect(zhHtml).toContain('由 DeepSeek Harness 导出')

    const zhBase = await (await shared.fetch(htmlRequest(SESSION_ID, 'zh-CN'), connection.browserPeer)).text()
    expect(zhBase).toContain('<html lang="zh-CN">')

    const jaHtml = await (await shared.fetch(htmlRequest(SESSION_ID, 'ja'), connection.browserPeer)).text()
    expect(jaHtml).toContain('<html lang="ja">')
    expect(jaHtml).toContain('ユーザー')

    for (const lang of ['xx', '<script>', '']) {
      const fallback = await shared.fetch(htmlRequest(SESSION_ID, lang), connection.browserPeer)
      expect(fallback.status).toBe(200)
      const fallbackHtml = await fallback.text()
      expect(fallbackHtml).toContain('<html lang="en">')
      expect(fallbackHtml).toContain('User')
    }
    await dispose()
  })

  it('observes aborts before and during the surface and title reads', async () => {
    const before = await mounted(query())
    const preAborted = new AbortController()
    preAborted.abort()
    const preAbortedRequest = request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { signal: preAborted.signal })
    await expect(before.shared.fetch(preAbortedRequest, before.connection.browserPeer)).rejects.toMatchObject({ name: 'AbortError' })
    await before.dispose()

    const surfaceGate = Promise.withResolvers<unknown>()
    const readSurface = vi.fn(() => surfaceGate.promise)
    const readTitle = vi.fn(async () => ({ title: 'T', eventSeq: 1, updatedAt: CREATED_AT }))
    const duringSurface = await mounted({ readSurface, readTitle })
    const surfaceAbort = new AbortController()
    const surfaceRequest = request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { signal: surfaceAbort.signal })
    const surfacePending = duringSurface.shared.fetch(surfaceRequest, duringSurface.connection.browserPeer)
    await vi.waitFor(() => { expect(readSurface).toHaveBeenCalledOnce() })
    surfaceAbort.abort()
    surfaceGate.resolve({ session: HEADER, inheritedEventCount: 0, capturedThroughSeq: 2, events: EVENTS })
    await expect(surfacePending).rejects.toMatchObject({ name: 'AbortError' })
    expect(readTitle).not.toHaveBeenCalled()
    await duringSurface.dispose()

    const titleGate = Promise.withResolvers<unknown>()
    const titleRead = vi.fn(() => titleGate.promise)
    const duringTitle = await mounted({
      readSurface: async () => ({ session: HEADER, inheritedEventCount: 0, capturedThroughSeq: 2, events: EVENTS }),
      readTitle: titleRead,
    })
    const titleAbort = new AbortController()
    const titleRequest = request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { signal: titleAbort.signal })
    const titlePending = duringTitle.shared.fetch(titleRequest, duringTitle.connection.browserPeer)
    await vi.waitFor(() => { expect(titleRead).toHaveBeenCalledOnce() })
    titleAbort.abort()
    titleGate.resolve({ title: 'Late title', eventSeq: 1, updatedAt: CREATED_AT })
    await expect(titlePending).rejects.toMatchObject({ name: 'AbortError' })
    await duringTitle.dispose()
  })

  it('rejects unauthenticated and non-owner requests before the route runs', async () => {
    const readSurface = vi.fn(async () => ({ session: HEADER, inheritedEventCount: 0, capturedThroughSeq: 2, events: EVENTS }))
    const readTitle = vi.fn(async () => ({ title: 'Auth title', eventSeq: 1, updatedAt: CREATED_AT }))
    const { shared, connection, dispose } = await mounted({ readSurface, readTitle })

    expect(connection.admit({
      headers: { host: '127.0.0.1:3080' },
      method: 'GET',
      url: `http://127.0.0.1:3080${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`,
    })).toEqual({ rejection: 401 })
    expect(connection.admit({
      headers: { host: '127.0.0.1:3080', origin: 'http://untrusted.example' },
      method: 'HEAD',
      url: `http://127.0.0.1:3080${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`,
    })).toEqual({ rejection: 403 })

    const guest = connection.createPeer({ principal: { kind: 'session-html-test-guest', guest: 'test' } as never })
    for (const method of ['GET', 'HEAD']) {
      const response = await shared.fetch(
        request(`${SESSION_HTML_EXPORT_PATH}?sessionId=${SESSION_ID}`, { method }),
        guest,
      )
      expect(response.status).toBe(403)
      expect(await response.text()).toBe('forbidden')
    }
    expect(readSurface).not.toHaveBeenCalled()
    expect(readTitle).not.toHaveBeenCalled()
    await dispose()
  })
})
