// The dispatcher's tools (protocol.ts session.start, session.read, factory.submit): a user's chat reads what another did (hostd-spawn.test.ts: starts one) and puts a ticket at the factory gate; a line's chat gets none of them, and nothing an
// agent asks goes past the user's deliver or go. Scripted agents and Linear's HTTP as recorded.
import { afterEach, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { claudeOptions } from '../adapters/claude.ts'
import { approvalOf } from '../adapters/codex-approvals.ts'
import { opencodeRules } from '../adapters/opencode.ts'
import { duckdockAsk } from '../client/tools.ts'
import {
  AGENT_METHODS,
  originKey,
  type AdapterEvent,
  type ApprovalDecision,
  type FactoryItem,
  type Project,
  type Result,
  type Session,
  type SessionEvent,
  type Workspace,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { aTick, cleanup, fakeFetch, line, linearMove, repo, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

// Linear: ENG-1, -5, -6, -7 exist (ENG-6 is ENG-1 under another key: the same task), nothing else does; moves succeed.
// blocks: by key, the keys a ticket is blocked by (its inverse blocks relations).
let blocks: Record<string, string[]> = {}
afterEach(() => void (blocks = {}))
fakeFetch(/linear\.app/, (r) => {
  const q: string = r.body.query,
    id = r.body.variables?.id
  const known = ['ENG-1', 'ENG-5', 'ENG-6', 'ENG-7', 'ENG-8'].includes(id) // ENG-8: an epic, ENG-1 its child
  if (!q.includes('description')) return linearMove(r)
  return {
    data: {
      issue: known
        ? {
            identifier: id === 'ENG-6' ? 'ENG-1' : id,
            title: 'Fix login',
            description:
              id === 'ENG-5'
                ? "Kind: code\n\nthe line's own task\n\n## Acceptance criteria\n- done"
                : 'Kind: code\n\nthe login form drops the password\n\n## Acceptance criteria\n- it keeps the password',
            url: 'https://linear.app/x',
            updatedAt: '2026-01-01T00:00:00Z',
            state: { name: 'Todo', type: 'unstarted' },
            comments: { nodes: [] },
            children: {
              nodes:
                id === 'ENG-8'
                  ? [
                      {
                        identifier: 'ENG-1',
                        title: 'Fix login',
                        url: 'https://linear.app/x',
                        updatedAt: '2026-01-01T00:00:00Z',
                        state: { name: 'Todo', type: 'unstarted' },
                      },
                    ]
                  : [],
            },
            inverseRelations: {
              nodes: (blocks[id] ?? []).map((k) => ({
                id: `r-${k}`,
                type: 'blocks',
                issue: {
                  identifier: k,
                  title: 't',
                  url: 'https://linear.app/x',
                  updatedAt: '2026-01-01T00:00:00Z',
                  state: { name: 'Todo', type: 'unstarted' },
                },
              })),
            },
          }
        : null,
    },
  }
})

// A user's chat (its agent ran a turn: it holds a token), a line's builder on ENG-5 (working, held), the tracker mapped.
async function rig(factory: object = {}, permission = 'ask') {
  const l = await line('held', factory)
  await l.c.call('secret.set', { name: 'DUCKDOCK_LINEAR_KEY', value: 'lin_api_x' })
  await l.c.call('tracker.sync', {
    trackers: { linear: {}, repos: { [originKey(l.p.origin!)!]: { tracker: 'linear', team: 'ENG' } } },
  })
  // A chat in project (worktree, or folder outside git) whose agent ran: its token.
  const chat = async (project: string, mode = 'worktree', perm = permission) => {
    const ws = await l.c.call<Workspace>('workspace.create', { project, mode })
    const s = await l.c.call<Session>('session.create', {
      workspace: ws.id,
      agent: 'claude',
      permission: perm,
      plan: false,
    })
    const n = l.a.tokens.length
    await l.c.call('session.send', { session: s.id, text: 'hi' })
    return { s, ws, token: await until(() => l.a.tokens[n] ?? null, 10_000, "the chat's token") }
  }
  const { s: me, token } = await chat(l.p.id)
  await l.enqueue('ENG-5', 'x', { title: 'do it' })
  await l.reach('ENG-5', 'working')
  const lineToken = await until(() => l.a.tokens[1] ?? null, 10_000, "the builder's token")
  const evs = (id: string) => l.c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
  return { ...l, me, token, lineToken, chat, evs }
}

test("session_start: each writer on one ticket gets a worktree of its own; a start that fails drops no other's", async () => {
  const { c, p, token } = await rig()
  await c.call('settings.setHost', { patch: { spawn: { write: true } } })
  const go = (o: object = {}) =>
    c.call<Session>('session.start', { token, ticket: 'ENG-1', agent: 'claude', write: true, prompt: 'fix', ...o })
  const made = [...(await Promise.all([go(), go()])), await go()]
  expect(new Set(made.map((s) => s.workspace.id)).size).toBe(3)
  expect(made[0]!.workspace.label).toBe('Fix login')
  await c.call('settings.setLocal', { project: p.id, patch: { env: { X: '${secret:NOPE}' } } })
  await expect(go({ prompt: 'later' })).rejects.toThrow('NOPE')
  const left = (await c.call<Workspace[]>('workspace.list', { project: p.id })).map((w) => w.id)
  for (const s of made) expect(left).toContain(s.workspace.id)
  await expect(go({ ticket: 'ENG-9' })).rejects.toThrow('no issue ENG-9')
}, 60_000)

test("session_read: status, the last result, the diffstat, turns and $; an unknown, an archived, another project's chat and a line's caller refused", async () => {
  const { c, a, p, me, token, lineToken, chat } = await rig()
  const ws = await c.call<Workspace>('workspace.create', { project: me.workspace.projectId, mode: 'worktree' })
  const other = await c.call<Session>('session.create', {
    workspace: ws.id,
    agent: 'claude',
    permission: 'ask',
    plan: false,
  })
  await c.call('session.send', { session: other.id, text: 'work' })
  const emit = await until(() => a.emits[2] ?? null, 10_000, "the other chat's agent") // the user chat's, the builder's, this one's
  writeFileSync(join(ws.dir, 'a.txt'), 'x\ny\n')
  emit({ type: 'assistant_text', text: 'Added a.txt.' } as AdapterEvent)
  emit({ type: 'turn_complete', costUsd: 0.25 })
  await waitStatus(c, other.id, 'idle')
  expect(await c.call<Result<'session.read'>>('session.read', { token, session: other.id })).toEqual({
    id: other.id,
    title: 'work',
    status: 'idle',
    result: 'Added a.txt.',
    stat: [{ path: 'a.txt', added: 2, removed: 0 }],
    turns: 1,
    costUsd: 0.25,
  })
  await expect(c.call('session.read', { token, session: 'nope' })).rejects.toThrow('no session nope')
  await expect(c.call('session.read', { token: lineToken, session: other.id })).rejects.toThrow(
    "a factory line's chat has no chat tools",
  )
  for (const [m, x] of [
    ['kit.agent_list', {}],
    ['kit.agent_read', { name: 'a' }],
    ['kit.agent_save', { name: 'a', folder: 'a' }],
  ] as const)
    await expect(c.call(m, { token: lineToken, ...x })).rejects.toThrow("a factory line's chat has no chat tools")
  await c.call('workspace.archive', { id: ws.id, force: true })
  await expect(c.call('session.read', { token, session: other.id })).rejects.toThrow(`no session ${other.id}`)
  const elsewhere = await c.call<Project>('project.add', { path: await repo() })
  const { s: there } = await chat(elsewhere.id)
  await expect(c.call('session.read', { token, session: there.id })).rejects.toThrow("in this chat's project")
  void p
}, 40_000)

test("factory_enqueue: proposed with its ticket's text, kind and blockers, from the chat; waits for the human's go; refusals", async () => {
  const { c, p, token, lineToken, item, chat, home } = await rig()
  blocks['ENG-1'] = ['ENG-5']
  expect(await c.call('factory.submit', { token, key: 'eng-1' })).toEqual({
    key: 'ENG-1',
    state: 'proposed',
    reason: 'no auto rule matches',
  })
  expect(await item('ENG-1')).toMatchObject({
    state: 'proposed',
    source: 'chat',
    spawnedFrom: 'chat hi',
    kind: 'code',
    blockedBy: ['ENG-5'],
    reason: 'no auto rule matches',
  })
  expect((await item('ENG-1')).prompt).toContain('the login form drops the password')
  await aTick() // a tick past it: still at the gate
  expect((await item('ENG-1')).state).toBe('proposed')
  expect(await c.call<FactoryItem>('factory.gate', { project: p.id, key: 'ENG-1', verdict: 'go' })).toMatchObject({
    state: 'queued',
    waits: [{ kind: 'blockers' }],
  })
  await expect(c.call('factory.submit', { token, key: 'ENG-5' })).rejects.toThrow(
    'ENG-5 has been on the line (working)',
  )
  expect(await c.call('factory.submit', { token, key: 'ENG-6' })).toMatchObject({ key: 'ENG-6', state: 'proposed' }) // a duplicate is by key
  blocks['ENG-7'] = ['ENG-1']
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-7' })
  openDb(home).raw.run("UPDATE factory_items SET state = 'dropped' WHERE key = 'ENG-7'")
  await expect(c.call('factory.submit', { token, key: 'ENG-7' })).rejects.toThrow(
    'ENG-7 has been on the line (dropped)',
  )
  await expect(c.call('factory.submit', { token, key: 'ENG-9' })).rejects.toThrow('no issue ENG-9')
  await expect(c.call('factory.submit', { token, key: 'ENG-8' })).rejects.toThrow(
    'factory_enqueue: ENG-8 is an epic: the human enqueues it',
  )
  await expect(c.call('factory.submit', { token: lineToken, key: 'ENG-9' })).rejects.toThrow(
    "a factory line's chat has no chat tools",
  )
  const bare = await c.call<Project>('project.add', { path: await repo() })
  await expect(c.call('factory.submit', { token: (await chat(bare.id)).token, key: 'ENG-9' })).rejects.toThrow(
    'has no factory settings',
  )
  const folder = await c.call<Project>('project.add', { path: await temp() })
  await expect(
    c.call('factory.submit', { token: (await chat(folder.id, 'folder')).token, key: 'ENG-9' }),
  ).rejects.toThrow('is not a git repo')
  expect(AGENT_METHODS).not.toContain('factory.enqueue') // the user's own, never an agent's
}, 40_000)

test("factory_enqueue: the product hears a chat put it at the gate, the chat's title inside the fenced data, redacted", async () => {
  const { c, p, a, me, token } = await rig({ product: { role: 'pm' } })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { roles: { pm: { agent: 'claude', brief: 'You own the roadmap.' } } },
  })
  await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-9931' })
  await c.call('session.rename', { session: me.id, title: 'plan tok-s3cr3t-9931' })
  await c.call('factory.submit', { token, key: 'ENG-1' })
  const pm = await until(() => a.products[0]?.sends.find((x) => x.includes('ENG-1')) ?? null, 10_000, 'the gate matter')
  expect(pm).toContain('A chat put ENG-1 at the gate; no rule the human set let it pass')
  expect(pm).not.toContain('A builder proposed')
  expect(pm).not.toContain('tok-s3cr3t-9931')
  const fenced = pm.split('\n---\n')[1]!
  expect(fenced).toStartWith('From chat plan ')
}, 30_000)

test('factory_enqueue: blockers that make a cycle, a failed fact: proposed, not ready, the reason returned', async () => {
  const { c, p, token } = await rig()
  blocks['ENG-7'] = ['ENG-1']
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-7' })
  blocks['ENG-1'] = ['ENG-7']
  expect(await c.call('factory.submit', { token, key: 'ENG-1' })).toEqual({
    key: 'ENG-1',
    state: 'proposed',
    reason: 'not ready: blockers: blockedBy makes a cycle: ENG-1 → ENG-7 → ENG-1',
    notReady: true,
  })
  expect(await c.call('factory.submit', { token, key: 'ENG-1' }).catch((e) => String(e))).toContain(
    'ENG-1 has been on the line (proposed)',
  )
}, 30_000)

test('factory_enqueue: only a from = chat rule lets it go, within the week cap, not while paused', async () => {
  const agent = await rig({ auto: [{ from: 'agent' }] })
  expect(await agent.c.call('factory.submit', { token: agent.token, key: 'ENG-1' })).toEqual({
    key: 'ENG-1',
    state: 'proposed',
    reason: 'no auto rule matches',
  }) // a builder's rule is no chat's
  await cleanup()
  const ok = await rig({ auto: [{ from: 'chat' }] })
  expect(await ok.c.call('factory.submit', { token: ok.token, key: 'ENG-1' })).toEqual({
    key: 'ENG-1',
    state: 'queued',
    reason: 'go by rule 1',
  })
  expect((await ok.item('ENG-1')).reason).toBe('go by rule 1') // it waits for ENG-5's place on the line
  await cleanup()
  const capped = await rig({ auto: [{ from: 'chat', maxUsd: 5 }], weekUsd: 1 })
  expect(await capped.c.call('factory.submit', { token: capped.token, key: 'ENG-1' })).toEqual({
    key: 'ENG-1',
    state: 'proposed',
    reason: 'week cap ($0 of $1)',
  })
  expect((await capped.item('ENG-1')).reason).toBe('week cap ($0 of $1)')
  await cleanup()
  const paused = await rig({ auto: [{ from: 'chat' }] })
  openDb(paused.home).setSettings(`factory:${paused.p.id}`, { paused: true })
  expect(await paused.c.call('factory.submit', { token: paused.token, key: 'ENG-1' })).toEqual({
    key: 'ENG-1',
    state: 'proposed',
    reason: 'autopass paused',
  })
  expect((await paused.item('ENG-1')).reason).toBe('autopass paused')
}, 60_000)

test('the user approves factory_enqueue, in each agent, or declines it; the chat tools hostd itself bounds are not asked', async () => {
  const events: AdapterEvent[] = [],
    pending = new Map<string, (d: ApprovalDecision, message?: string) => void>()
  const o = claudeOptions(
    {
      cwd: '/x',
      permission: 'ask',
      emit: (e) => void events.push(e),
      beforeTool: async () => {},
      mcp: { command: 'd', args: [], env: {} },
    },
    'claude',
    pending,
  )
  const signal = new AbortController().signal
  expect(
    await o.canUseTool!('mcp__duckdock__session_read', { session: 's1' }, { signal, toolUseID: 'u0' } as any),
  ).toEqual({ behavior: 'allow', updatedInput: { session: 's1' } })
  expect(
    await o.canUseTool!('mcp__duckdock__session_start', { agent: 'codex' }, { signal, toolUseID: 'u1' } as any),
  ).toEqual({ behavior: 'allow', updatedInput: { agent: 'codex' } })
  const enqueue = o.canUseTool!('mcp__duckdock__factory_enqueue', { key: 'ENG-1' }, { signal, toolUseID: 'u2' } as any)
  expect(events.map((e) => e.type === 'approval_request' && e.tool)).toEqual(['mcp__duckdock__factory_enqueue'])
  pending.get('u2')!('deny')
  expect((await enqueue)!.behavior).toBe('deny')
  // codex asks it as an elicitation, named duckdock.<tool>; opencode asks all but its reads
  for (const n of ['factory_enqueue']) {
    const a = approvalOf('mcpServer/elicitation/request', {
      threadId: 'th',
      turnId: 'tu',
      serverName: 'duckdock',
      mode: 'form',
      message: `Allow the duckdock MCP server to run tool "${n}"?`,
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'], tool_params: {} },
    })
    expect(a?.tool).toBe(`duckdock.${n}`)
    expect(duckdockAsk(a!.tool)).toBeDefined()
  }
  const rules = opencodeRules('ask').map((r) => `${r.action}:${r.effect}`)
  expect(rules).toContain('duckdock_session_read:allow')
  expect(rules.filter((r) => /factory_enqueue/.test(r))).toEqual([]) // the "*:ask" rule's
  expect(duckdockAsk('duckdock_factory_enqueue')).toBe('ap.factoryEnqueue')
})
