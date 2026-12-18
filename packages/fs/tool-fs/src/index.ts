/**
 * Model-facing read, read_image, write, edit, and apply_patch tools over `ctx.fs`; URL-backed `read_image` calls use
 * the validated public downloader instead of the filesystem. This package owns schemas, validation, read windows,
 * formatting, and observation events, never a concrete provider. An optional
 * event policy supplies mutation guards; without one the tools use unconditional provider calls.
 * A call bound to a non-local execution host uses that host's files through the optional
 * `ctx.execHosts` service instead of `ctx.fs` (`ExecHostFiles` from `@deepseek-ai/dsh-fs-exec-host`).
 * @module @deepseek-ai/dsh-tool-fs
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-user-approval'
import { applyReadTool, READ_LIMIT, STREAM_MIN_SIZE } from './read.ts'
import { applyWriteTool } from './write.ts'
import { applyApplyPatchTool } from './apply-patch.ts'
import { applyEditTool } from './edit.ts'
import { applyReadImageTool } from './read-image.ts'
import { DEFAULT_IMAGE_URL_USER_AGENT } from './image-url.ts'
import { READ_MAX_BYTES, READ_MAX_LINE_LENGTH } from './read-render.ts'
import { FsSandboxController } from './sandbox.ts'
import { CallFileSelection } from './exec-host.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-fs'

/** Services required by the filesystem tool suite. */
export const inject = ['tools', 'fs', 'systemPrompt', 'workingDirectory']

/** Plugin config (all optional — `Config` supplies the defaults). */
export interface Config {
  /** Register `read` and its guidance. Defaults to true. */
  read?: boolean
  /** Register `read_image` while an attachment store is mounted. Defaults to true. */
  readImage?: boolean
  /** Accept public HTTP(S) image URLs on `read_image` in addition to files. Defaults to true. */
  readImageUrl?: boolean
  /** Total download timeout for one `read_image` URL in milliseconds. */
  readImageUrlTimeoutMs?: number
  /** Maximum redirect hops followed for one `read_image` URL. */
  readImageUrlMaxRedirects?: number
  /** `User-Agent` header sent for `read_image` URL downloads. */
  readImageUrlUserAgent?: string
  /** Register `write` and its guidance. Defaults to true. */
  write?: boolean
  /** Register `edit` and its guidance. Defaults to true. */
  edit?: boolean
  /** Register `apply_patch` and its guidance. Defaults to the resolved `edit` value. */
  applyPatch?: boolean
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
}

export const Config: z<Config> = z.object({
  read: z.boolean().default(true),
  readImage: z.boolean().default(true),
  readImageUrl: z.boolean().default(true),
  readImageUrlTimeoutMs: z.number().default(30_000),
  readImageUrlMaxRedirects: z.number().default(5),
  readImageUrlUserAgent: z.string().default(DEFAULT_IMAGE_URL_USER_AGENT),
  write: z.boolean().default(true),
  edit: z.boolean().default(true),
  applyPatch: z.boolean(),
  readLimit: z.number().default(READ_LIMIT),
  readMaxLineLength: z.number().default(READ_MAX_LINE_LENGTH),
  readMaxBytes: z.number().default(READ_MAX_BYTES),
  readStreamMinSize: z.number().default(STREAM_MIN_SIZE),
})

/** Configuration after schemastery applied its defaults; `applyPatch` stays unset until {@link resolveConfig}. */
type ParsedConfig = Required<Omit<Config, 'applyPatch'>> & Pick<Config, 'applyPatch'>

/** Configuration with every switch decided. */
type ResolvedConfig = Required<Config>

/** Decide `applyPatch` from `edit` when the composition leaves it unset. */
function resolveConfig(config: ParsedConfig): ResolvedConfig {
  return { ...config, applyPatch: config.applyPatch ?? config.edit }
}

/** Every read cap counts lines/chars/bytes — a positive integer, or windowing arithmetic misbehaves silently. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`tool-fs: ${name} must be a positive integer`)
  }
}

/** A download deadline must be a positive finite number within Node's timer range. */
function assertTimeout(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw /* plain-error: load-time configuration validation */ new Error(`tool-fs: ${name} must be a positive finite number`)
  if (value > 2_147_483_647) throw /* plain-error: load-time configuration validation */ new Error(`tool-fs: ${name} must be no greater than 2147483647`)
}

/** A redirect cap is a non-negative integer. */
function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw /* plain-error: load-time configuration validation */ new Error(`tool-fs: ${name} must be a non-negative integer`)
}

/** HTTP header values must be non-empty single-line strings. */
function assertHeaderValue(name: string, value: string): void {
  if (value.trim().length === 0) throw /* plain-error: load-time configuration validation */ new Error(`tool-fs: ${name} must be a non-empty string`)
  if (/[\r\n]/u.test(value)) throw /* plain-error: load-time configuration validation */ new Error(`tool-fs: ${name} must not contain line breaks`)
}

/** Register the selected filesystem tools; `read_image` additionally requires a mounted attachment store. */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = resolveConfig(config as ParsedConfig)
  assertPositiveInteger('readLimit', resolved.readLimit)
  assertPositiveInteger('readMaxLineLength', resolved.readMaxLineLength)
  assertPositiveInteger('readMaxBytes', resolved.readMaxBytes)
  assertPositiveInteger('readStreamMinSize', resolved.readStreamMinSize)
  assertTimeout('readImageUrlTimeoutMs', resolved.readImageUrlTimeoutMs)
  assertNonNegativeInteger('readImageUrlMaxRedirects', resolved.readImageUrlMaxRedirects)
  assertHeaderValue('readImageUrlUserAgent', resolved.readImageUrlUserAgent)
  const selection = new CallFileSelection(ctx)
  if (resolved.read) {
    applyReadTool(ctx, {
      limit: resolved.readLimit,
      maxLineLength: resolved.readMaxLineLength,
      maxBytes: resolved.readMaxBytes,
      streamMinSize: resolved.readStreamMinSize,
    }, selection)
  }
  // read_image is composition-conditional: without a mounted attachment store
  // the deployment cannot durably commit image bytes, so the tool never
  // registers; the execute body keeps a defensive re-check for direct callers.
  if (resolved.readImage) {
    ctx.inject(['attachments'], (imageCtx) => {
      applyReadImageTool(imageCtx, selection, {
        allowUrl: resolved.readImageUrl,
        urlTimeoutMs: resolved.readImageUrlTimeoutMs,
        urlMaxRedirects: resolved.readImageUrlMaxRedirects,
        urlUserAgent: resolved.readImageUrlUserAgent,
      })
    })
  }
  // One escalation API shared by the mutating tools: advertisement gating,
  // per-call policy resolution, and denial-marker mapping, all keyed off whether
  // the mounted ctx.fs confines (ctx.fs.sandboxMode).
  if (resolved.write || resolved.edit || resolved.applyPatch) {
    const sandbox = new FsSandboxController(ctx, selection)
    if (resolved.write) applyWriteTool(ctx, sandbox, resolved.edit, selection)
    if (resolved.edit) applyEditTool(ctx, sandbox, selection)
    if (resolved.applyPatch) applyApplyPatchTool(ctx, sandbox, selection)
  }
}
