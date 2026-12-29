/** @jsxImportSource react */
// The rail's host switcher (main.html .host-pop): a filter, the online and offline counts, a row per host (picking one
// switches, its arrow updates its tools and agents, its status button opens its card), then the current host's menu and Add host (items/host.tsx switcherItems).
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { loadUpdates, needStatus } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { markCounts } from '../items/host.tsx'
import { hostSt, MarkGlyph } from '../marks.tsx'
import { Icon } from '../ui/icons.tsx'
import { Menu, type MenuItems, Popover } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'
import { HostUpdate } from '../ui/version.tsx'

// A host's chats by mark, or why it is off line (shown only: the row's dot names it).
const HostMarks = ({ h }: { h?: HostState }) =>
  h && (
    <span
      className="meta hstack gap-2 flex-none"
      title={h.error}
    >
      {h.connected ? (
        markCounts(h).map(({ m, n }) => (
          <span
            key={m}
            className="hstack gap-1"
          >
            <MarkGlyph m={m} />
            {n}
          </span>
        ))
      ) : (
        <span aria-hidden>{hostSt(h).word}</span>
      )}
    </span>
  )

export function HostSwitch({
  curH,
  curHost,
  otherN,
  items,
  card,
  call,
}: {
  curH?: HostState
  curHost: string
  otherN: number
  items: () => MenuItems
  card: (host: string, at: DOMRect) => void
  call: Client['call']
}) {
  const [at, setAt] = useState<DOMRect | null>(null),
    [q, setQ] = useState(''),
    [sub, setSub] = useState<{ label: string; items: MenuItems; at: DOMRect } | null>(null)
  const close = () => (setAt(null), setQ(''), setSub(null))
  const all = at ? items() : [],
    cut = all.indexOf(null),
    hosts = (cut < 0 ? all : all.slice(0, cut)).filter((x) => !!x && x.label.toLowerCase().includes(q.toLowerCase())),
    rest = cut < 0 ? [] : all.slice(cut + 1)
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => {
    if (at) for (const h of up) void (loadUpdates({ call }, h), needStatus(call, h))
  }, [!!at, up.join(' ')])
  const on = up.length,
    off = state.hosts.length - on
  const pop = at && (
    <Popover
      anchor={at}
      close={close}
      className="menu host-pop"
      role="dialog"
      aria-label={t('cmd.hosts')}
      onKeyDown={(e) => {
        // ↑ ↓ step through the hosts and the actions under them, from the filter too
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return
        const xs = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-pick]')],
          n = xs.findIndex((x) => x === document.activeElement)
        xs.at(e.key === 'ArrowDown' ? (n + 1) % xs.length : n <= 0 ? -1 : n - 1)?.focus()
        e.preventDefault()
      }}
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
        // a row: the host's button switches to it; its reconnect, update and status buttons sit beside it
        <div
          key={it!.label}
          title={it!.title}
          className={`mi hit${it!.checked ? ' on' : ''}`}
        >
          <button
            type="button"
            className="host-pick hit-main"
            data-pick
            aria-current={it!.checked || undefined}
            onClick={() => (close(), it!.act?.())}
          >
            <span className="hstack gap-2 grow">
              {it!.glyph}
              <span className="mono trunc">{it!.label}</span>
            </span>
            <HostMarks h={state.hosts.find((h) => h.name === it!.label)} />
          </button>
          {it!.end}
          <HostUpdate
            h={state.hosts.find((h) => h.name === it!.label)}
            call={call}
          />
          <IconButton
            icon="activity"
            label={t('cmd.status')}
            onClick={() => (card(it!.label, at), close())}
          />
        </div>
      ))}
      {rest.length > 0 && <div className="mi-sep" />}
      {rest.map(
        (it) =>
          it && (
            <button
              key={it.label}
              type="button"
              className="mi"
              data-pick
              aria-haspopup={it.sub ? 'menu' : undefined}
              aria-expanded={it.sub ? sub?.label === it.label : undefined}
              onClick={(e) =>
                it.sub
                  ? setSub({ label: it.label, items: it.sub, at: e.currentTarget.getBoundingClientRect() })
                  : (close(), it.act?.())
              }
            >
              <span className="hstack gap-2 grow">
                {it.glyph}
                <span>{it.label}</span>
              </span>
              {it.sub && <Icon name="chevronRight" />}
            </button>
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
        className="btn ghost sm crumb host-sw" // the palette's Hosts and host status open at it
        title={[
          curH ? `${curHost} · ${hostSt(curH).word}` : curHost,
          ...(otherN ? [tn('side.otherWaiting', otherN)] : []),
        ].join('\n')}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (at ? close() : setAt(e.currentTarget.getBoundingClientRect()))}
      >
        {curH && (
          <span
            className={`dot ${hostSt(curH).dot}`}
            role="img"
            aria-label={hostSt(curH).word}
            title={hostSt(curH).word}
          />
        )}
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
