import { btwOf, compactOf } from '../store.ts'

// What Enter does with an open chat's draft: the one rule of the app and the TUI. They run the route.
export type SendCtx = {
  shell: boolean // the composer runs its text as a shell command (each frontend's "!" mode)
  more: boolean // attachments or a reply go with the text
  sending: boolean // a send of this draft is in flight: one at a time
  down: boolean // the chat's host (or the app's serve) is not connected
  missing: boolean // the chat's agent is not on its host: only a shell command goes
  plan: boolean // a plan waits: the text is a comment on it
  subchat: boolean // the chat takes an aside (canSubchat)
  call: boolean // the text calls a bot (calledAt)
}
// shell: session.shell; btw: an aside asked the rest; compact: session.compact; deny: the plan denied with the text,
// planning goes on; call: helper.call, the chat's agent does not read it; send: session.send. null: nothing goes, the draft stays.
type SendRoute = 'shell' | 'btw' | 'compact' | 'call' | 'deny' | 'send'
// Nothing to send: no text, no attachment, no reply.
export const blank = (text: string, more: boolean) => !text.trim() && !more
// Nothing goes to the host now: a send in flight, the host down, or the agent missing (a shell command still goes).
export const held = (c: Pick<SendCtx, 'shell' | 'sending' | 'down' | 'missing'>) =>
  c.sending || c.down || (c.missing && !c.shell)
export function routeSend(text: string, c: SendCtx): SendRoute | null {
  const s = text.trim()
  if (blank(text, c.more) || held(c)) return null
  if (c.shell) return text.slice(1).trim() ? 'shell' : null
  const q = btwOf(text)
  if (q !== null) return q && c.subchat ? 'btw' : null
  const note = compactOf(text)
  if (note !== null) return !note || !c.more ? 'compact' : 'send' // a file or a reply goes with a message alone
  if (c.call) return 'call'
  if (c.plan && !s.startsWith('/')) return 'deny'
  return 'send'
}
