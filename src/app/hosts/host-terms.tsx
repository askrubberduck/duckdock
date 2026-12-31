/** @jsxImportSource react */
// The sidebar's Terminals: the spaces of every host's own terminals, each a row (hooks/use-spaces.ts), and the hosts'
// running commands; and the page of the one picked, in place of the chat (space-page.tsx, or a command's). An opened one
// stays mounted behind other pages: an unmounted command is a killed one.
import { type DragEvent, type ReactNode, useState } from 'react'

import { useTick } from '../../client/clock.ts'
import { panesOf } from '../../client/layout.ts'
import { programWord, type Said as Word, termRuns } from '../../client/look.ts'
import { type SpaceRow, urgent } from '../../client/spaces.ts'
import { ago } from '../../client/time.ts'
import { t, tn } from '../../i18n/index.ts'
import type { HostTerm } from '../../protocol.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import { spaceMenu } from '../items/spaces.ts'
import { dragTab } from '../layout/split.tsx'
import type { MenuOn } from '../overlay.ts'
import { tabNote } from '../panes/chat.tsx'
import { commandPane } from '../panes/registry.tsx'
import { terminals } from '../shared-prefs.ts'
import { Rename } from '../sidebar/row.tsx'
import { Said } from '../term/calls.tsx'
import { Icon } from '../ui/icons.tsx'
import { Boundary, IconButton } from '../ui/ui.tsx'
import { QuickTerm } from './quick-term.tsx'
import { SpacePage } from './space-page.tsx'

// A terminal's row's end: its program's own word, else that it runs, else how long ago it printed.
function Meta({ row, said }: { row?: HostTerm; said?: Word }) {
  useTick(!!row && !termRuns(row), true)
  if (!row) return null
  if (programWord(said))
    return (
      <Said
        s={said}
        className="meta"
      />
    )
  return <span className="meta">{termRuns(row) ? t('dock.busy') : ago(Date.now() - row.at)}</span>
}

// Where on a row the pointer drags: its upper or lower quarter, between it and the next; else on it.
const zoneOf = (e: DragEvent) => {
  const r = e.currentTarget.getBoundingClientRect(),
    y = (e.clientY - r.top) / r.height
  return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'on'
}

// menuOn: none on a phone's drawer that has no right click; its page has the menu.
export function SideTerms({ m, menuOn }: { m: Spaces; menuOn: MenuOn }) {
  const [over, setOver] = useState<{ id: string; z: ReturnType<typeof zoneOf> } | null>(null)
  if (!terminals() || !m.host) return null
  const { drag, acts } = m
  const at = drag.on && over
  const space = (r: SpaceRow, i: number) => {
    const panes = panesOf(r.tree),
      [one, more] = panes,
      k = m.rowKey(r.id),
      hosts = m.hostsOf(r)
    if (m.renaming === k)
      return (
        <Rename
          key={r.id}
          value={m.rowName(r)}
          label={t(more ? 'space.rename' : 'term.rename')}
          done={() => m.setRenaming(null)}
          save={async (v) => acts.renameRow(r, v)}
        />
      )
    const away = panes.some(m.offline)
    const z = at && at.id === r.id && (at.z !== 'on' || drag.canJoin(r)) ? at.z : undefined
    return (
      <button
        key={r.id}
        type="button"
        className={`nav-it space${m.row?.id === r.id || z === 'on' ? ' on' : ''}${z === 'before' ? ' drop-t' : z === 'after' ? ' drop-b' : ''}`}
        onClick={() => acts.open(panes.find((p) => m.shown.includes(p)) ?? one!)}
        onDoubleClick={() => m.setRenaming(k)}
        {...menuOn(() =>
          spaceMenu(
            r,
            { at: i, of: m.rows.length },
            {
              close: acts.close,
              rename: () => m.setRenaming(k),
              endAll: () => acts.closeAll(r),
              order: (to) => acts.order(r, to),
            },
          ),
        )}
        {...dragTab(k, drag.drag)}
        onDragOver={(e) => {
          if (!drag.on) return
          const now = zoneOf(e)
          if (now !== 'on' || drag.canJoin(r)) e.preventDefault()
          if (over?.id !== r.id || over.z !== now) setOver({ id: r.id, z: now })
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(null)
          const now = zoneOf(e)
          if (now === 'on') drag.join(r)
          else drag.order(now === 'before' ? i : i + 1)
        }}
      >
        <span className="lead">
          <span className="ic-slot">
            <Icon
              name={more ? 'layers' : 'terminal'}
              size={14}
            />
          </span>
          {more ? (
            <span className="space-name">
              <span className="trunc">{m.rowName(r)}</span>
              <span className="meta trunc">{`${tn('space.count', panes.length)} · ${hosts.join(', ')}`}</span>
            </span>
          ) : (
            <span className="trunc">{m.rowName(r)}</span>
          )}
        </span>
        {!more && hosts[0] !== m.host && <span className="meta">{hosts[0]}</span>}
        {away ? (
          <span className="meta">{t('space.away')}</span>
        ) : more ? (
          <Said
            s={urgent(panes.map(m.said))}
            className="meta"
          />
        ) : (
          <Meta
            row={m.term(one!)}
            said={m.said(one!)}
          />
        )}
      </button>
    )
  }
  return (
    <div className="rail-group">
      <div
        className="spread"
        onDragOver={(e) => drag.on && e.preventDefault()}
        onDrop={(e) => drag.on && (e.preventDefault(), drag.order(0))}
      >
        <span className="rail-lbl">{t('dock.terms')}</span>
        <div className="hrow">
          {m.quick && !m.quick.open && (
            <Said
              s={m.said(m.quick.pane)}
              className="meta"
            />
          )}
          <IconButton
            icon="zap"
            label={t('cmd.quickTerm')}
            aria-pressed={!!m.quick?.open}
            disabled={!m.up && !m.quick}
            onClick={acts.quick}
          />
          <IconButton
            icon="plus"
            label={t('cmd.hostShell', { host: m.host })}
            disabled={!m.up}
            onClick={() => void m.add()}
          />
        </div>
      </div>
      {m.rows.map(space)}
      {m.cmds.map((x) => (
        <button
          key={x.id}
          type="button"
          className={`nav-it space${m.on === `t${x.id}` ? ' on' : ''}`}
          onClick={() => m.openCmd(x.id)}
        >
          <span className="lead">
            <span className="ic-slot">
              <Icon
                name={x.relay ? 'logIn' : 'terminal'}
                size={14}
              />
            </span>
            <span className="trunc">{t(...x.title)}</span>
          </span>
          {x.code !== undefined ? (
            <span className={x.code ? 'err' : 'meta'}>{t('shell.exit', { code: x.code })}</span>
          ) : (
            x.host !== m.host && <span className="meta">{x.host}</span>
          )}
        </button>
      ))}
    </div>
  )
}

// nav: the sidebar's toggle, where it is a drawer.
export function HostTermPages({
  m,
  nav,
  phone,
  menuOn,
}: {
  m: Spaces
  nav?: ReactNode
  phone: boolean
  menuOn: MenuOn
}) {
  return (
    <>
      <SpacePage
        m={m}
        nav={nav}
        phone={phone}
        menuOn={menuOn}
      />
      {m.quick?.open && <QuickTerm m={m} />}
      {m.cmds.map((x) => {
        const pane = `t${x.id}`,
          close = () => m.closeTab(x.id)
        return (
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
                  <h1 className="title trunc">{t(...x.title)}</h1>
                  <span className="xs muted">{x.host}</span>
                </div>
              </div>
              <button
                type="button"
                className="btn sm"
                onClick={close}
              >
                {t('settings.close')}
              </button>
            </header>
            <div className="pane-body">
              <Boundary close={close}>
                {commandPane(x, m.on === pane, m)}
                {tabNote(x)}
              </Boundary>
            </div>
          </section>
        )
      })}
    </>
  )
}
