import { expect, test } from 'bun:test'

import type { ChildRow } from '../../client/chat/child-list.ts'
import { setLang } from '../../i18n/index.ts'
import type { BgTask, Session } from '../../protocol.ts'
import type { Nav } from '../hooks/use-nav.ts'
import { subsItems, subsOn } from './subs.ts'

setLang('en')
const s = (x: Record<string, unknown>) =>
  ({ agent: 'claude', status: 'idle', kind: 'chat', createdAt: 0, ...x }) as unknown as Session
const agent = (id: string, tool?: string) =>
  ({ id, kind: 'agent', status: 'running', description: 'Scan', agentType: 'Explore', tool }) as BgTask
const chat = s({ id: 'c', title: 'Fix it', tasks: [agent('t1', 'call1'), agent('t2')] })
const sessions = [
  chat,
  s({ id: 'sub', title: 'Port it', parent: 'c', status: 'working' }),
  s({ id: 'btw', title: 'aside', parent: 'c', aside: true }),
  s({ id: 'rv', title: 'review: Fix it', reviewOf: 'c', agent: 'codex', check: { round: 2, pass: true } }),
  s({ id: 'old', title: 'review r1: Fix it', reviewOf: 'c', archivedAt: 1 }),
  s({ id: 'b', title: 'Build DD-1', kind: 'builder', tasks: [agent('t3', 'call3')] }),
  s({ id: 'frv', title: 'reviewer: Build DD-1', itemReviewOf: 'b' }),
]
const cur = (session: Session) => ({ host: { name: 'h', sessions }, session }) as unknown as Nav['cur']

// /subs over each kind of child (client/chat/child-list.ts), by group: a subchat, an aside and a live checker open as the
// chat and archive on a (an archived checker is not listed); a subagent's enter opens its steps (none without its Agent
// call: its call is not loaded), tab continues it, a hides it and x stops a background one. A archives the finished
// children from any row (the idle aside and checker here), none while none is. A builder has /subs for its reviewer, and no tab on its
// subagents: hostd forks no subchat of a factory chat.
test("/subs lists a chat's children by group, each to its own path", () => {
  const did: string[] = []
  const acts = {
    pickChat: (k: string | undefined) => void did.push(`open ${k}`),
    steps: (call: string) => void did.push(`steps ${call}`),
    cont: (a: BgTask) => void did.push(`cont ${a.id}`),
    archive: (x: Session) => void did.push(`archive ${x.id}`),
    stop: (a: BgTask) => void did.push(`stop ${a.id}`),
    hide: (id: string) => void did.push(`hide ${id}`),
    archiveDone: (rows: ChildRow[]) =>
      void did.push(`done ${rows.map((r) => (r.kind === 'agent' ? r.id : r.s.id)).join(',')}`),
  }
  const walk = (x: Session) => {
    did.length = 0
    const rows = subsItems({ cur: cur(x) }, acts)
    for (const r of rows) (r.run?.(), r.add?.(), r.keys?.a?.(), r.keys?.x?.())
    rows.find((r) => r.keys?.A)?.keys!.A!()
    return rows.map((r) => r.left)
  }
  expect(walk(chat)).toEqual([
    '── Subchats ──',
    '↳ Port it',
    '↳ aside',
    '── Subagents ──',
    '⚙ Explore · Scan',
    '⚙ Explore · Scan',
    '── Reviews ──',
    '◇ review r2',
  ])
  expect(did).toEqual([
    'open h/sub',
    'archive sub',
    'open h/btw',
    'archive btw',
    'steps call1',
    'cont t1',
    'hide call1',
    'stop t1',
    'cont t2',
    'hide t2',
    'stop t2',
    'open h/rv',
    'archive rv',
    'done btw,rv',
  ])

  const b = sessions.find((x) => x.id === 'b')!
  expect(subsOn(cur(b))).toBe(true)
  expect(walk(b)).toEqual(['── Subagents ──', '⚙ Explore · Scan', '── Reviews ──', '◇ reviewer'])
  expect(did).toEqual(['steps call3', 'hide call3', 'stop t3', 'open h/frv', 'archive frv'])
  expect(subsOn(cur(sessions.find((x) => x.id === 'sub')!))).toBe(false)
})
