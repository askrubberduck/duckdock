// Another host picked (the turn's fork, a plan's hand-off), and a chat copied there (move.ts copyChat, in this process).
import { copiedLine, copyHosts } from '../client/look.ts'
import { copyChat } from '../client/move.ts'
import { state } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type ProjectId, type Session } from '../protocol.ts'
import { type Pop } from './items/pop.ts'

// The other hosts, picked by number as a move's; a host that cannot take it is listed with why, and no number. None
// can: why. label: what goes there.
export function hostPick(
  from: string,
  s: Session,
  go: (to: string, project: ProjectId) => unknown,
  label: 'fork.hostTo' | 'ap.hostTo',
): Pop | string {
  const { why, hosts } = copyHosts(state.hosts, from, s.workspace)
  if (why) return why
  const shown = hosts.slice(0, 9)
  return {
    k: 'choose',
    at: Date.now(),
    text: t(label, {
      hosts: shown.map((h, i) => (h.project ? `${i + 1} ${h.name}` : `${h.name} (${h.why})`)).join('  '),
    }),
    hint: t('tui.moveKeys'),
    opts: Object.fromEntries(
      shown.flatMap((h, i) => (h.project ? [[String(i + 1), () => go(h.name, h.project!)]] : [])),
    ),
  }
}

// s up to seq copied to project on to; progress and the outcome as notices: the copy as it lands.
export const copyAt = (
  call: Client['call'],
  notify: (s: string) => unknown,
  from: string,
  s: Session,
  seq: number,
  to: string,
  project: ProjectId,
) =>
  copyChat(call, from, to, { workspace: s.workspace.id, session: s.id, seq, project }, (l) => notify(l)).then(
    (x) => (notify(copiedLine(to, x)), x.session),
  )
