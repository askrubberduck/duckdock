// A plan handed off: its place, then the new-chat form there with the plan in it (both frontends), then the start.
// The plan alone goes: no chat copy, none of the source's agent, model or permission. A waiting plan waits till the
// start, then is denied to the new chat; a decided one (again) is left as it was.
import { t } from '../../i18n/index.ts'
import { HostError, isKind, type Params, type ProjectId, type Session, type SessionId } from '../../protocol.ts'
import { msg } from '../store.ts'
import type { Client } from '../types.ts'

type Chat = Omit<Params<'session.create'>, 'rid' | 'from' | 'handed' | 'plan'>
// The form's: the plan of a chat on host. waits: the plan still waits there, asked as ask (its event's seq); absent: a
// decided plan, handed off again. rid: one start's, so a resend joins it (ONCE) and never makes a second chat. sent: a
// create whose answer was lost, so it may have run: its resend is the same.
export type Handoff = {
  rid: string
  host: string
  session: SessionId
  plan: string
  title: string
  sandbox?: true // the source's commands run in one: the new chat's too, unless the human picks another place
  waits?: { ask: string; seq: number }
  sent?: { params: Chat; typed: unknown[] }
}
// This chat's workspace, a new one of its project, or one of another host's project of its origin (look.ts copyHosts).
export type HandoffAt = 'chat' | 'workspace' | { host: string; project: ProjectId }
// Where a fork goes: a hand-off's places, or a subchat of the chat.
export type PlaceAt = HandoffAt | 'sub'
// The places a fork or a plan goes, in their one order (both frontends). host: HandoffAt's other host. menu: the word
// under an act button (Fork, Hand off); cmd: a command's own; key: the TUI chooser's letter.
const PLACE = {
  chat: { id: 'chat', icon: 'plus', menu: 'ap.toChat', cmd: 'fork.chat', key: 'c' },
  workspace: { id: 'workspace', icon: 'gitBranch', menu: 'ap.toWorkspace', cmd: 'fork.workspace', key: 'w' },
  host: { id: 'host', icon: 'server', menu: 'ap.toHost', cmd: 'fork.host', key: 'h' },
} as const
export const PLACES = [PLACE.chat, PLACE.workspace, PLACE.host] as const
export const placeOf = (id: keyof typeof PLACE) => PLACE[id]

export const handoffOf = (host: string, s: Session, plan: string, ask?: { id: string; seq: number }): Handoff => ({
  rid: crypto.randomUUID(),
  host,
  session: s.id,
  plan,
  title: (s.title.trim() || s.id).slice(0, 100),
  ...(s.box?.sandbox && { sandbox: true }),
  ...(ask && { waits: { ask: ask.id, seq: ask.seq } }),
})

// A plan's source as its block and the form's line name it.
export const fromChat = (title: string) => `${t('msg.fromChat')} ${title}`

// Where a new workspace is made (undefined: the chat's own is the place).
export const handoffProject = (host: string, s: Session, at: HandoffAt) =>
  at === 'chat' ? undefined : at === 'workspace' ? { host, project: s.workspace.projectId } : at

// The workspace the hand-off's form opens in: the chat's own, else a new worktree one there (make: the frontend's
// workspace.create). made: a new one.
export const handoffWs = async <W>(
  host: string,
  s: Session,
  at: HandoffAt,
  make: (host: string, p: { project: ProjectId; mode: 'worktree' }) => Promise<W>,
) => {
  const to = handoffProject(host, s, at)
  return to
    ? { ...to, w: await make(to.host, { project: to.project, mode: 'worktree' }), made: true }
    : { host, project: s.workspace.projectId, w: s.workspace, made: false }
}

// The new chat on host, then the source's plan denied to it (hostd stops that turn and names the chat on the plan). An
// error before the chat is there rejects: the form stays. warn: the chat is there, the plan not answered to it.
// edited: the chat started as first sent, so what the form says now (typed, compared by identity) did not go.
export async function startHandoff(
  call: Client['call'],
  h: Handoff,
  host: string,
  params: Chat,
  typed: unknown[] = [JSON.stringify(params)],
): Promise<{ s: Session; edited: boolean; warn?: string }> {
  const { waits: at } = h
  const waits = async () =>
    !!at && (await call(h.host, 'session.list', {})).some((x) => x.id === h.session && x.planSeq === at.seq)
  if (at && !(await waits())) throw new HostError('stale', t('ap.handoffStale'))
  const away = host !== h.host,
    sent = h.sent ?? { params: { ...(h.sandbox && { box: { sandbox: true } }), ...params }, typed }
  const s = await call(host, 'session.create', {
    ...sent.params,
    rid: h.rid,
    plan: false,
    from: h.session,
    handed: { plan: h.plan, ...(away && { title: h.title }), ...(!at && { again: true }) },
  }).catch((e: unknown) => {
    h.sent = isKind(e, 'disconnected') || isKind(e, 'unknown') ? sent : undefined
    throw e
  })
  h.sent = undefined
  const edited = sent.typed.length !== typed.length || sent.typed.some((x, i) => x !== typed[i])
  const held = (e: unknown) => ({ s, edited, warn: t('ap.handoffHeld', { why: msg(e) }) })
  let there
  try {
    there = (await call(host, 'session.list', {})).some((x) => x.id === s.id && !x.archivedAt)
  } catch (e) {
    return held(e)
  }
  // the rid's answer is of a chat removed since
  if (!there) {
    h.rid = crypto.randomUUID()
    throw new HostError('stale', t('ap.handoffGone'))
  }
  if (!at) return { s, edited }
  try {
    await call(h.host, 'session.approve', {
      session: h.session,
      id: at.ask,
      decision: 'deny',
      message: 'The plan was handed off to another chat to implement; stop here.',
      to: s.id,
      ...(away && { host }),
    })
    return { s, edited }
  } catch (e) {
    try {
      if (await waits()) return held(e)
      // before: the read subscribes to nothing
      const evs = await call(h.host, 'session.events', {
        session: h.session,
        since: at.seq,
        before: Number.MAX_SAFE_INTEGER,
      })
      const ours = evs.some(
        (x) =>
          x.type === 'approval_resolved' && x.id === at.ask && x.to === s.id && x.host === (away ? host : undefined),
      )
      return { s, edited, ...(!ours && { warn: t('ap.handoffBoth') }) }
    } catch {
      return held(e)
    }
  }
}
