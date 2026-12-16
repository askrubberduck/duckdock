import { btwOf } from './store.ts'

// What Enter does with an open chat's draft: the one rule of the app and the TUI. They run the route.
export type SendCtx = {
  shell: boolean // the composer runs its text as a shell command (each frontend's "!" mode)
  more: boolean // attachments or a reply go with the text
  plan: boolean // a plan waits: the text is a comment on it
  subchat: boolean // the chat takes an aside (canSubchat)
}
// shell: session.shell; btw: an aside asked the rest; compact: session.compact; deny: the plan denied with the text,
// planning goes on; send: session.send. null: nothing goes, the draft stays.
export type SendRoute = 'shell' | 'btw' | 'compact' | 'deny' | 'send'
// Nothing to send: no text, no attachment, no reply.
export const blank = (text: string, more: boolean) => !text.trim() && !more
export function routeSend(text: string, c: SendCtx): SendRoute | null {
  const s = text.trim()
  if (blank(text, c.more)) return null
  if (c.shell) return text.slice(1).trim() ? 'shell' : null
  const q = btwOf(text)
  if (q !== null) return q && c.subchat ? 'btw' : null
  if (s === '/compact') return 'compact'
  if (c.plan && !s.startsWith('/')) return 'deny'
  return 'send'
}
