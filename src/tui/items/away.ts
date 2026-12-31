// The snooze popup, and what the TUI's put-away verbs act on: a row's chat or workspace, else the open chat.
import { awayTerms, chatsToPut, type Put, whenOf } from '../../client/away.ts'
import { prOf } from '../../client/prs/prs.ts'
import { peekPrs } from '../../client/scope.ts'
import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { canPutAway, type Session, type Until } from '../../protocol.ts'
import type { Place } from '../nav.ts'
import type { Cur, Item, Pop, SetPop } from './pop.ts'

// undefined: nothing there can be put away. onRow: the list's row has the keys, not the composer.
export function putOf(at: Place | undefined, cur: Cur | undefined, onRow: boolean): Put | undefined {
  const chat = (host: string, s: Session) =>
    canPutAway(s) ? { host, ss: [s], name: s.title.trim() || s.id } : undefined
  if (!onRow) return cur?.host.connected ? chat(cur.host.name, cur.session) : undefined
  if (!at?.h.connected || !at.w || at.w.archivedAt) return
  if (at.s) return chat(at.h.name, at.s)
  const ss = chatsToPut(at.h, at.w)
  return ss.length ? { host: at.h.name, ss, name: wsLabel(at.w) } : undefined
}

export function snoozeItems(p: Put, { put, setPop }: { put: (until: Until) => unknown; setPop: SetPop }): Item[] {
  const w = p.ss[0]!.workspace
  return [
    ...awayTerms(p.ss, prOf(peekPrs(p.host, w.projectId)?.prs ?? [], w.branch, w.createdAt)).map((x) => ({
      left: x.label,
      right: x.hint ?? '',
      run: () => put(x.until),
    })),
    {
      left: t('away.pick'),
      right: '',
      run: () =>
        setPop({
          k: 'rename',
          text: `${t('away.when')}: `,
          q: '',
          note: t('tui.snoozeForm'),
          save: async (v) => {
            const until = whenOf(v)
            if (!until) throw new Error(t('tui.snoozeForm'))
            await put(until)
            setPop(null)
          },
        }),
    },
  ]
}
export const snoozeMenu = (p: Put, a: Parameters<typeof snoozeItems>[1]): Pop => ({
  k: 'menu',
  kind: 'snooze',
  q: '',
  idx: 0,
  title: t('tui.snoozeTitle', { name: p.name }),
  rows: snoozeItems(p, a),
})
