/**
 * Host-side copy dictionaries for the self-contained HTML share page. One flat
 * dictionary per shipped interface language; every template placeholder is
 * shared across translations so the locale parity gate can compare them.
 * @module
 */

/** Interface languages supported by the HTML share page. */
export const SESSION_HTML_LOCALES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const

/** One supported HTML share-page interface language. */
export type SessionHtmlLocale = typeof SESSION_HTML_LOCALES[number]

/** English HTML share-page strings; its keys define the complete dictionary. */
export const en = {
  documentTitle: '{title} — Session export',
  untitledSession: 'Untitled Session',
  roleUser: 'User',
  roleAssistant: 'Assistant',
  roleTool: 'Tool',
  reasoning: 'Reasoning',
  toolCallTitle: 'Tool: {name}',
  arguments: 'Arguments',
  result: 'Result',
  resultError: 'Result (error)',
  errorReason: 'Error: {reason}',
  noArguments: '(no arguments)',
  noResult: '(no result recorded)',
  noOutput: '(no output)',
  unknownTool: 'unknown',
  imageLabel: '[Image: {name} ({width}×{height}, {bytes} bytes)]',
  fileLabel: '[File: {name} ({bytes} bytes)]',
  attachmentFallback: 'attachment',
  emptyState: 'No messages in this session.',
  createdAt: 'Created {date}',
  messageCount: 'Messages: {count}',
  toolCallCount: 'Tool calls: {count}',
  footer: 'Exported by DeepSeek Harness',
} as const

/** Simplified-Chinese HTML share-page strings. */
export const zh = {
  documentTitle: '{title} — 会话导出',
  untitledSession: '未命名会话',
  roleUser: '用户',
  roleAssistant: '助手',
  roleTool: '工具',
  reasoning: '思考过程',
  toolCallTitle: '工具：{name}',
  arguments: '参数',
  result: '结果',
  resultError: '结果（错误）',
  errorReason: '错误：{reason}',
  noArguments: '（无参数）',
  noResult: '（未记录结果）',
  noOutput: '（无输出）',
  unknownTool: '未知',
  imageLabel: '[图片：{name}（{width}×{height}，{bytes} 字节）]',
  fileLabel: '[文件：{name}（{bytes} 字节）]',
  attachmentFallback: '附件',
  emptyState: '此会话暂无消息。',
  createdAt: '创建于 {date}',
  messageCount: '消息：{count}',
  toolCallCount: '工具调用：{count}',
  footer: '由 DeepSeek Harness 导出',
} satisfies Record<keyof typeof en, string>

/** Japanese HTML share-page strings. */
export const ja = {
  documentTitle: '{title} — セッションのエクスポート',
  untitledSession: '無題のセッション',
  roleUser: 'ユーザー',
  roleAssistant: 'アシスタント',
  roleTool: 'ツール',
  reasoning: '思考プロセス',
  toolCallTitle: 'ツール：{name}',
  arguments: '引数',
  result: '結果',
  resultError: '結果（エラー）',
  errorReason: 'エラー：{reason}',
  noArguments: '（引数なし）',
  noResult: '（結果は記録されていません）',
  noOutput: '（出力なし）',
  unknownTool: '不明',
  imageLabel: '[画像：{name}（{width}×{height}、{bytes} バイト）]',
  fileLabel: '[ファイル：{name}（{bytes} バイト）]',
  attachmentFallback: '添付ファイル',
  emptyState: 'このセッションにはメッセージがありません。',
  createdAt: '作成日時：{date}',
  messageCount: 'メッセージ：{count}',
  toolCallCount: 'ツール呼び出し：{count}',
  footer: 'DeepSeek Harness によるエクスポート',
} satisfies Record<keyof typeof en, string>

/** Spanish HTML share-page strings. */
export const es = {
  documentTitle: '{title} — Exportación de sesión',
  untitledSession: 'Sesión sin título',
  roleUser: 'Usuario',
  roleAssistant: 'Asistente',
  roleTool: 'Herramienta',
  reasoning: 'Razonamiento',
  toolCallTitle: 'Herramienta: {name}',
  arguments: 'Argumentos',
  result: 'Resultado',
  resultError: 'Resultado (error)',
  errorReason: 'Error: {reason}',
  noArguments: '(sin argumentos)',
  noResult: '(sin resultado registrado)',
  noOutput: '(sin salida)',
  unknownTool: 'desconocida',
  imageLabel: '[Imagen: {name} ({width}×{height}, {bytes} bytes)]',
  fileLabel: '[Archivo: {name} ({bytes} bytes)]',
  attachmentFallback: 'adjunto',
  emptyState: 'Esta sesión no tiene mensajes.',
  createdAt: 'Creada el {date}',
  messageCount: 'Mensajes: {count}',
  toolCallCount: 'Llamadas a herramientas: {count}',
  footer: 'Exportado por DeepSeek Harness',
} satisfies Record<keyof typeof en, string>

/** French HTML share-page strings. */
export const fr = {
  documentTitle: '{title} — Exportation de session',
  untitledSession: 'Session sans titre',
  roleUser: 'Utilisateur',
  roleAssistant: 'Assistant',
  roleTool: 'Outil',
  reasoning: 'Raisonnement',
  toolCallTitle: 'Outil : {name}',
  arguments: 'Arguments',
  result: 'Résultat',
  resultError: 'Résultat (erreur)',
  errorReason: 'Erreur : {reason}',
  noArguments: '(aucun argument)',
  noResult: '(aucun résultat enregistré)',
  noOutput: '(aucune sortie)',
  unknownTool: 'inconnu',
  imageLabel: '[Image : {name} ({width}×{height}, {bytes} octets)]',
  fileLabel: '[Fichier : {name} ({bytes} octets)]',
  attachmentFallback: 'pièce jointe',
  emptyState: 'Cette session ne contient aucun message.',
  createdAt: 'Créée le {date}',
  messageCount: 'Messages : {count}',
  toolCallCount: 'Appels d’outils : {count}',
  footer: 'Exporté par DeepSeek Harness',
} satisfies Record<keyof typeof en, string>

/** German HTML share-page strings. */
export const de = {
  documentTitle: '{title} — Sitzungsexport',
  untitledSession: 'Unbenannte Sitzung',
  roleUser: 'Benutzer',
  roleAssistant: 'Assistent',
  roleTool: 'Werkzeug',
  reasoning: 'Denkprozess',
  toolCallTitle: 'Werkzeug: {name}',
  arguments: 'Argumente',
  result: 'Ergebnis',
  resultError: 'Ergebnis (Fehler)',
  errorReason: 'Fehler: {reason}',
  noArguments: '(keine Argumente)',
  noResult: '(kein Ergebnis aufgezeichnet)',
  noOutput: '(keine Ausgabe)',
  unknownTool: 'unbekannt',
  imageLabel: '[Bild: {name} ({width}×{height}, {bytes} Bytes)]',
  fileLabel: '[Datei: {name} ({bytes} Bytes)]',
  attachmentFallback: 'Anhang',
  emptyState: 'Diese Sitzung enthält keine Nachrichten.',
  createdAt: 'Erstellt am {date}',
  messageCount: 'Nachrichten: {count}',
  toolCallCount: 'Werkzeugaufrufe: {count}',
  footer: 'Exportiert von DeepSeek Harness',
} satisfies Record<keyof typeof en, string>

/** Russian HTML share-page strings. */
export const ru = {
  documentTitle: '{title} — Экспорт сеанса',
  untitledSession: 'Сеанс без названия',
  roleUser: 'Пользователь',
  roleAssistant: 'Ассистент',
  roleTool: 'Инструмент',
  reasoning: 'Размышления',
  toolCallTitle: 'Инструмент: {name}',
  arguments: 'Аргументы',
  result: 'Результат',
  resultError: 'Результат (ошибка)',
  errorReason: 'Ошибка: {reason}',
  noArguments: '(нет аргументов)',
  noResult: '(результат не записан)',
  noOutput: '(нет вывода)',
  unknownTool: 'неизвестно',
  imageLabel: '[Изображение: {name} ({width}×{height}, {bytes} байт)]',
  fileLabel: '[Файл: {name} ({bytes} байт)]',
  attachmentFallback: 'вложение',
  emptyState: 'В этом сеансе нет сообщений.',
  createdAt: 'Создан {date}',
  messageCount: 'Сообщения: {count}',
  toolCallCount: 'Вызовы инструментов: {count}',
  footer: 'Экспортировано DeepSeek Harness',
} satisfies Record<keyof typeof en, string>

/** Portuguese HTML share-page strings. */
export const pt = {
  documentTitle: '{title} — Exportação de sessão',
  untitledSession: 'Sessão sem título',
  roleUser: 'Usuário',
  roleAssistant: 'Assistente',
  roleTool: 'Ferramenta',
  reasoning: 'Raciocínio',
  toolCallTitle: 'Ferramenta: {name}',
  arguments: 'Argumentos',
  result: 'Resultado',
  resultError: 'Resultado (erro)',
  errorReason: 'Erro: {reason}',
  noArguments: '(sem argumentos)',
  noResult: '(nenhum resultado registrado)',
  noOutput: '(sem saída)',
  unknownTool: 'desconhecida',
  imageLabel: '[Imagem: {name} ({width}×{height}, {bytes} bytes)]',
  fileLabel: '[Arquivo: {name} ({bytes} bytes)]',
  attachmentFallback: 'anexo',
  emptyState: 'Esta sessão não tem mensagens.',
  createdAt: 'Criada em {date}',
  messageCount: 'Mensagens: {count}',
  toolCallCount: 'Chamadas de ferramentas: {count}',
  footer: 'Exportado por DeepSeek Harness',
} satisfies Record<keyof typeof en, string>

/** Complete flat key set shared by every HTML share-page dictionary. */
export type HtmlExportKey = keyof typeof en

/** One complete HTML share-page dictionary. */
export type HtmlExportDictionary = Record<HtmlExportKey, string>

const DICTIONARIES: Record<SessionHtmlLocale, HtmlExportDictionary> = { en, zh, ja, es, fr, de, ru, pt }

/**
 * Normalize a requested interface language to one supported HTML share-page locale.
 * Matching is case-insensitive and uses the primary BCP 47 subtag, so `zh-CN`
 * resolves to `zh`; absent, empty, or unsupported values fall back to English.
 * @param input - raw `lang` query value or caller-supplied language identifier.
 * @returns one supported HTML share-page locale.
 */
export function resolveSessionHtmlLocale(input: string | null | undefined): SessionHtmlLocale {
  if (typeof input !== 'string') return 'en'
  const base = input.trim().toLowerCase().split('-')[0] ?? ''
  switch (base) {
    case 'en': case 'zh': case 'ja': case 'es': case 'fr': case 'de': case 'ru': case 'pt':
      return base
    default:
      return 'en'
  }
}

/**
 * The BCP 47 tag for a supported HTML share-page locale's document language and
 * Intl formatters; Simplified Chinese uses the conventional `zh-CN` script tag.
 * @param locale - supported HTML share-page locale.
 * @returns the language tag for `<html lang>` and Intl constructors.
 */
export function sessionHtmlLocaleTag(locale: SessionHtmlLocale): string {
  return locale === 'zh' ? 'zh-CN' : locale
}

/**
 * Resolve the complete copy dictionary for one supported HTML share-page locale.
 * @param locale - supported HTML share-page locale.
 * @returns the flat copy dictionary for that language.
 */
export function htmlExportDictionary(locale: SessionHtmlLocale): HtmlExportDictionary {
  return DICTIONARIES[locale]
}
