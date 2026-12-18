/**
 * Bounded HTTP(S) download for `read_image` URL sources. Literal hosts and DNS
 * answers are checked against a public-address policy, the validated addresses
 * pin the connection, redirects are revalidated hop by hop, and the response is
 * read only after an image content type is declared and within the byte cap.
 * @module @deepseek-ai/dsh-tool-fs/src/image-url
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage, RequestOptions } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { LookupFunction } from 'node:net'
import { ImageInputError } from './image-error.ts'

/** Default `User-Agent` for URL image downloads. */
export const DEFAULT_IMAGE_URL_USER_AGENT = 'deepseek-harness/0.0.1 (+https://github.com/deepseek-ai)'

/** Maximum accepted image URL length, matching the local web fetch provider. */
export const IMAGE_URL_MAX_LENGTH = 2048

/** Resolved download limits (the plugin's Config supplies defaults). */
export interface ImageUrlFetchLimits {
  /** Maximum response body bytes read from one URL. */
  maxBytes: number
  /** Total deadline for DNS, redirects, headers, and body. */
  timeoutMs: number
  /** Maximum redirect hops followed; 0 refuses every redirect. */
  maxRedirects: number
  /** `User-Agent` header sent on every request. */
  userAgent: string
}

/** One resolved address with its IP family. */
export interface ImageUrlAddress {
  /** A normalized IPv4 or IPv6 literal returned by the resolver. */
  address: string
  /** The address family used by the connection lookup. */
  family: 4 | 6
}

/** Test seams for the transport; production callers omit them. */
export interface ImageUrlFetchDependencies {
  /** Resolve a hostname to candidate addresses; defaults to the platform DNS lookup. */
  lookup?: (hostname: string) => Promise<readonly ImageUrlAddress[]>
  /** Whether a resolved address may be contacted; defaults to {@link isPublicAddress}. */
  isAddressAllowed?: (address: string, family: 4 | 6) => boolean
}

/** The bytes downloaded for one URL image plus its terminal URL and declared type. */
export interface FetchedImageUrl {
  /** Downloaded response body bytes. */
  bytes: Uint8Array
  /** Final URL after redirects; this is the source recorded in the result. */
  finalUrl: string
  /** Response media type before parameters, lower-cased. */
  contentType: string
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

function parseIpv4(hostname: string): [number, number, number, number] | undefined {
  const parts = hostname.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/u.test(part))) return undefined
  const octets = parts.map(Number)
  if (octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return undefined
  return octets as [number, number, number, number]
}

function blockedIpv4(hostname: string): boolean {
  const octets = parseIpv4(hostname)
  if (octets === undefined) return false
  const [a, b, c] = octets
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113)
}

function parseIpv6Side(value: string): number[] | undefined {
  if (value === '') return []
  const words: number[] = []
  for (const part of value.split(':')) {
    if (!/^[0-9a-f]{1,4}$/iu.test(part)) return undefined
    words.push(Number.parseInt(part, 16))
  }
  return words
}

function parseIpv6(hostname: string): number[] | undefined {
  let value = hostname.toLowerCase()
  if (value.includes('.')) {
    const separator = value.lastIndexOf(':')
    if (separator === -1) return undefined
    const tail = parseIpv4(value.slice(separator + 1))
    if (tail === undefined) return undefined
    const [a, b, c, d] = tail
    value = `${value.slice(0, separator)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = value.split('::')
  if (halves.length > 2) return undefined
  const head = parseIpv6Side(halves[0] ?? '')
  const tail = parseIpv6Side(halves[1] ?? '')
  if (head === undefined || tail === undefined) return undefined
  if (halves.length === 1) return head.length === 8 ? head : undefined
  const missing = 8 - head.length - tail.length
  if (missing < 1) return undefined
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

function wordAt(words: readonly number[], index: number): number {
  return words[index] ?? 0
}

function embeddedIpv4(words: readonly number[]): string {
  const high = wordAt(words, 6)
  const low = wordAt(words, 7)
  return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`
}

function blockedIpv6(hostname: string): boolean {
  const words = parseIpv6(hostname)
  if (words === undefined) return false
  const first = wordAt(words, 0)
  const second = wordAt(words, 1)
  const third = wordAt(words, 2)
  const sixth = wordAt(words, 5)
  const firstFiveZero = words.slice(0, 5).every(word => word === 0)
  if ((firstFiveZero && (sixth === 0 || sixth === 0xffff)) && blockedIpv4(embeddedIpv4(words))) return true
  if (first === 0x0064 && second === 0xff9b && words.slice(2, 6).every(word => word === 0) && blockedIpv4(embeddedIpv4(words))) return true
  if (first === 0x2002 && blockedIpv4(`${second >>> 8}.${second & 0xff}.${third >>> 8}.${third & 0xff}`)) return true
  if (words.every(word => word === 0) || (words.slice(0, 7).every(word => word === 0) && wordAt(words, 7) === 1)) return true
  return (first & 0xfe00) === 0xfc00
    || (first & 0xffc0) === 0xfe80
    || (first & 0xffc0) === 0xfec0
    || (first & 0xff00) === 0xff00
    || (first === 0x0100 && words.slice(1, 4).every(word => word === 0))
    || (first === 0x2001 && (second === 0x0000 || second === 0x0002 || second === 0x0db8 || (second & 0xfff0) === 0x0010))
    || first === 0x2002
}

function bareHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/gu, '').toLowerCase().replace(/\.$/u, '')
}

/**
 * Whether one numeric IP address belongs to a public routable range. Loopback,
 * private, link-local, documentation, benchmark, multicast, unspecified, and
 * transition ranges that embed those IPv4 ranges are refused.
 * @param address - an IPv4 or IPv6 literal.
 * @param family - the address family reported by the resolver.
 * @returns true when the address is public.
 */
export function isPublicAddress(address: string, family: 4 | 6): boolean {
  return family === 4 ? !blockedIpv4(address) : !blockedIpv6(address)
}

/**
 * Parse and validate an image URL without network I/O. HTTP(S) only; embedded
 * credentials, non-http(s) schemes, over-long URLs, localhost names, and
 * non-public IP literals are refused.
 * @param input - the raw `url` argument.
 * @returns the parsed URL.
 * @throws ImageInputError `IMAGE_URL_INVALID` or `IMAGE_URL_BLOCKED`.
 */
export function validateImageUrl(input: string): URL {
  if (input.length > IMAGE_URL_MAX_LENGTH) {
    throw new ImageInputError(`cannot read image URL: URL exceeds the maximum length of ${IMAGE_URL_MAX_LENGTH}`, 'IMAGE_URL_INVALID')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch (error: unknown) {
    throw new ImageInputError('cannot read image URL: invalid URL', 'IMAGE_URL_INVALID', { cause: error })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ImageInputError('cannot read image URL: only http and https URLs are supported', 'IMAGE_URL_INVALID')
  }
  if (url.username !== '' || url.password !== '') {
    throw new ImageInputError('cannot read image URL: credentials in URLs are not supported', 'IMAGE_URL_INVALID')
  }
  const hostname = bareHostname(url.hostname)
  if (hostname === '' || hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new ImageInputError(`cannot read image URL "${url.href}": local network URLs are not allowed`, 'IMAGE_URL_BLOCKED')
  }
  const family = isIP(hostname)
  if ((family === 4 && blockedIpv4(hostname)) || (family === 6 && blockedIpv6(hostname))) {
    throw new ImageInputError(`cannot read image URL "${url.href}": local or private network URLs are not allowed`, 'IMAGE_URL_BLOCKED')
  }
  return url
}

const defaultLookup = async (hostname: string): Promise<readonly ImageUrlAddress[]> => {
  const resolved = await dnsLookup(hostname, { all: true })
  return resolved.map((entry) => {
    const family = isIP(entry.address)
    if (family !== 4 && family !== 6) throw /* plain-error: internal resolver result mapped to ImageInputError by the caller */ new Error(`resolver returned an unsupported address for ${hostname}`)
    return { address: entry.address, family }
  })
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  if (reason === undefined) return new DOMException('The operation was aborted.', 'AbortError')
  const message = typeof reason === 'string' ? reason : 'The operation was aborted.'
  return /* plain-error: wrap a non-Error caller abort reason for typed rejection */ new Error(message)
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortReason(signal)
}

function waitForAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        const normalized = error instanceof Error
          ? error
          : /* plain-error: preserve a non-Error resolver rejection in a typed Promise */ new Error('image URL hostname lookup failed')
        reject(normalized)
      },
    )
  })
}

function pinnedLookup(addresses: readonly ImageUrlAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const family = options.family === 4 || options.family === 6 ? options.family : undefined
    const candidates = family === undefined ? addresses : addresses.filter(entry => entry.family === family)
    if (candidates.length === 0) {
      const error = Object.assign(/* plain-error: Node lookup callback requires an Error object with a code; the outer fetch maps it */ new Error('no validated address for the requested family'), { code: 'ENOTFOUND' })
      callback(error, [], 0)
      return
    }
    if (options.all === true) {
      callback(null, candidates.map(entry => ({ address: entry.address, family: entry.family })), 0)
      return
    }
    const [first] = candidates
    if (first === undefined) {
      const error = Object.assign(/* plain-error: Node lookup callback requires an Error object */ new Error('no validated address for the requested family'), { code: 'ENOTFOUND' })
      callback(error, [], 0)
      return
    }
    callback(null, first.address, first.family)
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function normalizedMediaType(contentType: string | undefined): string {
  return (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function networkErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
    const detail = code === undefined ? error.message : `${error.message} (${code})`
    return detail.length > 200 ? `${detail.slice(0, 197)}...` : detail
  }
  return String(error)
}

async function requestImageUrl(
  url: URL,
  limits: ImageUrlFetchLimits,
  signal: AbortSignal,
  lookup: (hostname: string) => Promise<readonly ImageUrlAddress[]>,
  isAddressAllowed: (address: string, family: 4 | 6) => boolean,
): Promise<IncomingMessage> {
  throwIfAborted(signal)
  const hostname = bareHostname(url.hostname)
  let pinned: LookupFunction | undefined
  if (isIP(hostname) === 0) {
    const addresses = await waitForAbort(lookup(hostname), signal)
    if (addresses.length === 0) {
      throw new ImageInputError(`cannot read image URL "${url.href}": hostname "${hostname}" did not resolve to any address`, 'IMAGE_URL_FETCH_FAILED')
    }
    if (addresses.some(entry => !isAddressAllowed(entry.address, entry.family))) {
      throw new ImageInputError(`cannot read image URL "${url.href}": local or private network addresses are not allowed`, 'IMAGE_URL_BLOCKED')
    }
    pinned = pinnedLookup(addresses)
  }
  throwIfAborted(signal)
  const headers = {
    'user-agent': limits.userAgent,
    'accept': 'image/*',
    'accept-encoding': 'identity',
  }
  const options: RequestOptions = {
    method: 'GET',
    headers,
    signal,
    ...(pinned === undefined ? {} : { lookup: pinned }),
  }
  return await new Promise<IncomingMessage>((resolve, reject) => {
    let settled = false
    const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = requestFn(url, options, (response) => {
      settled = true
      resolve(response)
    })
    request.on('error', (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    request.end()
  })
}

async function readImageBody(response: IncomingMessage, maxBytes: number, url: string): Promise<Uint8Array> {
  const declared = headerValue(response.headers['content-length'])
  if (declared !== undefined) {
    const length = Number(declared)
    if (Number.isFinite(length) && length > maxBytes) {
      response.destroy()
      throw new ImageInputError(`cannot read image URL "${url}": image exceeds the ${maxBytes}-byte download limit`, 'IMAGE_URL_TOO_LARGE')
    }
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength
    if (total > maxBytes) {
      response.destroy()
      throw new ImageInputError(`cannot read image URL "${url}": image exceeds the ${maxBytes}-byte download limit`, 'IMAGE_URL_TOO_LARGE')
    }
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Download one image URL under transport safety limits. Each redirect target is
 * revalidated, DNS answers are pinned into the connection, the response must
 * declare image content before its body is read, and the body is capped at
 * `maxBytes`; image signatures and decoding remain the caller's responsibility.
 * @param input - the raw URL string.
 * @param limits - resolved byte, time, redirect, and User-Agent limits.
 * @param signal - optional caller cancellation.
 * @param deps - optional transport seams used by focused tests.
 * @returns bytes, final URL, and normalized declared content type.
 * @throws ImageInputError for invalid or blocked URLs, transport failures, timeouts, and oversized responses.
 */
export async function fetchImageUrl(
  input: string,
  limits: ImageUrlFetchLimits,
  signal?: AbortSignal,
  deps: ImageUrlFetchDependencies = {},
): Promise<FetchedImageUrl> {
  throwIfAborted(signal)
  const controller = new AbortController()
  const timeoutState = { fired: false }
  const onAbort = (): void => {
    if (signal !== undefined) controller.abort(abortReason(signal))
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timeoutState.fired = true
    controller.abort(new DOMException('image URL fetch timed out', 'TimeoutError'))
  }, limits.timeoutMs)
  try {
    let current = validateImageUrl(input)
    const lookup = deps.lookup ?? defaultLookup
    const isAddressAllowed = deps.isAddressAllowed ?? isPublicAddress
    let redirects = 0
    for (;;) {
      const response = await requestImageUrl(current, limits, controller.signal, lookup, isAddressAllowed)
      const status = response.statusCode ?? 0
      if (REDIRECT_STATUSES.has(status)) {
        const location = headerValue(response.headers.location)
        response.destroy()
        if (location === undefined || location === '') {
          throw new ImageInputError(`cannot read image URL "${current.href}": redirect response (HTTP ${status}) has no Location header`, 'IMAGE_URL_FETCH_FAILED')
        }
        if (redirects >= limits.maxRedirects) {
          throw new ImageInputError(`cannot read image URL "${current.href}": exceeded the maximum of ${limits.maxRedirects} redirects`, 'IMAGE_URL_FETCH_FAILED')
        }
        let next: URL
        try {
          next = new URL(location, current)
        } catch (error: unknown) {
          throw new ImageInputError(`cannot read image URL "${current.href}": invalid redirect Location "${location}"`, 'IMAGE_URL_FETCH_FAILED', { cause: error })
        }
        current = validateImageUrl(next.href)
        redirects += 1
        continue
      }
      if (status < 200 || status >= 300) {
        const statusText = response.statusMessage === undefined || response.statusMessage === '' ? '' : ` ${response.statusMessage}`
        response.destroy()
        throw new ImageInputError(`cannot read image URL "${current.href}": server returned HTTP ${status}${statusText}`, 'IMAGE_URL_FETCH_FAILED')
      }
      const contentType = normalizedMediaType(headerValue(response.headers['content-type']))
      if (!contentType.startsWith('image/')) {
        response.destroy()
        throw new ImageInputError(
          `cannot read image URL "${current.href}": content-type "${contentType === '' ? 'unknown' : contentType}" is not image content; read_image accepts PNG/JPEG/WebP/GIF images`,
          'IMAGE_UNSUPPORTED_FORMAT',
        )
      }
      const bytes = await readImageBody(response, limits.maxBytes, current.href)
      return { bytes, finalUrl: current.href, contentType }
    }
  } catch (error: unknown) {
    throwIfAborted(signal)
    if (error instanceof ImageInputError) throw error
    if (timeoutState.fired) {
      throw new ImageInputError(`cannot read image URL "${input}": request timed out after ${limits.timeoutMs} ms`, 'IMAGE_URL_TIMEOUT', { cause: error })
    }
    throw new ImageInputError(`cannot read image URL "${input}": ${networkErrorDetail(error)}`, 'IMAGE_URL_FETCH_FAILED', { cause: error })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
