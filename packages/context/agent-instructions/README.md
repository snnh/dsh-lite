---
description: "Workspace-instruction context for users and maintainers enabling, sizing, or debugging AGENTS.md/CLAUDE.md loading and refresh."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-instructions

English | [中文](README.zh.md)

## Summary

`dsh-agent-instructions` injects user-global and project `AGENTS.md`-compatible guidance. By default it loads the chain once at a conversation's start: a new Session or cleared visible conversation receives the baseline; later turns, edits, directory changes, and compaction inject nothing, and the model reads files itself. `refreshInstructions: true` restores touch-driven discovery, change and removal notices, resume reconciliation, and execution-host refresh. `dsh-base` enables first-turn injection; profiles can disable it. A byte budget bounds the user-global and project chains separately: broader files are omitted before the most specific file is truncated, and an empty chain adds nothing.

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

By default, injection is tied to the visible conversation. A Session whose model-visible surface contains no user or assistant messages receives the baseline on its first eligible pre-step; after the first user or assistant message, later prompts, tool calls, working-directory changes, edits, and compaction add no instructions. Clearing the visible conversation makes it eligible for a fresh baseline again. In both modes, while the optional `ctx.execHostPolicy` service of the [tool execution hosts plugin](../../experimental/exec-host-policy/README.md) reports that the model can switch hosts, instruction headings name the host of their file, as in `Instructions from: AGENTS.md on host "build"`. While it reports that the model cannot switch hosts, a selected execution host is the agent's only machine: no heading names a host, and the user-global chain also holds `.dsh/AGENTS.md` and `.agents/AGENTS.md` from that host's home directory. With `refreshInstructions: true`, changing the Session's working directory reloads the applicable project instruction chain before the next request, and so does selecting another execution host, such as with `change_host`: the project chain then comes from that execution host's checkout. An instruction whose file has the same content in the new checkout stays in context as it is, and the next request reports only the files that were added, changed, or removed. A complete replacement baseline follows only when the working directory lies at another depth under its project root.

Mount this plugin when agents should work from the workspace's own instruction files. `dsh-base` already includes it with a 65,536-byte budget for each instruction chain, so base-backed profiles only need to replace the row when they want another `maxBytes`; providerless trees load nothing until a filesystem provider is present.

### What the agent gets

The first request includes one durable baseline message with the user-global chain — `$DSH_HOME/AGENTS.md`, then `<agentsHome>/AGENTS.md` — followed by the project chain: every existing candidate file from the project root down to the session working directory, in broad-to-specific order. Within one candidate group, files whose content matches after trimming render once: a `CLAUDE.md` that duplicates its `AGENTS.md` is not repeated, and a shared-root `AGENTS.md` that duplicates the harness-home file collapses behind it. By default the model sees only that baseline: after the first user or assistant message, nested, changed, and removed files are not injected. With `refreshInstructions: true`, after a successful `read`, `write`, or `edit` call reaches a deeper directory, the next request includes the newly applicable instruction file; a call runs in the execution host it targets, so it contributes a nested file only while the Session's calls target that execution host; a changed file replaces its content, and a file that disappears or duplicates an earlier candidate produces a removal notice. In both modes, the user-global chain always starts with the harness home and the shared agents root on the DSH host. While a selected execution host is the agent's only machine, the chain continues with `.dsh/AGENTS.md` and then `.agents/AGENTS.md` from that host's home directory, read in the same snapshot run as the project chain and shown by absolute path. A home file whose trimmed content matches an earlier user-global file renders once, as the earlier file; a home file at the path of one of this machine's files is still a separate file. Selecting this machine again or allowing host switches removes the home files, and selecting another execution host compares them with the home files of that host.

### Configuration

The defaults suit a typical checkout: `.git` marks the project root, `AGENTS.md` and `CLAUDE.md` are the base candidates, and `AGENTS.local.md` and `CLAUDE.local.md` are additive local overlays. Only `maxBytes` is required — it caps the user-global chain and the project chain separately within each rendered message, so each deployment chooses its prompt budget explicitly; a message that holds both chains is at most twice `maxBytes`.

The harness home holding the user-global `AGENTS.md` is process policy rather than row configuration: the plugin resolves `$DSH_HOME`, or `~/.dsh`, through `@deepseek-ai/dsh-home-paths`, so instruction loading always reads the process home. The shared agents root resolves the same way, from `$DSH_AGENTS_HOME` or `~/.agents`. Stray `dshHome` and `agentsHome` row keys are ignored.

Root discovery climbs only when a marker probe confirms that the marker is absent. A permission or I/O failure stops discovery and surfaces the host or filesystem-provider error instead of selecting an ancestor project.

```yaml
- name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 65536
```

The accepted fields, at a glance:

```ts
export interface Config {
  projectRootMarkers?: string[]
  maxBytes: number
  maxSourceBytes?: number
  instructionFileCandidates?: string[]
  localInstructionFileCandidates?: string[]
  refreshInstructions?: boolean
}
```

| Field | Default | Meaning |
|---|---|---|
| `maxBytes` | required | Cap on each instruction chain (user-global, project) in one rendered message, in bytes; a message holding both chains is at most twice this size |
| `maxSourceBytes` | `1048576` | Cap on one source instruction file before rendering |
| `projectRootMarkers` | `['.git']` | Directory names that mark the project root |
| `instructionFileCandidates` | `['AGENTS.md', 'CLAUDE.md']` | Base file names loaded in each project directory |
| `localInstructionFileCandidates` | `['AGENTS.local.md', 'CLAUDE.local.md']` | Local overlay file names loaded after the base files |
| `refreshInstructions` | `false` | When true, refresh instructions on later filesystem touches, resume reconciliation, working-directory or execution-host changes, and compaction; false injects only at the start of a conversation |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-instructions) is the exhaustive source for every accepted field and its JSDoc.

### Observing the budget

Rendering budgets the user-global chain and the project chain separately, each under `maxBytes`. Within a chain it keeps the most specific files first: it drops whole broader files, truncates the last remaining file, and then falls back to a compact intro, to the budget notice with that file's empty heading, and finally to the notice alone. User-global files are therefore omitted or truncated only when they exceed their own budget, with the harness-home file omitted before the shared-root file, except in the fallback below. A visible `Workspace instruction budget ...` notice names the omitted and truncated paths of both chains. An over-budget broad file is ignored; with `refreshInstructions: true`, refresh treats it as temporarily unavailable rather than removed.

When all files fit within `maxBytes` together, the message holds them with no budget notice; when only one chain has files, that chain renders alone under `maxBytes`. Otherwise one `<system-reminder>` frame holds the merged budget notice when a file was omitted or truncated, one intro when a chain kept its frame, and the rendered sections of both chains in their loaded order, which puts user-global files first in a baseline; this message can exceed `maxBytes` and is at most twice that size. When a chain renders without a frame and the merged frame would exceed twice `maxBytes`, all files render as one chain under one `maxBytes` instead, which can omit a user-global file that fit its own budget; this needs a budget of a few hundred bytes or a budget notice that nearly fills or exceeds `maxBytes`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the plugin; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The plugin injects workspace instructions as ordinary sourced `user/message` events, so they replay, compact, and resume exactly like other history, and model-visible state is always reconstructable from the session log. In the default first-turn mode, the plugin composes one baseline for a conversation whose visible surface has no user or assistant messages and registers no tool-result or step listeners. `refreshInstructions: true` opts into the dynamic reconciliation path in `src/refresh.ts`, which projects nested, changed, and removed instructions and reconciles them on resume, working-directory or host changes, and compaction.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: mode selection and the first-turn pre-step baseline composition |
| [`src/refresh.ts`](src/refresh.ts) | Opt-in `refreshInstructions` reconciliation: pre-step refresh, `tools/result` touch tracking, inbox composition |
| [`src/config.ts`](src/config.ts) | `Config` schema, budget resolution, baseline identity |
| [`src/files.ts`](src/files.ts) | Candidate discovery, project-root search, bounded streaming reads |
| [`src/snapshot.ts`](src/snapshot.ts) | Single-RPC execution-host snapshot of the project chain and home files, and its in-memory filesystem adapter |
| [`src/render.ts`](src/render.ts) | Instruction rendering, per-chain budget truncation, change records |
| [`src/state.ts`](src/state.ts) | Durable message sources, version/digest cache, reconciliation |
| [`src/digest.ts`](src/digest.ts) | SHA-1 content identity and per-candidate-group duplicate keys |

### Main flow

At the first eligible `agent/pre-step` of a conversation with no visible user or assistant messages, the plugin composes the baseline and folds it into the entering batch right after the claimed messages. A rejected or no-step turn keeps that baseline queued until a request admits it. After the conversation starts, default mode never injects again; clearing the visible conversation makes the next pre-step eligible for a fresh baseline, while compaction leaves its checkpoint message in the surface and does not trigger injection. With `refreshInstructions: true`, successful first-party `read`, `write`, and `edit` calls also contribute touches that bubble up through parent execution tokens; once the enclosing step is durable, a projection reconciles the visible session state against the inbox and queues additions, replacements, or removals. An unchanged path with an unchanged digest is never injected again. Discovery follows structured filesystem activity rather than shell navigation, because each local shell call starts a fresh process and parsing arbitrary shell syntax is not a reliable filesystem seam.

### Invariants

Every injected message carries a typed source with its change list; a complete baseline also carries an identity derived from normalized discovery, precedence, project-root, and budget configuration, and a matching durable message confirms a queued baseline. Model-visible text contains no hidden state markers, and literal `</system-reminder>` text anywhere in instruction content or model-visible metadata is escaped so repository-controlled text cannot close the plugin-owned frame.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the instruction-file format to sibling context packages and the exhaustive configuration.

- [Documentation standard](../../../docs/AGENTS.md) — what `AGENTS.md` instruction files contain and how they are maintained.
- [Context group map](../README.md) — sibling request-context packages.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-instructions) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a> <a id="prompt-shape"></a>
## Model Experience

### Baseline context

#### What the model sees

At the first request, derived history contains one durable user-role message with the bounded user-global and project instruction chain in broad-to-specific order. By default, once that baseline is visible, resume reuses it and later turns inject nothing. With `refreshInstructions: true`, resume reuses that message when its visible baseline is compatible, and so does a move to another directory or execution host when the working directory there lies at the same depth under its project root: the files there are compared with the visible instructions, and only the differences follow as the contexts described below. In both modes, while `ctx.execHostPolicy` reports that the model can switch hosts, each path after `Instructions from:`, `Additional instructions from:`, and `Updated instructions from:`, and each path in the budget notice, ends with `on host "<host>"`: the local alias for user-global files and the name of the checkout's host for project files. A removed file is named without a host. An instruction that stays in context across a host switch keeps the heading it was sent with, which names the host it was read on. In both modes, while `ctx.execHostPolicy` reports that the model cannot switch hosts and an execution host is selected, the user-global chain continues after this machine's files with that host's home files, each headed by its absolute path there, such as `Instructions from: /home/u/.dsh/AGENTS.md`.

##### Baseline instruction template

```markdown
<system-reminder>
The following workspace instructions may be relevant to your work. Use them as guidance when applicable. More specific instructions take precedence over broader ones. They do not override system, developer, or direct user instructions.

Instructions from: ~/.dsh/AGENTS.md

<user-global-instructions>

Instructions from: ~/.agents/AGENTS.md

<shared-agents-instructions>

Instructions from: AGENTS.md

<project-instructions>
</system-reminder>
```

#### Token effect

The rendered baseline is appended once and remains in derived history until compaction. `maxBytes` bounds the user-global chain and the project chain separately, so a baseline that holds both is at most twice `maxBytes`; an execution host's home files count toward the user-global chain. Within each chain, broader files are omitted before the most-specific file is truncated, and an empty chain contributes zero tokens. Default mode adds no further instruction tokens during the conversation.

#### KV Cache effect

Append-only after the existing reusable prefix. By default, once the baseline is visible, resume preserves reuse and appends no replacement baseline; a baseline after clearing the visible conversation is the exception. With `refreshInstructions: true`, resume preserves reuse when the visible baseline identity is compatible; an incompatible identity appends a complete replacement, so discovery, precedence, project-root, or budget changes affect reuse only from that history position.

### Newly discovered scope context

#### What the model sees

When `refreshInstructions` is true, a successful first-party filesystem call that reaches a deeper directory makes the next request include one retained sourced `user/message` with the newly applicable instruction file. A user-global file discovered after the baseline, including a home file of an execution host, renders the same section with `These user-global instructions apply to all work.` in place of the scope sentence below, because a user-global file applies outside any project directory.

##### Additional instruction template

```markdown
<system-reminder>
Additional instructions from: packages/app/AGENTS.md

These instructions apply to work under `packages/app`. Use them as guidance when relevant; more specific instructions take precedence. They do not override system, developer, or direct user instructions.

<nested-instructions>
</system-reminder>
```

#### Token effect

Each discovered scope adds bounded history tokens until compaction. Unchanged content is suppressed by visible session state plus version/digest comparison, and PTC mode defers the same message until after the outer `run_code` result and its enclosing durable step.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV Cache entries.

### Changed or removed instruction context

#### What the model sees

When `refreshInstructions` is true, a changed file produces `Updated instructions from: <path>` plus its replacement content. A candidate that disappears or becomes a per-directory duplicate of an earlier candidate produces the removal notice below, and so does a home file of an execution host once that host is no longer the agent's only machine.

##### Removal notice

```markdown
<system-reminder>
Instructions removed: packages/app/AGENTS.md

The previously loaded instructions from this file no longer apply.
</system-reminder>
```

#### Token effect

Each batch of confirmed changes or removals is one retained history message. `maxBytes` bounds each instruction chain in it, so a batch with user-global and project changes is at most twice `maxBytes`. Provider failures add no message, and an update omitted by the budget remains eligible for a later filesystem touch.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when instruction loading is a poor fit or needs operational awareness. They are current package constraints, not a task backlog.

- **Default mode injects only at the start of a conversation** — after the first user or assistant message, nested, changed, or removed files, working-directory changes, and compaction inject nothing; the model reads those files on demand. Clearing the visible conversation starts another baseline. Use `refreshInstructions: true` for the dynamic behavior described below.
- **Later discovery runs only in refresh mode** — with `refreshInstructions: true`, discovery follows structured fs tools, not shell navigation: a `bash` command that changes directories does not trigger nested instruction discovery because shell syntax and per-call shell state are not a reliable filesystem seam.
- **Refresh is touch-driven in refresh mode** — there is no watcher; with `refreshInstructions: true`, external edits become visible on the next successful first-party `read`, `write`, or `edit`, when resume reconciles a visible baseline, or when an entering pre-step restores a shadowed baseline.
- **Candidate semantics stay intentionally small** — lowercase names, `.claude/rules/`, and `@path` imports are not interpreted; project scopes load `AGENTS.local.md`/`CLAUDE.local.md` overlays by default, but neither user-global root has a local overlay and other custom names require explicit candidate configuration. A project directory named like a user-global scope directory, or a POSIX project directory whose name starts with `\` or is a drive such as `C:`, renders as `./<name>/...`, so it keeps its own scope instead of resolving to a global root.
- **Deduplication is content-based within one candidate group** — candidates collapse only when byte-identical after trimming leading and trailing whitespace. The user-global files share one group, in the order harness home, shared root, then the home files of an execution host that is the agent's only machine, so a later file collapses behind a matching earlier one; sibling project candidates collapse the same way, while a distinct real copy that has drifted from `AGENTS.md` loads in full alongside it. A duplicate of budget-retained content stays reconciled: when the retained candidate changes or disappears, the duplicate becomes visible again. Unchanged hidden duplicates, including files removed from visible state as duplicates, use cached metadata instead of content reads.
- **One candidate group shares failure fate** — when metadata or content cannot be read for any candidate, including a hidden duplicate, the group keeps its last-good state for that pass. An unreadable shared agents root therefore also postpones a harness-home change notice until a later pass observes both roots, and an unreadable or oversized home file on an execution host postpones change notices for this machine's user-global files.
- **An execution host's home files follow its reported home directory** — they are `.dsh/AGENTS.md` and `.agents/AGENTS.md` under the home directory that the host's daemon reports; `$DSH_HOME` and `$DSH_AGENTS_HOME` on that host are not read.
- **This machine's user-global headings can read as paths on the execution host** — while a selected execution host is the agent's only machine, this machine's files keep headings such as `~/.dsh/AGENTS.md`. On that host the same path names the host's own file, which appears separately under its absolute path when its content differs; the model cannot read or edit this machine's file there.
- **A heading can name a host other than the selected one** — while the model can switch hosts, an instruction that stays in context across a host switch keeps the heading it was sent with. The file with the same content in the selected checkout is not named.
- **A byte-budget omission is decided when the baseline is loaded** — in refresh mode, a candidate that its chain's budget dropped from the baseline, including any content duplicate of that candidate, is not probed again until the baseline is loaded again: for a replacement, on resume, or after a host switch. The switch then adds a file that fits the budget in the selected checkout and reports one that no longer fits as removed, without a budget notice.
- **Symlinked instruction files are followed across the trust boundary** — a candidate whose final component is a symlink is resolved and its target loaded, so a cloned repository can surface off-tree file content as lower-authority workspace guidance (it never overrides system, developer, or direct user instructions). Confine `ctx.fs` with the filesystem policy gate or an OS sandbox when loading untrusted repositories.
- **Instruction content is bounded, not summarized** — within each chain, over-budget broad files are omitted and the chain's most-specific file may be truncated; the plugin never asks a model to compress instruction prose.
- **Budget is not shared across chains** — bytes one chain leaves unused do not extend the other, so a 70 KiB user-global file is truncated to fit `maxBytes` even when the project chain uses 1 KiB.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
