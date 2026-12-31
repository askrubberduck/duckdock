import { applyShelf, newId } from '../../client/journal.ts'
import { run } from '../../client/notices.ts'
import { readTerms, useHostsTerms, useTerms } from '../../client/scope.ts'
import { allById, left, rowsOf, shellPane } from '../../client/spaces.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type HostTerm, isKind } from '../../protocol.ts'
import type { Pop } from '../items/pop.ts'
import { termsBy, termsMenu, type TermsActs, type TermsModel } from '../items/terms.ts'
import type { synced } from '../synced.ts'
import type { Nav } from './use-nav.ts'
import type { TermPane } from './use-term-pane.ts'

// /terminals: the hosts' own terminals in the spaces that the app shares (client/spaces.ts), read while it is open.
export function useTerminals({
  client,
  cur,
  pop,
  setPop,
  pane,
  shared,
  host = 'local',
}: Pick<Nav, 'cur' | 'setPop'> & {
  client: Client
  pop: Pop | null
  pane: TermPane
  shared: ReturnType<typeof synced>
  host?: string
}): { model: TermsModel; acts: TermsActs } {
  const { call } = client
  const under = (p: Pop | null | undefined): boolean => !!p && ((p.k === 'menu' && p.kind === 'terms') || under(p.up))
  // under its prompts and the terminals opened from it too: the list is back at once, its rows' keys with it
  const on = under(pop) || !!pane.at?.space
  const hosts = state.hosts.filter((h) => h.connected)
  const lists = useHostsTerms(
    hosts.map((h) => h.name),
    on,
  )
  const ws = cur && { host: cur.host.name, ws: cur.session.workspace }
  const theirs = useTerms(ws?.host, ws?.ws.id, on)
  const own = termsBy(lists),
    beside = termsBy(ws ? { [ws.host]: theirs } : {})
  const terms = new Map([...own, ...beside])
  const model: TermsModel = {
    rows: rowsOf(
      allById(shared.shelf.spaces, lists).reduce(applyShelf, shared.shelf).spaces,
      [...own.keys()],
      (h) => !lists[h],
    ),
    terms,
    ...(ws && { ws: { ...ws, panes: [...beside.keys()] } }),
    host,
    hosts,
  }
  const acts: TermsActs = {
    call,
    run,
    setPop,
    write: shared.shelfOp,
    read: (h) => readTerms(call, h),
    open(id, { host: h, row }, mates) {
      setPop(null)
      const at = mates.indexOf(id)
      pane.openIn({ host: h, ...(row.workspace && { ws: row.workspace, dir: ws?.ws.dir }) }, row.n, {
        names: mates.map((p) =>
          p === id ? (terms.get(p)?.label ?? t('tab.shell', { id: row.n })) : (terms.get(p)?.label ?? '…'),
        ),
        at,
        // the list again, on the terminal after it
        back: () => setPop({ ...termsMenu(), sel: mates[(at + 1) % mates.length] }),
      })
    },
    start(h, dir, place) {
      setPop(null) // what is typed from here on is the new terminal's
      return pane.soon(async (dropped) => {
        try {
          const r = await call(h, 'term.open', { ...(dir && { dir }) })
          const row: HostTerm = { ...r, name: '', busy: false, at: Date.now() },
            id = shellPane(h, row)
          // the place of an ended one with this number, stored before its host was updated
          shared.shelfOp(...left(shared.shelf.spaces, shellPane(h, { n: r.n }), newId))
          const mates = place(id)
          if (!dropped()) acts.open(id, { host: h, row, label: '' }, mates)
        } catch (e) {
          if (!isKind(e, 'unknown_method')) throw e
          if (!dropped()) pane.openHost(h) // before 0.18.0: it starts as it is attached, in no space
        }
      })
    },
  }
  return { model, acts }
}
