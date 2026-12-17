import { executeTool } from './execute-tool.ts'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Peer, type ConnectionRpcHandler } from '@deepseek-ai/dsh-client-connection'
import { reportId, taskId, treeId, treeSchema } from '../src/records.ts'
import { measureAll, patchTasks } from '../src/tasks.ts'
import { languageText, MAX_ANNOTATIONS } from '../src/policy.ts'
import { editRequestSchema, TIMELINE_CHANNEL, TIMELINE_EDIT, TIMELINE_LOCALE } from '../src/protocol.ts'
import type { TimelineRecordMap } from '../src/records.ts'
import type { Config } from '../src/config.ts'
import { setup } from './fixture.ts'

const work = treeId.parse('work')

const fixtures: Awaited<ReturnType<typeof setup>>[] = []
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close()
})

async function memoryContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

async function fixture(config: Partial<Config> = {}) {
  const value = await setup({ intervalMs: 86400000, ...config })
  fixtures.push(value)
  return value
}
function tree(session: SessionInterface, id = 'work'): TimelineRecordMap['plugin:timeline/tree'] {
  return {
    version: 1,
    sessionId: session.id,
    callId: id,
    tree: treeSchema.parse({ id, title: 'Check session recovery', description: '', tasks: [], createdAt: 1 }),
  }
}

describe('public Timeline storage', () => {
  it('flushes a buffered priority before a queued retry returns and sends one notice', async () => {
    const f = await fixture()
    const session = f.agent.session
    const change = tree(session)
    const task = taskId.parse('check')
    change.tree.tasks = patchTasks([], [{ id: task, title: 'Check' }], 1, 5)
    await f.ctx.timeline.append(session, 'plugin:timeline/tree', change)
    const notice = vi.fn()
    f.ctx.on('timeline/priority', notice)
    const persist = f.ctx.sessions.flush.bind(f.ctx.sessions)
    let failed = false
    const flush = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (owner) => {
      if (owner === session && !failed && f.records.some(record => record.type === 'plugin:timeline/priority')) {
        failed = true
        throw new Error('Temporary write failure')
      }
      return persist(owner)
    })
    const request = { action: 'priority', sessionId: session.id, tree: change.tree.id, task, priority: 'P0' } as const
    try {
      const outcomes = await Promise.allSettled([f.ctx.timeline.edit(request), f.ctx.timeline.edit(request)])
      expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'fulfilled'])
      const saved = (await f.handle.read()).events.filter(event => pluginRecordOf(event)?.type === 'plugin:timeline/priority')
      expect(saved).toHaveLength(1)
      expect(notice).toHaveBeenCalledExactlyOnceWith(session)
      await f.ctx.timeline.edit(request)
      expect(notice).toHaveBeenCalledOnce()
    } finally {
      flush.mockRestore()
    }
  })
  it('keeps whole-tree discussion context and treats an unchanged priority as a no-op', async () => {
    const f = await fixture()
    const session = f.agent.session
    const change = tree(session)
    const task = taskId.parse('check')
    change.tree.tasks = patchTasks([], [{ id: task, title: 'Check' }], 1, 5)
    await f.ctx.timeline.append(session, 'plugin:timeline/tree', change)
    const priority = { action: 'priority', sessionId: session.id, tree: change.tree.id, task, priority: null } as const
    await f.ctx.timeline.edit(priority)
    expect(f.records.some(record => record.type === 'plugin:timeline/priority')).toBe(false)
    const input = {
      action: 'annotate', sessionId: session.id, id: 'note-0000000000000001',
      target: { kind: 'tree', tree: change.tree.id }, text: 'Check the plan.',
    } as const
    const saved = await f.ctx.timeline.edit(input)
    expect(saved).toMatchObject({ context: { kind: 'tree', tree: change.tree.id, task: null, progress: null } })
    expect(await f.ctx.timeline.edit(input)).toEqual(saved)
    await expect(f.ctx.timeline.edit({ ...input, target: { kind: 'report', report: reportId.parse('missing') } }))
      .rejects.toThrow('cannot be reused')
    await expect(f.ctx.timeline.edit({ ...input, id: 'note-0000000000000002', target: { kind: 'report', report: reportId.parse('missing') } }))
      .rejects.toThrow('Unknown Timeline report')
    const state = f.ctx.timeline.stateOf(session)
    const full = Array.from({ length: MAX_ANNOTATIONS }, (_, index) => ({
      id: `note-${index.toString(16).padStart(16, '0')}`, target: input.target, text: input.text, createdAt: 1, reply: null,
    }))
    vi.spyOn(f.ctx.timeline, 'stateOf').mockReturnValueOnce({ ...state, view: { ...state.view, annotations: full } })
    await expect(f.ctx.timeline.edit({ ...input, id: 'note-000000000000ffff' })).rejects.toThrow('discussions per Session')
  })
  it('accepts authenticated edit RPCs and contains invalid requests and cancellation', async () => {
    const f = await fixture()
    const owner = new Peer(f.ctx, { principal: { kind: 'owner' } })
    const viewer = new Peer(f.ctx, {
      principal: {
        kind: 'share-viewer',
        shareId: 'test-share',
        actor: { providerId: 'test', tenantId: 'test', subjectId: 'reader' },
      },
    })
    const handle = vi.fn<(_channel: string, _rpc: ConnectionRpcHandler) => void>()
    f.ctx.provide('connection', { rpc: { handle } } as never)
    f.ctx.provide('webServer', {} as never)
    try {
      await vi.waitFor(() => { expect(handle).toHaveBeenCalledOnce() })
      const registration = handle.mock.calls[0]
      if (registration === undefined) throw new Error('Missing edit RPC')
      expect(registration[0]).toBe(TIMELINE_CHANNEL)
      const rpc = registration[1]
      const input = { action: 'remove', sessionId: f.agent.session.id, tree: 'missing' }
      const { signal } = new AbortController()
      const planning = async () => (await f.ctx.systemPrompt.assemble({ scope: f.agent }))
        .sections.find(section => section.name === 'timeline:planning')?.text
      expect(await rpc(TIMELINE_LOCALE, 'zh-CN', signal, owner)).toEqual({ ok: true, value: null })
      expect(await planning()).toContain('discussion replies in 简体中文')
      expect(await rpc(TIMELINE_LOCALE, 'fr', signal, viewer)).toMatchObject({ ok: false, error: { code: 'timeline/forbidden' } })
      expect(await rpc(TIMELINE_LOCALE, 'invalid', signal, owner)).toMatchObject({ ok: false, error: { code: 'timeline/request-failed' } })
      expect(await planning()).toContain('discussion replies in 简体中文')
      f.ctx.provide('settings', { describe: () => [{ ns: 'locale', value: { preference: 'fr' } }] } as never)
      expect(await planning()).toContain('discussion replies in Français')
      expect(await rpc(TIMELINE_EDIT, input, signal, owner)).toMatchObject({ ok: true, value: { removed: false } })
      const addInput = {
        action: 'add-task',
        sessionId: f.agent.session.id,
        tree: work,
        requestId: 'rpc-add',
        title: 'RPC task',
      }
      for (const [method, peer] of [['unknown', owner], [TIMELINE_EDIT, viewer]] as const)
        expect(await rpc(method, input, signal, peer)).toMatchObject({ ok: false, error: { code: 'timeline/forbidden' } })
      expect(await rpc(TIMELINE_EDIT, addInput, signal, viewer))
        .toMatchObject({ ok: false, error: { code: 'timeline/forbidden' } })
      expect(await rpc(TIMELINE_EDIT, addInput, signal, owner))
        .toMatchObject({ ok: false, error: { code: 'timeline/request-failed', message: 'Unknown task tree' } })
      expect(await rpc(TIMELINE_EDIT, {}, signal, owner)).toMatchObject({ ok: false, error: { code: 'timeline/request-failed' } })
      await expect(rpc(TIMELINE_EDIT, input, AbortSignal.abort(new Error('Edit canceled')), owner)).rejects.toThrow('Edit canceled')
      vi.spyOn(f.ctx.timeline, 'edit').mockRejectedValueOnce('Unknown transport failure')
      expect(await rpc(TIMELINE_EDIT, input, signal, owner))
        .toMatchObject({ ok: false, error: { message: 'Timeline request failed' } })
    } finally {
      await owner.dispose()
      await viewer.dispose()
    }
  })
  it('rejects edits against unavailable targets and unacknowledged sessions', async () => {
    const f = await fixture()
    const sessionId = f.agent.session.id
    const missing = treeId.parse('missing')
    await expect(f.ctx.timeline.edit({ action: 'remove', sessionId: SessionId('unknown'), tree: missing }))
      .rejects.toThrow('Open the conversation')
    await expect(f.ctx.timeline.edit({ action: 'delivery', sessionId, id: 'note-0000000000000001', delivery: 'accepted' }))
      .rejects.toThrow('Unknown Timeline control request')
    await expect(f.ctx.timeline.edit({ action: 'priority', sessionId, tree: missing, task: taskId.parse('absent'), priority: 'P1' }))
      .rejects.toThrow('Unknown available Timeline task')
    const change = tree(f.agent.session)
    const storage = f.ctx.timeline
    const flush = vi.spyOn(f.ctx.sessions, 'flush').mockResolvedValueOnce(false)
    await expect(storage.edit({ action: 'remove', sessionId, tree: missing })).rejects.toThrow('durable session persistence')
    await expect(storage.append(await createUnpublishedSession(await memoryContext(), { id: SessionId('offline') }), 'plugin:timeline/tree', change)).rejects.toThrow('live session')
    flush.mockResolvedValueOnce(false)
    await expect(storage.append(f.agent.session, 'plugin:timeline/tree', change)).rejects.toThrow('could not save')
    await f.plugin.dispose()
    await expect(storage.append(f.agent.session, 'plugin:timeline/tree', change)).rejects.toThrow('storage is closed')
  })
  it('preserves concurrent task patches and rejects invalid edits without changing the stored view', async () => {
    const f = await fixture()
    let count = 0
    const call = (name: string, args: object) =>
      executeTool(f.ctx, {
        name,
        arguments: args,
        callId: ToolCallId(`concurrent-${count++}`),
        agent: f.agent,
        signal: new AbortController().signal,
      })
    expect((await call('timeline_tree', { action: 'start', title: 'Release checks' })).isError).not.toBe(true)
    const results = await Promise.all(
      ['first', 'second'].map(id =>
        call('timeline_tasks', {
          tasks: [{ id, title: `Check ${id}`, status: 'active' }],
        }),
      ),
    )
    expect(results.every(result => ! result.isError)).toBe(true)
    const before = f.ctx.timeline.stateOf(f.agent.session).view
    expect(before.trees[0]?.tasks.map(task => task.id)).toEqual(['first', 'second'])
    expect(
      (await call('timeline_tasks', { tasks: [{ id: 'first', parent: 'missing', note: 'Move task.' }] }))
        .isError,
    ).toBe(true)
    expect(f.ctx.timeline.stateOf(f.agent.session).view).toEqual(before)
  })
  it('rejects an oversized tree write before it reaches the session log', async () => {
    const f = await fixture()
    const session = f.agent.session
    const change = tree(session)
    change.tree.tasks = patchTasks([], Array.from({ length: 180 }, (_, index) => ({
      id: taskId.parse(`task-${index}`), title: `Task ${index}`, details: '测'.repeat(4000),
    })), 1, 180)
    await expect(f.ctx.timeline.append(session, 'plugin:timeline/tree', change))
      .rejects.toMatchObject({ code: 'TIMELINE_INVALID_ARGUMENT' })
    expect(f.records).toEqual([])
    expect(f.ctx.timeline.stateOf(session).view.trees).toEqual([])
  })
  it('drains an acknowledged log write before plugin unload finishes', async () => {
    const f = await fixture()
    const change = tree(f.agent.session)
    const flush = f.ctx.sessions.flush.bind(f.ctx.sessions)
    const admitted = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(f.ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      admitted.resolve(undefined)
      await release.promise
      return flush(session)
    })
    const save = f.ctx.timeline.append(f.agent.session, 'plugin:timeline/tree', change)
    await admitted.promise
    const unload = f.plugin.dispose()
    release.resolve(undefined)
    await save
    await unload
    expect((await f.handle.read()).events.some(event => pluginRecordOf(event)?.type === 'plugin:timeline/tree')).toBe(true)
  })
  it('starts each Session independently and rejects mismatched or invalid storage writes', async () => {
    const f = await fixture()
    const { session: other } = await f.ctx.agents.create({ sessionId: SessionId('other'), meta: { cwd: process.cwd() } }).then(result => result.agent)
    await f.ctx.timeline.append(f.agent.session, 'plugin:timeline/tree', tree(f.agent.session))
    expect(f.ctx.timeline.stateOf(other).view.trees).toEqual([])
    await expect(f.ctx.timeline.append(other, 'plugin:timeline/tree', tree(f.agent.session))).rejects.toThrow(
      'another session',
    )
    await expect(
      f.ctx.timeline.append(other, 'plugin:timeline/tree', {
        ...tree(other),
        tree: { ...tree(other).tree, title: '' },
      }),
    ).rejects.toThrow('Invalid Timeline update')
    expect(f.ctx.timeline.stateOf(other).view.trees).toEqual([])
  })
  it('adds, retires, and permanently deletes tasks through owner edits', async () => {
    const f = await fixture()
    const session = f.agent.session
    const id = session.id
    await f.ctx.timeline.append(session, 'plugin:timeline/tree', tree(session))
    const view = () => f.ctx.timeline.stateOf(session).view
    const tasks = () => view().trees[0]?.tasks ?? []
    const add = (requestId: string, title: string, extra: object = {}) =>
      f.ctx.timeline.edit({ action: 'add-task', sessionId: id, tree: work, requestId, title, ...extra })
    const groupResult = await add('add-group', 'Group', { parent: null })
    if (groupResult.action !== 'add-task') throw new Error('Missing add result')
    const group = groupResult.task
    expect(group).toMatch(/^task-[0-9a-f]{16}$/u)
    expect(groupResult).toEqual({ action: 'add-task', tree: work, task: group })
    const childResult = await add('add-child', 'Child', { parent: group, weight: 2.5 })
    if (childResult.action !== 'add-task') throw new Error('Missing child result')
    const child = childResult.task
    const grandchildResult = await add('add-grandchild', 'Grandchild', { parent: child })
    if (grandchildResult.action !== 'add-task') throw new Error('Missing grandchild result')
    const grandchild = grandchildResult.task
    const keepResult = await add('add-keep', 'Keep')
    if (keepResult.action !== 'add-task') throw new Error('Missing keep result')
    const keep = keepResult.task
    const doomedResult = await add('add-doomed', 'Doomed')
    if (doomedResult.action !== 'add-task') throw new Error('Missing doomed result')
    const doomed = doomedResult.task
    const doomedChildResult = await add('add-doomed-child', 'Doomed child', { parent: doomed })
    if (doomedChildResult.action !== 'add-task') throw new Error('Missing doomed child result')
    const doomedChild = doomedChildResult.task
    expect(tasks().find(task => task.id === group)).toMatchObject({
      parent: null,
      status: 'pending',
      timeShare: 1,
    })
    expect(tasks().find(task => task.id === child)).toMatchObject({ parent: group, timeShare: 2.5 })

    const seeded = await executeTool(f.ctx, {
      name: 'timeline_tasks',
      arguments: {
        tree: work,
        tasks: [
          { id: keep, status: 'active', done: [1, 2], note: 'Keep started.' },
          { id: doomedChild, status: 'done', note: 'Doomed child finished.' },
        ],
      },
      callId: ToolCallId('panel-seed-progress'),
      agent: f.agent,
      signal: new AbortController().signal,
    })
    expect(seeded.isError).not.toBe(true)
    expect(measureAll(tasks()).get(null)?.progress).toBeCloseTo(0.5, 14)

    const note = (value: number) => `note-${value.toString(16).padStart(16, '0')}`
    const targets = [
      [note(1), { kind: 'task' as const, tree: work, task: child }],
      [note(2), { kind: 'task' as const, tree: work, task: keep }],
      [note(3), { kind: 'tree' as const, tree: work }],
      [note(5), { kind: 'task' as const, tree: work, task: doomed }],
      [note(6), { kind: 'task' as const, tree: work, task: doomedChild }],
    ] as const
    for (const [annotationId, target] of targets) {
      await f.ctx.timeline.edit({
        action: 'annotate',
        sessionId: id,
        id: annotationId,
        target,
        text: 'Check this task.',
      })
    }
    for (const [annotationId, target] of [
      [note(4), { kind: 'task' as const, tree: work, task: child }],
      [note(7), { kind: 'task' as const, tree: work, task: doomed }],
    ] as const) {
      await f.ctx.timeline.edit({
        action: 'control',
        sessionId: id,
        target,
        id: annotationId,
        intent: 'pause',
        text: 'Pause this task.',
      })
    }

    const removed = await f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: group,
      requestId: 'remove-group',
    })
    expect(removed).toEqual({ action: 'remove-task', tree: work, task: group })
    expect(tasks().filter(task => [group, child, grandchild].includes(task.id)).map(task => task.status))
      .toEqual(['retired', 'retired', 'retired'])
    expect(
      tasks().filter(task => [group, child, grandchild].includes(task.id)).every(task => task.history.length > 0),
    ).toBe(true)
    expect(measureAll(tasks()).get(null)?.progress).toBeCloseTo(0.75, 14)
    expect(view().annotations.map(annotation => annotation.id)).toEqual([
      note(1),
      note(2),
      note(3),
      note(5),
      note(6),
      note(4),
      note(7),
    ])
    const treeRecords = () => f.records.filter(record => record.type === 'plugin:timeline/tree').length
    const beforeNoop = treeRecords()
    await f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: group,
      requestId: 'remove-group-again',
    })
    expect(treeRecords()).toBe(beforeNoop)

    const deleted = await f.ctx.timeline.edit({
      action: 'delete-task',
      sessionId: id,
      tree: work,
      task: doomed,
      requestId: 'delete-doomed',
    })
    expect(deleted).toEqual({ action: 'delete-task', tree: work, task: doomed })
    expect(tasks().some(task => task.id === doomed || task.id === doomedChild)).toBe(false)
    expect(view().annotations.map(annotation => annotation.id)).toEqual([
      note(1),
      note(2),
      note(3),
      note(4),
    ])
    expect(measureAll(tasks()).get(null)?.progress).toBeCloseTo(0.5, 14)
    expect(tasks().find(task => task.id === keep)?.history.length).toBeGreaterThan(1)

    const concurrentId = 'add-concurrent'
    const concurrent = await Promise.all([
      add(concurrentId, 'Concurrent', { parent: null, weight: 3 }),
      add(concurrentId, 'Concurrent', { parent: null, weight: 3 }),
    ])
    expect(concurrent[0]).toEqual(concurrent[1])
    if (concurrent[0].action !== 'add-task') throw new Error('Missing concurrent result')
    expect(tasks().filter(task => task.title === 'Concurrent')).toHaveLength(1)
    await expect(add(concurrentId, 'Different', { parent: null, weight: 3 }))
      .rejects.toThrow('different task content')

    const removeMeResult = await add('add-remove-me', 'Remove me')
    if (removeMeResult.action !== 'add-task') throw new Error('Missing removal result')
    const deleteRequest = {
      action: 'delete-task' as const,
      sessionId: id,
      tree: work,
      task: removeMeResult.task,
      requestId: 'delete-concurrent',
    }
    const deletions = await Promise.all([
      f.ctx.timeline.edit(deleteRequest),
      f.ctx.timeline.edit(deleteRequest),
    ])
    expect(deletions).toEqual([
      { action: 'delete-task', tree: work, task: removeMeResult.task },
      { action: 'delete-task', tree: work, task: removeMeResult.task },
    ])
    expect(tasks().some(task => task.id === removeMeResult.task)).toBe(false)
    await expect(f.ctx.timeline.edit({ ...deleteRequest, requestId: 'delete-missing-again' }))
      .rejects.toThrow('Unknown task')

    const beforeErrors = structuredClone(view())
    await expect(add('bad-parent', 'Orphan', { parent: taskId.parse('missing') }))
      .rejects.toThrow('Unknown parent missing')
    await expect(f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: taskId.parse('missing'),
      requestId: 'remove-missing',
    })).rejects.toThrow('Unknown task')
    await expect(f.ctx.timeline.edit({
      action: 'delete-task',
      sessionId: id,
      tree: work,
      task: taskId.parse('missing'),
      requestId: 'delete-missing',
    })).rejects.toThrow('Unknown task')
    await expect(f.ctx.timeline.edit({
      action: 'add-task',
      sessionId: id,
      tree: treeId.parse('missing'),
      requestId: 'missing-tree',
      title: 'Missing tree',
    })).rejects.toThrow('Unknown task tree')
    expect(view()).toEqual(beforeErrors)
    for (const invalid of [
      { action: 'add-task', sessionId: id, tree: work, requestId: 'bad-weight', title: 'Bad', weight: 0 },
      { action: 'add-task', sessionId: id, tree: work, requestId: '', title: 'Bad' },
      { action: 'add-task', sessionId: id, tree: work, requestId: 'bad-extra', title: 'Bad', extra: 1 },
      { action: 'remove-task', sessionId: id, tree: work, task: group, requestId: 'bad-extra', extra: 1 },
    ]) expect(editRequestSchema.safeParse(invalid).success).toBe(false)
  })
  it('rejects reusing a task request identity for another task, tree, or action without changing state', async () => {
    const f = await fixture()
    const session = f.agent.session
    const id = session.id
    await f.ctx.timeline.append(session, 'plugin:timeline/tree', tree(session))
    const view = () => f.ctx.timeline.stateOf(session).view
    const addA = await f.ctx.timeline.edit({
      action: 'add-task',
      sessionId: id,
      tree: work,
      requestId: 'identity-a',
      title: 'First task',
    })
    const addB = await f.ctx.timeline.edit({
      action: 'add-task',
      sessionId: id,
      tree: work,
      requestId: 'identity-b',
      title: 'Second task',
    })
    if (addA.action !== 'add-task' || addB.action !== 'add-task') throw new Error('Missing add results')
    const removed = await f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: addA.task,
      requestId: 'remove-a',
    })
    expect(removed).toEqual({ action: 'remove-task', tree: work, task: addA.task })
    const before = structuredClone(view())
    await expect(f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: addB.task,
      requestId: 'remove-a',
    })).rejects.toThrow('different task or action')
    expect(view()).toEqual(before)
    await expect(f.ctx.timeline.edit({
      action: 'delete-task',
      sessionId: id,
      tree: work,
      task: addA.task,
      requestId: 'remove-a',
    })).rejects.toThrow('different task or action')
    expect(view()).toEqual(before)
    await expect(f.ctx.timeline.edit({
      action: 'add-task',
      sessionId: id,
      tree: work,
      requestId: 'remove-a',
      title: 'Reused action',
    })).rejects.toThrow('different task or action')
    expect(view()).toEqual(before)
    const repeated = await f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: addA.task,
      requestId: 'remove-a',
    })
    expect(repeated).toEqual(removed)
    expect(view()).toEqual(before)

    const other = treeId.parse('other')
    await f.ctx.timeline.append(session, 'plugin:timeline/tree', {
      version: 1,
      sessionId: id,
      callId: 'other-tree',
      tree: treeSchema.parse({
        id: other,
        title: 'Other',
        description: '',
        tasks: [],
        createdAt: 1,
      }),
    })
    const beforeTreeReuse = structuredClone(view())
    await expect(f.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: other,
      task: addA.task,
      requestId: 'remove-a',
    })).rejects.toThrow('another tree')
    expect(view()).toEqual(beforeTreeReuse)
  })
  it('writes the removal note in the configured Timeline language', async () => {
    const fixed = await fixture({ language: 'ja' })
    const session = fixed.agent.session
    const id = session.id
    await fixed.ctx.timeline.append(session, 'plugin:timeline/tree', tree(session))
    const added = await fixed.ctx.timeline.edit({
      action: 'add-task',
      sessionId: id,
      tree: work,
      requestId: 'ja-add',
      title: 'Localized note',
    })
    if (added.action !== 'add-task') throw new Error('Missing add result')
    await fixed.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: id,
      tree: work,
      task: added.task,
      requestId: 'ja-remove',
    })
    expect(
      fixed.ctx.timeline.stateOf(session).view.trees[0]?.tasks.find(task => task.id === added.task)?.note,
    ).toBe(languageText.ja.taskRemoved)

    const chat = await fixture({ language: 'chat' })
    chat.ctx.provide('settings', {
      describe: () => [{ ns: 'locale', value: { preference: 'zh-CN' } }],
    } as never)
    const chatSession = chat.agent.session
    const chatId = chatSession.id
    await chat.ctx.timeline.append(chatSession, 'plugin:timeline/tree', tree(chatSession))
    const chatAdded = await chat.ctx.timeline.edit({
      action: 'add-task',
      sessionId: chatId,
      tree: work,
      requestId: 'chat-add',
      title: 'Chat language note',
    })
    if (chatAdded.action !== 'add-task') throw new Error('Missing chat add result')
    await chat.ctx.timeline.edit({
      action: 'remove-task',
      sessionId: chatId,
      tree: work,
      task: chatAdded.task,
      requestId: 'chat-remove',
    })
    expect(
      chat.ctx.timeline.stateOf(chatSession).view.trees[0]?.tasks
        .find(task => task.id === chatAdded.task)?.note,
    ).toBe(languageText['zh-CN'].taskRemoved)
  })
})
