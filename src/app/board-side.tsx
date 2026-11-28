/** @jsxImportSource react */
// The board's list beside its feed (sideOf): @you, All, No label, the labels in work by freshness (muted ones pale, last),
// Done folded, the project's chats. Each is a view of the one feed; its unread count is per view.
import type { CSSProperties, MouseEvent, ReactNode } from 'react'

import { feedScopes, scopeOf, viewKey, type BoardFilter, type BoardLabel, type sideOf } from '../client/board.ts'
import { duckLabel } from '../client/ducks.ts'
import { FACTORY_LOOK } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { ProjectId } from '../protocol.ts'
import { DuckMark } from './board-post.tsx'
import { scopeMenu } from './items/board.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

export type SideModel = { side: ReturnType<typeof sideOf>; f: BoardFilter; doneOpen: boolean; archOpen: boolean }
export type SideActions = {
  pick: (f: BoardFilter) => void
  menu: (l: BoardLabel, e: MouseEvent) => void
  setDoneOpen: (on: boolean) => void
  setArchOpen: (on: boolean) => void
}

export function boardSide(
  { side, f, doneOpen, archOpen }: SideModel,
  { pick, menu, setDoneOpen, setArchOpen }: SideActions,
) {
  const on = viewKey(f)
  const row = (x: BoardFilter, glyph: ReactNode, name: string, n?: number, cls = '', badge = true, title?: string) => (
    <button
      key={viewKey(x)}
      type="button"
      title={title}
      className={`bd-it${viewKey(x) === on ? ' sel' : ''}${n && badge ? ' un' : ''}${cls}`}
      aria-current={viewKey(x) === on}
      onClick={() => pick(x)}
      onContextMenu={(e) => {
        if (x.k !== 'ticket') return
        e.preventDefault()
        const l = [...side.labels, ...side.done].find((y) => y.key === x.key)
        if (l) menu(l, e)
      }}
    >
      <span className="ic">{glyph}</span>
      <span className="nm trunc">{name}</span>
      {!!n && <span className={badge ? 'b' : 'n'}>{n}</span>}
    </button>
  )
  const label = (l: BoardLabel) =>
    row(
      { k: 'ticket', key: l.key },
      l.state ? <i className={`st ${FACTORY_LOOK[l.state].role}`}>{FACTORY_LOOK[l.state].glyph}</i> : '#',
      l.title ? `${l.key} ${l.title}` : l.key,
      l.muted ? undefined : l.unread,
      l.muted ? ' mute' : '',
    )
  return (
    <nav
      className="bd-list"
      aria-label={t('board.views')}
    >
      {row({ k: 'you' }, '⚑', t('board.you'), side.you)}
      {row({ k: 'all' }, '≡', t('board.all'))}
      {row({ k: 'none' }, '∅', t('board.none'), side.none, '', false)}
      {side.channels.length > 0 && <div className="bd-sec">{t('board.channels')}</div>}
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
      {side.archived.length > 0 && (
        <button
          type="button"
          className="bd-sec link"
          aria-expanded={archOpen}
          onClick={() => setArchOpen(!archOpen)}
        >
          <Icon
            name={archOpen ? 'chevronDown' : 'chevronRight'}
            size={11}
          />
          {t('board.channelArchive', { n: side.archived.length })}
        </button>
      )}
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
      {side.labels.length > 0 && <div className="bd-sec">{t('board.labels')}</div>}
      {side.labels.map(label)}
      {side.done.length > 0 && (
        <button
          type="button"
          className="bd-sec link"
          aria-expanded={doneOpen}
          onClick={() => setDoneOpen(!doneOpen)}
        >
          <Icon
            name={doneOpen ? 'chevronDown' : 'chevronRight'}
            size={11}
          />
          {t('board.done', { n: side.done.length })}
        </button>
      )}
      {doneOpen && side.done.map(label)}
      {side.chats.length > 0 && <div className="bd-sec">{t('board.chats')}</div>}
      {side.chats.map((c) =>
        row(
          { k: 'chat', id: c.id },
          <DuckMark
            s={c}
            small
          />,
          `${c.handle ? duckLabel(c.handle) : c.id} · ${c.title}`,
          c.unread,
          c.feedOff ? ' mute' : c.status === 'working' ? ' live' : c.status === 'needs-approval' ? ' wait' : '',
          true,
          c.feedOff && t('board.outOf', { why: t(`board.off.${c.feedOff}`) }),
        ),
      )}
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
      className="chip sm bd-sw"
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
