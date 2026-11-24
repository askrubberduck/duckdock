// /subs: the open chat's subchats (a pick opens one) and its agent's subagents, as the app's ⑂ list.
import { subagentRow, subchatRow } from '../../client/look.ts'
import { subchatsOf, key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { BgTask } from '../../protocol.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { C } from '../views.tsx'
import { type Item } from './pop.ts'

// A subagent's row continues it in a subchat (cont); /expand shows its steps in the transcript.
export function subsItems(
  { cur }: Pick<Nav, 'cur'>,
  { pickChat, cont }: Pick<Nav, 'pickChat'> & { cont: (a: BgTask) => unknown },
): Item[] {
  if (!cur) return []
  const subs = subchatsOf(cur.host, cur.session.id).map((s): Item => {
    const r = subchatRow(s)
    return { left: r.label, right: r.note, run: () => pickChat(key(cur.host.name, s.id)) }
  })
  const agents = (cur.session.tasks ?? [])
    .filter((x) => x.kind === 'agent')
    .map((a): Item => {
      const r = subagentRow(a)
      return { left: r.label, right: r.note, run: () => cont(a) }
    })
  const rows = [...subs, ...agents]
  return rows.length ? rows : [{ left: t('sub.none'), right: '', keep: true, fg: C.dim }]
}
