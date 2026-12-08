// A plan handed off (h): the place picked (c, w, h), then the new-chat form there with the plan; nothing starts. A
// waiting plan's prompt and /handoff's decided plans alike.
import { type Handoff, handoffProject, type HandoffAt } from '../client/handoff.ts'
import { loadStatus } from '../client/scope.ts'
import { notify, wsLabel } from '../client/store.ts'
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
      const { host, project } = handoffProject(r.host.name, r.session, at) ?? {
        host: r.host.name,
        project: r.session.workspace.projectId,
      }
      // awaited always: the form must not nest under the choice (Esc there closes it)
      const w = await (at === 'chat'
        ? r.session.workspace
        : call(host, 'workspace.create', { project, mode: 'worktree' }))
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
    hint: t('tui.handoffKeys'),
    opts: {
      c: () => handTo('chat'),
      w: () => handTo('workspace'),
      h: () => {
        const x = hostPick(r.host.name, r.session, (host, project) => handTo({ host, project }), 'ap.hostTo')
        return typeof x === 'string' ? notify(`✕ ${x}`) : setPop(x)
      },
    },
  })
}
