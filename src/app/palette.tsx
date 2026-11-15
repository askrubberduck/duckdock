/** @jsxImportSource react */
// The palette's dialogs that search messages too: the palette (names, then the best message hits) and the full list.
import { useEffect, useRef, type ReactNode } from 'react'

import { openHit, searchable, type MsgRow } from '../client/search.ts'
import type { Client } from '../client/types.ts'
import { useMessageSearch } from '../client/use-search.ts'
import { t } from '../i18n/index.ts'
import type { Session } from '../protocol.ts'
import { allItems, messageItems } from './items/search.tsx'
import { PickList, type PickItem } from './ui/menu.tsx'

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
  const { found } = useMessageSearch(call, 'best', q)
  const msgs = messageItems(found, { open: opener(close, pickChat), all })
  return (
    <PickList
      items={names(msgs)}
      q={q}
      setQ={setQ}
      placeholder={t('pal.placeholder')}
      empty={searchable(q) && !found.waiting ? t('pal.emptyMessages') : t('pal.empty')}
      onPick={(x) => (close(), x.run())}
    />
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
  const items = allItems(found, { open: opener(close, pickChat) }).map((x) =>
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
