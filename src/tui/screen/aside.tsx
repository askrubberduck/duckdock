// The open chat's /btw cards over its composer, as the app's (panes/aside.tsx): the older asides a row each, the
// newest open with its question, the tail of hostd's reply (Session.reply) and its tip. A bare /btw gives its keys.
import { asidesOf, key, type Key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Session, SessionId } from '../../protocol.ts'
import { cut } from '../keys.ts'
import { C, Elapsed } from '../views.tsx'

const REPLY_ROWS = 3 // ponytail: the reply's last lines only; o opens it whole
const OLDER_ROWS = 2

const running = (s: Session) => s.status === 'working' || s.status === 'needs-approval'

type Line = { k: string; fg: string; text: string; from?: number }
// The card's lines, each one row of the strip; to: the aside the composer's follow-up goes to (asideTo).
export function asideLines(host: HostState, parent: SessionId, w: number, to: Key | null): Line[] {
  const all = asidesOf(host, parent),
    s = all.at(-1)
  if (!s) return []
  const from = (x: Session) => (running(x) && x.activeAt !== undefined ? x.activeAt : undefined)
  const older = all.slice(0, -1).slice(-OLDER_ROWS)
  const reply = (s.reply?.text ?? '')
    .split('\n')
    .filter((l) => l.trim())
    .slice(-REPLY_ROWS)
  return [
    ...older.map((x) => ({ k: x.id, fg: C.dim, text: cut(`┃ ⑂ ${x.title.trim() || x.id}`, w - 8), from: from(x) })),
    { k: 'head', fg: C.text, text: cut(`┃ ⑂ ${t('btw.title')} · ${s.agent}`, w - 8), from: from(s) },
    { k: 'q', fg: C.dim, text: cut(`┃ ${s.title.trim() || s.id}`, w) },
    ...reply.map((l, i) => ({ k: `r${i}`, fg: C.text, text: cut(`┃ ${l}`, w) })),
    { k: 'tip', fg: C.dim, text: cut(`┃ ${t('btw.tip')} /btw`, w) },
    ...(to === key(host.name, s.id) ? [{ k: 'to', fg: C.warn, text: cut(t('tui.btwTo'), w) }] : []),
  ]
}

export const asideRows = (ls: Line[]) =>
  ls.map((l) => (
    <text
      key={l.k}
      height={1}
      flexShrink={0}
      wrapMode="none"
      fg={l.fg}
    >
      {l.text}
      {l.from !== undefined && (
        <span fg={C.accent}>
          {'  '}
          <Elapsed from={l.from} />
        </span>
      )}
    </text>
  ))
