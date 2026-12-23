/** @jsxImportSource react */
// The host card (the host switcher opens it): one host's state, its chats by mark, its ports and load, and its acts as icons.
// Its reads (system, ports, tool updates, status) live while it is open.
import { useEffect } from 'react'

import { versionLook } from '../../client/installs.ts'
import { portUrl } from '../../client/ports.ts'
import { loadUpdates, needStatus, peekStatus, useHostLoad } from '../../client/scope.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { INSTALLABLE, type Installable } from '../../install-cmd.ts'
import type { Session, ToolStatus } from '../../protocol.ts'
import { hostActs, markCounts, type HostActions } from '../items/host.tsx'
import { Link } from '../markdown.tsx'
import { hostSt, MarkGlyph } from '../marks.tsx'
import { Elapsed } from '../ui/elapsed.tsx'
import { HostLoad } from '../ui/host-load.tsx'
import { type Anchor, Popover } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'

export type HostCardActions = Pick<HostActions, 'client' | 'setDialog' | 'settings'> & {
  pickChat: (host: string, s: Session) => void
  install: (host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) => void
}

export function HostCard({
  h,
  at,
  close,
  acts,
}: {
  h: HostState
  at: Anchor
  close: () => void
  acts: HostCardActions
}) {
  const { client, pickChat, install, settings } = acts
  const { reconnect, restart, restartLabel, browser } = hostActs(h, acts)
  const { dot, word } = hostSt(h)
  const load = useHostLoad(h.name, 'system', h.connected)?.load ?? []
  const ports = useHostLoad(h.name, 'ports', h.connected)?.ports ?? []
  useEffect(() => {
    if (h.connected) void (loadUpdates(client, h.name), needStatus(client.call, h.name))
  }, [h.name, h.connected])
  // the tools with a newer version and no update under way (versionLook's avail)
  const st = h.connected ? peekStatus(h.name) : undefined
  const newer = st
    ? INSTALLABLE.flatMap((tool) => {
        const l = versionLook(h.name, tool, st.tools[tool])
        return l.state === 'avail' ? [{ tool, v: l.next }] : []
      })
    : []
  const updateAll = () => newer.forEach(({ tool }) => install(h.name, tool, { via: st?.tools[tool]?.via }))
  const go = (f: () => unknown) => () => (close(), f())
  return (
    <Popover
      anchor={at}
      side="up"
      close={close}
      role="dialog"
      aria-label={h.name}
      className="host-card"
    >
      <header>
        <span
          className={`dot ${dot}`}
          role="img"
          aria-label={word}
          title={word}
        />
        <span className="name trunc">{h.name}</span>
        {h.connected ? (
          h.version && (
            <span
              className={`ver${h.outdated === 'hostd' ? ' warn' : ''}`}
              title={`hostd ${h.version}`}
            >
              {h.version.split('+')[0]}
            </span>
          )
        ) : (
          // its state word only shows: the dot names it
          <span
            className="muted"
            aria-hidden={!h.downSince || undefined}
          >
            {h.downSince ? <Elapsed from={h.downSince} /> : word}
          </span>
        )}
        <span className="acts">
          {newer.length > 0 && (
            <IconButton
              icon="arrowDown"
              className="accent pip"
              label={t('hostCard.update', { list: newer.map((x) => `${x.tool} ${x.v}`).join(', ') })}
              onClick={go(updateAll)}
            />
          )}
          {h.connected && (
            <IconButton
              icon="refresh"
              className={h.outdated === 'hostd' ? 'accent' : ''}
              label={restartLabel}
              onClick={go(restart)}
            />
          )}
          <IconButton
            icon="plug"
            className={h.connected ? '' : 'accent'}
            label={t('menu.reconnect')}
            onClick={go(reconnect)}
          />
          {browser && h.connected && (
            <IconButton
              icon="globe"
              label={t('menu.hostBrowser')}
              onClick={go(browser)}
            />
          )}
          <IconButton
            icon="settings"
            label={t('menu.hostSettings')}
            onClick={go(() => settings('host', { host: h.name }))}
          />
        </span>
      </header>
      {h.connected ? (
        <>
          <div className="line">
            {markCounts(h).map(({ m, n, s }) => (
              <button
                key={m}
                type="button"
                aria-label={t(`mark.${m}`)}
                onClick={go(() => pickChat(h.name, s))}
              >
                <MarkGlyph m={m} />
                {n}
              </button>
            ))}
            <span className="ports">
              {ports.map((p) => (
                <Link
                  key={p.port}
                  href={portUrl(p)}
                  kind="host"
                  host={h.name}
                  className="no-ext"
                  title={`${t('menu.openListening', { port: p.port })} · ${p.name}`}
                >
                  :{p.port}
                </Link>
              ))}
            </span>
          </div>
          <HostLoad hist={load} />
        </>
      ) : (
        h.error && <div className="err-line">{h.error}</div>
      )}
    </Popover>
  )
}
