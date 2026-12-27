/**
 * Workspace instruction loader for AGENTS.md-compatible files.
 *
 * The plugin injects one baseline before the first model request of a conversation. A conversation
 * with no user or assistant messages in its visible surface is a new conversation, so a fresh
 * Session, a cleared context, and the first request after an interrupted first turn all receive the
 * baseline. Later turns, nested paths reached by tools, changed or removed files, working-directory
 * changes, and compaction do not inject instructions again: the model reads those files itself.
 * Plugin lifecycle reads use the optional `ctx.fs` provider, so providerless products mount it as
 * a no-op. While the Session's tool calls target a non-local execution host, the project chain
 * comes from that execution host's checkout through the optional `ctx.execHosts` service;
 * user-global files stay on `ctx.fs`. While the optional `ctx.execHostPolicy` service reports that
 * the model can switch hosts, instruction headings name the host of their file. While it reports
 * that the model cannot switch hosts, that execution host is the agent's only machine, and its
 * home files follow this machine's in the same snapshot run.
 *
 * @see [What the agent gets](../README.md#what-the-agent-gets)
 * @module @deepseek-ai/dsh-agent-instructions
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import type { Context } from '@deepseek-ai/cordis'
import * as nodePath from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { ExecHostRegistry, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import { Config, resolveConfig, workspaceBaselineIdentity, type ResolvedConfig } from './config.ts'
import { executionHostHomeFiles, loadBaselineInstructionSet, type ExecutionHostFiles } from './files.ts'
import { instructionContentSha1 } from './digest.ts'
import { instructionScopeKey, type InstructionHosts } from './render.ts'
import { applyRefresh } from './refresh.ts'
import {
  defineProjectSnapshot,
  inspectProjectInstructions,
  snapshotFileSystem,
  type ProjectInstructionSnapshot,
  type ProjectSnapshotRequest,
} from './snapshot.ts'
import type { AgentInstructionSource } from './state.ts'

export { Config }
/** Plugin name. */
export const name = 'agent-instructions'
/** Services required by workspace instruction projection. */
export const inject = ['agents', 'workingDirectory']
export {
  discoverBaselineInstructionFiles,
  loadBaselineInstructions,
} from './files.ts'
export type {
  InstructionFile,
  LoadedInstructionFile,
} from './files.ts'
export { renderAgentInstructions } from './render.ts'
export type { RenderedAgentInstructions, TruncatedInstruction } from './render.ts'
export type { AgentInstructionSource } from './state.ts'

/** Whether one source is a complete workspace-instruction baseline. */
function isBaselineSource(source: UserMessage['source']): source is AgentInstructionSource {
  return source.kind === 'agent-instructions' && source.baseline === true
}

/** Whether one claimed or visible baseline already covers this conversation. */
function hasVisibleBaseline(agent: Agent, authorityMessages: readonly UserMessage[]): boolean {
  for (const message of authorityMessages) {
    if (isBaselineSource(message.source)) return true
  }
  for (const seq of agent.session.surface.nodes) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(seq)
    if (event?.type === 'user/message' && isBaselineSource(event.data.source)) return true
  }
  return false
}

/** Whether the visible conversation already contains a user or assistant message. */
function conversationHasStarted(agent: Agent): boolean {
  for (const seq of agent.session.surface.nodes) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(seq)
    if (event?.type === 'assistant/message') return true
    if (event?.type === 'user/message' && event.data.source.kind !== 'agent-instructions') return true
  }
  return false
}

function isAgentInstructionsMessage(
  message: UserMessage,
): message is UserMessage & { readonly source: AgentInstructionSource } {
  return message.source.kind === 'agent-instructions'
}

function sameContextPayload(left: UserMessage, right: UserMessage): boolean {
  return isDeepStrictEqual(left.content, right.content)
    && isDeepStrictEqual(left.source, right.source)
}

/**
 * Load the one conversation baseline from the configured user-global and project chains.
 * @param ctx - plugin context providing filesystem, working directory, and execution hosts.
 * @param agent - agent whose Session selects the checkout and host.
 * @param signal - cancellation for discovery, reads, and execution-host calls.
 * @returns the baseline user message, or undefined when no instructions apply.
 */
async function loadConversationBaseline(
  ctx: Context,
  agent: Agent,
  resolved: ResolvedConfig,
  execHostSnapshot: {
    readonly execHosts: ExecHostRegistry
    readonly inspect: ExecHostRunner<ProjectSnapshotRequest, ProjectInstructionSnapshot>
  } | undefined,
  signal: AbortSignal,
): Promise<UserMessage | undefined> {
  signal.throwIfAborted()
  if (resolved.maxBytes <= 0 || !Number.isFinite(resolved.maxBytes)) return undefined
  const fileSystem = ctx.get('fs')
  if (fileSystem === undefined) return undefined
  const host = ctx.workingDirectory.host(agent.session)
  const execHostPolicy = ctx.get('execHostPolicy')
  const canSwitchHosts = execHostPolicy?.canSwitchHosts(agent.session)
  let hosts: InstructionHosts | undefined
  if (execHostPolicy !== undefined && canSwitchHosts === true) {
    hosts = { userGlobal: execHostPolicy.localAlias, project: host?.id ?? execHostPolicy.localAlias }
  }
  const cwd = host === undefined ? await ctx.workingDirectory.ensure(agent, signal) : host.cwd
  const request: ProjectSnapshotRequest = {
    cwd,
    projectRootMarkers: resolved.projectRootMarkers,
    instructionFileCandidates: resolved.instructionFileCandidates,
    localInstructionFileCandidates: resolved.localInstructionFileCandidates,
    extraDirectories: [],
    touchedPaths: [],
    expectedVersions: {},
    maxSourceBytes: resolved.maxSourceBytes,
  }
  let snapshot: ProjectInstructionSnapshot
  let executionHost: ExecutionHostFiles | undefined
  if (host === undefined) {
    snapshot = await inspectProjectInstructions(request, { files: fileSystem, path: nodePath, signal })
  } else {
    try {
      const remote = execHostSnapshot
      if (remote === undefined) throw new Error('no execution host registry is loaded')
      const handle = remote.execHosts.handle(host.id)
      let homeFiles: string[] = []
      if (canSwitchHosts === false) {
        const { home, platform } = await remote.execHosts.capabilities(handle, { signal })
        homeFiles = executionHostHomeFiles(home, platform)
      }
      snapshot = await remote.inspect(handle, { ...request, homeFiles }, { signal })
      executionHost = { id: host.id, homeFiles }
    } catch (error: unknown) {
      signal.throwIfAborted()
      ctx.logger.warn('workspace instructions of execution host %s are unavailable: %o', host.id, error)
      return undefined
    }
  }
  const projectRoot = snapshot.projectRoot
  const projectFileSystem = snapshotFileSystem(snapshot)
  const userGlobalFileSystem = host === undefined ? snapshotFileSystem(snapshot, fileSystem) : fileSystem
  const identity = workspaceBaselineIdentity(resolved, cwd, projectRoot)
  const instructions = await loadBaselineInstructionSet({
    cwd,
    dshHome: resolved.dshHome,
    agentsHome: resolved.agentsHome,
    projectRootMarkers: resolved.projectRootMarkers,
    maxBytes: resolved.maxBytes,
    maxSourceBytes: resolved.maxSourceBytes,
    instructionFileCandidates: resolved.instructionFileCandidates,
    localInstructionFileCandidates: resolved.localInstructionFileCandidates,
    projectRoot,
    ...(hosts === undefined ? {} : { hosts }),
    ...(executionHost === undefined ? {} : { executionHost }),
    signal,
  }, userGlobalFileSystem, projectFileSystem)
  if (instructions === undefined || instructions.rendered.text.length === 0) return undefined
  const changes = instructions.included.map(file => ({
    action: 'set' as const,
    scope: instructionScopeKey(file.displayPath),
    path: file.displayPath,
    digest: instructionContentSha1(file.content),
  }))
  return createUserMessage({
    content: [{ type: 'text', text: instructions.rendered.text }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      baseline: true,
      baselineIdentity: identity,
      changes,
    },
  })
}

function applyFirstTurn(ctx: Context, resolved: ResolvedConfig): void {
  let execHostSnapshot: {
    readonly execHosts: ExecHostRegistry
    readonly inspect: ExecHostRunner<ProjectSnapshotRequest, ProjectInstructionSnapshot>
  } | undefined
  ctx.inject(['execHosts'], (scope) => {
    execHostSnapshot = { execHosts: scope.execHosts, inspect: defineProjectSnapshot(scope.execHosts) }
    // One registry provides `execHosts` at a time, so its unload clears its own runner.
    scope.effect(() => () => { execHostSnapshot = undefined }, 'agent-instructions.execHostSnapshot')
  })

  const syncInbox = (agent: Agent, claimed: readonly UserMessage[], desired: UserMessage | undefined): void => {
    const pending = agent.inbox.nextStep.filter(isAgentInstructionsMessage)
    const alreadySupplied = desired !== undefined && (
      claimed.some(message => sameContextPayload(message, desired))
      || agent.session.surface.nodes.some((seq) => {
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        const event = agent.session.eventAt(seq)
        return event?.type === 'user/message' && sameContextPayload(event.data, desired)
      })
    )
    if (desired === undefined || alreadySupplied) {
      for (const message of pending) agent.inbox.remove(message.id)
      return
    }
    const reusable = pending.find(message => sameContextPayload(message, desired))
    if (reusable !== undefined) {
      for (const message of pending) {
        if (message !== reusable) agent.inbox.remove(message.id)
      }
      return
    }
    const replaced = pending[0]
    if (replaced === undefined) agent.inbox.prepend('next-step', desired)
    else agent.inbox.replace(replaced.id, desired)
    for (const message of pending.slice(1)) agent.inbox.remove(message.id)
  }

  ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    const pending = agent.inbox.nextStep.filter(isAgentInstructionsMessage)
    // Drop stale dynamic contexts queued before the plugin loaded this behavior.
    for (const message of pending) {
      if (message.source.baseline !== true) agent.inbox.remove(message.id)
    }
    const pendingBaseline = pending.find(message => message.source.baseline === true)
    if (hasVisibleBaseline(agent, messages) || conversationHasStarted(agent)) {
      for (const message of pending) agent.inbox.remove(message.id)
      return decision
    }
    const desired = pendingBaseline ?? await loadConversationBaseline(ctx, agent, resolved, execHostSnapshot, signal)
    signal.throwIfAborted()
    // An empty first entry owns a no-step turn; keep context pending instead
    // of turning it into a standalone request. Later entries may be tool continuations.
    if (decision.kind === 'reject' || (step === 1 && decision.messages.length === 0)) {
      syncInbox(agent, messages, desired)
      return decision
    }
    // A proceeding step settles the pending context: it either enters below as
    // `desired`, or its payload is already covered by the batch, so nothing stays pending.
    for (const message of pending) agent.inbox.remove(message.id)
    if (desired === undefined || decision.messages.some(message => sameContextPayload(message, desired))) {
      return decision
    }
    // Fold the context right after the claimed batch, so the direct prompt
    // precedes it and the driver-appended runtime context follows it.
    const lastClaimedIndex = decision.messages.findLastIndex(message => messages.includes(message))
    const entered = decision.messages.toSpliced(lastClaimedIndex + 1, 0, desired)
    return { ...decision, messages: entered }
  })
}

/**
 * Mount workspace instruction loading. By default the baseline enters only on the first request
 * of a new conversation; `refreshInstructions: true` keeps dynamic touch-driven reconciliation.
 * @param ctx - plugin context owning listeners, filesystem access, and execution-host access.
 * @param config - validated row configuration resolved at mount.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  if (resolved.refreshInstructions) {
    applyRefresh(ctx, resolved)
    return
  }
  applyFirstTurn(ctx, resolved)
}
