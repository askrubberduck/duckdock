// /subs: the open chat's children (children.ts): its subchats and checkers (a pick opens one, /parent comes back) and its
// agent's subagents, as the app's ⑂ list.
import { childrenOf } from '../../client/children.ts'
import { checkRow, subagentRow, subchatRow } from '../../client/look.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type BgTask } from '../../protocol.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { C } from '../views.tsx'
import { type Item } from './pop.ts'

// /subs is on for a chat that can have subchats, or one that has a checker (a builder's reviewer).
export const subsOn = (cur: Nav['cur']) =>
  !!cur && (canSubchat(cur.session) || childrenOf(cur.host, cur.session).checks.length > 0)
// A subagent's row opens its steps (steps: /tasks on its row; none without its Agent call, as the app's Show); tab
// continues it in a subchat (cont) where the chat can have one (canSubchat, as the app's Continue).
export function subsItems(
  { cur }: Pick<Nav, 'cur'>,
  { pickChat, cont, steps }: Pick<Nav, 'pickChat'> & { cont: (a: BgTask) => unknown; steps: (a: BgTask) => unknown },
): Item[] {
  if (!cur) return []
  const kids = childrenOf(cur.host, cur.session)
  const open = (id: string) => () => pickChat(key(cur.host.name, id))
  const subs = kids.subs.map((s): Item => {
    const r = subchatRow(s)
    return { left: r.label, right: r.note, run: open(s.id) }
  })
  const checks = kids.checks.map((s): Item => {
    const r = checkRow(s, cur.session)
    return { left: r.label, right: r.note, run: open(s.id) }
  })
  const sub = canSubchat(cur.session)
  const agents = kids.agents.map((a): Item => {
    const r = subagentRow(a)
    return {
      left: r.label,
      right: r.note,
      ...(a.tool ? { run: () => steps(a) } : { keep: true }),
      ...(sub && { add: () => cont(a) }),
    }
  })
  const rows = [...subs, ...checks, ...agents]
  return rows.length ? rows : [{ left: t('sub.none'), right: '', keep: true, fg: C.dim }]
}
