/** @jsxImportSource react */
// The sidebar's Terminals (the current host's own, and every host's running commands) and the page of the one picked,
// in place of the chat. An opened one stays mounted behind other pages: an unmounted command is a killed one.
import type { ReactNode } from 'react'

import { useTick } from '../client/clock.ts'
import { PROGRAM_ROLE, programWord } from '../client/look.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { HostTerm } from '../protocol.ts'
import type { HostTerms } from './hooks/use-host-terms.ts'
import { terminals } from './models.tsx'
import { tabNote } from './panes/chat.tsx'
import { commandPane, termPane } from './panes/registry.tsx'
import { Icon } from './ui/icons.tsx'
import { Boundary, ConfirmDialog, IconButton } from './ui/ui.tsx'

// A row's end: its program's own word, else that it runs, else how long ago it printed.
function Meta({ row }: { row?: HostTerm }) {
  useTick(!!row && !row.busy, true)
  if (!row) return null
  const said = row.status && programWord(row.status)
  return (
    <span className={`meta${said ? ` ${PROGRAM_ROLE[row.status!.state]}` : ''}`}>
      {said || (row.busy ? t('dock.busy') : ago(Date.now() - row.at))}
    </span>
  )
}

export function SideTerms({ m }: { m: HostTerms }) {
  if (!terminals() || !m.host) return null
  const row = (pane: string, icon: 'terminal' | 'logIn', name: string, open: () => void, end: ReactNode) => (
    <button
      key={pane}
      type="button"
      className={`nav-it${m.on === pane ? ' on' : ''}`}
      onClick={open}
    >
      <span className="lead">
        <span className="ic-slot">
          <Icon
            name={icon}
            size={14}
          />
        </span>
        <span className="trunc">{name}</span>
      </span>
      {end}
    </button>
  )
  return (
    <div className="rail-group">
      <div
        className="spread"
        style={{ paddingRight: 'var(--sp-2)' }}
      >
        <span className="rail-lbl">{t('dock.terms')}</span>
        <IconButton
          icon="plus"
          label={t('cmd.hostShell', { host: m.host })}
          disabled={!m.up}
          onClick={() => void m.add()}
        />
      </div>
      {m.list.mine.map((x) =>
        row(`d${x.tid}`, 'terminal', m.list.nameOf(x), () => m.open(x.tid), <Meta row={m.list.rowOf(x)} />),
      )}
      {m.cmds.map((x) =>
        row(
          `t${x.id}`,
          x.relay ? 'logIn' : 'terminal',
          t(...x.title),
          () => m.openCmd(x.id),
          x.code !== undefined ? (
            <span className={x.code ? 'err' : 'meta'}>{t('shell.exit', { code: x.code })}</span>
          ) : (
            x.host !== m.host && <span className="meta">{x.host}</span>
          ),
        ),
      )}
    </div>
  )
}

// nav: the sidebar's toggle, where it is a drawer.
export function HostTermPages({ m, nav }: { m: HostTerms; nav?: ReactNode }) {
  const page = (pane: string, name: string, host: string, act: string, close: () => void, body: ReactNode) => (
    <section
      key={pane}
      className="work"
      hidden={m.on !== pane}
    >
      <header
        className="topbar"
        data-tauri-drag-region
      >
        <div className="hrow gap-2">
          {nav}
          <div className="hrow gap-3 items-baseline">
            <h1 className="title trunc">{name}</h1>
            <span className="xs muted">{host}</span>
          </div>
        </div>
        <button
          type="button"
          className="btn sm"
          onClick={close}
        >
          {act}
        </button>
      </header>
      <div className="pane-body">
        <Boundary close={close}>{body}</Boundary>
      </div>
    </section>
  )
  const d = { ...m.list, seen: m.seen }
  return (
    <>
      {m.list.terms
        .filter((x) => x.opened && terminals())
        .map((x) =>
          page(
            `d${x.tid}`,
            m.list.nameOf(x),
            x.host,
            t(x.ended ? 'settings.close' : 'term.end'),
            () => m.list.close(x),
            termPane(x, m.on === `d${x.tid}`, { client: m.client, d }).render(),
          ),
        )}
      {m.cmds.map((x) =>
        page(
          `t${x.id}`,
          t(...x.title),
          x.host,
          t('settings.close'),
          () => m.closeTab(x.id),
          <>
            {commandPane(x, m.on === `t${x.id}`, m)}
            {tabNote(x)}
          </>,
        ),
      )}
      {m.ask && (
        <ConfirmDialog
          text={t('term.endAsk', { name: m.ask.name })}
          label={t('term.end')}
          act={m.ask.end}
          close={() => m.setAsk(null)}
        />
      )}
    </>
  )
}
