// /subs: the open chat's children (client/child-list.ts) by group, as the app's children chip lists them. Enter opens a
// chat child (/parent comes back) or a subagent's steps; a archives a subchat or a checker and hides a subagent; A
// archives the finished ones (client finished); tab continues a subagent in a subchat; x stops a background one.
import { CHILD_GROUP, childList, finished, type ChildRow } from '../../client/child-list.ts'
import { checkOf } from '../../client/children.ts'
import { childRow } from '../../client/look.ts'
import { readLabs } from '../../client/prefs.ts'
import { hiddenOf } from '../../client/scope.ts'
import { stepOf } from '../../client/steps.ts'
import { key, state } from '../../client/store.ts'
import { subagentOf } from '../../client/subagents.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type BgTask, type Session } from '../../protocol.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { C } from '../views.tsx'
import { grouped, note, type Item } from './pop.ts'

type Cur = NonNullable<Nav['cur']>
// The open chat's children, with its loaded events.
export const kidsOf = (cur: Cur) =>
  childList(cur.host, cur.session, state.events.get(cur.key) ?? [], {
    native: readLabs().includes('subagents') ? { host: cur.host.name } : undefined,
    hidden: hiddenOf(cur.key),
  })
// /subs is on for a chat that can have subchats, or one that has a checker (a builder's reviewer).
export const subsOn = (cur: Nav['cur']) =>
  !!cur && (canSubchat(cur.session) || cur.host.sessions.some((s) => checkOf(s) === cur.session.id && !s.archivedAt))
// A subagent's row opens its steps (steps; none without its Agent call); tab continues it in a subchat (cont) where the
// chat can have one (canSubchat, as the app's Continue).
export function subsItems(
  { cur }: Pick<Nav, 'cur'>,
  {
    pickChat,
    cont,
    steps,
    archive,
    stop,
    hide,
    archiveDone,
  }: Pick<Nav, 'pickChat'> & {
    hide: (id: string) => unknown
    archiveDone: (rows: ChildRow[]) => unknown
    cont: (a: BgTask) => unknown
    stop: (a: BgTask) => unknown
    steps: (call: string) => unknown
    archive: (s: Session) => unknown
  },
): Item[] {
  if (!cur) return []
  const sub = canSubchat(cur.session),
    { groups } = kidsOf(cur),
    done = groups.flatMap((g) => g.rows.filter(finished)),
    all: Record<string, () => unknown> = done.length ? { A: () => archiveDone(done) } : {}
  const item = (r: ChildRow): Item => {
    const { label, note: right } = childRow(r, cur.session)
    if (r.kind !== 'agent')
      return {
        left: label,
        right,
        run: () => pickChat(key(cur.host.name, r.s.id)),
        keys: { ...all, a: () => archive(r.s) },
      }
    return {
      left: label,
      right,
      ...(r.call ? { run: () => steps(r.call!) } : { keep: true }),
      ...(sub && r.task && { add: () => cont(r.task!) }),
      keys: { ...all, a: () => hide(r.id), ...(r.task?.status === 'running' ? { x: () => stop(r.task!) } : {}) },
    }
  }
  const rows = grouped(groups.map((g) => [t(CHILD_GROUP[g.kind]), g.rows.map(item)]))
  return rows.length ? rows : [{ left: t('sub.none'), right: '', keep: true, fg: C.dim }]
}
// A subagent's steps (its /subs row's enter): its model and the chat's, how duckdock routed it, then its own steps.
export function stepsItems(cur: Cur, call: string): Item[] {
  const n = subagentOf(cur.session, state.events.get(cur.key) ?? [], call, cur.host.name)
  if (!n) return [note(t('sub.notLoaded'))]
  return [
    note(n.line),
    ...(n.why ? [note(n.why)] : []),
    ...n.sub.flatMap((k): Item[] => {
      if (k.k === 'text') return [note(k.e.text.split('\n')[0]!, C.text)]
      if (k.k !== 'tool' || !k.call) return []
      const st = stepOf(k.call, k.result)
      return [note(`${k.result ? (st.isError ? '✕' : '✓') : '◐'} ${st.title} ${st.preview}`, C.text)]
    }),
  ]
}
