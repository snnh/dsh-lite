/**
 * Pure backend renderer for one Session's current active surface as a
 * self-contained, read-only HTML share page. The Host `/api/session.html` route
 * uses it, and callers that already hold a `readSurface` snapshot can import it
 * from this module. Message text and reasoning render a safe Markdown subset
 * whose links and images drop destinations and emit no external links; every
 * other user/model/tool string is escaped, the document loads no scripts or
 * external resources, and matching interface-language copy, dates, and numbers
 * follow the requested locale.
 * @module
 */

import type {
  SessionEvent,
  SurfaceEvent,
  ToolResultMessage,
  UserMessage,
} from '@deepseek-ai/dsh-session'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import {
  htmlExportDictionary,
  resolveSessionHtmlLocale,
  sessionHtmlLocaleTag,
  type HtmlExportDictionary,
} from './html-locales.ts'
import { renderSessionMarkdown } from './html-markdown.ts'

export { resolveSessionHtmlLocale } from './html-locales.ts'
export type { SessionHtmlLocale } from './html-locales.ts'

/** Options supplied by a caller of {@link formatSessionHtml}. */
export interface FormatSessionHtmlOptions {
  /** Requested interface language; unsupported values fall back to English. */
  readonly lang?: string | null | undefined
  /** Latest log-backed Session title; omitted or blank renders localized untitled text. */
  readonly title?: string | undefined
  /** Session identifier written to a document meta tag; omitted when absent. */
  readonly sessionId?: string | undefined
  /** Session creation time in Unix epoch milliseconds for the localized date. */
  readonly createdAt?: number | undefined
}

type MessageContent = UserMessage['content']

interface ToolResultEntry {
  readonly content: ToolResultMessage['content']
  readonly isError: boolean
  readonly reason: string | undefined
}

interface RenderContext {
  readonly dict: HtmlExportDictionary
  readonly dateFormat: Intl.DateTimeFormat
  readonly numberFormat: Intl.NumberFormat
}

const STYLE = [
  ':root { color-scheme: light dark; }',
  '* { box-sizing: border-box; }',
  'body { margin: 0; padding: 24px 16px; font: 14px/1.6 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; background: #f5f6f8; color: #1f2329; }',
  'main { max-width: 900px; margin: 0 auto; }',
  '.page-header { margin-bottom: 20px; }',
  '.page-header h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }',
  '.meta { margin: 0; color: #6b7280; font-size: 12px; }',
  '.message { background: #fff; border: 1px solid #e3e6ea; border-radius: 10px; padding: 12px 16px; margin-bottom: 12px; }',
  '.message-user { border-left: 3px solid #3b82f6; }',
  '.message-assistant { border-left: 3px solid #10b981; }',
  '.message-tool { border-left: 3px solid #f59e0b; }',
  '.message-header { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; margin-bottom: 8px; }',
  '.role { font-weight: 600; font-size: 12px; color: #6b7280; }',
  'time { font-size: 11px; color: #9ca3af; white-space: nowrap; }',
  '.text { overflow-wrap: anywhere; margin: 6px 0; }',
  '.attachment { color: #6b7280; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0; }',
  'details { margin: 8px 0; }',
  'summary { cursor: pointer; color: #6b7280; font-size: 12.5px; }',
  '.thinking-body { overflow-wrap: anywhere; margin: 6px 0 0; color: #4b5563; }',
  '.tool-call { margin: 10px 0; padding: 10px 12px; border: 1px solid #e3e6ea; border-radius: 8px; background: #f9fafb; }',
  '.tool-title { margin: 0 0 8px; font-size: 13px; overflow-wrap: anywhere; }',
  '.tool-section { margin-top: 8px; }',
  '.tool-label { font-size: 12px; font-weight: 600; color: #6b7280; margin-bottom: 4px; }',
  '.tool-label.error { color: #dc2626; }',
  '.error-reason { color: #dc2626; white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0; }',
  '.result-empty { color: #6b7280; font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }',
  '.empty { color: #6b7280; padding: 32px 0; text-align: center; }',
  'pre { margin: 0; background: #f1f3f5; border-radius: 6px; padding: 10px 12px; overflow-x: auto; font-size: 12.5px; white-space: pre; }',
  'code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
  '.markdown > :first-child { margin-top: 0; }',
  '.markdown > :last-child { margin-bottom: 0; }',
  '.markdown p { margin: 6px 0; }',
  '.markdown h1, .markdown h2, .markdown h3, .markdown h4, .markdown h5, .markdown h6 { margin: 14px 0 6px; line-height: 1.35; }',
  '.markdown h1 { font-size: 20px; }',
  '.markdown h2 { font-size: 18px; }',
  '.markdown h3 { font-size: 16px; }',
  '.markdown h4, .markdown h5, .markdown h6 { font-size: 14px; }',
  '.markdown ul, .markdown ol { margin: 6px 0; padding-left: 22px; }',
  '.markdown li { margin: 2px 0; }',
  '.markdown blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid #d1d5db; color: #4b5563; }',
  '.markdown code { background: #f1f3f5; border-radius: 4px; padding: 1px 4px; font-size: 12.5px; }',
  '.markdown pre { margin: 8px 0; }',
  '.markdown pre code { background: transparent; padding: 0; border-radius: 0; }',
  '.page-footer { margin-top: 20px; text-align: center; color: #9ca3af; font-size: 11px; }',
  '@media (prefers-color-scheme: dark) {',
  '  body { background: #14161a; color: #e5e7eb; }',
  '  .message { background: #1d2025; border-color: #2c3138; }',
  '  .tool-call { background: #20242a; border-color: #2c3138; }',
  '  pre { background: #262b32; }',
  '  .role, .meta, summary, .tool-label, .attachment, .result-empty, .empty { color: #9ca3af; }',
  '  .thinking-body { color: #cbd5e1; }',
  '  .markdown blockquote { border-color: #3f4652; color: #9ca3af; }',
  '  .markdown code { background: #262b32; }',
  '  .markdown pre code { background: transparent; }',
  '  .error-reason, .tool-label.error { color: #f87171; }',
  '  time { color: #6b7280; }',
  '}',
].join('\n')

/**
 * The browser download filename for one Session's standalone HTML share page.
 * Untrusted Session ids are collapsed to one safe filename segment.
 * @param sessionId - raw Session id.
 * @returns filename of the form `session-<safe>.html`.
 */
export function sessionHtmlFilename(sessionId: string): string {
  return `session-${sessionId.replace(/[^A-Za-z0-9_-]/gu, '_')}.html`
}

/**
 * Render one Session's current active surface as a self-contained read-only HTML
 * page. Pass the events returned by `sessionQuery.readSurface` (current surface
 * only, in model-history order). The latest title is supplied separately because
 * `session/title` is log-only; omitted or blank titles render localized untitled
 * text. Shadowed messages are absent from the supplied surface, so a compacted
 * Session shows only its current path. System, developer, and injected non-human
 * user messages are omitted; reasoning blocks render inside closed `<details>`.
 * User/assistant text and reasoning use the safe Markdown subset (headings,
 * paragraphs and line breaks, fenced code blocks with language markers, inline
 * code, bold/italic, lists, and blockquotes); Markdown links and images keep
 * only readable label/alt text, raw HTML stays escaped, and every other
 * interpolated string is HTML-escaped. The document contains only inline CSS
 * with no scripts, links, or external resources.
 * @param events - current active surface events from one `readSurface` snapshot.
 * @param options - interface language, title, optional Session id, and creation time.
 * @returns a complete HTML document ending in exactly one newline.
 */
export function formatSessionHtml(
  events: readonly SurfaceEvent[],
  options: FormatSessionHtmlOptions = {},
): string {
  const locale = resolveSessionHtmlLocale(options.lang)
  const localeTag = sessionHtmlLocaleTag(locale)
  const dict = htmlExportDictionary(locale)
  const ctx: RenderContext = {
    dict,
    dateFormat: new Intl.DateTimeFormat(localeTag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }),
    numberFormat: new Intl.NumberFormat(localeTag),
  }
  const title = normalizedTitle(options.title, dict)
  const toolResults = collectToolResults(events)
  const surfaceCallIds = collectSurfaceCallIds(events)
  const sections: string[] = []
  let messageCount = 0
  let toolCallCount = 0

  for (const event of events) {
    switch (event.type) {
      case 'user/message': {
        if (event.data.source.kind !== 'user') break
        const section = renderUserMessage(event, ctx)
        if (section === undefined) break
        sections.push(section)
        messageCount += 1
        break
      }
      case 'assistant/message': {
        const rendered = renderAssistantMessage(event, ctx, toolResults)
        if (rendered === undefined) break
        sections.push(rendered.html)
        messageCount += 1
        toolCallCount += rendered.toolCalls
        break
      }
      case 'tool/result': {
        const callId = String(event.data.message.toolCallId)
        if (surfaceCallIds.has(callId)) break
        const result: ToolResultEntry = {
          content: event.data.message.content,
          isError: event.data.message.isError === true,
          reason: event.data.error?.reason,
        }
        const body = renderToolCall(dict.unknownTool, '', result, ctx)
        sections.push(renderMessageSection('tool', dict.roleTool, event.time, body, ctx))
        messageCount += 1
        toolCallCount += 1
        break
      }
      case 'system/message':
      case 'developer/message':
        break
    }
  }

  const meta: string[] = []
  if (options.createdAt !== undefined) {
    meta.push(interpolate(dict.createdAt, { date: formatDate(options.createdAt, ctx) }))
  }
  meta.push(interpolate(dict.messageCount, { count: formatNumber(messageCount, ctx) }))
  meta.push(interpolate(dict.toolCallCount, { count: formatNumber(toolCallCount, ctx) }))
  const content = sections.length === 0
    ? `<p class="empty">${escapeHtml(dict.emptyState)}</p>`
    : sections.join('\n')

  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(localeTag)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="generator" content="DeepSeek Harness">',
    ...(options.sessionId !== undefined && options.sessionId !== ''
      ? [`<meta name="session-id" content="${escapeHtml(options.sessionId)}">`]
      : []),
    `<title>${escapeHtml(interpolate(dict.documentTitle, { title }))}</title>`,
    '<style>',
    STYLE,
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    '<header class="page-header">',
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="meta">${escapeHtml(meta.join(' · '))}</p>`,
    '</header>',
    content,
    `<footer class="page-footer">${escapeHtml(dict.footer)}</footer>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

function normalizedTitle(title: string | undefined, dict: HtmlExportDictionary): string {
  const line = title?.replace(/\r\n?|\n/gu, ' ').trim() ?? ''
  return line === '' ? dict.untitledSession : line
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}

function interpolate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (placeholder: string, key: string) => values[key] ?? placeholder)
}

function formatDate(time: number, ctx: RenderContext): string {
  return ctx.dateFormat.format(time)
}

function formatNumber(value: number, ctx: RenderContext): string {
  return ctx.numberFormat.format(value)
}

function collectToolResults(events: readonly SurfaceEvent[]): Map<string, ToolResultEntry> {
  const results = new Map<string, ToolResultEntry>()
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const callId = String(event.data.message.toolCallId)
    if (results.has(callId)) continue
    results.set(callId, {
      content: event.data.message.content,
      isError: event.data.message.isError === true,
      reason: event.data.error?.reason,
    })
  }
  return results
}

function collectSurfaceCallIds(events: readonly SurfaceEvent[]): Set<string> {
  const ids = new Set<string>()
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    for (const block of event.data.message.content) {
      if (block.type === 'tool-call') ids.add(String(block.id))
    }
  }
  return ids
}

function renderUserMessage(event: SessionEvent<'user/message'>, ctx: RenderContext): string | undefined {
  const body = renderUserContent(event.data.content, ctx)
  if (body.length === 0) return undefined
  return renderMessageSection('user', ctx.dict.roleUser, event.time, body.join('\n'), ctx)
}

function renderUserContent(content: MessageContent, ctx: RenderContext): string[] {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        if (block.text !== '') {
          const rendered = renderSessionMarkdown(block.text)
          if (rendered !== '') parts.push(`<div class="text markdown">${rendered}</div>`)
        }
        break
      case 'image':
        parts.push(`<div class="attachment">${escapeHtml(imageLabel(block.attachment, ctx))}</div>`)
        break
      case 'file':
        parts.push(`<div class="attachment">${escapeHtml(fileLabel(block.attachment, ctx))}</div>`)
        break
      default:
        break
    }
  }
  return parts
}

function renderAssistantMessage(
  event: SessionEvent<'assistant/message'>,
  ctx: RenderContext,
  results: ReadonlyMap<string, ToolResultEntry>,
): { readonly html: string; readonly toolCalls: number } | undefined {
  const parts: string[] = []
  let toolCalls = 0
  for (const block of event.data.message.content) {
    switch (block.type) {
      case 'text':
        if (block.text !== '') {
          const rendered = renderSessionMarkdown(block.text)
          if (rendered !== '') parts.push(`<div class="text markdown">${rendered}</div>`)
        }
        break
      case 'reasoning':
        if (block.text !== '') {
          const rendered = renderReasoning(block.text, ctx)
          if (rendered !== '') parts.push(rendered)
        }
        break
      case 'image':
        parts.push(`<div class="attachment">${escapeHtml(imageLabel(block.attachment, ctx))}</div>`)
        break
      case 'file':
        parts.push(`<div class="attachment">${escapeHtml(fileLabel(block.attachment, ctx))}</div>`)
        break
      case 'tool-call':
        toolCalls += 1
        parts.push(renderToolCall(block.name, block.arguments, results.get(String(block.id)), ctx))
        break
      default:
        break
    }
  }
  if (parts.length === 0) return undefined
  return {
    html: renderMessageSection('assistant', ctx.dict.roleAssistant, event.time, parts.join('\n'), ctx),
    toolCalls,
  }
}

function renderToolCall(
  name: string,
  argumentsText: string,
  result: ToolResultEntry | undefined,
  ctx: RenderContext,
): string {
  const title = escapeHtml(interpolate(ctx.dict.toolCallTitle, { name }))
  const args = argumentsText.trim() === ''
    ? `<div class="result-empty">${escapeHtml(ctx.dict.noArguments)}</div>`
    : `<pre><code>${escapeHtml(prettyArguments(argumentsText))}</code></pre>`
  return [
    '<div class="tool-call">',
    `<h3 class="tool-title">${title}</h3>`,
    '<div class="tool-section">',
    `<div class="tool-label">${escapeHtml(ctx.dict.arguments)}</div>`,
    args,
    '</div>',
    renderToolResult(result, ctx),
    '</div>',
  ].join('\n')
}

function renderToolResult(result: ToolResultEntry | undefined, ctx: RenderContext): string {
  const isError = result?.isError === true
  const labelClass = isError ? 'tool-label error' : 'tool-label'
  const label = isError ? ctx.dict.resultError : ctx.dict.result
  const body: string[] = []
  if (result === undefined) {
    body.push(`<div class="result-empty">${escapeHtml(ctx.dict.noResult)}</div>`)
  } else {
    if (result.reason !== undefined && result.reason !== '') {
      body.push(`<div class="error-reason">${escapeHtml(interpolate(ctx.dict.errorReason, { reason: result.reason }))}</div>`)
    }
    const content = renderToolResultContent(result.content, ctx)
    if (content.length > 0) body.push(...content)
    else if (result.reason === undefined || result.reason === '') {
      body.push(`<div class="result-empty">${escapeHtml(ctx.dict.noOutput)}</div>`)
    }
  }
  return [
    '<div class="tool-section">',
    `<div class="${labelClass}">${escapeHtml(label)}</div>`,
    ...body,
    '</div>',
  ].join('\n')
}

function renderToolResultContent(content: ToolResultMessage['content'], ctx: RenderContext): string[] {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text': {
        const text = block.text.replace(/\n+$/u, '')
        if (text !== '') parts.push(`<pre><code>${escapeHtml(text)}</code></pre>`)
        break
      }
      case 'image':
        parts.push(`<div class="attachment">${escapeHtml(imageLabel(block.attachment, ctx))}</div>`)
        break
      case 'file':
        parts.push(`<div class="attachment">${escapeHtml(fileLabel(block.attachment, ctx))}</div>`)
        break
      default:
        break
    }
  }
  return parts
}

function renderReasoning(text: string, ctx: RenderContext): string {
  const body = renderSessionMarkdown(text)
  if (body === '') return ''
  return [
    '<details class="thinking">',
    `<summary>${escapeHtml(ctx.dict.reasoning)}</summary>`,
    `<div class="thinking-body markdown">${body}</div>`,
    '</details>',
  ].join('\n')
}

function renderMessageSection(
  kind: 'user' | 'assistant' | 'tool',
  roleLabel: string,
  time: number,
  body: string,
  ctx: RenderContext,
): string {
  let roleClass = 'message-tool'
  if (kind === 'user') roleClass = 'message-user'
  else if (kind === 'assistant') roleClass = 'message-assistant'
  return [
    `<section class="message ${roleClass}">`,
    '<header class="message-header">',
    `<span class="role">${escapeHtml(roleLabel)}</span>`,
    `<time datetime="${escapeHtml(new Date(time).toISOString())}">${escapeHtml(formatDate(time, ctx))}</time>`,
    '</header>',
    body,
    '</section>',
  ].join('\n')
}

function imageLabel(ref: ImageAttachmentRef, ctx: RenderContext): string {
  return interpolate(ctx.dict.imageLabel, {
    name: attachmentName(ref.name, ctx),
    width: formatNumber(ref.width, ctx),
    height: formatNumber(ref.height, ctx),
    bytes: formatNumber(ref.bytes, ctx),
  })
}

function fileLabel(ref: FileAttachmentRef, ctx: RenderContext): string {
  return interpolate(ctx.dict.fileLabel, {
    name: attachmentName(ref.name, ctx),
    bytes: formatNumber(ref.bytes, ctx),
  })
}

function attachmentName(name: string | undefined, ctx: RenderContext): string {
  const normalized = name?.replace(/\s+/gu, ' ').trim() ?? ''
  return normalized === '' ? ctx.dict.attachmentFallback : normalized
}

function prettyArguments(argumentsText: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText)
  } catch (_invalidJson: unknown) {
    return argumentsText
  }
  return JSON.stringify(parsed, null, 2)
}
