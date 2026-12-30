import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import type { AgentId, Automation, AutomationRun, RunState } from '../protocol.ts'
import { asAutomationId, asGroupId, asHelperId, asMachineId, asSessionId } from '../protocol/ids.ts'
import { automation as schema } from '../schema/params/automation.ts'
import { automationOf, autoName, formOf } from './automation-form.ts'
import { autoActs } from './automation-reads.ts'
import { cronOf, whenOf } from './automation-when.ts'
import { autoOfNote, autoRows, type AutoState, eventsOf, failNote, lookRuns, newFails } from './automations.ts'
import { createMockClient } from './mock.ts'
import { state } from './store.ts'
import type { HostState } from './types.ts'

const repo = { kind: 'repo', origin: 'git@github.com:me/demo.git' } as const,
  one = { kind: 'machines', ids: [asMachineId(crypto.randomUUID())] } as const satisfies Automation['hosts'],
  chat = asSessionId('c1')
const base = (x: Partial<Automation>): Automation => ({
  id: asAutomationId(crypto.randomUUID()),
  name: 'n',
  on: true,
  sources: [{ kind: 'schedule', cron: '15 9 * * 1-5', tz: 'Asia/Almaty' }],
  hosts: { kind: 'all' },
  places: [repo],
  action: { kind: 'run', exec: { scripts: ['test', 'lint'] } },
  ...x,
})

// An edit that changes nothing must save what was there: a part that the form lost would change what runs, or where.
test('the form gives back every kind of automation whole', () => {
  const prompt = { kind: 'chat', prompt: 'p', agent: 'codex', permission: 'ask', plan: true } as const
  const host = { machine: asMachineId(crypto.randomUUID()), name: 'devbox', host: 'devbox' }
  const all = [
    base({}),
    base({ action: { kind: 'run', exec: { scripts: ['test'] }, sandbox: true, host } }),
    base({ action: { ...prompt, sandbox: true } }),
    base({
      memory: true,
      check: { scripts: ['new-pr'] },
      action: { ...prompt, model: 'm', effort: 'high', fast: true },
    }),
    base({
      action: { ...prompt, options: { variant: 'x' } },
      hosts: { kind: 'groups', ids: [asGroupId(crypto.randomUUID())] },
      on: false,
    }),
    base({ places: [{ kind: 'own' }], check: { command: 'a' }, action: { kind: 'run', exec: { command: 'b | c' } } }),
    base({ places: [{ kind: 'folder', path: '~/x' }], action: { kind: 'run', exec: { command: 'b' } } }),
    base({ places: [{ kind: 'folder', path: '~/x' }], check: { scripts: ['a'] } }),
    base({ hosts: one, places: [{ kind: 'own' }], action: { kind: 'send', session: chat, text: 't' } }),
    base({ hosts: one, action: { kind: 'ticket', title: 't', body: '' } }),
    base({ hosts: one, action: { ...prompt, helper: asHelperId(crypto.randomUUID()) } }),
    base({ sources: [{ kind: 'schedule', cron: '*/45 * * * *', tz: 'UTC' }] }),
    base({ sources: [{ kind: 'duckdock', event: 'script-failed' }] }),
    base({ name: autoName(base({})) }),
  ]
  const back = all.map((a) => automationOf(formOf(a, { agent: 'claude', model: '' }), a))
  expect(back).toEqual(all)
  expect(back.every((a) => schema.safeParse(a).success)).toBe(true)
  // a helper over ACP: hostd takes the agent from it, and the form must not fail on it
  const named = all.find((a) => a.action.kind === 'chat' && a.action.helper)!,
    acp = { ...formOf(named, { agent: 'claude', model: '' }), slot: { agent: 'acp:x' as AgentId, model: 'm' } }
  expect(automationOf(acp)).toMatchObject({ action: { agent: 'claude', helper: acp.helper } })
  // a name that the human gave none follows the edit
  const own = formOf(all.at(-1)!, { agent: 'claude', model: '' })
  expect(automationOf({ ...own, repos: ['git@github.com:me/app.git'] })).toMatchObject({
    name: expect.stringContaining('app'),
  })
  const crons = ['*/15 * * * *', '5 * * * *', '0 9 * * *', '30 23 * * 0', '* * * * *', '0 9 * * 7', '0 9 1 * *']
  expect(crons.map((c) => cronOf(whenOf(c)))).toEqual(crons)
})

test('an automation that needs the human says so, whatever its other hosts and later runs say', () => {
  const a = base({}),
    status = { c1: 'needs-approval' } as Record<string, string>
  const host = { name: 'h', projects: [], sessions: [{ id: chat, status: status.c1 }] } as unknown as HostState
  let id = 0
  const r = (s: RunState, at: number, x: Partial<AutomationRun> = {}): AutomationRun => ({
    ...{ id: ++id, automation: a.id, source: 'schedule', key: `k${at}`, at, place: repo, state: s },
    ...x,
  })
  const skip = (at: number) => r('skipped', at, { skip: 'nothing' })
  const of = (runs: AutomationRun[], x: Partial<Automation> = {}, stopped = false) =>
    autoRows(
      [{ ...a, ...x }],
      [{ name: 'h', up: true, here: [{ id: a.id, stopped: stopped ? [repo] : [] }], runs }],
      [host],
    )[0]!.state
  const table: [AutoState, AutoState][] = [
    [of([]), 'fresh'],
    [of([r('running', 1, { session: chat }), r('skipped', 2, { skip: 'overlap' })]), 'wait'],
    [of([r('running', 1)]), 'running'],
    [of([r('ok', 2), r('error', 2, { place: { kind: 'own' } })], { places: [repo, { kind: 'own' }] }), 'error'],
    [of([r('error', 1, { place: { kind: 'own' } }), r('ok', 2)]), 'ok'],
    [of([r('error', 1), skip(2)]), 'error'],
    [of([skip(2)]), 'skipped'],
    [of([r('error', 1), r('ok', 2)]), 'ok'],
    [of([r('ok', 1), r('error', 2)], {}, true), 'hold'],
    [of([r('error', 2)], { on: false }), 'off'],
    [of([], { on: false, draft: chat }), 'draft'],
  ]
  expect(table.map(([was]) => was)).toEqual(table.map(([, want]) => want))
  // the failure shown is the one that still stands, not a newer one that a later run made good
  const own = { kind: 'own' } as const,
    both = [r('error', 1, { place: own }), r('error', 2), r('ok', 3)]
  const why = (stopped: AutomationRun['place'][]) =>
    autoRows(
      [{ ...a, places: [repo, own] }],
      [{ name: 'h', up: true, here: [{ id: a.id, stopped }], runs: both }],
      [host],
    )[0]!.why
  expect([why([])?.at, why([own])?.at]).toEqual([1, 1])
  both.push(r('running', 4, { place: own, source: 'manual' })) // a new try hides it no more
  expect(why([own])?.at).toBe(1)
  // a host that is down says no next time, and one that the automation left says nothing
  const host2 = { name: 'g', machine: one.ids[0]!, group: asGroupId(crypto.randomUUID()), runs: [] }
  const left = { ...host2, name: 'left', machine: asMachineId(crypto.randomUUID()), up: true }
  const [row] = autoRows(
    [{ ...a, hosts: one }],
    [
      { ...host2, up: false, here: [{ id: a.id, next: 1, stopped: [] }] },
      { ...left, here: [{ id: a.id, next: 2, stopped: [repo] }] },
    ],
    [],
  )
  expect([row!.state, row!.next, row!.hosts]).toEqual(['fresh', undefined, ['g']])
  // equal skips in a row fold; a host without the place breaks no row
  const runs = [r('ok', 1), skip(2), skip(3), r('skipped', 3, { skip: 'place' }), skip(4), r('ok', 5)]
  expect(eventsOf(lookRuns('h', runs, [host])).map((e) => [e.at, e.from, e.n])).toEqual([
    [5, 5, 1],
    [4, 2, 3],
    [1, 1, 1],
  ])
})

test('a failure calls the human one time, not on the first read, and its click finds the automation', () => {
  const a = base({})
  const r = (id: number, state: RunState): AutomationRun => ({
    ...{ id, automation: a.id, source: 'schedule', key: `k${id}`, at: id, place: repo, state },
  })
  const ids = (was: AutomationRun[] | undefined, now: AutomationRun[]) => newFails(was, now).map((x) => x.id)
  expect(ids(undefined, [r(1, 'error')])).toEqual([])
  expect(ids([], [r(1, 'error')])).toEqual([1]) // it began and failed between two reads
  expect(ids([r(1, 'error'), r(2, 'running')], [r(1, 'error'), r(2, 'error')])).toEqual([2])
  expect(ids([r(2, 'error')], [r(2, 'error'), r(3, 'ok')])).toEqual([])
  const click = (x: Partial<AutomationRun>) => autoOfNote(failNote({ a }, 'h', { ...r(1, 'error'), ...x }).key)
  expect([click({}), click({ session: chat })]).toEqual([a.id, undefined])
})

test('«Run now» is one event on all the hosts, and a host that lacks the automation does not fail it', async () => {
  const c = createMockClient(),
    a = base({ action: { kind: 'chat', prompt: 'p', agent: 'claude', permission: 'auto' } })
  state.hosts = c.hosts()
  for (const h of ['local', 'server-1']) await c.call(h, 'automation.sync', { automations: [a] })
  await autoActs(c.call).run({ a, hosts: ['local', 'server-1'] })
  const runs = (
    await Promise.all(['local', 'server-1'].map((h) => c.call(h, 'automation.runs', { id: a.id })))
  ).flatMap((x) => x.runs)
  expect(new Set(runs.map((r) => r.key)).size).toBe(1)
  expect(runs.map((r) => !!r.session)).toEqual([true, true])
  await c.call('server-1', 'automation.sync', { automations: [] })
  await autoActs(c.call).run({ a, hosts: ['local', 'server-1'] })
  const gone = autoActs(c.call).run({ a: base({}), hosts: ['local'] })
  expect(await gone.catch((e: Error) => e.message)).toBe(t('auto.notYet'))
})
