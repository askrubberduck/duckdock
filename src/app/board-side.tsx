/** @jsxImportSource react */
// The board's list beside its feed (sideOf): the project stream, the channels, the archive, the chats, Hidden when a
// post is hidden. Each is a view of the one feed. Muted labels sit last; a click unmutes one.
import type { CSSProperties, ReactNode } from 'react'

import { chatViewName, feedScopes, scopeOf, viewKey, type BoardFilter, type sideOf } from '../client/board.ts'
import { memberLook } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { ProjectId } from '../protocol.ts'
import { DuckMark } from './board-post.tsx'
import { scopeMenu } from './items/board.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

type SideModel = {
  side: ReturnType<typeof sideOf>
  f: BoardFilter
  name: string
  archOpen: boolean
}
export type SideActions = {
  pick: (f: BoardFilter) => void
  setArchOpen: (on: boolean) => void
  unmute: (key: string) => void
}

export function boardSide({ side, f, name, archOpen }: SideModel, { pick, setArchOpen, unmute }: SideActions) {
  const on = viewKey(f)
  const current = (x: BoardFilter) => viewKey(x) === on
  const row = (x: BoardFilter, glyph: ReactNode, title: string, n?: number, cls = '', err = true, hint?: string) => (
    <button
      key={viewKey(x)}
      type="button"
      title={hint}
      className={`nav-it${current(x) ? ' on' : ''}${n ? ' strong' : ''}${cls}`}
      aria-current={current(x)}
      onClick={() => pick(x)}
    >
      <span className="lead">
        {glyph != null && <span className="ic-slot">{glyph}</span>}
        <span className="trunc">{title}</span>
        {cls.includes('reads') && (
          <span className="faint">
            <Icon
              name="eye"
              size={12}
            />
          </span>
        )}
      </span>
      {!!n && <span className={err ? 'badge-need' : 'meta'}>{n}</span>}
    </button>
  )
  // a folded section's head: its count, its chevron
  const fold = (open: boolean, set: (on: boolean) => void, text: string) => (
    <button
      type="button"
      className="nav-it"
      aria-expanded={open}
      onClick={() => set(!open)}
    >
      <span className="lead muted">
        <Icon
          name={open ? 'chevronDown' : 'chevronRight'}
          size={11}
        />
        {text}
      </span>
    </button>
  )
  return (
    <nav
      className="rail"
      aria-label={t('board.views')}
    >
      <div className="topbar">
        <span className="strong">{t('board.title')}</span>
      </div>
      <div className="rail-scroll">
        <div className="rail-group">{row({ k: 'all' }, null, name)}</div>
        {(side.channels.length > 0 || side.archived.length > 0) && (
          <div className="rail-group">
            {side.channels.length > 0 && <div className="rail-lbl">{t('board.channels')}</div>}
            {side.channels.map((c) =>
              row(
                { k: 'channel', id: c.id },
                <Icon
                  name="lock"
                  size={12}
                />,
                c.name,
                c.unread,
                c.human === 'in' ? '' : ' reads',
              ),
            )}
            {side.archived.length > 0
              && fold(archOpen, setArchOpen, t('board.channelArchive', { n: side.archived.length }))}
            {archOpen
              && side.archived.map((c) =>
                row(
                  { k: 'channel', id: c.id },
                  <Icon
                    name="archive"
                    size={12}
                  />,
                  c.name,
                  undefined,
                  ' mute',
                ),
              )}
          </div>
        )}
        {side.chats.length > 0 && (
          <div className="rail-group">
            <div className="rail-lbl">{t('board.chats')}</div>
            {side.chats.map((c) =>
              row(
                { k: 'chat', id: c.id },
                <DuckMark
                  s={c}
                  small
                />,
                chatViewName(c),
                c.unread,
                memberLook(c.status).cls + (c.feedOff ? ' mute' : ''),
                false,
                c.feedOff && t('board.outOf', { why: t(`board.off.${c.feedOff}`) }),
              ),
            )}
          </div>
        )}
        {side.hidden > 0 && (
          <div className="rail-group">{row({ k: 'hidden' }, null, t('board.hidden'), 0, ' mute', false)}</div>
        )}
        {side.muted.length > 0 && (
          <div className="rail-group">
            {side.muted.map((key) => (
              <button
                key={`m:${key}`}
                type="button"
                title={t('board.unmuteLabel')}
                className="nav-it mute"
                onClick={() => unmute(key)}
              >
                <span className="lead">
                  <span className="trunc">{key}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </nav>
  )
}

// The crumb's switch (DD-239): All projects, or one project's feed; a project's colour as the factory's lanes.
export type FeedGo = (o: { host: string; project: ProjectId; all?: true }) => void
const pcOf = (n: number) => ({ '--pc': `var(--series-${(n % 8) + 1})` }) as CSSProperties
export const dot = (n: number) => (
  <i
    className="pc"
    style={pcOf(n)}
  />
)

// The crumb's switch: All projects or one project's feed.
export function ScopeSwitch({
  host,
  project,
  all,
  go,
}: {
  host: string
  project: ProjectId
  all?: boolean
  go: FeedGo
}) {
  const scopes = feedScopes(state.hosts, { host, project }),
    cur = all ? undefined : scopeOf(scopes, host, project)
  return (
    <MenuButton
      className="chip hstack gap-1"
      label={t('board.pickProject')}
      items={() =>
        scopeMenu(
          { scopes, on: cur?.key ?? (all ? null : '') },
          { pick: (s) => go(s ? { host: s.host, project: s.project } : { host, project, all: true }), dot },
        )
      }
    >
      {cur && dot(cur.n)}
      {cur?.name ?? (all ? t('board.allProjects') : project)}
      <Icon
        name="chevronDown"
        size={11}
      />
    </MenuButton>
  )
}
