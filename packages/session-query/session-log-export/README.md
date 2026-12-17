---
description: "Web Session export: self-contained HTML share page, ZIP download, Markdown copy, Host routes, Session Header actions, and the /export command."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-log-export

English | [中文](README.zh.md)

## Summary

`dsh-session-log-export` lets the Web interface export a session's history. The Session Header's more-actions menu offers `Copy Session as Markdown`, `Download session log`, and `Download session as HTML`; an `/export` slash command also starts the ZIP download. The HTML action saves a self-contained read-only page of the current active surface in the active interface language. The ZIP contains the session, its subagents (`origin: 'subagent'`), and attachments; side conversations and ordinary forks that retained a parent id are excluded. The package owns the authenticated Host routes, formatters, and browser controls; the browser chooses download destinations and owns the clipboard.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use this package when the Web bundle should let users export a session log. It requires Connection, the command registry, Session query and persistence, and attachments. Mount the plugin, then choose `Copy Session as Markdown`, `Download session log`, or `Download session as HTML` from the Session Header's more-actions menu, or type `/export`; the browser copies the transcript, downloads `dsh-session-<id>.zip`, or downloads `session-<id>.html`.

### Copy Session as Markdown

`Copy Session as Markdown` copies the complete selected Session, including history that the client has not loaded, as portable Markdown. The transcript starts with the latest log-backed title. Human user messages are blockquotes in chronological order, final assistant replies remain ordinary Markdown, and earlier assistant commentary and tool activity in each turn are folded into a collapsible `<details>` section before that turn's final reply. A turn whose last committed assistant message carries tool calls has no final reply, so all of its activity stays folded. An incomplete turn renders the committed messages it has. Only append message events are exported. An unfinished assistant code fence is closed at the message boundary, and four-space or tab-indented code keeps its indentation.

The formatter reads the committed raw log, so a compaction surface replacement never removes earlier messages, and fork-inherited history appears once. The title and body come from one `readSession` snapshot. When persistence metadata reports a selected materialized artifact, the transcript adds a `Session file:` fenced text block with that exact path; without one, the block is absent. Only the selected Session and its inherited prefix are copied; descendant logs remain ZIP-only. Reasoning blocks, system and developer messages, injected user-role context whose source kind is not `user`, request headers and context, and runtime records are omitted. Images and files become readable labels; attachment bytes and authentication links never enter the transcript. Structural labels such as `Assistant`, `Tool`, and attachment placeholders are intentionally English; original message text stays unchanged. The text ends with exactly one newline.

The clipboard is one browser-wide destination, so this plugin instance runs one copy at a time. On hosts with `ClipboardItem` and `navigator.clipboard.write`, the write starts synchronously from the click with a promised `text/plain` Blob while the transcript is read; other hosts fall back to the shared clipboard helper after preparation. A request made while a copy is pending joins that operation and keeps the first click's Session. Every Session Header menu disables its copy row until the operation settles; unrelated actions remain available. Success, preparation-failure, or clipboard-failure feedback uses the root overlay toast. Disposal aborts the read and prevents later text from reaching the Blob; an operating-system clipboard write already accepted cannot be rolled back.

When `ui-message-feedback` is mounted, the same menu also offers `Feedback`, which opens its existing Session feedback dialog. Opening or dismissing that form does not export the Session or submit feedback. The feedback row follows the feedback plugin’s availability; the three export actions remain independently available. [`ui-open-in-app`](../../client/ui-open-in-app/README.md) contributes its application submenu in a separated group after download and before feedback.

### Download session as HTML

`Download session as HTML` saves one self-contained, read-only HTML file named `session-<safe>.html`. The Host renders it from one `sessionQuery.readSurface` snapshot, so the page shows the Session's current active surface in model-history order: after compaction, messages shadowed by a surface replacement are absent instead of appearing as current history. Human user text, assistant text, and reasoning render through a deterministic safe Markdown subset: ATX headings, paragraphs with line breaks and blank lines, fenced code blocks with an optional language marker, inline code, bold and italic emphasis, unordered and ordered lists, and blockquotes; unknown syntax remains escaped text, raw HTML is never passed through, and Markdown links or images keep only their readable label or alt text with the destination and title discarded, so the page emits no `<a>`, `<img>`, `href`, `src`, or media. Reasoning renders inside closed `<details>` elements. Tool calls with arguments and paired tool results use `<pre><code>` blocks, and failed tool results carry a localized error heading and error reason. System and developer messages and injected non-human user context are omitted. The latest log-backed title comes from `sessionQuery.readTitle`; a missing or blank title renders a localized untitled heading, and a Session with no visible messages renders a localized empty state. Dates and counts use `Intl.DateTimeFormat` and `Intl.NumberFormat` in the requested language with the UTC time zone; images and files render as localized labels with formatted dimensions and byte counts, never attachment bytes or ids.

Every rendered Markdown leaf and every other interpolated string — title, tool names, arguments, results, attachment labels, original file names, code-block language markers, and the Session id meta attribute — is HTML-escaped. Markdown link and image destinations are discarded rather than emitted, and any URL in user text stays escaped text. The document uses inline CSS in one `<style>` element and contains no `<script>`, external stylesheets, links, images, frames, or remote resources, so it opens offline without executing content. The `lang` query accepts `en`, `zh`, `ja`, `es`, `fr`, `de`, `ru`, and `pt`, case-insensitively and by primary BCP 47 subtag; an absent, empty, or unsupported value falls back to English. The document language uses `zh-CN` for Simplified Chinese and the matched language tag otherwise. The Header action captures the active interface locale at click time, runs a `HEAD` preflight to the document-relative `api/session.html?sessionId=<id>&lang=<locale>` route, and then hands the GET route to the browser download manager. While a preflight is in flight, that menu row is disabled; repeated clicks for the same Session join the pending operation and keep the first click's locale. Disposal aborts active preflights and prevents a late response from starting a save. A failed preflight shows a localized failure toast in the root overlay and starts no download. The HTML action is independent of the ZIP dialog and the Markdown copy.

The Host route `GET`/`HEAD /api/session.html` is authenticated through Connection. It requires a non-empty `sessionId` query parameter (`400` when missing or empty) and accepts an optional `lang`; a missing `session-query` service answers `500`. A missing Session answers `404` with `session not found`; every other surface or title read failure answers a sanitized `500` that does not echo host paths. Abort is observed before and after each read. Responses set `content-type: text/html; charset=utf-8` and `content-disposition: attachment; filename="session-<safe>.html"`; `HEAD` returns the same headers with no body. Unlike the Markdown copy, the HTML page does not include the backend Session file path.

### When to choose it

Choose it for a Web deployment that needs user-facing session export: a readable Markdown transcript for copying, a self-contained HTML share page for offline reading, and a ZIP archive for downloading, or for a backend caller that already holds a complete committed logical event snapshot and needs the same Markdown conversion. Avoid it when a Host path write is needed: the browser operations keep their result in the browser, and the conversion utilities perform no IO. The logs are serialized from persistence read handles, so any mounted backend is supported.

### Backend conversion

The package entry also exports `formatSessionMarkdown(events, sourcePath?)`: a pure backend utility for callers that already hold a complete committed logical event snapshot in seq order, including any inherited prefix. It reads the latest `session/title` event, returns Markdown ending in one newline, performs no IO, starts no plugin or Session, and does not mutate the events. An optional backend-resolved `sourcePath` is emitted verbatim in a dynamic fenced `Session file:` block after the title; omitted or empty paths add no block. Missing or blank titles produce `Untitled Session`. Only the supplied events are converted; descendant Session logs are not read.

```ts
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { formatSessionMarkdown } from '@deepseek-ai/dsh-session-log-export'

export function convertTranscript(events: readonly SessionEvent[], sourcePath?: string): string {
  return formatSessionMarkdown(events, sourcePath)
}
```

The package's `src/html.ts` module also exports `formatSessionHtml(events, options?)`: a pure backend renderer for callers that already hold the active surface events from `sessionQuery.readSurface`. `options` accepts `lang`, `title`, `sessionId`, and `createdAt`; the function returns one complete self-contained HTML document ending in one newline, performs no IO, starts no plugin or Session, and does not mutate the events. Unsupported `lang` values fall back to English, and omitted or blank titles produce the localized untitled heading. `src/html.ts` also exports `resolveSessionHtmlLocale` and `sessionHtmlFilename`; the message/reasoning Markdown subset is rendered by `src/html-markdown.ts` (`renderSessionMarkdown`). The Host renderer is not re-exported from the package root entry; import `@deepseek-ai/dsh-session-log-export/src/html.ts` when embedding it in a Host caller.

### Composition

```yaml
- id: session-log-download
  name: '@deepseek-ai/dsh-session-log-export'
```

The Web bundle mounts the package with Connection, `dsh-commands`, `dsh-client-ui-commands`, `dsh-client-ui-conversation`, `dsh-client-ui-context-menu`, and `dsh-client-ui-layout`. The conversation package owns the Header trigger, the context-menu service renders its shared popup, and layout declares `shell.overlay` for the download dialog, copy-feedback toast, and HTML-download failure toast. Locale and command services supply translated copy and command acknowledgements.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `compressionLevel` | `6` | DEFLATE level from 0 through 9 for each ZIP entry. |

### Command contract

| Input | Result |
|---|---|
| `/export` | Records a human-command lifecycle; the submitting browser downloads the document-relative `api/session.export?sessionId=<id>&includeDescendants=true` (Host route `/api/session.export`) |
| `/export <path>` | An error; browser downloads choose their destination through the browser's ordinary download behavior |

### What to expect

The root dialog identifies the exported Session by ID and reports preparing, download started, or failed. Switching conversations keeps it visible. Different Sessions download concurrently, while their dialogs appear one at a time in initiation order; closing one reveals the next open dialog. Closing does not cancel the download or reopen its dialog on settlement. Repeated requests for the same in-flight Session share its operation and keep its original position; a new request after settlement takes a new position. The export includes the live session's newest events: the host endpoint flushes a live root session before reading, so a slash-triggered ZIP includes the `command/run` and `command/done` pair that started the download; cold persisted sessions need no flush. Each logical log uses the current generation's canonical filename inside the archive (`session.jsonl` for v0, otherwise `session.vN.jsonl`), including beneath each sub-session directory. Images use `media/<attachmentId>.<ext>`, and generic files use `files/<digest-prefix>/<digest>/<name>`. Generic-file bytes are read and compressed as bounded chunks, so exporting a large upload does not buffer it in full. A reference the backend cannot read — its object was deleted, a Session names a file card whose bytes never existed, or the backend rejects the reference as invalid — is left out and listed in `attachments-missing.txt` with its archive path and the reason; the rest of the archive still downloads.

Attachment collection reads declared content fields of built-in Session events and completed assistant stream blocks, including flat V4 tool-role messages. Unknown event payloads and unrelated fields remain unchanged in the exported log but do not cause attachment reads.

### Failures

The dialog shows a preparation error when the preflight fails before ZIP streaming starts — for example an unreachable or misconfigured host endpoint. A descendant read failure, or an attachment read failure other than a missing object, is reported by the browser download manager after the browser accepts the GET, not by the dialog. A Markdown preparation failure reports a toast asking the user to retry the Session read; a clipboard write failure reports a separate toast asking the user to check clipboard permission. An HTML preflight failure shows a localized failure toast in the root overlay and starts no download; failures after the browser accepts the HTML GET are reported by the browser download manager. None reports success for a partial or missing transcript, and no pending toast is shown.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the package wires the export control and points at the code that realizes it; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design split

The package has two halves. The Host half ([`src/index.ts`](src/index.ts)) registers the `/export` command and contributes the exact `GET`/`HEAD /api/session.export`, `/api/session.markdown`, and `/api/session.html` Fetch routes to Connection; [`src/archive.ts`](src/archive.ts) builds the bounded ZIP stream, [`src/markdown.ts`](src/markdown.ts) renders the Markdown transcript, and [`src/html.ts`](src/html.ts) renders the HTML share page with copy from [`src/html-locales.ts`](src/html-locales.ts) and Markdown subset rendering from [`src/html-markdown.ts`](src/html-markdown.ts). The browser half ([`src/client/index.ts`](src/client/index.ts)) provides the shared download, Markdown copy, and HTML download controllers and UI, and observes `command/executed` so only the submitting browser starts a download.

The shared context-menu package declares the captured `sessionHeader` target, independent of Session-row and title context actions; the conversation package owns its Header trigger. This package contributes export and optional feedback rows that observe controller, availability, and locale sources. Its download dialog and copy toast mount in the root overlay independently of the Header lifetime.

### Download flow

Both entry paths issue a `HEAD` preflight to the document-relative `api/session.export?...`, then hand the GET route to the browser download manager without buffering the ZIP in JavaScript. One controller owns one in-flight download per session, collapses concurrent gestures into that operation, and cancels the preflight on plugin disposal. The root component selects the earliest open entry from the controller’s Session-keyed snapshot using each operation’s initiation order; no separate dialog queue is maintained. Disposal waits for all preflights to settle and prevents a late response from starting a browser save; a download already handed to the browser remains browser-owned.

The Host route is a feature-owned exact Fetch contribution. Connection applies its Host/Origin and browser-session checks and bridges the streaming `Response`; this package owns query validation, live-session flushes, handle-based log reads and attachment reads, ZIP generation, and HTTP status semantics.

### Markdown copy flow

The Header asks the Markdown copy controller for the clicked Session. During the click, the controller requests the deferred `ClipboardItem` write while it loads the document-relative `api/session.markdown?sessionId=<id>` route; other hosts fall back to the shared clipboard helper after preparation. The Host route reads the complete live-preferred logical log through `ctx.sessionQuery.readSession` and passes those events to the pure formatter. It separately asks `ctx.get('sessionPersistence')?.stat` for the selected materialized artifact path and passes that optional path to the formatter; a metadata-read failure is a sanitized preparation failure. The read is a detached export observation: it creates no Agent, retains no Session, and writes no Session data. It answers 404 for an absent Session and a sanitized 500 for every other read failure.

The controller holds one pending operation and one `shell.overlay` toast entry. A second Header request joins the pending operation, so the clipboard and its notice always describe the first click's Session. Both the preparation promise and the admitted clipboard write are observed; every rejection is contained. Disposal aborts the read, prevents later text from reaching the promised Blob, suppresses notices, and awaits admitted clipboard work.

### HTML share-page flow

The HTML download controller issues a `HEAD` preflight to the document-relative `api/session.html?sessionId=<id>&lang=<locale>` route, then hands the GET route to the browser download manager; no response body is buffered in JavaScript. One controller instance tracks one in-flight preflight per Session, collapses repeated clicks into that operation, publishes per-Session status for menu availability, and cancels preflights on disposal without starting a late save. A preflight failure publishes one root-overlay toast notice rather than the ZIP dialog.

The Host route passes the current active surface from `ctx.sessionQuery.readSurface` into `formatSessionHtml` and gets the latest title from `ctx.sessionQuery.readTitle`; it never calls `readSession`, so shadowed compaction history is not rendered. `formatSessionHtml` is pure and produces the complete HTML document with escaped values, safe Markdown subset rendering for message text and reasoning, and inline CSS; `src/html-locales.ts` supplies all eight interface-language dictionaries and locale normalization. The route answers `400` for a missing or empty `sessionId`, `404` for a Session absent from the live-preferred corpus, and a sanitized `500` for a missing `session-query` service or any other read failure.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the Web control to the host endpoint and the surrounding command and session surfaces.

- [dsh-client-connection](../../client/connection/README.md) — the authenticated Fetch-route carrier used by the Host endpoint.
- [Commands subsystem reference](../../../docs/subsystems/commands.md) — the human-command registry the `/export` command registers on.
- [dsh-client-ui-commands](../../client/ui-commands/README.md) — the browser command surface that renders and acknowledges `/export`.
- [Session Query package map](../README.md) — the retrieval family this package belongs to.

-----

<a id="model-experience"></a>
## Model Experience

### Human export and copy controls

#### What the model sees

Nothing. `/export` stays on the human-command plane, and the ZIP download does not enter model history. The Markdown copy and HTML download actions are also human-only: they read the committed log or current active surface, write the browser clipboard or a downloaded file, and append no Session event.

#### Token effect

Zero. The command creates no model turn, and none of the export controls changes a request.

#### KV Cache effect

None. The log-only command lifecycle, browser download, and clipboard write do not change the derived request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this package is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Browser download, not a Host-path writer** — the browser chooses the local destination; no Host path or native folder action is returned.
- **Preflight reports only pre-stream failures** — a descendant or attachment failure after the browser accepts the GET is reported by the browser download manager, not by the dialog.
- **Markdown contains committed history only** — an unsettled live token chunk has no committed text, so it is absent from the copied transcript. Compaction and fork inheritance follow the raw log rather than the current model context.
- **Markdown copy is the selected Session only** — descendant Session logs are exported by the ZIP download, not by the Markdown copy.
- **HTML shows the current active surface only** — compacted or otherwise shadowed messages are omitted from the HTML share page, unlike the Markdown copy, which renders the raw log; reasoning blocks render folded in `<details>`, while system, developer, and injected non-human messages are omitted.
- **HTML renders a restricted safe Markdown subset** — headings, paragraphs with line breaks, fenced code blocks with language markers, inline code, bold/italic, lists, and blockquotes render; unknown syntax stays escaped text, raw HTML never passes through, and Markdown links or images keep only their label or alt text without URL/title, `href`, `src`, or media elements. Image and file attachments appear as localized labels without bytes or ids; no external resources or links are generated, so the page stays non-interactive offline content.
- **HTML title and body are separate reads** — `readTitle` supplies the latest title and `readSurface` supplies the body from the live-preferred corpus; a title update between the two reads can show the newer title with the earlier body.
- **HTML buffers the complete document in memory** — the complete HTML string is held before the response is sent; this package does not add a byte cap or truncate the requested page.
- **Transcript text is buffered in memory** — the complete Markdown string and its Blob are held before the clipboard accepts them. Browser clipboard limits can reject a large export; this package does not add a byte cap or truncate the requested complete transcript.
- **Accepted clipboard writes cannot be rolled back** — disposal stops pending preparation and feedback, but an operating-system write that already succeeded remains on the clipboard.
- **The source path is observed metadata, not an atomic log claim** — `stat` identifies the selected materialized artifact at export time. Live committed events can be ahead of that file, and an unmaterialized Session has no source-path block.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked pages.

#### Future: export destinations beyond the browser

The download is deliberately browser-scoped; a Host-path or native folder export would need a new endpoint contract and a decision on where the ZIP lands.

</details>
