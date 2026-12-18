/**
 * The model-facing `read_image` tool commits a PNG/JPEG/WebP/GIF file or downloads
 * a public HTTP(S) image URL. A path without a file extension is identified from
 * its file signature, while the attachment service's full decode stays
 * authoritative. File reads use the call's execution host (`ctx.fs` locally); URL
 * reads use the validated public downloader and never touch `ctx.fs`.
 *
 * The route gate is deliberately stricter than the host upload preflight. An
 * image-reading tool is useful only when the exact calling route can inspect
 * its result, so unknown capability refuses instead of relying on an adapter
 * failure after filesystem and attachment work.
 * @module @deepseek-ai/dsh-tool-fs/src/read-image
 */

import { basename, extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentError, type AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {
  GenericCallView, InferArgs, ParameterSchemaSpec, ToolDefinition, ToolExecution, ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-fs'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { ImageInputError } from './image-error.ts'
import { fetchImageUrl, validateImageUrl } from './image-url.ts'
import { resolveRegularReadTarget } from './read-target.ts'
import type { CallFileSelection } from './exec-host.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

/** Extensions `read_image` accepts; magic-byte validation at the attachment service stays authoritative. */
const IMAGE_EXTENSIONS: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const

function matchesBytes(data: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, index) => data[offset + index] === byte)
}

function matchesAscii(data: Uint8Array, offset: number, value: string): boolean {
  if (data.byteLength < offset + value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (data[offset + index] !== value.charCodeAt(index)) return false
  }
  return true
}

/**
 * Identify the media type declared by a supported image file signature.
 * @param data - file bytes read through the current filesystem backend.
 * @returns the detected supported media type, or undefined for other bytes.
 */
export function sniffImageMediaType(data: Uint8Array): ImageMediaType | undefined {
  if (matchesBytes(data, 0, PNG_SIGNATURE)) return 'image/png'
  if (matchesBytes(data, 0, JPEG_SIGNATURE)) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

const IMAGE_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true },
      },
    },
  },
} as const

/** The structured outcome declared by the `read_image` output schema. */
export interface ImageReadValue {
  /** Canonical absolute path in the filesystem provider's execution world, or the final URL for a URL read. */
  path: string
  image: {
    attachmentId: string
    mediaType: ImageMediaType
    bytes: number
    width: number
    height: number
    name?: string
    /** Orientation-applied file dimensions before normalization; present only when storage reduced it. */
    originalDimensions?: {
      width: number
      height: number
    }
  }
}

/**
 * Map a model-supplied path to its declared image media type by extension.
 * @param filePath - the raw `file_path` argument (not yet resolved).
 * @returns the declared media type, or undefined when the path does not claim an image.
 */
export function imageMediaTypeForPath(filePath: string): ImageMediaType | undefined {
  return IMAGE_EXTENSIONS[extname(filePath).toLowerCase()]
}

/**
 * Enforce the strict image-capability gate for the calling route. Resolves the
 * session's latest routed provider/model (request header config, then agent
 * options) and requires the exact resolved route to declare `image` input explicitly.
 * @param ctx - the plugin context used to resolve the optional `llm` service.
 * @param exec - the tool-execution context supplying the calling agent.
 * @param requestedPath - the raw, not-yet-resolved path or URL rendered in refusal messages.
 * @throws ToolContextUnavailableError when no Agent route or `llm` service is available.
 * @throws ImageInputError `MODEL_DOES_NOT_SUPPORT_IMAGES` when the route does not declare image input.
 */
export async function assertImageCapableRoute(ctx: Context, exec: ToolExecution, requestedPath: string): Promise<void> {
  const routed = exec.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? exec.agent?.options.provider
  const model = routed?.model ?? exec.agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new ToolContextUnavailableError(`cannot read "${requestedPath}" as an image: the current model route could not be resolved`)
  }
  const active = await llm.resolveModelInfo(provider, model, exec.signal)
  if (active.inputModalities === undefined || !active.inputModalities.includes('image')) {
    throw new ImageInputError(
      `cannot read "${requestedPath}" as an image: model "${model}" does not declare image input; switch to an image-capable model to read images`,
      'MODEL_DOES_NOT_SUPPORT_IMAGES',
    )
  }
}

/** Refuse a media type outside the deployment's accepted set, naming the offending path. */
function assertDeploymentAccepts(attachments: AttachmentStore, mediaType: ImageMediaType, displayPath: string): void {
  if (!attachments.imageLimits.mediaTypes.includes(mediaType)) {
    throw new ImageInputError(`cannot read "${displayPath}": ${mediaType} images are not accepted by this deployment`, 'IMAGE_UNSUPPORTED_FORMAT')
  }
}

/**
 * Re-brand a structured image outcome into the durable attachment reference an
 * `ImageBlock` carries.
 * @param image - the image metadata from the output schema.
 * @returns the branded attachment reference.
 */
export function imageRefFromValue(image: ImageReadValue['image']): ImageAttachmentRef {
  return {
    attachmentId: brandString<AttachmentId>(image.attachmentId),
    mediaType: image.mediaType,
    bytes: image.bytes,
    width: image.width,
    height: image.height,
    ...image.name === undefined ? {} : { name: image.name },
    ...image.originalDimensions === undefined ? {} : {
      originalDimensions: { ...image.originalDimensions },
    },
  }
}

/**
 * Format an image read as the model-facing envelope beside its image block.
 * A downscaled read names the on-disk dimensions and the multiplier that maps
 * coordinates measured on the attached image back onto the original file.
 * @param displayPath - the backend-resolved path or final URL rendered in the envelope's `<path>` element.
 * @param image - the image metadata to summarize.
 * @returns the model-facing envelope; the image itself rides the adjacent image block.
 */
export function formatImageReadOutput(displayPath: string, image: ImageReadValue['image']): string {
  let scaled = ''
  if (image.originalDimensions !== undefined) {
    // Integer rounding can give the two axes slightly different ratios, so the
    // advice names one multiplier only when both round to the same value.
    const x = (image.originalDimensions.width / image.width).toFixed(2)
    const y = (image.originalDimensions.height / image.height).toFixed(2)
    const advice = x === y
      ? `multiply coordinates by ${x}`
      : `multiply x coordinates by ${x} and y coordinates by ${y}`
    scaled = ` (downscaled from ${image.originalDimensions.width}x${image.originalDimensions.height} px; ${advice} to locate features in the original file)`
  }
  return `<path>${displayPath}</path>
<type>image</type>
<content>
${image.mediaType} image, ${image.width}x${image.height} px, ${image.bytes} bytes${scaled}
</content>`
}

/** Project one committed image reference into the schema-declared image metadata. */
function imageReadValue(ref: ImageAttachmentRef): ImageReadValue['image'] {
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...ref.name === undefined ? {} : { name: ref.name },
    ...ref.originalDimensions === undefined ? {} : {
      originalDimensions: { ...ref.originalDimensions },
    },
  }
}

/**
 * Project one structured image read into its model-facing envelope and image.
 * @param value - the image-read outcome.
 * @returns the two content blocks used by native and nested dispatches.
 */
function imageReadContent(value: ImageReadValue): ContentBlock[] {
  return [
    { type: 'text', text: formatImageReadOutput(value.path, value.image) },
    { type: 'image', attachment: imageRefFromValue(value.image) },
  ]
}

/** Facts about one image read that a save-failure report names. */
interface SaveFailureFacts {
  displayPath: string
  /** Lower-cased path extension; empty for an extension-less path. */
  extension: string
  mediaType: ImageMediaType
  /** Whether `mediaType` came from the file signature instead of the extension. */
  sniffed: boolean
}

/**
 * Add the read path and the next step to one `saveImage` rejection. The attachment store
 * classifies its own failures, so an `AttachmentError` keeps its `name` and `code` and only
 * gains a message naming the file and remedy, with the original as `cause`; a code without
 * a remedy, and any value that is not an `AttachmentError`, passes through unchanged.
 * @param error - the value `saveImage` rejected with.
 * @param attachments - the store whose limits the message names.
 * @param facts - the path and media-type facts the message names.
 * @returns the error to throw from the tool body.
 */
function saveFailure(error: unknown, attachments: AttachmentStore, facts: SaveFailureFacts): unknown {
  if (!(error instanceof AttachmentError)) return error
  const detail = saveFailureDetail(error, attachments, facts)
  return detail === undefined
    ? error
    : new AttachmentError(`cannot read "${facts.displayPath}": ${detail}`, error.code, { cause: error })
}

/** The model-facing remedy for one attachment rejection, or undefined when the store message stands. */
function saveFailureDetail(error: AttachmentError, attachments: AttachmentStore, facts: SaveFailureFacts): string | undefined {
  const { extension, mediaType, sniffed } = facts
  // Size refusals stay recoverable tool errors: an oversized image must never
  // enter durable history, where it would ride every later model request past
  // provider-side dimension rejections.
  switch (error.code) {
    case 'IMAGE_DIMENSION_TOO_LARGE':
      return `at least one image side exceeds the ${attachments.imageLimits.maxImageDimension}px limit; downscale the image and read the smaller copy`
    case 'IMAGE_TOO_MANY_PIXELS':
      return `the image exceeds the ${attachments.imageLimits.maxImagePixels}-pixel decoded-size limit; downscale the image and read the smaller copy`
    case 'IMAGE_TOO_LARGE':
    case 'IMAGES_TOO_LARGE':
      return 'the image cannot be stored within the deployment\'s byte limits; downscale the image and read the smaller copy'
    case 'UNSUPPORTED_IMAGE_TYPE':
      return `${mediaType} images are not accepted by this deployment`
    case 'INVALID_IMAGE':
      return 'the bytes do not decode as a supported PNG/JPEG/WebP/GIF image; the file may be truncated or corrupt'
    case 'IMAGE_TYPE_MISMATCH':
      return sniffed
        ? `the file signature claims ${mediaType}, but the bytes decode as a different image format; the file may be corrupt`
        : `the ${extension} extension declares ${mediaType}, but the bytes use a different image format; rename the file to match its actual format if it is PNG/JPEG/WebP/GIF, or convert it to one of those formats`
    case 'ATTACHMENT_WRITE_FAILED':
      return /16-bit PNG/iu.test(error.message)
        ? 'the 16-bit PNG could not be converted to the normalized 8-bit sRGB form; convert it to an 8-bit PNG/JPEG/WebP and retry'
        : undefined
    case 'TOO_MANY_IMAGES':
    case 'INVALID_IMAGE_BASE64':
    case 'INVALID_FILE_BASE64':
    case 'INVALID_ATTACHMENT_REF':
    case 'ATTACHMENT_CORRUPT':
    case 'ATTACHMENT_NOT_FOUND':
    case 'ATTACHMENT_READ_FAILED':
    case 'IMAGE_REQUEST_TOO_LARGE':
    case 'ATTACHMENT_PROJECTION_UNSUPPORTED':
    case 'ATTACHMENT_FILES_UNSUPPORTED':
      return undefined
    /* v8 ignore next -- Closed AttachmentErrorCode union; assertNever checks exhaustiveness at compile time. */
    default:
      return assertNever(error.code)
  }
}

/** Resolved options for the URL-capable `read_image` tool. */
export interface ReadImageToolOptions {
  /** Whether the tool accepts `url` as a source. */
  allowUrl: boolean
  /** Total download deadline in milliseconds. */
  urlTimeoutMs: number
  /** Maximum redirect hops followed for one URL read. */
  urlMaxRedirects: number
  /** `User-Agent` header sent for URL reads. */
  urlUserAgent: string
}

interface ReadImageArgs {
  file_path?: string
  url?: string
}

const FILE_ONLY_PARAMETERS = {
  file_path: { type: 'string', required: true, description: 'Path to the image file, resolved by the filesystem backend.' },
} as const satisfies ParameterSchemaSpec

const URL_SOURCE_PARAMETERS = {
  file_path: { type: 'string', description: 'Path to the image file, resolved by the filesystem backend. Provide exactly one of file_path or url.' },
  url: { type: 'string', description: 'Public http(s) URL of an image to download. Provide exactly one of file_path or url.' },
} as const satisfies ParameterSchemaSpec

/** Read one image from the call's execution filesystem. */
async function readImageFromFile(
  ctx: Context,
  selection: CallFileSelection,
  exec: ToolRunContext,
  requestedPath: string,
): Promise<ImageReadValue> {
  // Every pre-read gate runs before any filesystem I/O so a refusal never
  // leaks partial reads or attachment writes. An extension-less path
  // declares no format, so only its format and deployment media-type
  // checks wait for the bytes.
  const extension = extname(requestedPath).toLowerCase()
  const declared = imageMediaTypeForPath(requestedPath)
  if (declared === undefined && extension !== '') {
    throw new ImageInputError(
      `cannot read "${requestedPath}": the ${extension} extension does not declare a supported image format; read_image accepts PNG/JPEG/WebP/GIF files, including extension-less files in those formats`,
      'IMAGE_UNSUPPORTED_FORMAT',
    )
  }
  const attachments = ctx.get('attachments')
  if (attachments === undefined) {
    throw new ToolContextUnavailableError(`cannot read "${requestedPath}" as an image: no attachment service is mounted`)
  }
  if (declared !== undefined) assertDeploymentAccepts(attachments, declared, requestedPath)
  await assertImageCapableRoute(ctx, exec, requestedPath)

  const files = await selection.files(exec)
  const { target, info } = await resolveRegularReadTarget(ctx, files, exec, requestedPath)

  // The tool result is one message carrying one image, so the per-message
  // aggregate bound applies beside the per-image bound.
  const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
  const data = await files.fs.readBytes(target, exec.signal, byteCap)
  const mediaType = declared ?? sniffImageMediaType(data)
  if (mediaType === undefined) {
    throw new ImageInputError(
      `cannot read "${target.displayPath}": the file content is not a supported image format; read_image accepts PNG/JPEG/WebP/GIF`,
      'IMAGE_UNSUPPORTED_FORMAT',
    )
  }
  if (declared === undefined) assertDeploymentAccepts(attachments, mediaType, target.displayPath)
  // Persist before returning: the image block must reference a durably
  // committed object by the time the tool/result event is appended.
  let ref: ImageAttachmentRef
  try {
    ref = await attachments.saveImage({ data, mediaType, name: basename(target.displayPath) })
  } catch (error: unknown) {
    throw saveFailure(error, attachments, {
      displayPath: target.displayPath, extension, mediaType, sniffed: declared === undefined,
    })
  }
  ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
  return { path: files.fs.processPath(target), image: imageReadValue(ref) }
}

/** Derive a display file name from the final URL path, decoding percent escapes when possible. */
function imageNameFromUrl(finalUrl: string): string | undefined {
  const pathname = new URL(finalUrl).pathname
  const encoded = pathname.slice(pathname.lastIndexOf('/') + 1)
  if (encoded === '') return undefined
  try {
    return decodeURIComponent(encoded)
  } catch (_error: unknown) {
    // Invalid percent escapes keep the raw path segment as the display name.
    return encoded
  }
}

/** Read one image from a public HTTP(S) URL through the SSRF-safe downloader. */
async function readImageFromUrl(
  ctx: Context,
  exec: ToolRunContext,
  requestedUrl: string,
  options: ReadImageToolOptions,
): Promise<ImageReadValue> {
  validateImageUrl(requestedUrl)
  const attachments = ctx.get('attachments')
  if (attachments === undefined) {
    throw new ToolContextUnavailableError(`cannot read "${requestedUrl}" as an image: no attachment service is mounted`)
  }
  await assertImageCapableRoute(ctx, exec, requestedUrl)
  const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
  const fetched = await fetchImageUrl(requestedUrl, {
    maxBytes: byteCap,
    timeoutMs: options.urlTimeoutMs,
    maxRedirects: options.urlMaxRedirects,
    userAgent: options.urlUserAgent,
  }, exec.signal)
  const mediaType = sniffImageMediaType(fetched.bytes)
  if (mediaType === undefined) {
    throw new ImageInputError(
      `cannot read image URL "${fetched.finalUrl}": content is not a supported image format; read_image accepts PNG/JPEG/WebP/GIF`,
      'IMAGE_UNSUPPORTED_FORMAT',
    )
  }
  assertDeploymentAccepts(attachments, mediaType, fetched.finalUrl)
  const name = imageNameFromUrl(fetched.finalUrl)
  let ref: ImageAttachmentRef
  try {
    ref = await attachments.saveImage({ data: fetched.bytes, mediaType, ...name === undefined ? {} : { name } })
  } catch (error: unknown) {
    throw saveFailure(error, attachments, {
      displayPath: fetched.finalUrl, extension: extname(name ?? '').toLowerCase(), mediaType, sniffed: true,
    })
  }
  return { path: fetched.finalUrl, image: imageReadValue(ref) }
}

/** Validate the source arguments and dispatch to the file or URL reader. */
async function executeImageRead(
  ctx: Context,
  selection: CallFileSelection,
  args: ReadImageArgs,
  exec: ToolRunContext,
  options: ReadImageToolOptions,
): Promise<ImageReadValue> {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined
  const url = typeof args.url === 'string' ? args.url : undefined
  if (url !== undefined) {
    if (!options.allowUrl) throw new ToolArgsError(['url is not enabled by this deployment; provide file_path'])
    if (filePath !== undefined) throw new ToolArgsError(['provide exactly one of file_path or url'])
    if (url.trim().length === 0) throw new ToolArgsError(['url must be a non-empty string'])
    return await readImageFromUrl(ctx, exec, url, options)
  }
  if (filePath === undefined) throw new ToolArgsError(['provide one of file_path or url'])
  if (filePath.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
  return await readImageFromFile(ctx, selection, exec, filePath)
}

/** Pure display: a generic card in the read family, with a follow-along file location for file reads. */
function presentImageCall(args: ReadImageArgs): GenericCallView {
  if (typeof args.file_path === 'string') {
    return {
      card: 'generic',
      title: `Read image ${args.file_path}`,
      kind: 'read',
      locations: [{ path: args.file_path }],
    }
  }
  return {
    card: 'generic',
    title: typeof args.url === 'string' ? `Read image ${args.url}` : 'Read image',
    kind: 'read',
  }
}

/** Build the `read_image` definition around the shared output and execution contract. */
function createReadImageTool<S extends ParameterSchemaSpec>(
  parameters: S,
  description: string,
  execute: (args: InferArgs<S>, exec: ToolRunContext) => Promise<ImageReadValue>,
  presentCall: (args: InferArgs<S>) => GenericCallView,
): ToolDefinition {
  return defineTool({
    name: 'read_image',
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true, description: 'Canonical absolute path in the filesystem execution world, or the final URL for a URL read.' },
          image: IMAGE_VALUE_SCHEMA,
        },
      },
      render: (_args, value) => imageReadContent(value),
      // Persist the resolved path or final URL only. The attachment reference is NOT copied
      // here: the settled `content` already carries the image block with the
      // complete reference, so a second copy would keep two records of one fact —
      // and a `tools/post-execute` hook that legitimately replaces the content
      // would leave the stale copy behind, showing an image the result no longer
      // returns. The path needs its own structured record because the content
      // carries it only as model-facing envelope text, which the client does not
      // parse.
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    // Content-addressed attachment writes are idempotent, so concurrent reads
    // of the same file or URL cannot conflict.
    isConcurrencySafe: () => true,
    host: 'bound',
    execute,
    presentCall,
  })
}

/**
 * Register the `read_image` tool into the given context. The composing plugin
 * owns the attachments gate: `src/index.ts` calls this inside
 * `ctx.inject(['attachments'], …)` so the tool exists only while a durable
 * store is mounted. Execution still re-checks `ctx.get('attachments')` for
 * direct callers and gates on the calling route's declared image input.
 * @param ctx - the registration scope; execution uses the optional
 *   `attachments`/`llm` services.
 * @param selection - the plugin's selection of each call's files.
 * @param options - resolved URL-source options for this tool registration.
 */
export function applyReadImageTool(ctx: Context, selection: CallFileSelection, options: ReadImageToolOptions): void {
  if (options.allowUrl) {
    ctx.tools.register(createReadImageTool(
      URL_SOURCE_PARAMETERS,
      'Read a PNG/JPEG/WebP/GIF file or public http(s) image URL and return the image itself. '
        + 'Large images are downscaled automatically; do not install image libraries or create thumbnails to inspect an image.',
      async (args, exec) => await executeImageRead(ctx, selection, args, exec, options),
      presentImageCall,
    ))
    return
  }
  ctx.tools.register(createReadImageTool(
    FILE_ONLY_PARAMETERS,
    'Read a PNG/JPEG/WebP/GIF file and return the image itself. '
      + 'Large images are downscaled automatically; do not install image libraries or create thumbnails to inspect an image.',
    async (args, exec) => await executeImageRead(ctx, selection, args, exec, options),
    presentImageCall,
  ))
}
