// Tasks that one task off the line holds up, as one question to the human, for the app and the TUI: they wait for the
// same decision, so nobody answers it for each of them.
import { locale, t, tn } from '../i18n/index.ts'
import { atGate, deadBlockerOf, type FactoryItem, isDead, needOf, placeOf, waitingOn, waitOf } from '../protocol.ts'
import { doAct, enqueueAll } from './factory/act.ts'
import { foremanOf, type Foreman, type Views } from './factory/foreman.ts'
import { titleOf, whyLine } from './factory/lane.ts'
import type { ScreenTok } from './factory/screen.ts'
import type { Client } from './types.ts'

export interface HeldAnswer {
  label: string
  does: string
  best: boolean
  confirm?: string // asked first: nothing undoes it
  send: (call: Client['call']) => Promise<unknown>
}
// lead: the parked task that the entry stands on, its foreman's talk too. held: all of them, those that wait for a
// parked one too.
export interface HeldBy {
  lead: FactoryItem
  held: FactoryItem[]
  question: string
  reason: string
  answers: HeldAnswer[]
  why: { by: string; text: string }[]
  cost?: string
  views: Views[] // the helpers' on each parked one
  f: Foreman | null
}

export const shortTitle = (i: FactoryItem) => titleOf(i).replace(/\s+/g, ' ')
const adviceOn = (i: FactoryItem) => {
  const a = waitOf(i, 'hold')?.advice
  return a?.state === 'ready' ? a : undefined
}
// What it still waits for: blockedBy outlives the wait.
const waitsFor = (i: FactoryItem) => {
  const dead = deadBlockerOf(waitOf(i, 'hold')?.why ?? null)
  return dead !== null ? [...i.blockedBy, dead] : waitOf(i, 'blockers') ? i.blockedBy : []
}

// Drops them one after another, the last in the chain first, so that no drop parks another. Those that hostd refused
// are told in one error.
async function dropAll(call: Client['call'], host: string, xs: readonly FactoryItem[]) {
  const failed: string[] = []
  for (const i of xs.toReversed())
    await doAct(call, host, i, { do: 'drop' }).catch((e: Error) => failed.push(`${shortTitle(i)}: ${e.message}`))
  if (failed.length)
    throw new Error(t('factory.held.partial', { n: xs.length - failed.length, of: xs.length, why: failed.join('; ') }))
}

// null: its task is parked for something else, its blocker is back, or no other task waits for the same decision.
export function heldBy({ i: lead, p }: Pick<ScreenTok, 'i' | 'p'>): HeldBy | null {
  const n = needOf(lead),
    why = n?.kind === 'hold' ? n.why : null,
    key = deadBlockerOf(why)
  if (key === null) return null
  const from = p.items.find((i) => i.key === key)
  if (from && !isDead(placeOf(from))) return null // back on the line: hostd takes them out of their park
  const held = waitingOn(
    key,
    // a ticket at the gate has a question of its own
    p.items
      .filter((i) => !atGate(placeOf(i)))
      .map((i) => ({ i, key: i.key, place: placeOf(i), blockedBy: waitsFor(i) })),
  ).map((x) => x.i)
  if (held.length < 2) return null
  const parked = held.filter((i) => needOf(i)?.kind === 'hold'),
    usd = parked.reduce((sum, i) => sum + (adviceOn(i)?.usd ?? 0), 0),
    byYou =
      from
      && placeOf(from) === 'dropped'
      && (from.why?.code === 'by' || from.why?.code === 'byNote')
      && from.why.args.by === 'the human',
    of = held.length
  return {
    lead,
    held,
    question: t('factory.held.q', { title: from ? shortTitle(from) : key }),
    reason: [
      byYou
        && t('factory.held.byYou', {
          date: new Date(from.updatedAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }),
        }),
      tn('factory.held.reason', of),
    ]
      .filter(Boolean)
      .join(' '),
    answers: [
      {
        label: tn('factory.held.drop', of),
        does: tn('factory.held.dropDoes', of),
        best: parked.every((i) => adviceOn(i)?.act === 'drop'), // the foreman read each and says the same
        confirm: tn('factory.held.dropAsk', of),
        send: (call) => dropAll(call, p.host, held),
      },
      // one with no ticket cannot go on the line again
      ...(why?.code === 'blockerDead'
        ? [
            {
              label: t('factory.held.back'),
              does: t('factory.held.backDoes'),
              best: false,
              send: (call: Client['call']) => enqueueAll(call, p.host, p.id, [key]),
            },
          ]
        : []),
    ],
    why: [
      ...(from?.why && from.why.code !== 'by' ? [{ by: shortTitle(from), text: whyLine(from.why) }] : []),
      ...parked.flatMap((i) => {
        const reason = adviceOn(i)?.reason
        return reason ? [{ by: `${t('foreman.name')} · ${shortTitle(i)}`, text: reason }] : []
      }),
    ],
    ...(usd > 0 && { cost: t('foreman.cost', { usd: `$${usd.toFixed(2)}` }) }),
    views: parked.flatMap((i) => {
      const v = foremanOf(i)?.views
      return v ? [{ ...v, head: [shortTitle(i), v.head].filter(Boolean).join(' · ') }] : []
    }),
    f: foremanOf(lead),
  }
}
