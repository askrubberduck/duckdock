// What an agent asks, in a messenger: an approval or a question with its buttons, and how it ended. Pure. The rule of
// an approval: the human sees the whole act to the letter, or cannot allow it there.
import type { MsgKey } from '../../i18n/index.ts'
import type { Outbound, Place } from '../../messengers/port.ts'
import { planOf, type Question, type SessionEvent } from '../../protocol.ts'

export type AskEvent = Extract<SessionEvent, { type: 'approval_request' | 'question' }>
export type AskEnd = Extract<SessionEvent, { type: 'approval_resolved' | 'answered' }>
type Say = (k: MsgKey, vars?: Record<string, string | number>) => string
type AskRoom = { maxText: number; maxCode: number; approve: boolean; by: Place['by'] }

// A character that shows nothing, or turns the order of those beside it, shows as its code.
export const visible = (s: string) =>
  s.replace(/(?![\n\t])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\u2800]/gu, (c) => {
    const x = c.codePointAt(0)!.toString(16)
    return x.length > 4 ? `\\u{${x}}` : `\\u${x.padStart(4, '0')}`
  })
const valueOf = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v, null, 1) ?? ''))
// All that the approval grants. A command alone stands without its name.
function actOf(input: unknown) {
  if (typeof input !== 'object' || !input || Array.isArray(input)) return visible(valueOf(input))
  const all = Object.entries(input)
  return visible(
    all.length === 1 && all[0]![0] === 'command'
      ? valueOf(all[0]![1])
      : all.map(([k, v]) => `${k}: ${valueOf(v)}`).join('\n'),
  )
}
// A plan goes as Markdown if nothing in it can hide from the human in one of the messengers: a link's target, a comment, a
// tag, an entity, a spoiler, the words after a fence, a fence with no end. Else it goes as code.
const openly = (s: string) =>
  visible(s) === s
  && !/\]\(|^[ >]*\[[^\]]*\]:|<[a-z/!:@#]|\|\||&#?\w+;|^[ >]*(?:```+|~~~+)[ \t]*\S+[ \t]+\S/im.test(s)
  && s.split(/```+|~~~+/).length % 2 === 1
// In code: a name such as mcp__x__y is Markdown too.
const toolOf = (s: string) => `\`${s.replace(/[^\w.:/ -]/g, '').slice(0, 100)}\``

// A question that a tap or a line of text can answer. A tool's form can stand for an approval, so it needs approve too.
export const plainQuestion = (qs: readonly Question[], approve: boolean) =>
  qs.length === 1 && !qs[0]!.secret && !qs[0]!.multi && (approve || !qs[0]!.form) ? qs[0]! : undefined
const questionText = (qs: readonly Question[]) =>
  qs
    .map((q) =>
      [q.text, ...q.options.map((x) => `- ${x.label}${x.description ? `: ${x.description}` : ''}`)].join('\n'),
    )
    .join('\n\n')

function body(e: AskEvent, room: AskRoom, say: Say): Outbound & { whole: boolean } {
  if (e.type === 'question') {
    const text = questionText(e.questions)
    return text.length > room.maxText ? { text: say('bot.asks'), whole: false } : { text, whole: true }
  }
  const plan = planOf(e)
  if (plan && openly(plan) && plan.length + 100 < room.maxText) {
    const { plan: _, ...more } = e.input as Record<string, unknown>, // what else the approval grants
      code = Object.keys(more).length ? actOf(more) : ''
    if (code.length <= room.maxCode && plan.length + code.length + 100 < room.maxText)
      // both go in one message
      return { text: `**${say('bot.plan')}**\n\n${plan}`, ...(code && { code }), whole: !e.hidden }
  }
  const text = say('bot.mayRun', { tool: toolOf(e.tool) }),
    code = actOf(e.input)
  return e.hidden || code.length > room.maxCode ? { text, whole: false } : { text, code, whole: true }
}

export function askOut(e: AskEvent, room: AskRoom, say: Say): Outbound {
  const { whole, ...m } = body(e, room, say)
  if (e.type === 'question') {
    const q = plainQuestion(e.questions, room.approve)
    if (!q || !whole || q.options.length > 25) return { ...m, note: say('bot.askThere') }
    return {
      ...m,
      ...(q.custom && { note: say(`bot.orWrite.${room.by}`) }),
      buttons: q.options.map((x, i) => ({ id: `q${i}`, label: x.label })),
    }
  }
  if (!room.approve) return { ...m, note: say('bot.askThere') }
  const no = { id: 'no', label: say('bot.deny'), look: 'no' } as const
  return whole
    ? { ...m, buttons: [{ id: 'yes', label: say('bot.allow'), look: 'yes' }, no] }
    : { ...m, note: say('bot.tooLong'), buttons: [no] }
}

// The same message once it is answered: the act stays, the buttons go. here: the human pressed one of them. No end: the
// turn went, and the ask with it.
export function askDone(
  e: AskEvent,
  end: AskEnd | undefined,
  here: boolean,
  room: AskRoom,
  say: Say,
  at: string,
): Outbound {
  const { whole: _, ...m } = body(e, room, say)
  const note =
    !end || end.by === 'agent'
      ? say('bot.askClosed', { at })
      : end.type === 'answered'
        ? end.answers
          ? say('bot.answered', { answer: end.answers.map((a) => a.join(', ')).join('; ') })
          : say('bot.askClosed', { at })
        : end.decision === 'allow' || end.decision === 'always'
          ? say(here ? 'bot.allowed' : 'bot.allowedThere', { at })
          : say(here ? 'bot.denied' : 'bot.deniedThere', { at })
  return { ...m, note }
}
