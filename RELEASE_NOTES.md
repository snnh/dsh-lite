# v0.4.0-rc.1-lite.1

This dsh-lite release moves the fork to upstream DeepSeek Harness `0.4.0-rc.1` while keeping the upstream package version line.

## Upstream baseline

- Rebased on DSH `0.4.0-rc.1`, including the upstream 0.3 and 0.4 plugin, session, tool, and client changes.
- Requires Node.js `^24.22.3` or `>=26.13.1`.

## Fork capabilities

- **Image URLs:** `read_image` accepts a public HTTP(S) `url` as an alternative to `file_path`. URL reads pin DNS, revalidate redirects per hop, require an image content type, enforce timeout, redirect, and byte limits, and report structured `IMAGE_URL_*` errors.
- **Timeline:** add and delete tasks from the panel. Timeline reports and Auto Review use the upstream auxiliary-model slots for configurable model routes.
- **Session export:** export session logs as self-contained HTML from the UI.
- **Agent instructions:** inject workspace instructions once per visible conversation by default; `refreshInstructions: true` restores touch-driven discovery, change and removal notices, resume reconciliation, and execution-host refresh.
- **Runtime governor:** runtime modes and a performance panel, mounted by the base and web bundles.
- **Default Web profile:** new Web profiles include `@snnh/dsh-llm-service-lite` 0.5.1; the shipped-plugin compatibility exemption now covers runtime `0.4.0-rc.1`.

## 0.4 migration notes

- Timeline's `reportProvider`, `reportModel`, and `reportReasoningEffort`, and Auto Review's `provider`, `model`, and `reasoningEffort`, are retired config fields. Move them to the corresponding `auxiliary-model-timeline-report` or `auxiliary-model-auto-review` entry; the old fields are rejected with a migration message.
- Existing profiles keep their bundle lists. To add `llm-service-lite` to an existing Web profile, add `@snnh/dsh-llm-service-lite` to `dsh.profile.bundles` in the profile's `cordis.patch.yml`.
- Upstream 0.4 alpha upgrade guides remain under `docs/upgrade-guide/v0.4.0-alpha.*`.

## Performance

- Reduced retained memory in output truncation, context summaries, compaction, and LLM request projection; `Session.deriveMessages` now uses an indexed loop.
- Local build gates start faster by running simple `tsx`/`node` package scripts directly with a pnpm fallback, sharing Markdown parsing, and removing a duplicate Web build step.

## Verification

- `typecheck`: 5/5 gates passed (TypeScript 7).
- targeted tests: 728 passed; one POSIX `chmod 000` test requires a non-root user to make the file unreadable.
