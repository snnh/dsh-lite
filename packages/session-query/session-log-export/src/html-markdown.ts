/**
 * Safe, deterministic Markdown-to-HTML subset renderer for Session HTML
 * share pages. Supported syntax: ATX headings, paragraphs with hard line
 * breaks, fenced code blocks with an optional language marker, inline code,
 * bold/italic emphasis, unordered/ordered lists, and blockquotes. Every leaf
 * is escaped; links and images render only their readable label/alt text with
 * the destination discarded; raw HTML never passes through; no anchor, image,
 * link, iframe, or script element can be emitted.
 * @module
 */

const MAX_BLOCK_DEPTH = 24
const MAX_INLINE_DEPTH = 16
const ESCAPABLE = new Set(['\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '>', '~', '|'])

interface FenceOpening {
  readonly char: '`' | '~'
  readonly length: number
  readonly language: string
}

interface ListMarker {
  readonly indent: number
  readonly ordered: boolean
  readonly start: number
  readonly content: string
}

interface BlockResult {
  readonly html: string
  readonly next: number
}

interface LinkMatch {
  readonly label: string
  readonly end: number
}

interface EmphasisMatch {
  readonly html: string
  readonly end: number
}

interface ClosingDelimiter {
  readonly start: number
  readonly length: number
}

/**
 * Render one message text or reasoning body through the supported Markdown
 * subset. Whitespace-only input returns an empty string; all other input
 * returns closed HTML whose only emitted tags are headings, paragraphs, line
 * breaks, lists, blockquotes, code blocks, inline code, bold, and italic.
 * @param source - untrusted message or reasoning Markdown text.
 * @returns escaped HTML for the rendered subset.
 */
export function renderSessionMarkdown(source: string): string {
  if (source.trim() === '') return ''
  const lines = source.replace(/\r\n?/gu, '\n').split('\n')
  return renderBlocks(lines, 0)
}

function renderBlocks(lines: readonly string[], depth: number): string {
  if (depth > MAX_BLOCK_DEPTH) return renderEscapedFallback(lines)
  const blocks: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    if (line.trim() === '') {
      index += 1
      continue
    }
    const fence = openingFence(line)
    if (fence !== undefined) {
      const result = parseFence(lines, index, fence)
      blocks.push(result.html)
      index = result.next
      continue
    }
    const heading = parseHeading(line)
    if (heading !== undefined) {
      blocks.push(heading)
      index += 1
      continue
    }
    if (isBlockquoteLine(line)) {
      const result = parseBlockquote(lines, index, depth)
      blocks.push(result.html)
      index = result.next
      continue
    }
    const marker = parseListMarker(line)
    if (marker !== undefined) {
      const result = parseList(lines, index, marker.indent, marker.ordered, depth)
      blocks.push(result.html)
      index = result.next
      continue
    }
    const result = parseParagraph(lines, index, depth)
    blocks.push(result.html)
    index = result.next
  }
  return blocks.join('\n')
}

function renderEscapedFallback(lines: readonly string[]): string {
  const content = lines.filter(line => line.trim() !== '').map(escapeMarkdownHtml).join('<br>\n')
  return content === '' ? '' : `<p>${content}</p>`
}

function openingFence(line: string): FenceOpening | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
  if (match === null) return undefined
  const marker = match[1] ?? ''
  const info = match[2] ?? ''
  if (marker.charAt(0) === '`' && info.includes('`')) return undefined
  const language = info.trim().split(/\s+/u)[0] ?? ''
  return { char: marker.charAt(0) === '`' ? '`' : '~', length: marker.length, language }
}

function closesFence(line: string, opening: FenceOpening): boolean {
  const match = /^ {0,3}(`+|~+)[ \t]*$/u.exec(line)
  if (match === null) return false
  const marker = match[1] ?? ''
  return marker.charAt(0) === opening.char && marker.length >= opening.length
}

function parseFence(lines: readonly string[], start: number, opening: FenceOpening): BlockResult {
  const content: string[] = []
  let index = start + 1
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    if (closesFence(line, opening)) {
      index += 1
      break
    }
    content.push(line)
    index += 1
  }
  const languageClass = opening.language === ''
    ? ''
    : ` class="language-${escapeMarkdownHtml(opening.language)}"`
  const html = `<pre><code${languageClass}>${escapeMarkdownHtml(content.join('\n'))}</code></pre>`
  return { html, next: index }
}

function parseHeading(line: string): string | undefined {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/u.exec(line)
  if (match === null) return undefined
  const level = (match[1] ?? '').length
  const raw = (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/u, '').trimEnd()
  return `<h${String(level)}>${renderInline(raw, 0)}</h${String(level)}>`
}

function isBlockquoteLine(line: string): boolean {
  return /^ {0,3}>/u.test(line)
}

function stripBlockquoteMarker(line: string): string {
  return line.replace(/^ {0,3}> ?/u, '')
}

function parseBlockquote(lines: readonly string[], start: number, depth: number): BlockResult {
  const inner: string[] = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined || !isBlockquoteLine(line)) break
    inner.push(stripBlockquoteMarker(line))
    index += 1
  }
  const rendered = renderBlocks(inner, depth + 1)
  const html = rendered === '' ? '<blockquote></blockquote>' : `<blockquote>\n${rendered}\n</blockquote>`
  return { html, next: index }
}

function parseListMarker(line: string): ListMarker | undefined {
  const unordered = /^( {0,3})([-*+])(?:[ \t]+(.*))?$/u.exec(line)
  if (unordered !== null) {
    return {
      indent: (unordered[1] ?? '').length,
      ordered: false,
      start: 1,
      content: unordered[3] ?? '',
    }
  }
  const ordered = /^( {0,3})(\d{1,9})([.)])(?:[ \t]+(.*))?$/u.exec(line)
  if (ordered !== null) {
    return {
      indent: (ordered[1] ?? '').length,
      ordered: true,
      start: Number.parseInt(ordered[2] ?? '1', 10),
      content: ordered[4] ?? '',
    }
  }
  return undefined
}

function leadingSpaces(line: string): number {
  const match = /^ */u.exec(line)
  return match === null ? 0 : match[0].length
}

function stripIndent(line: string, count: number): string {
  let remove = 0
  while (remove < count && line.charAt(remove) === ' ') remove += 1
  return line.slice(remove)
}

function parseList(
  lines: readonly string[],
  start: number,
  baseIndent: number,
  ordered: boolean,
  depth: number,
): BlockResult {
  const items: string[] = []
  let index = start
  let listStart = 1
  let first = true
  while (index < lines.length) {
    const current = lines[index]
    if (current === undefined) break
    const marker = parseListMarker(current)
    if (marker === undefined || marker.indent !== baseIndent || marker.ordered !== ordered) break
    if (first) {
      listStart = marker.start
      first = false
    }
    const itemLines: string[] = [marker.content]
    index += 1
    while (index < lines.length) {
      const line = lines[index]
      if (line === undefined) break
      if (line.trim() === '') break
      const nextMarker = parseListMarker(line)
      if (nextMarker !== undefined && nextMarker.indent <= baseIndent) break
      if (leadingSpaces(line) <= baseIndent) break
      itemLines.push(stripIndent(line, baseIndent + 2))
      index += 1
    }
    items.push(`<li>${renderListItem(itemLines, depth + 1)}</li>`)
  }
  const tag = ordered ? 'ol' : 'ul'
  const startAttribute = ordered && listStart !== 1 ? ` start="${String(listStart)}"` : ''
  return { html: `<${tag}${startAttribute}>\n${items.join('\n')}\n</${tag}>`, next: index }
}

function renderListItem(itemLines: readonly string[], depth: number): string {
  const html = renderBlocks(itemLines, depth)
  if (html === '') return ''
  const singleParagraph = /^<p>([\s\S]*)<\/p>$/u.exec(html)
  return singleParagraph === null ? html : singleParagraph[1] ?? ''
}

function startsBlock(line: string): boolean {
  return openingFence(line) !== undefined
    || /^ {0,3}#{1,6}(?:[ \t]|$)/u.test(line)
    || isBlockquoteLine(line)
    || parseListMarker(line) !== undefined
}

function parseParagraph(lines: readonly string[], start: number, depth: number): BlockResult {
  const parts: string[] = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    if (line.trim() === '') break
    if (index > start && startsBlock(line)) break
    parts.push(renderInline(line, depth))
    index += 1
  }
  return { html: `<p>${parts.join('<br>\n')}</p>`, next: index }
}

function renderInline(source: string, depth: number): string {
  if (depth > MAX_INLINE_DEPTH) return escapeMarkdownHtml(source)
  const parts: string[] = []
  let literal = ''
  const flushLiteral = (): void => {
    if (literal === '') return
    parts.push(escapeMarkdownHtml(literal))
    literal = ''
  }
  let index = 0
  while (index < source.length) {
    const char = source.charAt(index)
    if (char === '\\' && index + 1 < source.length && ESCAPABLE.has(source.charAt(index + 1))) {
      literal += source.charAt(index + 1)
      index += 2
      continue
    }
    if (char === '`') {
      const run = countRun(source, index, '`')
      const close = findBacktickClose(source, index + run, run)
      if (close !== -1) {
        flushLiteral()
        let code = source.slice(index + run, close).replace(/\n/gu, ' ')
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1)
        }
        parts.push(`<code>${escapeMarkdownHtml(code)}</code>`)
        index = close + run
        continue
      }
      literal += source.slice(index, index + run)
      index += run
      continue
    }
    if (char === '!' && source.charAt(index + 1) === '[') {
      const link = parseLink(source, index, true)
      if (link !== undefined) {
        flushLiteral()
        parts.push(renderInline(link.label, depth + 1))
        index = link.end
        continue
      }
    }
    if (char === '[') {
      const link = parseLink(source, index, false)
      if (link !== undefined) {
        flushLiteral()
        parts.push(renderInline(link.label, depth + 1))
        index = link.end
        continue
      }
    }
    if (char === '*' || char === '_') {
      const emphasis = parseEmphasis(source, index, depth)
      if (emphasis !== undefined) {
        flushLiteral()
        parts.push(emphasis.html)
        index = emphasis.end
        continue
      }
    }
    literal += char
    index += 1
  }
  flushLiteral()
  return parts.join('')
}

function countRun(source: string, start: number, char: string): number {
  let length = 0
  while (start + length < source.length && source.charAt(start + length) === char) length += 1
  return length
}

function findBacktickClose(source: string, from: number, runLength: number): number {
  let index = from
  while (index < source.length) {
    if (source.charAt(index) !== '`') {
      index += 1
      continue
    }
    const run = countRun(source, index, '`')
    if (run === runLength) return index
    index += run
  }
  return -1
}

function parseLink(source: string, start: number, image: boolean): LinkMatch | undefined {
  const bracket = image ? start + 1 : start
  if (source.charAt(bracket) !== '[' || (image && source.charAt(start) !== '!')) return undefined
  let depth = 1
  let index = bracket + 1
  while (index < source.length) {
    const char = source.charAt(index)
    if (char === '\\' && index + 1 < source.length) {
      index += 2
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) break
    }
    index += 1
  }
  if (depth !== 0 || index >= source.length) return undefined
  const label = source.slice(bracket + 1, index)
  if (source.charAt(index + 1) !== '(') return undefined
  let parenDepth = 1
  let close = index + 2
  while (close < source.length) {
    const char = source.charAt(close)
    if (char === '\\' && close + 1 < source.length) {
      close += 2
      continue
    }
    if (char === '(') parenDepth += 1
    else if (char === ')') {
      parenDepth -= 1
      if (parenDepth === 0) break
    }
    close += 1
  }
  if (parenDepth !== 0 || close >= source.length) return undefined
  return { label, end: close + 1 }
}

function parseEmphasis(source: string, start: number, depth: number): EmphasisMatch | undefined {
  const char = source.charAt(start)
  if (char !== '*' && char !== '_') return undefined
  const runLength = countRun(source, start, char)
  if (runLength < 1 || runLength > 3) return undefined
  const before = start === 0 ? '' : source.charAt(start - 1)
  const after = source.charAt(start + runLength)
  if (isWhitespace(after)) return undefined
  if (char === '_' && isWordChar(before)) return undefined
  const close = findEmphasisClose(source, start + runLength, char, runLength)
  if (close === undefined) return undefined
  const contentEnd = close.start + (close.length - runLength)
  if (contentEnd <= start + runLength) return undefined
  const inner = renderInline(source.slice(start + runLength, contentEnd), depth + 1)
  let html = `<em>${inner}</em>`
  if (runLength === 2) html = `<strong>${inner}</strong>`
  else if (runLength === 3) html = `<strong><em>${inner}</em></strong>`
  return { html, end: close.start + close.length }
}

function findEmphasisClose(
  source: string,
  from: number,
  char: '*' | '_',
  openingRun: number,
): ClosingDelimiter | undefined {
  let index = from
  let fallback: ClosingDelimiter | undefined
  while (index < source.length) {
    const current = source.charAt(index)
    if (current === '\\' && index + 1 < source.length && ESCAPABLE.has(source.charAt(index + 1))) {
      index += 2
      continue
    }
    if (current === '`') {
      const run = countRun(source, index, '`')
      const close = findBacktickClose(source, index + run, run)
      index = close === -1 ? index + run : close + run
      continue
    }
    if (current !== char) {
      index += 1
      continue
    }
    const runLength = countRun(source, index, char)
    const before = index === 0 ? '' : source.charAt(index - 1)
    const after = source.charAt(index + runLength)
    const validClose = !isWhitespace(before) && (char !== '_' || !isWordChar(after))
    if (validClose && runLength === openingRun) return { start: index, length: runLength }
    if (validClose && runLength > openingRun && fallback === undefined) {
      fallback = { start: index, length: runLength }
    }
    index += runLength
  }
  return fallback
}

function isWhitespace(char: string): boolean {
  return char === '' || /\s/u.test(char)
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char)
}

function escapeMarkdownHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}
