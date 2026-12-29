/** @jsxImportSource react */
// Sidebar row widgets: marks, the workspace peek, keyboard press, inline rename, a page row.
import type { ReactNode } from 'react'

import { inText } from '../client/automation-when.ts'
import { autoNeeds, type AutoRow } from '../client/automations.ts'
import { useSlowTick } from '../client/clock.ts'
import type { ForemanRow } from '../client/foremen.ts'
import { botDot, botEnd, botNeeds, type HelperRow } from '../client/helpers.ts'
import { agentName } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { urgentChat } from '../client/sidebar.ts'
import {
  ago,
  chatMark,
  key,
  marksOf,
  setupText,
  ticketOf,
  wsActive,
  wsLabel,
  type Ask,
  type Mark,
} from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { type PullRequest, type Session, type Workspace } from '../protocol.ts'
import { useRow } from './hooks/use-slice.ts'
import { MarkGlyph } from './marks.tsx'
import { TicketBadge } from './panel-ticket.tsx'
import { PrBadge } from './pr-parts.tsx'
import { shelf } from './shared.ts'
import { Icon, type IconName } from './ui/icons.tsx'
import { MenuButton, type MenuItems, Popover } from './ui/menu.tsx'
import { IconButton, Stat } from './ui/ui.tsx'

// An aggregate's marks (store.ts marksOf) as MarkGlyph's props.
export const marked = (x: { mark?: Mark; ask?: Ask }) => ({ m: x.mark, ask: x.ask })
export const UnreadBadge = ({ n }: { n: number }) => (
  <span
    className="badge"
    title={tn('mark.unreadN', n)}
    aria-label={tn('mark.unreadN', n)}
  >
    {n}
  </span>
)
// The most urgent mark of these chats (on one host or several), and how many are unread.
export const Marks = ({ on }: { on: { host: string; sessions: Session[] }[] }) => {
  const { mark: m, unread, ask } = marksOf(on, shelf().chatPins)
  return m ? (
    <>
      <MarkGlyph
        m={m}
        n={unread}
        ask={ask}
      />
      {unread ? <UnreadBadge n={unread} /> : null}
    </>
  ) : null
}
// A workspace row's hover card, right of the row: its full name (the row truncates it; skipped when it is the branch),
// branch with its PR and diff, its most urgent chat in words, agent, age, its ticket, its setup while it runs or after it
// failed (the row shows only an icon), and that chat's last reply lines when its
// events are already loaded (never read for this).
export function WsPeek({
  h,
  w,
  pr,
  at,
  close,
}: {
  h: HostState
  w: Workspace
  pr?: PullRequest
  at: DOMRect
  close: () => void
}) {
  const s = urgentChat(
    h.name,
    h.sessions.filter((x) => x.workspace.id === w.id),
  )
  const m = s && chatMark(h.name, s),
    d = w.diff,
    active = wsActive(h, w),
    branch = w.branch ?? w.dir,
    label = wsLabel(w)
  const tk = ticketOf(h.projects.find((p) => p.id === w.projectId)?.approvedOrigin, w.ticket)
  const line = (useRow(s && key(h.name, s.id)) ?? s)?.said // its last line, from its row now (row:k)
  return (
    <Popover
      id="ws-peek"
      role="tooltip"
      className="ws-peek"
      anchor={at}
      side="right"
      focus={false}
      close={close}
    >
      {label !== branch && <div className="peek-name">{label}</div>}
      <div className="peek-head">
        <span className="branch trunc">{branch}</span>
        {pr && <PrBadge pr={pr} />}
        {d && (d.added || d.removed) ? (
          <Stat
            className="meta"
            add={d.added}
            del={d.removed}
          />
        ) : null}
      </div>
      {(s || tk) && (
        <div className="peek-head">
          {s && (
            <span>
              {m ? t(`mark.${m}`) : t(`status.${s.status}`)} · {agentName(s.agent)}
              {active ? ` · ${ago(Date.now() - active)}` : ''}
            </span>
          )}
          {tk && <TicketBadge x={tk} />}
        </div>
      )}
      {w.setup && w.setup.state !== 'ok' && (
        <div className={w.setup.state === 'failed' ? 'err' : 'muted'}>
          {t('dock.setup')}: {setupText(w.setup)}
        </div>
      )}
      {line && <div className="peek-line">{line}</div>}
    </Popover>
  )
}
// Keyboard for a role=button element: Enter and Space press it.
export const pressKeys = (press: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onKeyDown: (e: React.KeyboardEvent) =>
    e.target === e.currentTarget
    && (e.key === 'Enter' || e.key === ' ')
    && (e.preventDefault(), e.stopPropagation(), press()),
})
// Inline rename (double-click, or Rename… in the row's menu): Enter or leaving saves a changed value, Esc keeps it.
export function Rename({
  value,
  label,
  save,
  done,
}: {
  value: string
  label: string
  save: (v: string) => Promise<unknown>
  done: () => void
}) {
  return (
    <input
      className="input rename"
      autoFocus
      defaultValue={value}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') (e.preventDefault(), (e.currentTarget.value = value), e.currentTarget.blur())
      }}
      onBlur={(e) => {
        const v = e.currentTarget.value.trim()
        done()
        if (v && v !== value) void run(save(v))
      }}
    />
  )
}

// The foreman of each host first, then the bots: each one's conversation, and + for a new bot.
// on: whose page is open, a bot's as its host/id; add: a new one's menu, none on a paired device; null: off in the Labs.
export type BotGroup = {
  foremen: { rows: readonly ForemanRow[]; on: string | null; open: (host: string) => void } | null
  bots: { rows: readonly HelperRow[]; on: string | null; open: (r: HelperRow) => void; add: MenuItems } | null
}
export function BotRows({ foremen, bots }: BotGroup) {
  const label = t('helper.new'),
    [first, ...more] = bots?.add ?? []
  const row = (k: string, on: boolean, open: () => void, dot: string, name: string, end: ReactNode) => (
    <div
      key={k}
      className={`nav-it${on ? ' on' : ''}`}
      onClick={open}
      {...pressKeys(open)}
    >
      <span className="lead">
        <span className="ic-slot">
          <span className={`dot ${dot}`} />
        </span>
        <span className="trunc">{name}</span>
      </span>
      {end}
    </div>
  )
  const need = (n: number) => n > 0 && <span className="badge-need">{n}</span>
  return (
    <div
      className="rail-group"
      role="group"
      aria-label={t('helper.title')}
    >
      <div className="rail-lbl rail-add">
        <span className="grow">{t('helper.title')}</span>
        {more.length ? (
          <MenuButton
            className="icon-btn"
            label={label}
            items={() => bots!.add}
          >
            <Icon name="plus" />
          </MenuButton>
        ) : (
          first && (
            <IconButton
              icon="plus"
              label={label}
              onClick={() => 'act' in first && first.act?.()}
            />
          )
        )}
      </div>
      {foremen?.rows.map((r) =>
        row(
          `foreman/${r.host}`,
          r.host === foremen.on,
          () => foremen.open(r.host),
          r.needs ? 'warn' : '',
          t('foreman.name'),
          <>
            {foremen.rows.length > 1 && <span className="meta">{r.host}</span>}
            {need(r.needs)}
          </>,
        ),
      )}
      {bots?.rows.map((r) => {
        const k = `${r.host}/${r.x.id}`
        return row(
          k,
          k === bots.on,
          () => bots.open(r),
          botDot(r),
          r.x.name,
          need(botNeeds(r)) || <span className="meta">{botEnd(r)}</span>,
        )
      })}
    </div>
  )
}

// The Automations row's end: how many need the human, else when the next one runs.
export function AutoEnd({ rows }: { rows: readonly AutoRow[] }) {
  useSlowTick()
  const needs = rows.filter(autoNeeds).length,
    next = Math.min(...rows.map((r) => r.next ?? Infinity))
  if (needs) return <span className="badge-need">{needs}</span>
  return next < Infinity ? <span className="meta">{inText(next)}</span> : null
}

// The row of a page for every project: Work, Factory, Automations, Feed. Called, not mounted: the Sidebar's tree holds it.
export const pageRow = (
  icon: IconName,
  label: string,
  { on, open }: { on: boolean; open: () => void },
  end: React.ReactNode,
) => (
  <div
    className={`nav-it${on ? ' on' : ''}`}
    onClick={open}
    {...pressKeys(open)}
  >
    <span className="lead">
      <span className="ic-slot">
        <Icon
          name={icon}
          size={14}
        />
      </span>
      <span className="trunc">{label}</span>
    </span>
    {end}
  </div>
)
