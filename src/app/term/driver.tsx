/** @jsxImportSource react */
// A terminal that a chat's agent types in (HostTerm.agent): whose it is, on its tab, and the way back to the human. Its
// container too (HostTerm.box), after the human took it as well.
import { isAgent } from '../../agents.ts'
import { agentName, termPlace } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { readTerms } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type HostTerm, isKind, type Session, type SessionId } from '../../protocol.ts'
import { AgentGlyph, Icon } from '../ui/icons.tsx'

// None once that chat is archived: nobody types there.
export const driverOf = (host: string, row: HostTerm | undefined): Session | undefined =>
  row?.agent
    ? state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === row.agent && !s.archivedAt)
    : undefined
// session: none, the human takes it back.
export const giveTerm = (call: Client['call'], host: string, row: HostTerm, session?: SessionId) =>
  call(host, 'term.give', { workspace: row.workspace!, n: row.n, ...(session && { session }) })
    .then(() => readTerms(call, host))
    .catch((e) => notify(isKind(e, 'unknown_method') ? t('term.old', { host }) : e))

// In place of a tab's terminal icon.
export const DriverMark = ({ s }: { s: Session }) =>
  isAgent(s.agent) ? (
    <AgentGlyph
      agent={s.agent}
      size={14}
    />
  ) : (
    <Icon
      name="key"
      size={14}
    />
  )
export function Driver({ call, host, row }: { call: Client['call']; host: string; row: HostTerm | undefined }) {
  const s = driverOf(host, row),
    place = row && termPlace(row)
  if (!s && !place) return null
  return (
    <div className="info-strip">
      <span className="trunc">
        {[place, s && t('term.driven', { agent: agentName(s.agent), chat: s.title })].filter(Boolean).join(' · ')}
      </span>
      {s && (
        <button
          type="button"
          className="btn ghost"
          onClick={() => void giveTerm(call, host, row!)}
        >
          {t('term.take')}
        </button>
      )}
    </div>
  )
}
