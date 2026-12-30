// A bot's conversation as both frontends show it: what of its transcript is for the human, a task's row, the times.
import { locale, t } from '../../i18n/index.ts'
import {
  bareToolName,
  isSilent,
  LOOKED,
  type Session,
  type SessionEvent,
  type SessionId,
  type Wake,
} from '../../protocol.ts'
import { firstLine } from '../chat/tools.ts'
import type { Ev } from '../chat/transcript.ts'
import { clock, dayText } from '../look.ts'
import { state } from '../store.ts'

const OWN_TOOLS = ['bot_task', 'bot_change']

// Its transcript without what only its agent needs: the calls that a card or a task's row shows, the news of its tasks,
// and a turn on news that needed no words. A task keeps one event, its first message.
export function talkEvents(events: readonly SessionEvent[]): SessionEvent[] {
  const calls = new Set(
      events.flatMap((e) => (e.type === 'tool_call' && OWN_TOOLS.includes(bareToolName(e.name) ?? '') ? [e.id] : [])),
    ),
    silent = new Set<SessionEvent>(), // the steps of such turns, and what hostd wrote
    tasks = new Set<SessionId>()
  let steps: SessionEvent[] = [],
    lead: SessionEvent | undefined,
    said = false
  for (const e of events) {
    if (e.type === 'thinking' || e.type === 'tool_call' || e.type === 'tool_result') steps.push(e)
    else if (e.type === 'user') lead = e.automation ? e : undefined
    if (e.type === 'assistant_text' && !isSilent(e.text)) said = true
    if (e.type === 'assistant_text' && isSilent(e.text) && !said)
      [...steps, ...(lead ? [lead] : [])].forEach((x) => silent.add(x))
    if (e.type === 'turn_start') ((steps = []), (said = false))
  }
  return events.filter((e) => {
    if (silent.has(e)) return false
    switch (e.type) {
      case 'message':
      case 'message_resolved':
        return false
      case 'assistant_text':
        return !isSilent(e.text)
      case 'user':
        return e.origin?.kind !== 'chat'
      case 'message_sent':
        return !tasks.has(e.to) && !!tasks.add(e.to)
      case 'tool_call':
      case 'tool_result':
        return !calls.has(e.id)
      default:
        return true
    }
  })
}
// What started a turn that the human did not: the bot's own look, a time of its, or an event. wakes: the bot's.
export const wokenBy = (text: string, wakes: readonly Wake[]) =>
  t(
    text.startsWith(LOOKED)
      ? 'helper.byLook'
      : wakes.some((w) => w.on.kind !== 'schedule' && text.startsWith(w.text))
        ? 'helper.byEvent'
        : 'helper.bySchedule',
  )
// Who a call in a chat was for, in the reader's language. helper: none, the foreman.
export const botName = (e: Ev<'bot_call'>) => (e.helper ? e.name : t('foreman.name'))
// hostd's own word on the human's order to the foreman: its model never says how it went.
export const didLine = ({ title, done }: { title: string; done: boolean }) =>
  t(done ? 'factory.chat.did' : 'factory.chat.missed', { title })
export const talkTime = (ts: number, by?: string) => [clock(ts), by].filter(Boolean).join(' · ')
const dayOf = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)
export const sameDay = (a: number, b: number) => dayOf(a) === dayOf(b)
// Over the first message of a day: Today, Friday, December 12.
export function dayLine(ts: number, now = Date.now()) {
  const days = Math.round((dayOf(now) - dayOf(ts)) / 86_400_000)
  const text =
    days < 2
      ? new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(-days, 'day')
      : days < 7
        ? new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(ts)
        : dayText(ts)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export type TaskState = 'run' | 'warn' | 'ok' | 'err'
// A task's row: its state, and its project with how it went. s: none once it is removed.
export function taskRow(host: string, s: Session | undefined): { state: TaskState; sub: string } {
  const project = state.hosts
    .find((h) => h.name === host)
    ?.projects.find((p) => !p.auto && p.id === s?.workspace.projectId)?.name
  const at: TaskState = !s
    ? 'ok'
    : s.status === 'needs-approval'
      ? 'warn'
      : s.status === 'error'
        ? 'err'
        : s.status === 'idle' && !s.bg && !s.pending
          ? 'ok'
          : 'run'
  const word =
    at === 'run'
      ? t('helper.taskWorks')
      : at === 'warn'
        ? t('helper.taskWaits')
        : at === 'err'
          ? t('helper.taskFailed')
          : (s?.said && firstLine(s.said)) || t('helper.taskDone')
  return { state: at, sub: [project, word].filter(Boolean).join(' · ') }
}
