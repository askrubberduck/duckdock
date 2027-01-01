/** @jsxImportSource react */
// The shelf of the chats that the human put away: the snoozed ones under Needs you, the done ones over the archive.
import { untilText } from '../../client/away.ts'
import type { AwayRow } from '../../client/sidebar.ts'
import { key } from '../../client/store.ts'
import { ago } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import { MarkGlyph } from '../marks.tsx'
import { prefs, setPrefs } from '../prefs.ts'
import { Chev } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'
import { pressKeys } from './row.tsx'
import type { SideActions } from './sidebar.tsx'

type Shelf = { rows: AwayRow[]; chatKey?: string | null; a: Pick<SideActions, 'away' | 'pickChat' | 'menuOn' | 'dots'> }

function Fold({ open, label, press }: { open: boolean; label: string; press: () => void }) {
  return (
    <div
      className="nav-it muted"
      onClick={press}
      {...pressKeys(press)}
      aria-expanded={open}
    >
      <span className="lead">
        <Chev />
        <span className="trunc">{label}</span>
      </span>
    </div>
  )
}

function Row({ x: { h, p, s, away }, chatKey, a }: { x: AwayRow } & Omit<Shelf, 'rows'>) {
  const k = key(h.name, s.id),
    title = s.title.replace(/\s+/g, ' ').trim() || s.id,
    put = a.away.ofChat(h, s),
    pick = () => a.pickChat(h.name, s),
    menu = () => a.away.items(h, put)
  return (
    <div
      className={`nav-it indent ws away${k === chatKey ? ' on' : ''}${h.connected ? '' : ' off'}`}
      onClick={pick}
      {...pressKeys(pick)}
      {...a.menuOn(menu)}
      title={`${title}\n${h.name} · ${p.name}`}
    >
      <span className="lead grow">
        <MarkGlyph ring={false} />
        <span className="trunc muted">{title}</span>
      </span>
      <span className="ws-end">
        {away.until === undefined ? (
          <span className="meta trunc">{p.name}</span>
        ) : (
          <span className="meta">{untilText(away.until)}</span>
        )}
        <span className="ws-acts">
          {away.until === undefined ? (
            <span className="meta">{ago(Date.now() - away.at)}</span>
          ) : (
            h.connected && (
              <IconButton
                icon="clock"
                label={t('away.change')}
                onClick={(e) => (e.stopPropagation(), a.away.snooze(e.currentTarget.getBoundingClientRect(), put))}
              />
            )
          )}
          {h.connected && (
            <IconButton
              icon="undo"
              label={t('away.back')}
              onClick={(e) => (e.stopPropagation(), void a.away.back(h.name, s))}
            />
          )}
          {a.dots(menu)}
        </span>
      </span>
    </div>
  )
}

export function SideSnoozed({ rows, ...o }: Shelf) {
  if (!rows.length) return null
  const open = prefs().laterOpen !== false
  return (
    <>
      <Fold
        open={open}
        label={t('away.laterN', { n: rows.length })}
        press={() => setPrefs({ laterOpen: !open })}
      />
      {open
        && rows.map((x) => (
          <Row
            key={x.s.id}
            x={x}
            {...o}
          />
        ))}
    </>
  )
}

export function SideDone({ rows, ...o }: Shelf) {
  if (!rows.length) return null
  const open = !!prefs().doneOpen
  return (
    <div className="project archived">
      <Fold
        open={open}
        label={t('away.doneN', { n: rows.length })}
        press={() => setPrefs({ doneOpen: !open })}
      />
      {open
        && rows.map((x) => (
          <Row
            key={x.s.id}
            x={x}
            {...o}
          />
        ))}
    </div>
  )
}
