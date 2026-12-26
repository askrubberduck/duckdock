/** @jsxImportSource react */
// The rail's automations: the page's row with how many need the human, then the next ones.
import type { Automations } from '../client/automation-reads.ts'
import { autoNeeds, type AutoRow } from '../client/automations.ts'
import { useSlowTick } from '../client/clock.ts'
import { span } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { AutomationId } from '../protocol.ts'
import { AutoDot } from './automations.tsx'
import { pageRow, pressKeys } from './side-row.tsx'

const SHOWN = 4
// Those that need the human first, then by when they run next.
const nextUp = (rows: readonly AutoRow[]) =>
  rows
    .filter((r) => autoNeeds(r) || r.next)
    .toSorted((a, b) => Number(autoNeeds(b)) - Number(autoNeeds(a)) || (a.next ?? 0) - (b.next ?? 0))
    .slice(0, SHOWN)

export type RailAutos = { rows: Automations['rows']; on: boolean; id?: AutomationId; open: (id?: AutomationId) => void }
export function SideAutomations({ rows, on, id, open }: RailAutos) {
  useSlowTick()
  const needs = rows?.filter(autoNeeds).length ?? 0
  return (
    <div className="rail-group">
      {pageRow(
        'clock',
        t('auto.title'),
        { on: on && !id, open: () => open() },
        needs > 0 && <span className="badge-need">{needs}</span>,
      )}
      {nextUp(rows ?? []).map((r) => {
        const go = () => open(r.a.id),
          need = autoNeeds(r)
        return (
          <div
            key={r.a.id}
            className={`nav-it ws${on && id === r.a.id ? ' on' : ''}${need ? ' unread' : ''}${r.state === 'wait' ? ' mk-input' : ''}`}
            title={`${r.a.name} · ${t(`auto.state.${r.state}`)}`}
            onClick={go}
            {...pressKeys(go)}
          >
            <span className="lead">
              <AutoDot k={r.state} />
              <span className="trunc">{r.a.name}</span>
            </span>
            {!need && r.next && <span className="meta">{span(Math.max(60_000, r.next - Date.now()), ' ')}</span>}
          </div>
        )
      })}
    </div>
  )
}
