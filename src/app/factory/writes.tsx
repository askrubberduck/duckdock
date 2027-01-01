/** @jsxImportSource react */
// The rows of a tracker's write batch that the human applies or leaves out.
import { writeEditOf, writeText } from '../../client/chat/tools.ts'
import { flipId } from '../../client/factory/gate.ts'
import { t, tn } from '../../i18n/index.ts'
import type { FactoryItem } from '../../protocol.ts'
import { DiffLines } from '../chat/cards.tsx'

// Each row its op, its ticket and parts, an edit's
// diff against the ticket as proposed, any other agent text quoted as untrusted; checked unless the human unchecked it,
// a row changed in the tracker since its proposal unchecked unless the human checks it (applied to the ticket as it is now).
export function WriteRows({
  ws,
  off,
  toggle,
}: {
  ws: NonNullable<FactoryItem['writes']>
  off: number[]
  toggle: (n: number) => void
}) {
  return (
    <div data-writes>
      {ws.map((w, n) => {
        const ed = writeEditOf(w),
          x = writeText(w),
          id = flipId(w, n)
        return (
          <div
            key={n}
            className="crit"
            data-row={n}
            data-changed={w.changed ? '' : undefined}
          >
            <span className="meta">{n + 1}</span>
            <b className="mono">{w.op}</b>
            <div className={`vstack gap-1 grow${w.changed ? ' muted' : ''}`}>
              <span className="mono">{x.target}</span>
              {ed ? (
                <>
                  {ed.title !== undefined && <div>{t('ap.ticketTitle', { was: ed.was, now: ed.title })}</div>}
                  {ed.body && <DiffLines ch={ed.body} />}
                  {ed.folded > 0 && <div className="muted">{tn('ap.ticketFolded', ed.folded)}</div>}
                </>
              ) : (
                x.text && (
                  <>
                    <span className="meta warn">{t('factory.writes.untrusted')}</span>
                    <div className="output">
                      <pre>{x.text}</pre>
                    </div>
                  </>
                )
              )}
              <div className="muted">{w.changed ? t('factory.writes.changed') : w.why}</div>
            </div>
            <input
              className="cb"
              type="checkbox"
              aria-label={t('factory.writes.row', { n: n + 1 })}
              checked={!w.changed !== off.includes(id)}
              onChange={() => toggle(id)}
            />
          </div>
        )
      })}
    </div>
  )
}
