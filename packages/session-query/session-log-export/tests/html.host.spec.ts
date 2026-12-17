import { describe, expect, it } from 'vitest'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type { ContentBlock, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionSeq, SurfaceEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import { formatSessionHtml, resolveSessionHtmlLocale, sessionHtmlFilename } from '../src/html.ts'
import { renderSessionMarkdown } from '../src/html-markdown.ts'
import { htmlExportDictionary, SESSION_HTML_LOCALES, sessionHtmlLocaleTag } from '../src/html-locales.ts'

const CREATED_AT = Date.UTC(2026, 11, 17, 20, 55, 0)
const sequence = (value: number): SessionSeq => brandNumber<SessionSeq>(value)
const messageId = (value: string): MessageId => brandString<MessageId>(value)
const callId = (value: string): ToolCallId => brandString<ToolCallId>(value)
const attachmentId = (value: string): AttachmentId => brandString<AttachmentId>(value)

function text(value: string): ContentBlock {
  return { type: 'text', text: value }
}

function reasoning(value: string): ContentBlock {
  return { type: 'reasoning', text: value }
}

function toolCall(id: string, name: string, argumentsText: string): ContentBlock {
  return { type: 'tool-call', id: callId(id), name, arguments: argumentsText }
}

function user(seq: number, value: string, sourceKind: 'user' | 'model' = 'user'): SessionEvent<'user/message'> {
  return {
    type: 'user/message',
    seq: sequence(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      role: 'user',
      id: messageId(`user-${String(seq)}`),
      source: sourceKind === 'user' ? { kind: 'user' } : { kind: 'model', provider: 'test', model: 'test' },
      content: [text(value)],
    },
  }
}

function userWithContent(seq: number, content: ContentBlock[]): SessionEvent<'user/message'> {
  return {
    type: 'user/message',
    seq: sequence(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: { role: 'user', id: messageId(`user-${String(seq)}`), source: { kind: 'user' }, content },
  }
}

function assistant(seq: number, content: ContentBlock[]): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message',
    seq: sequence(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: messageId(`assistant-${String(seq)}`),
        source: { kind: 'model', provider: 'test', model: 'test' },
        content,
      },
      stream: [],
    },
  }
}

function toolResult(
  seq: number,
  id: string,
  content: ContentBlock[],
  options: { readonly isError?: boolean; readonly reason?: string } = {},
): SessionEvent<'tool/result'> {
  return {
    type: 'tool/result',
    seq: sequence(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        id: messageId(`result-${String(seq)}`),
        source: { kind: 'tool', callId: callId(id) },
        toolCallId: callId(id),
        content,
        ...options.isError === true ? { isError: true } : {},
      },
      ...options.reason === undefined
        ? {}
        : { error: { name: 'ToolError', code: 'TOOL_FAILED', reason: options.reason } },
    },
  }
}

function systemMessage(seq: number, value: string): SessionEvent<'system/message'> {
  return {
    type: 'system/message',
    seq: sequence(seq),
    time: CREATED_AT + seq * 1000,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'system',
        id: messageId(`system-${String(seq)}`),
        source: { kind: 'system-prompt' },
        content: [text(value)],
      },
    },
  }
}

function imageBlock(name: string, bytes: number, width: number, height: number): ContentBlock {
  return {
    type: 'image',
    attachment: {
      attachmentId: attachmentId('img-secret'),
      mediaType: 'image/png',
      bytes,
      width,
      height,
      name,
    },
  }
}

function fileBlock(name: string, bytes: number): ContentBlock {
  return {
    type: 'file',
    attachment: {
      attachmentId: attachmentId('file-secret'),
      name,
      bytes,
    },
  }
}

describe('formatSessionHtml', () => {
  it('renders a deterministic self-contained page snapshot', () => {
    const events: SurfaceEvent[] = [
      user(1, 'Please inspect the repository.\n\n- Check **README.md**\n- Report *findings*'),
      assistant(2, [
        reasoning('Check the files before answering.\n\n> Prefer `read` first.'),
        text('I will inspect the files.\n\n```md\n# Notes\n```'),
        toolCall('call-1', 'read', '{"path":"README.md"}'),
      ]),
      toolResult(3, 'call-1', [text('readme body\n')]),
      assistant(4, [text('The repository is ready.')]),
    ]
    const html = formatSessionHtml(events, {
      lang: 'en',
      title: 'Fixture session',
      sessionId: 'session-fixture',
      createdAt: CREATED_AT,
    })
    expect(html).toMatchSnapshot()
  })

  it('escapes titles, text, code, attachments, session ids, and attributes', () => {
    const events: SurfaceEvent[] = [
      userWithContent(1, [
        text('<img src=x onerror="alert(1)"> & "user"'),
        imageBlock('"><img src=x onerror=alert(1)>', 1234, 640, 480),
        fileBlock('"><svg onload=alert(1)>', 42),
      ]),
      assistant(2, [
        reasoning('<script>reasoning()</script>'),
        text('</div><script>alert(\'assistant\')</script>'),
        toolCall('call-1', '"><script>alert(\'tool\')</script>', '{"value":"</code></pre><script>alert(\'args\')</script>"}'),
      ]),
      toolResult(3, 'call-1', [text('<script>alert(\'result\')</script>\n</pre>')]),
    ]
    const html = formatSessionHtml(events, {
      lang: 'en',
      title: 'Evil </title><script>alert("title")</script> & \'quotes\'',
      sessionId: '"><script>alert(\'session\')</script>',
      createdAt: CREATED_AT,
    })

    expect(html).not.toMatch(/<script\b/iu)
    expect(html).not.toMatch(/<img\b/iu)
    expect(html).not.toMatch(/<svg\b/iu)
    expect(html).not.toMatch(/<a\b/iu)
    expect(html).toContain('&lt;/title&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;')
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;user&quot;')
    expect(html).toContain('&lt;script&gt;reasoning()&lt;/script&gt;')
    expect(html).toContain('&lt;/div&gt;&lt;script&gt;alert(&#39;assistant&#39;)&lt;/script&gt;')
    expect(html).toContain('Tool: &quot;&gt;&lt;script&gt;alert(&#39;tool&#39;)&lt;/script&gt;')
    expect(html).toContain('&lt;script&gt;alert(&#39;args&#39;)&lt;/script&gt;')
    expect(html).toContain('&lt;script&gt;alert(&#39;result&#39;)&lt;/script&gt;')
    expect(html).toContain('content="&quot;&gt;&lt;script&gt;alert(&#39;session&#39;)&lt;/script&gt;"')
    expect(html).toContain('[Image: &quot;&gt;&lt;img src=x onerror=alert(1)&gt; (640×480, 1,234 bytes)]')
    expect(html).toContain('[File: &quot;&gt;&lt;svg onload=alert(1)&gt; (42 bytes)]')
  })

  it('loads no scripts, links, or external resources', () => {
    const html = formatSessionHtml([
      user(1, 'Visit https://example.test/notes for context.'),
      assistant(2, [text('No external resource is generated.')]),
    ], { lang: 'en', title: 'Self contained', createdAt: CREATED_AT })

    expect(html).toContain('<!doctype html>')
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<style>')
    expect(html).not.toMatch(/<(?:link|script|img|iframe|object|embed|video|audio)\b/iu)
    expect(html).not.toMatch(/\b(?:src|href)\s*=/iu)
    expect(html).not.toMatch(/\burl\s*\(/iu)
    expect(html).not.toContain('@import')
    expect(html).toContain('https://example.test/notes')
    expect(html).not.toMatch(/<a\b[^>]*href/iu)
  })

  it('folds reasoning blocks in closed details and keeps text content', () => {
    const html = formatSessionHtml([
      assistant(1, [reasoning('Private chain'), text('Visible answer')]),
    ], { lang: 'en', title: 'Thinking' })

    expect(html).toContain([
      '<details class="thinking">',
      '<summary>Reasoning</summary>',
      '<div class="thinking-body markdown"><p>Private chain</p></div>',
      '</details>',
    ].join('\n'))
    expect(html).not.toMatch(/<details[^>]*\bopen\b/iu)
    expect(html).toContain('<div class="text markdown"><p>Visible answer</p></div>')
  })

  it('renders the Markdown subset in message text and reasoning', () => {
    const html = formatSessionHtml([
      user(1, [
        '# Plan',
        '',
        'First line',
        'Second line',
        '',
        '- one',
        '- two',
        '',
        '1. first',
        '2. second',
        '',
        '> quoted **text**',
        '',
        '```ts',
        'const value = 1',
        '```',
        '',
        'Use `code` and **bold** and *italic* and [docs](https://example.test/docs).',
      ].join('\n')),
      assistant(2, [reasoning('# Thought\n\n- **check** `files`')]),
    ], { lang: 'en', title: 'Markdown' })

    expect(html).toContain('<div class="text markdown"><h1>Plan</h1>')
    expect(html).toContain('<p>First line<br>\nSecond line</p>')
    expect(html).toContain('<ul>\n<li>one</li>\n<li>two</li>\n</ul>')
    expect(html).toContain('<ol>\n<li>first</li>\n<li>second</li>\n</ol>')
    expect(html).toContain('<blockquote>\n<p>quoted <strong>text</strong></p>\n</blockquote>')
    expect(html).toContain('<pre><code class="language-ts">const value = 1</code></pre>')
    expect(html).toContain('Use <code>code</code> and <strong>bold</strong> and <em>italic</em> and docs.')
    expect(html).not.toContain('https://example.test/docs')
    expect(html).toContain('<div class="thinking-body markdown"><h1>Thought</h1>')
    expect(html).toContain('<li><strong>check</strong> <code>files</code></li>')
  })

  it('keeps tool results literal in their fenced code block', () => {
    const html = formatSessionHtml([
      assistant(1, [toolCall('call-1', 'read', '{}')]),
      toolResult(2, 'call-1', [text('**not bold** <tag>')]),
    ], { lang: 'en', title: 'Tool literal' })

    expect(html).toContain('<pre><code>**not bold** &lt;tag&gt;</code></pre>')
    expect(html).not.toContain('<strong>not bold</strong>')
  })

  it('renders tool calls and results as fenced escaped code with error markers', () => {
    const events: SurfaceEvent[] = [
      assistant(1, [
        toolCall('call-1', 'read', '{"path":"a.md"}'),
        toolCall('call-2', 'bash', '{"command":"exit 1"}'),
        toolCall('call-3', 'bash', '{}'),
        toolCall('call-4', 'bash', '{"x":1}'),
        toolCall('call-5', 'empty', '{}'),
      ]),
      toolResult(2, 'call-1', [text('alpha\n')]),
      toolResult(3, 'call-2', [text('boom output')], { isError: true, reason: 'exit 1' }),
      toolResult(4, 'call-4', []),
      toolResult(5, 'call-5', [], { isError: true, reason: 'denied' }),
      toolResult(6, 'orphan', [text('orphan output')]),
    ]
    const html = formatSessionHtml(events, { lang: 'en', title: 'Tools' })

    expect(html).toContain('<h3 class="tool-title">Tool: read</h3>')
    expect(html).toContain('<pre><code>{\n  &quot;path&quot;: &quot;a.md&quot;\n}</code></pre>')
    expect(html).toContain('<pre><code>alpha</code></pre>')
    expect(html).toContain('<div class="tool-label error">Result (error)</div>')
    expect(html).toContain('<div class="error-reason">Error: exit 1</div>')
    expect(html).toContain('<pre><code>boom output</code></pre>')
    expect(html).toContain('(no result recorded)')
    expect(html).toContain('(no output)')
    expect(html).toContain('<h3 class="tool-title">Tool: unknown</h3>')
    expect(html).toContain('(no arguments)')
    expect(html).toContain('<pre><code>orphan output</code></pre>')
    expect(html).toContain('<div class="error-reason">Error: denied</div>')
  })

  it('renders the active surface only and omits system and injected messages', () => {
    const html = formatSessionHtml([
      systemMessage(1, 'SYSTEM ONLY'),
      user(2, 'COMPACTED SUMMARY PLACEHOLDER', 'model'),
      user(3, 'Human question'),
      assistant(4, [reasoning('Folded thought'), text('Visible answer')]),
    ], { lang: 'en', title: 'Active surface' })

    expect(html).not.toContain('SYSTEM ONLY')
    expect(html).not.toContain('COMPACTED SUMMARY PLACEHOLDER')
    expect(html).toContain('Human question')
    expect(html).toContain('Visible answer')
    expect(html).toContain('Folded thought')
    expect(html).toContain('<details class="thinking">')
  })

  it('renders only post-compaction messages when given the compacted active surface', () => {
    const html = formatSessionHtml([
      user(11, 'Follow-up question'),
      assistant(12, [text('Second answer')]),
    ], { lang: 'en', title: 'Compacted' })

    expect(html).toContain('Follow-up question')
    expect(html).toContain('Second answer')
    expect(html).not.toContain('Original question')
    expect(html).not.toContain('Original answer')
  })

  it('labels attachments without exposing attachment ids', () => {
    const html = formatSessionHtml([
      userWithContent(1, [
        text('See the attachments.'),
        imageBlock('diagram.png', 1234, 640, 480),
        fileBlock('notes.txt', 42),
      ]),
    ], { lang: 'en', title: 'Attachments' })

    expect(html).toContain('[Image: diagram.png (640×480, 1,234 bytes)]')
    expect(html).toContain('[File: notes.txt (42 bytes)]')
    expect(html).not.toContain('img-secret')
    expect(html).not.toContain('file-secret')

    const unnamed = formatSessionHtml([userWithContent(1, [imageBlock('', 1, 2, 3), fileBlock('', 4)])], { lang: 'en' })
    expect(unnamed).toContain('[Image: attachment (2×3, 1 bytes)]')
    expect(unnamed).toContain('[File: attachment (4 bytes)]')
  })

  it('localizes copy, dates, and numbers for all eight interface languages', () => {
    const expected = {
      en: { tag: 'en', user: 'User', assistant: 'Assistant', reasoning: 'Reasoning', result: 'Result', resultError: 'Result (error)', footer: 'Exported by DeepSeek Harness', untitled: 'Untitled Session', empty: 'No messages in this session.' },
      zh: { tag: 'zh-CN', user: '用户', assistant: '助手', reasoning: '思考过程', result: '结果', resultError: '结果（错误）', footer: '由 DeepSeek Harness 导出', untitled: '未命名会话', empty: '此会话暂无消息。' },
      ja: { tag: 'ja', user: 'ユーザー', assistant: 'アシスタント', reasoning: '思考プロセス', result: '結果', resultError: '結果（エラー）', footer: 'DeepSeek Harness によるエクスポート', untitled: '無題のセッション', empty: 'このセッションにはメッセージがありません。' },
      es: { tag: 'es', user: 'Usuario', assistant: 'Asistente', reasoning: 'Razonamiento', result: 'Resultado', resultError: 'Resultado (error)', footer: 'Exportado por DeepSeek Harness', untitled: 'Sesión sin título', empty: 'Esta sesión no tiene mensajes.' },
      fr: { tag: 'fr', user: 'Utilisateur', assistant: 'Assistant', reasoning: 'Raisonnement', result: 'Résultat', resultError: 'Résultat (erreur)', footer: 'Exporté par DeepSeek Harness', untitled: 'Session sans titre', empty: 'Cette session ne contient aucun message.' },
      de: { tag: 'de', user: 'Benutzer', assistant: 'Assistent', reasoning: 'Denkprozess', result: 'Ergebnis', resultError: 'Ergebnis (Fehler)', footer: 'Exportiert von DeepSeek Harness', untitled: 'Unbenannte Sitzung', empty: 'Diese Sitzung enthält keine Nachrichten.' },
      ru: { tag: 'ru', user: 'Пользователь', assistant: 'Ассистент', reasoning: 'Размышления', result: 'Результат', resultError: 'Результат (ошибка)', footer: 'Экспортировано DeepSeek Harness', untitled: 'Сеанс без названия', empty: 'В этом сеансе нет сообщений.' },
      pt: { tag: 'pt', user: 'Usuário', assistant: 'Assistente', reasoning: 'Raciocínio', result: 'Resultado', resultError: 'Resultado (erro)', footer: 'Exportado por DeepSeek Harness', untitled: 'Sessão sem título', empty: 'Esta sessão não tem mensagens.' },
    } as const
    const events: SurfaceEvent[] = [
      userWithContent(1, [text('Question'), fileBlock('notes.txt', 1234)]),
      assistant(2, [reasoning('Thinking'), text('Answer'), toolCall('call-1', 'read', '{}'), toolCall('call-2', 'bash', '{}')]),
      toolResult(3, 'call-1', [text('ok')]),
      toolResult(4, 'call-2', [text('failed')], { isError: true, reason: 'exit 1' }),
    ]

    for (const locale of SESSION_HTML_LOCALES) {
      const copy = expected[locale]
      const dictionary = htmlExportDictionary(locale)
      const tag = sessionHtmlLocaleTag(locale)
      const html = formatSessionHtml(events, { lang: locale, title: 'Localized', createdAt: CREATED_AT })
      expect(html).toContain(`<html lang="${copy.tag}">`)
      expect(tag).toBe(copy.tag)
      expect(html).toContain(copy.user)
      expect(html).toContain(copy.assistant)
      expect(html).toContain(copy.reasoning)
      expect(html).toContain(copy.result)
      expect(html).toContain(copy.resultError)
      expect(html).toContain(copy.footer)
      expect(html).toContain(dictionary.toolCallTitle.replace('{name}', 'read'))
      expect(html).toContain(dictionary.arguments)
      expect(html).toContain(dictionary.errorReason.replace('{reason}', 'exit 1'))

      const date = new Intl.DateTimeFormat(copy.tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(CREATED_AT)
      const number = new Intl.NumberFormat(copy.tag).format(1234)
      expect(html).toContain(date)
      expect(html).toContain(number)
      expect(html).toContain(dictionary.createdAt.replace('{date}', date))

      const empty = formatSessionHtml([], { lang: locale, title: '   ' })
      expect(empty).toContain(`<h1>${copy.untitled}</h1>`)
      expect(empty).toContain(copy.empty)
    }

    const english = formatSessionHtml(events, { lang: 'en', title: 'Localized', createdAt: CREATED_AT })
    const german = formatSessionHtml(events, { lang: 'de', title: 'Localized', createdAt: CREATED_AT })
    expect(english).toContain('1,234')
    expect(german).toContain('1.234')
    expect(english).not.toBe(german)
  })

  it('downgrades absent, empty, or unsupported languages to English', () => {
    expect(resolveSessionHtmlLocale(undefined)).toBe('en')
    expect(resolveSessionHtmlLocale(null)).toBe('en')
    expect(resolveSessionHtmlLocale('')).toBe('en')
    expect(resolveSessionHtmlLocale('xx')).toBe('en')
    expect(resolveSessionHtmlLocale('zh-CN')).toBe('zh')
    expect(resolveSessionHtmlLocale(' PT-br ')).toBe('pt')
    expect(resolveSessionHtmlLocale('en"><script>')).toBe('en')

    const events = [user(1, 'Hello')]
    expect(formatSessionHtml(events, { lang: 'xx', title: 'Fallback' })).toContain('<html lang="en">')
    expect(formatSessionHtml(events, { lang: 'xx', title: 'Fallback' })).toContain('User')
    expect(formatSessionHtml(events, { lang: 'ZH-cn', title: 'Fallback' })).toContain('<html lang="zh-CN">')
    expect(formatSessionHtml(events, { lang: 'pt-BR', title: 'Fallback' })).toContain('<html lang="pt">')
    expect(formatSessionHtml(events, { lang: null, title: 'Fallback' })).toContain('<html lang="en">')
  })

  it('renders empty and untitled Sessions and exposes a safe filename', () => {
    const html = formatSessionHtml([], { lang: 'en', createdAt: CREATED_AT })
    expect(html).toContain('<h1>Untitled Session</h1>')
    expect(html).toContain('<title>Untitled Session — Session export</title>')
    expect(html).toContain('No messages in this session.')
    expect(html).toContain('Messages: 0')
    expect(html).toContain('Tool calls: 0')
    expect(html.endsWith('</html>\n')).toBe(true)

    expect(sessionHtmlFilename('a/b:c')).toBe('session-a_b_c.html')
    expect(sessionHtmlFilename('../x')).toBe('session-___x.html')
  })

  it('does not mutate a frozen active surface snapshot', () => {
    const question: SessionEvent<'user/message'> = Object.freeze(user(1, 'Frozen question'))
    const answer: SessionEvent<'assistant/message'> = Object.freeze(assistant(2, [text('Frozen answer')]))
    const events: readonly SurfaceEvent[] = Object.freeze([Object.freeze(question), Object.freeze(answer)])
    expect(formatSessionHtml(events, { lang: 'en', title: 'Frozen' })).toContain('Frozen answer')
    expect(events).toHaveLength(2)
  })
})

describe('renderSessionMarkdown', () => {
  it('renders headings, paragraphs, and line breaks deterministically', () => {
    expect(renderSessionMarkdown('# One\n## Two\n### Three\n\nline one\nline two\n\nlast')).toBe([
      '<h1>One</h1>',
      '<h2>Two</h2>',
      '<h3>Three</h3>',
      '<p>line one<br>',
      'line two</p>',
      '<p>last</p>',
    ].join('\n'))
    expect(renderSessionMarkdown('## Title ##')).toBe('<h2>Title</h2>')
    expect(renderSessionMarkdown('   ')).toBe('')
  })

  it('renders unordered, ordered, and nested lists', () => {
    expect(renderSessionMarkdown('- one\n- two')).toBe('<ul>\n<li>one</li>\n<li>two</li>\n</ul>')
    expect(renderSessionMarkdown('1. first\n2. second')).toBe('<ol>\n<li>first</li>\n<li>second</li>\n</ol>')
    expect(renderSessionMarkdown('3. third\n4. fourth')).toBe('<ol start="3">\n<li>third</li>\n<li>fourth</li>\n</ol>')
    expect(renderSessionMarkdown('- parent\n  - child')).toBe([
      '<ul>',
      '<li><p>parent</p>',
      '<ul>',
      '<li>child</li>',
      '</ul></li>',
      '</ul>',
    ].join('\n'))
  })

  it('renders fenced code blocks with escaped language markers and handles nested or unclosed fences', () => {
    expect(renderSessionMarkdown('```ts\nconst x = 1\n```'))
      .toBe('<pre><code class="language-ts">const x = 1</code></pre>')
    expect(renderSessionMarkdown('~~~json\n{"a":1}\n~~~'))
      .toBe('<pre><code class="language-json">{&quot;a&quot;:1}</code></pre>')
    expect(renderSessionMarkdown('````md\n```js\nconst x = 1\n```\n````'))
      .toBe('<pre><code class="language-md">```js\nconst x = 1\n```</code></pre>')
    expect(renderSessionMarkdown('```js\nconst x = < 1'))
      .toBe('<pre><code class="language-js">const x = &lt; 1</code></pre>')
    expect(renderSessionMarkdown('```bad`info\nstill prose'))
      .toBe('<p>```bad`info<br>\nstill prose</p>')

    const malicious = renderSessionMarkdown('```js\"><script>alert(1)</script>\ncode\n```')
    expect(malicious).not.toMatch(/<script\b/iu)
    expect(malicious).toContain('class="language-js&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
    expect(malicious).toContain('>code</code></pre>')
  })

  it('renders inline code, bold, italic, and leaves malformed markers literal', () => {
    expect(renderSessionMarkdown('**bold** *italic* _also_ __strong__ ***both***'))
      .toBe('<p><strong>bold</strong> <em>italic</em> <em>also</em> <strong>strong</strong> <strong><em>both</em></strong></p>')
    expect(renderSessionMarkdown('Use `x < y` and ``a ` b``'))
      .toBe('<p>Use <code>x &lt; y</code> and <code>a ` b</code></p>')
    expect(renderSessionMarkdown('**bold *italic*** and *italic **bold***'))
      .toBe('<p><strong>bold <em>italic</em></strong> and <em>italic <strong>bold</strong></em></p>')
    expect(renderSessionMarkdown('snake_case *unclosed `tick')).toBe('<p>snake_case *unclosed `tick</p>')
  })

  it('renders blockquotes with nested Markdown content', () => {
    expect(renderSessionMarkdown('> quoted **text**\n> second')).toBe([
      '<blockquote>',
      '<p>quoted <strong>text</strong><br>',
      'second</p>',
      '</blockquote>',
    ].join('\n'))
    expect(renderSessionMarkdown('> > inner')).toBe([
      '<blockquote>',
      '<blockquote>',
      '<p>inner</p>',
      '</blockquote>',
      '</blockquote>',
    ].join('\n'))
  })

  it('keeps raw HTML escaped and never emits active links, images, or media', () => {
    const raw = '<b>bold</b> <script>alert(1)</script> <img src=x onerror=alert(1)>'
    expect(renderSessionMarkdown(raw)).toBe(
      '<p>&lt;b&gt;bold&lt;/b&gt; &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p>',
    )

    expect(renderSessionMarkdown('[docs](https://example.test/path "Title") and ![alt](https://example.test/img.png)'))
      .toBe('<p>docs and alt</p>')
    expect(renderSessionMarkdown('[**em** label](javascript:alert(1))'))
      .toBe('<p><strong>em</strong> label</p>')
    expect(renderSessionMarkdown('[x](https://example.test/a_(b)) after')).toBe('<p>x after</p>')

    const maliciousImage = renderSessionMarkdown(
      '![<script>](data:image/svg+xml,<svg onload=alert(1)>)',
    )
    expect(maliciousImage).toBe('<p>&lt;script&gt;</p>')
    expect(maliciousImage).not.toContain('data:image')
    expect(maliciousImage).not.toContain('<svg')

    const payload = [
      '# <script>title()</script>',
      '',
      '[link](https://example.test/path "title") ![<img src=x onerror=alert(1)>](https://example.test/x.png)',
      '',
      '> <iframe src="https://example.test/frame"></iframe>',
      '',
      '- **bold** <b>raw</b>',
      '',
      '```js"><script>alert(1)</script>',
      '</code></pre><script>alert(2)</script>',
      '```',
    ].join('\n')
    const html = renderSessionMarkdown(payload)
    expect(html).not.toMatch(/<(?:a|img|script|link|iframe|svg|object|embed)\b/iu)
    expect(html).not.toMatch(/<[^>]*\b(?:href|src)\s*=/iu)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;iframe src=&quot;https://example.test/frame&quot;&gt;&lt;/iframe&gt;')
    const allowedTags = new Set(['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote'])
    const tags = [...html.matchAll(/<\/?([a-z0-9]+)\b/giu)].map(match => match[1]?.toLowerCase() ?? '')
    expect(tags.length).toBeGreaterThan(0)
    expect(tags.every(tag => allowedTags.has(tag))).toBe(true)
  })
})
