import { expect, test } from 'bun:test'

import { setLang } from '../../i18n/index.ts'
import type { BgTask, Session } from '../../protocol.ts'
import type { Nav } from '../hooks/use-nav.ts'
import { subsItems, subsOn } from './subs.ts'

setLang('en')
const s = (x: Record<string, unknown>) =>
  ({ agent: 'claude', status: 'idle', kind: 'chat', ...x }) as unknown as Session
const agent = (id: string, tool?: string) =>
  ({ id, kind: 'agent', status: 'running', description: 'Scan', agentType: 'Explore', tool }) as BgTask
const chat = s({ id: 'c', title: 'Fix it', tasks: [agent('t1', 'call1'), agent('t2')] })
const sessions = [
  chat,
  s({ id: 'sub', title: 'Port it', parent: 'c', status: 'working' }),
  s({ id: 'btw', title: 'aside', parent: 'c', aside: true }),
  s({ id: 'rv', title: 'review r2: Fix it', reviewOf: 'c', agent: 'codex' }),
  s({ id: 'old', title: 'review r1: Fix it', reviewOf: 'c', archivedAt: 1 }),
  s({ id: 'b', title: 'Build DD-1', kind: 'builder', tasks: [agent('t3', 'call3')] }),
  s({ id: 'frv', title: 'reviewer: Build DD-1', itemReviewOf: 'b' }),
]
const cur = (session: Session) => ({ host: { name: 'h', sessions }, session }) as unknown as Nav['cur']

// /subs over each kind of child (children.ts): a subchat and a live checker open as the chat (an aside and an archived
// checker are not listed), a subagent's enter opens its steps (none without its Agent call) and tab continues it. A
// builder has /subs for its reviewer, and no tab on its subagents: hostd forks no subchat of a factory chat.
test("/subs lists a chat's subchats, live checkers and subagents, each to its own path", () => {
  const did: string[] = []
  const acts = {
    pickChat: (k: string | undefined) => void did.push(`open ${k}`),
    steps: (a: BgTask) => void did.push(`steps ${a.id}`),
    cont: (a: BgTask) => void did.push(`cont ${a.id}`),
  }
  const walk = (x: Session) => {
    did.length = 0
    const rows = subsItems({ cur: cur(x) }, acts)
    for (const r of rows) (r.run?.(), r.add?.())
    return rows.map((r) => r.left)
  }
  expect(walk(chat)).toEqual(['↳ Port it', '◇ review r2', '⚙ Explore · «Scan»', '⚙ Explore · «Scan»'])
  expect(did).toEqual(['open h/sub', 'open h/rv', 'steps t1', 'cont t1', 'cont t2'])

  const b = sessions.find((x) => x.id === 'b')!
  expect(subsOn(cur(b))).toBe(true)
  expect(walk(b)).toEqual(['◇ reviewer', '⚙ Explore · «Scan»'])
  expect(did).toEqual(['open h/frv', 'steps t3'])
  expect(subsOn(cur(sessions.find((x) => x.id === 'sub')!))).toBe(false)
})
