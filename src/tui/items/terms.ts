import { termSaid } from '../../client/attention.ts'
import { newId, type Op } from '../../client/journal.ts'
import { panesOf } from '../../client/layout.ts'
import { programWord, termLabel, termPlace, termRuns } from '../../client/look.ts'
import { apart, joined, left, renamed, rowOf, shellHost, shellPane, type SpaceRow } from '../../client/spaces.ts'
import { state, wsLabel } from '../../client/store.ts'
import { ago } from '../../client/time.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type HostTerm, isKind, type Workspace, type WorkspaceId } from '../../protocol.ts'
import { C } from '../views.tsx'
import { grouped, type Item, type Run, type SetPop } from './pop.ts'

// A terminal listed: its host, its row there, and its name.
export type TermAt = { host: string; row: HostTerm; label: string }
export type TermsModel = {
  rows: SpaceRow[]
  terms: ReadonlyMap<string, TermAt> // by pane; none: its host is not connected
  ws?: { host: string; ws: Workspace; panes: string[] } // the open chat's workspace, and its terminals
  host: string // where a new one starts
  hosts: HostState[]
}
export type TermsActs = {
  call: Client['call']
  run: Run
  setPop: SetPop
  write: (...ops: Op[]) => void // the spaces, for every client
  read: (host: string) => Promise<unknown> // its list anew
  open: (pane: string, x: TermAt, mates: string[]) => void // mates: its space's panes, it among them
  start: (host: string, dir: string | undefined, place: (pane: string) => string[]) => Promise<void> // and opens it; place: gives its mates
}

const said = (host: string, x: HostTerm) => programWord(termSaid(x, state.seen.get(shellPane(host, x))))
// A terminal's end of a line: its program's own word, else that it runs, else its last output.
export const termEnd = (host: string, x: HostTerm) =>
  [termPlace(x), said(host, x) || (termRuns(x) ? t('dock.busy') : t('dock.ago', { ago: ago(Date.now() - x.at) }))]
    .filter(Boolean)
    .join(' · ')

// /terminals: the spaces of the hosts' own terminals, as the app's sidebar has them, then the open workspace's.
export function termsItems(m: TermsModel, a: TermsActs): Item[] {
  const { rows, terms, ws } = m
  const host = (h: string) => h !== m.host && h
  const ask = (text: string, q: string, save: (v: string) => Promise<unknown>) =>
    a.setPop((p) => ({ k: 'rename', text, q, up: p ?? undefined, save }))
  const pick = (title: string, picks: Item[]) =>
    a.setPop((p) => ({ k: 'menu', kind: 'termsPick', q: '', idx: 1, title, rows: picks, up: p ?? undefined })) // 0: a heading
  const old = (h: string) => (e: unknown) => {
    throw isKind(e, 'unknown_method') ? new Error(t('term.old', { host: h })) : e
  }
  // to: none, the host's own terminals
  const send = (pane: string, { host: h, row }: TermAt, to?: WorkspaceId) =>
    a.run(
      a
        .call(h, 'term.move', { ...(row.workspace && { workspace: row.workspace }), n: row.n, ...(to && { to }) })
        .catch(old(h))
        .then(() => (a.write(...left(rows, pane, newId)), a.read(h))),
    )
  const nameOf = (r: SpaceRow) => r.name || terms.get(panesOf(r.tree)[0]!)?.label || shellHost(panesOf(r.tree)[0]!)

  const places = (pane: string, x: TermAt): Item[] => {
    const from = rowOf(rows, pane),
      h = m.hosts.find((y) => y.name === x.host)
    return grouped([
      [
        t('dock.terms'),
        x.row.workspace
          ? [{ id: 'here', left: t('space.toTerms'), right: '', run: () => send(pane, x) }]
          : [
              ...rows
                .filter((r) => r !== from)
                .map((r) => ({
                  id: r.id,
                  left: nameOf(r),
                  right: '',
                  run: () => a.write(...joined(rows, pane, r, null, newId)),
                })),
              ...(from && panesOf(from.tree).length > 1
                ? [
                    {
                      id: 'apart',
                      left: t('space.apart'),
                      right: '',
                      run: () => a.write(...apart(rows, pane, rows.length, newId)),
                    },
                  ]
                : []),
            ],
      ],
      [
        t('space.toWs'),
        (h?.workspaces ?? [])
          .filter((w) => !w.archivedAt && !w.parent && w.id !== x.row.workspace)
          .map((w) => ({
            id: w.id,
            left: wsLabel(w),
            right: h!.projects.find((p) => p.id === w.projectId)?.name ?? '',
            run: () => send(pane, x, w.id),
          })),
      ],
    ])
  }
  const end = (x: TermAt, force = false): Promise<unknown> =>
    a
      .call(x.host, 'term.kill', {
        ...(x.row.workspace && { workspace: x.row.workspace }),
        n: x.row.n,
        ...(force && { force }),
      })
      .then(
        () => a.read(x.host),
        (e) => {
          if (force || !isKind(e, 'busy')) throw e
          a.setPop((p) => ({
            k: 'choose',
            text: t('term.endAsk', { name: x.label }),
            at: Date.now(),
            up: p ?? undefined,
            opts: { y: () => a.run(end(x, true)) },
          }))
        },
      )
  const fresh = (h: string, dir?: string, into?: SpaceRow) =>
    a.start(h, dir, (pane) => {
      if (into) a.write(...joined(rows, pane, into, null, newId))
      return [...(into ? panesOf(into.tree) : []), pane]
    })
  const add = () => a.run(fresh(m.host))
  const line = (pane: string, r?: SpaceRow): Item => {
    const x = terms.get(pane)
    if (!x) {
      const up = m.hosts.some((h) => h.name === shellHost(pane)) // its list is not read yet
      return {
        id: pane,
        left: `  ${up ? t('history.loading') : t('space.noHost', { host: shellHost(pane) })}`,
        ...{ right: '', fg: C.dim, keep: true },
      }
    }
    return {
      id: pane,
      left: `  ${[x.label, host(x.host)].filter(Boolean).join(' · ')}`,
      right: termEnd(x.host, x.row),
      run: () => a.open(pane, x, r ? panesOf(r.tree) : [pane]),
      keys: {
        n: add,
        ...(r && { a: () => a.run(fresh(x.host, x.row.dir, r)) }),
        r: () =>
          ask(`${t('term.rename')}: `, x.row.label ?? '', (v) =>
            a
              .call(x.host, 'term.rename', {
                ...(x.row.workspace && { workspace: x.row.workspace }),
                n: x.row.n,
                label: v.trim(),
              })
              .catch(old(x.host))
              .then(() => a.read(x.host)),
          ),
        ...(r
          && panesOf(r.tree).length > 1 && {
            s: () => ask(`${t('space.rename')}: `, r.name, async (v) => a.write(...renamed(r, v.trim(), newId))),
          }),
        m: () => pick(t('tui.terms.move', { name: x.label }), places(pane, x)),
        x: () => a.run(end(x)),
      },
    }
  }
  const several = rows.filter((r) => panesOf(r.tree).length > 1)
  return [
    { id: 'new', left: t('dock.newTerm'), right: m.host, run: add, keys: { n: add } },
    ...grouped([
      ...several.map((r): [string, Item[]] => [nameOf(r), panesOf(r.tree).map((p) => line(p, r))]),
      [
        t('dock.terms'),
        rows.filter((r) => !several.includes(r)).flatMap((r) => panesOf(r.tree).map((p) => line(p, r))),
      ],
      [ws ? wsLabel(ws.ws) : '', (ws?.panes ?? []).map((p) => line(p))],
    ]),
  ]
}
export const termsMenu = (title = t('dock.terms')) => ({
  k: 'menu' as const,
  kind: 'terms' as const,
  q: '',
  idx: 0,
  title,
})
// The lists as the menu's terminals: own by host, the open workspace's beside them.
export function termsBy(lists: Record<string, HostTerm[] | null>): Map<string, TermAt> {
  const out = new Map<string, TermAt>()
  for (const [host, list] of Object.entries(lists))
    for (const row of list ?? []) out.set(shellPane(host, row), { host, row, label: termLabel(list!, row) })
  return out
}
