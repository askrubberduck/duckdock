// A plan handed off (h): the place picked (PLACES' keys), then the new-chat form there with the plan; nothing starts. A
// waiting plan's prompt and /handoff's decided plans alike.
import { type Handoff, type HandoffAt, handoffWs, PLACES } from '../client/chat/handoff.ts'
import { notify } from '../client/notices.ts'
import { loadStatus } from '../client/scope.ts'
import { wsLabel } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type Session } from '../protocol.ts'
import { type ChatForm } from './hooks/use-form.tsx'
import { type Nav } from './hooks/use-nav.ts'
import { hostPick } from './host-pick.ts'

export type HandoffDeps = Pick<Nav, 'popRef' | 'setPop'> & {
  call: Client['call']
  openForm: ChatForm['openForm']
}

// The choice closed meanwhile: no form. busy: the waiting plan's prompt, which takes no key meanwhile.
export function handoffPick(
  { call, popRef, setPop, openForm }: HandoffDeps,
  r: { host: { name: string }; session: Session },
  h: Handoff,
  busy = { done: false },
) {
  const handTo = async (at: HandoffAt) => {
    if (busy.done) return
    busy.done = true
    const open = popRef.current
    try {
      // awaited always: the form must not nest under the choice (Esc there closes it)
      const { host, project, w } = await handoffWs(r.host.name, r.session, at, (host, p) =>
        call(host, 'workspace.create', p),
      )
      await loadStatus(call, host).catch(() => {}) // for the form's agent (openForm)
      if (popRef.current !== open) return
      setPop(null)
      openForm('new', undefined, undefined, undefined, { h, host, workspace: w.id, project, label: wsLabel(w) })
    } finally {
      busy.done = false
    }
  }
  setPop({
    k: 'choose',
    at: Date.now(),
    text: t('tui.handoffAsk'),
    hint: t('tui.handoffKeys', { places: PLACES.map((p) => `${p.key} ${t(p.menu)}`).join('  ') }),
    opts: Object.fromEntries(
      PLACES.map((p) => [
        p.key,
        p.id === 'host'
          ? () => {
              const x = hostPick(r.host.name, r.session, (host, project) => handTo({ host, project }), 'ap.hostTo')
              return typeof x === 'string' ? notify(`✕ ${x}`) : setPop(x)
            }
          : () => handTo(p.id),
      ]),
    ),
  })
}
