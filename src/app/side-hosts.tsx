/** @jsxImportSource react */
// The rail's host switcher (main.html .host-pop): a filter, the online and offline counts, a row per host (picking one
// switches, its status button opens its card), then the current host's menu and Add host (items/host.tsx switcherItems).
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { state } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { markCounts } from './items/host.tsx'
import { hostSt, MarkGlyph } from './marks.tsx'
import { Icon } from './ui/icons.tsx'
import { Menu, type MenuItems, Popover } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// A host's chats by mark (the tablet's status bar shows the same), or why it is off line.
const HostMarks = ({ h }: { h?: HostState }) =>
  h && (
    <span
      className="meta hstack gap-2 flex-none"
      title={h.error}
    >
      {h.connected
        ? markCounts(h).map(({ m, n }) => (
            <span
              key={m}
              className="hstack gap-1"
            >
              <MarkGlyph m={m} />
              {n}
            </span>
          ))
        : hostSt(h).word}
    </span>
  )

export function HostSwitch({
  curH,
  curHost,
  otherN,
  items,
  card,
}: {
  curH?: HostState
  curHost: string
  otherN: number
  items: () => MenuItems
  card: (host: string, at: DOMRect) => void
}) {
  const [at, setAt] = useState<DOMRect | null>(null),
    [q, setQ] = useState(''),
    [sub, setSub] = useState<{ items: MenuItems; at: DOMRect } | null>(null)
  const close = () => (setAt(null), setQ(''), setSub(null))
  const all = at ? items() : [],
    cut = all.indexOf(null),
    hosts = (cut < 0 ? all : all.slice(0, cut)).filter((x) => !!x && x.label.toLowerCase().includes(q.toLowerCase())),
    rest = cut < 0 ? [] : all.slice(cut + 1)
  const on = state.hosts.filter((h) => h.connected).length,
    off = state.hosts.length - on
  const pop = at && (
    <Popover
      anchor={at}
      close={close}
      className="menu host-pop"
      role="dialog"
      aria-label={t('cmd.hosts')}
    >
      <div className="menu-search">
        <input
          className="input"
          autoFocus
          value={q}
          placeholder={tn('side.hostFilter', state.hosts.length)}
          aria-label={tn('side.hostFilter', state.hosts.length)}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && hosts[0] && (close(), hosts[0].act?.())}
        />
      </div>
      <div className="menu-note">
        <span className="ok">{t('side.online', { n: on })}</span>
        {off > 0 && <span className="err">{t('side.offline', { n: off })}</span>}
      </div>
      {hosts.map((it) => (
        <div
          key={it!.label}
          role="menuitemradio"
          aria-checked={it!.checked}
          tabIndex={0}
          title={it!.title}
          className={`mi${it!.checked ? ' on' : ''}`}
          onClick={() => (close(), it!.act?.())}
          onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && (close(), it!.act?.())}
        >
          <span className="hstack gap-2 grow">
            {it!.glyph}
            <span className="mono trunc">{it!.label}</span>
          </span>
          <HostMarks h={state.hosts.find((h) => h.name === it!.label)} />
          {it!.end}
          <IconButton
            icon="activity"
            label={t('cmd.status')}
            onClick={(e) => (e.stopPropagation(), card(it!.label, at), close())}
          />
        </div>
      ))}
      {rest.length > 0 && <div className="mi-sep" />}
      {rest.map(
        (it) =>
          it && (
            <div
              key={it.label}
              role="menuitem"
              tabIndex={0}
              className="mi"
              onClick={(e) =>
                it.sub ? setSub({ items: it.sub, at: e.currentTarget.getBoundingClientRect() }) : (close(), it.act?.())
              }
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.click()}
            >
              <span className="hstack gap-2 grow">
                {it.glyph}
                <span>{it.label}</span>
              </span>
              {it.sub && <Icon name="chevronRight" />}
            </div>
          ),
      )}
      {sub && (
        <Menu
          anchor={sub.at}
          items={sub.items}
          close={close}
          back={() => setSub(null)}
        />
      )}
    </Popover>
  )
  return (
    <>
      <button
        type="button"
        className="btn ghost sm crumb"
        title={[
          curH ? `${curHost} · ${hostSt(curH).word}` : curHost,
          ...(otherN ? [tn('side.otherWaiting', otherN)] : []),
        ].join('\n')}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (at ? close() : setAt(e.currentTarget.getBoundingClientRect()))}
      >
        {curH && <span className={`dot ${hostSt(curH).dot}`} />}
        <span className="mono strong trunc">{curHost}</span>
        {otherN > 0 && <span className="badge-need">{otherN}</span>}
        <Icon
          name="chevronDown"
          size={12}
        />
      </button>
      {pop && (globalThis.document ? createPortal(pop, document.body) : pop)}
    </>
  )
}
