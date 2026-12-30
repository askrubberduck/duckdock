// The context line over a user message, as both frontends draw it: the chat it came from, how much it took, and its
// parts. Rendering is theirs.
import { t, tn } from '../../i18n/index.ts'
import type { SessionId } from '../../protocol.ts'
import { ctxSize, agentName } from '../look.ts'
import { ctxParts, type Ev, type Item } from './transcript.ts'

export interface ContextLine {
  label: string
  chat?: { id?: SessionId; title: string } // id: on this host, to link
  facts: string[]
  parts: { label: string; text: string }[] // none: nothing to open
}
type TitleOf = (id: SessionId) => string | undefined

// A fork before its first message: where it came from alone.
export const forkLine = (e: Ev<'forked'>, titleOf: TitleOf): ContextLine => ({
  label: t('fork.source'),
  chat: e.fromHost // a copy: its source by the title it had then
    ? { title: `${e.title ?? e.from} · ${e.fromHost}` }
    : titleOf(e.from)
      ? { id: e.from, title: titleOf(e.from)! }
      : { title: e.from }, // gone: no link
  facts: [],
  parts: [],
})

export function contextLine(i: Extract<Item, { k: 'user' }>, titleOf: TitleOf): ContextLine | undefined {
  const { context, native } = i.e
  if (!context && !native) return undefined
  const { head, refs } = ctxParts(context ?? '')
  return {
    ...(i.ctx?.fork ? forkLine(i.ctx.fork, titleOf) : { label: t(head || native ? 'handoff.ctx' : 'mention.ctx') }),
    facts: [
      ...((head || native) && i.ctx?.turns ? [tn('handoff.ctxTurns', i.ctx.turns)] : []),
      ...(native ? [t('fork.native', { agent: agentName(native) })] : []),
      ...(context ? [ctxSize(context.length)] : []),
    ],
    parts: [
      ...(head ? [{ label: t('handoff.ctx'), text: head }] : []),
      ...(refs ? [{ label: t('mention.ctx'), text: refs }] : []),
    ],
  }
}
