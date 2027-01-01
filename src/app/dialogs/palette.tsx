/** @jsxImportSource react */
// The palette's dialogs: the palette (names, then the best message hits), the full list of message hits, and the
// factory's decisions journal.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { decisionRow, journal } from '../../client/factory/decisions.ts'
import { openHit, searchable, type MsgRow } from '../../client/search.ts'
import { connectedHosts, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { useMessageSearch } from '../../client/use-search.ts'
import { t } from '../../i18n/index.ts'
import type { Session } from '../../protocol.ts'
import { allItems, messageItems } from '../items/search.tsx'
import { isPhone } from '../phone/phone.tsx'
import { PickList, type PickItem } from '../ui/menu.tsx'

type Item = PickItem & { run: () => void }
type Common = {
  call: Client['call']
  q: string
  setQ: (q: string) => void
  close: () => void
  pickChat: (host: string, s: Session) => void
}
const opener = (close: () => void, pickChat: Common['pickChat']) => (x: MsgRow) => (
  close(),
  openHit(x, () => pickChat(x.x.host.name, x.x.session))
)

// names: the palette's own items, given the message group to place among them.
export function Palette({
  call,
  q,
  setQ,
  close,
  pickChat,
  names,
  all,
}: Common & { names: (msgs: Item[]) => Item[]; all: () => void }) {
  const mode = q.startsWith('>') ? 'actions' : q.startsWith('#') ? 'prs' : q.startsWith('@') ? 'chats' : null
  const term = mode ? q.slice(1).trimStart() : q
  const { found } = useMessageSearch(call, 'best', mode ? '' : q)
  const msgs = mode ? [] : messageItems(found, { open: opener(close, pickChat), all })
  const raw = names(msgs)
  const items =
    mode === 'actions'
      ? raw.filter((x) => x.group === t('pal.actions'))
      : mode === 'prs'
        ? raw.filter((x) => x.group === t('pal.prs'))
        : mode === 'chats'
          ? raw.filter(
              (x) => x.group === t('pal.chats') || x.group === t('pal.workspaces') || x.group === t('pal.recent'),
            )
          : raw
  return (
    <>
      <PickList
        items={items}
        q={q}
        filter={term}
        setQ={setQ}
        placeholder={t(isPhone() ? 'side.search' : 'pal.placeholder')}
        empty={searchable(q) && !found.waiting ? t('pal.emptyMessages') : t('pal.empty')}
        onPick={(x) => (close(), x.run())}
      />
      <footer className="pal-keys">
        <span>
          <kbd>↑↓</kbd> {t('pal.keyMove')}
        </span>
        <span>
          <kbd>↵</kbd> {t('pal.keyOpen')}
        </span>
        <span>
          <kbd>esc</kbd> {t('pal.keyClose')}
        </span>
        <span>
          <kbd>&gt;</kbd> {t('pal.actions')} · <kbd>#</kbd> {t('pal.prs')} · <kbd>@</kbd> {t('pal.chats')}
        </span>
      </footer>
    </>
  )
}

// Runs once it scrolls into view: the full list's last row loads the next page.
function Seen({ run }: { run: () => void }): ReactNode {
  const el = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!el.current || typeof IntersectionObserver === 'undefined') return
    const o = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && run())
    o.observe(el.current)
    return () => o.disconnect()
  }, [run])
  return <span ref={el} />
}

export function AllMatches({ call, q, setQ, close, pickChat }: Common) {
  const { found, more } = useMessageSearch(call, 'recent', q)
  const items = allItems(found, opener(close, pickChat)).map((x) =>
    x.id === 'm-more' ? { ...x, extra: <Seen run={() => void more()} /> } : x,
  )
  return (
    <PickList
      items={items}
      q={q}
      setQ={setQ}
      filter=""
      placeholder={t('pal.searchPlaceholder')}
      empty={found.waiting ? t('pal.searching') : t('pal.emptyMessages')}
      onPick={(x) => x.run()}
    />
  )
}

// Every connected host's decisions, newest first: a row a decisionLine (the CLI's), its project and host.
export function Decisions({ call, q, setQ }: Pick<Common, 'call' | 'q' | 'setQ'>) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof journal>>>()
  useEffect(() => {
    let live = true // closed before the hosts answered: no state set
    void journal(call, connectedHosts()).then((r) => live && setRows(r))
    return () => void (live = false)
  }, [call])
  const items = (rows ?? []).map((r) => {
    const project =
      state.hosts.find((h) => h.name === r.host)?.projects.find((p) => p.id === r.d.project)?.name ?? r.d.project
    const { line, where } = decisionRow(r, project)
    return { id: `${r.host}/${r.d.id}`, label: line, hint: where, keywords: where }
  })
  return (
    <PickList
      items={items}
      q={q}
      setQ={setQ}
      placeholder={t('pal.decisionsFind')}
      empty={rows ? t('pal.decisionsNone') : t('common.loading')}
      onPick={() => {}}
    />
  )
}
