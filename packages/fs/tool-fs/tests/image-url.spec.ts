/** URL image download policy and transport behavior over real local HTTP fixtures. */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  IMAGE_URL_MAX_LENGTH, fetchImageUrl, isPublicAddress, validateImageUrl,
} from '../src/image-url.ts'
import type { ImageUrlFetchDependencies, ImageUrlFetchLimits } from '../src/image-url.ts'

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')

const LIMITS: ImageUrlFetchLimits = {
  maxBytes: 1024,
  timeoutMs: 2_000,
  maxRedirects: 5,
  userAgent: 'dsh-test-agent/1.0',
}

/** Resolve test hostnames to the local fixture server and allow its loopback address. */
const LOCAL_DEPS: ImageUrlFetchDependencies = {
  lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  isAddressAllowed: () => true,
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void

async function startServer(handler: Handler): Promise<{ port: number; server: Server }> {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve()
    })
  })
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
  })
  return { port: (server.address() as AddressInfo).port, server }
}

function imageResponse(response: ServerResponse, body: Uint8Array = PNG_1X1, mediaType = 'image/png'): void {
  response.writeHead(200, { 'content-type': mediaType, 'content-length': body.byteLength })
  response.end(body)
}

describe('validateImageUrl', () => {
  it('accepts public HTTP(S) URLs', () => {
    expect(validateImageUrl('https://example.com/a.png?x=1').href).toBe('https://example.com/a.png?x=1')
    expect(validateImageUrl('http://8.8.8.8/image.gif').hostname).toBe('8.8.8.8')
    expect(validateImageUrl('https://[2606:4700:4700::1111]/image.png').hostname).toBe('[2606:4700:4700::1111]')
  })

  it.each([
    ['not a url', 'IMAGE_URL_INVALID'],
    ['ftp://example.com/a.png', 'IMAGE_URL_INVALID'],
    ['file:///tmp/a.png', 'IMAGE_URL_INVALID'],
    ['https://user:secret@example.com/a.png', 'IMAGE_URL_INVALID'],
    ['http://localhost/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://localhost./a.png', 'IMAGE_URL_BLOCKED'],
    ['http://foo.localhost/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://127.0.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://127.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://0.0.0.0/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://10.0.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://100.64.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://169.254.169.254/latest/meta-data/', 'IMAGE_URL_BLOCKED'],
    ['http://172.16.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://192.168.1.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://192.0.2.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://198.18.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://203.0.113.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://224.0.0.1/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[::1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[::]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[::ffff:127.0.0.1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[fc00::1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[fe80::1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[ff02::1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[64:ff9b::7f00:1]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[2002:7f00:1::]/a.png', 'IMAGE_URL_BLOCKED'],
    ['http://[2001:db8::1]/a.png', 'IMAGE_URL_BLOCKED'],
  ] as const)('refuses %s with %s', (input, code) => {
    expect(() => validateImageUrl(input)).toThrow(expect.objectContaining({ code }))
  })

  it('refuses over-long URLs', () => {
    expect(() => validateImageUrl(`https://example.com/${'a'.repeat(IMAGE_URL_MAX_LENGTH)}`))
      .toThrow(expect.objectContaining({ code: 'IMAGE_URL_INVALID' }))
  })

  it('does not echo a URL containing credentials in the refusal', () => {
    expect(() => validateImageUrl('https://user:secret@example.com/a.png'))
      .toThrow(expect.not.stringContaining('secret'))
  })
})

describe('isPublicAddress', () => {
  it('classifies public and non-public literals', () => {
    expect(isPublicAddress('8.8.8.8', 4)).toBe(true)
    expect(isPublicAddress('2606:4700:4700::1111', 6)).toBe(true)
    expect(isPublicAddress('192.168.1.1', 4)).toBe(false)
    expect(isPublicAddress('::ffff:10.0.0.1', 6)).toBe(false)
    expect(isPublicAddress('64:ff9b::a00:1', 6)).toBe(false)
    expect(isPublicAddress('2002:c0a8:101::1', 6)).toBe(false)
  })
})

describe('fetchImageUrl', () => {
  it('downloads image bytes with the configured headers and returns the terminal URL', async () => {
    const seen: { url: string | undefined; headers: IncomingMessage['headers'] }[] = []
    const { port } = await startServer((request, response) => {
      seen.push({ url: request.url, headers: request.headers })
      imageResponse(response, PNG_1X1, 'Image/PNG; charset=binary')
    })
    const result = await fetchImageUrl(`http://images.test:${port}/assets/pixel.png`, LIMITS, undefined, LOCAL_DEPS)

    expect(Buffer.from(result.bytes)).toEqual(PNG_1X1)
    expect(result.finalUrl).toBe(`http://images.test:${port}/assets/pixel.png`)
    expect(result.contentType).toBe('image/png')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.headers['user-agent']).toBe(LIMITS.userAgent)
    expect(seen[0]?.headers.accept).toBe('image/*')
    expect(seen[0]?.headers['accept-encoding']).toBe('identity')
  })

  it('follows same-origin and cross-origin redirects after revalidating each hop', async () => {
    const other = await startServer((_request, response) => {
      imageResponse(response, PNG_1X1)
    })
    const first = await startServer((request, response) => {
      if (request.url === '/start') {
        response.writeHead(302, { location: '/same?from=start' })
        response.end()
        return
      }
      if (request.url === '/same?from=start') {
        response.writeHead(301, { location: `http://cdn.test:${other.port}/final.png` })
        response.end()
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('missing')
    })

    const result = await fetchImageUrl(`http://images.test:${first.port}/start`, LIMITS, undefined, LOCAL_DEPS)
    expect(Buffer.from(result.bytes)).toEqual(PNG_1X1)
    expect(result.finalUrl).toBe(`http://cdn.test:${other.port}/final.png`)
  })

  it('refuses a redirect to a private literal or non-http scheme', async () => {
    const { port } = await startServer((request, response) => {
      response.writeHead(302, { location: request.url === '/private' ? 'http://127.0.0.1/a.png' : 'file:///etc/passwd' })
      response.end()
    })
    await expect(fetchImageUrl(`http://images.test:${port}/private`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_BLOCKED' })
    await expect(fetchImageUrl(`http://images.test:${port}/scheme`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_INVALID' })
  })

  it('refuses missing Location, excessive redirects, and non-image or failed responses', async () => {
    const { port } = await startServer((request, response) => {
      if (request.url === '/missing-location') {
        response.writeHead(302)
        response.end()
        return
      }
      if (request.url === '/loop') {
        response.writeHead(302, { location: '/loop?again' })
        response.end()
        return
      }
      if (request.url === '/html') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end('<p>not an image</p>')
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('nope')
    })

    await expect(fetchImageUrl(`http://images.test:${port}/missing-location`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_FETCH_FAILED' })
    await expect(fetchImageUrl(`http://images.test:${port}/loop`, { ...LIMITS, maxRedirects: 2 }, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_FETCH_FAILED' })
    await expect(fetchImageUrl(`http://images.test:${port}/html`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_UNSUPPORTED_FORMAT' })
    await expect(fetchImageUrl(`http://images.test:${port}/missing`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_FETCH_FAILED' })
  })

  it('caps both declared and streamed bodies at maxBytes', async () => {
    const { port } = await startServer((request, response) => {
      if (request.url === '/declared') {
        imageResponse(response, PNG_1X1)
        return
      }
      response.writeHead(200, { 'content-type': 'image/png' })
      response.write(PNG_1X1)
      response.end(Buffer.alloc(64))
    })
    await expect(fetchImageUrl(`http://images.test:${port}/declared`, { ...LIMITS, maxBytes: PNG_1X1.length - 1 }, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_TOO_LARGE' })
    await expect(fetchImageUrl(`http://images.test:${port}/streamed`, { ...LIMITS, maxBytes: PNG_1X1.length + 8 }, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_TOO_LARGE' })

    const exact = await fetchImageUrl(`http://images.test:${port}/declared`, { ...LIMITS, maxBytes: PNG_1X1.length }, undefined, LOCAL_DEPS)
    expect(exact.bytes.byteLength).toBe(PNG_1X1.length)
  })

  it('times out and aborts in-flight work', async () => {
    const { port } = await startServer(() => {
      // Intentionally leave the request open until the client aborts.
    })
    await expect(fetchImageUrl(`http://images.test:${port}/slow`, { ...LIMITS, timeoutMs: 150 }, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_TIMEOUT' })

    const controller = new AbortController()
    const reason = new Error('caller stopped the download')
    const pending = fetchImageUrl(`http://images.test:${port}/slow`, LIMITS, controller.signal, LOCAL_DEPS)
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })

  it('blocks private DNS answers, mixed answers, and private literals without opening a connection', async () => {
    let requests = 0
    const { port } = await startServer((_request, response) => {
      requests += 1
      imageResponse(response)
    })
    const blockedLookup: ImageUrlFetchDependencies = {
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    }
    await expect(fetchImageUrl(`http://images.test:${port}/a.png`, LIMITS, undefined, blockedLookup))
      .rejects.toMatchObject({ code: 'IMAGE_URL_BLOCKED' })
    await expect(fetchImageUrl('http://mixed.test/a.png', LIMITS, undefined, {
      lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }],
    })).rejects.toMatchObject({ code: 'IMAGE_URL_BLOCKED' })
    await expect(fetchImageUrl(`http://127.0.0.1:${port}/a.png`, LIMITS, undefined, LOCAL_DEPS))
      .rejects.toMatchObject({ code: 'IMAGE_URL_BLOCKED' })
    expect(requests).toBe(0)
  })

  it('reports empty DNS answers and caller cancellation before start', async () => {
    await expect(fetchImageUrl('http://empty.test/a.png', LIMITS, undefined, { lookup: async () => [] }))
      .rejects.toMatchObject({ code: 'IMAGE_URL_FETCH_FAILED' })
    const controller = new AbortController()
    const reason = new Error('cancelled first')
    controller.abort(reason)
    await expect(fetchImageUrl('https://example.com/a.png', LIMITS, controller.signal, LOCAL_DEPS)).rejects.toBe(reason)
  })
})
