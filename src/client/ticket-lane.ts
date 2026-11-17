// The ticket lane in a chat (DD-41), for the app and the TUI alike (the pips: lane.ts, the queue's): the chat's ticket (its factory item's, else the
// one its workspace branch names), the stage pips, what needs the human, the task card and this run's event cards.
// Built from factory.list and the ticket; nothing here calls anything.
import { useEffect, useState } from 'react'

import { t } from '../i18n/index.ts'
import {
  landed,
  type FactoryItem,
  type FactoryLog,
  type FactoryReview,
  type FactorySettings,
  type FactoryVerdict,
  type Session,
  type ProjectId,
} from '../protocol.ts'
import { acceptanceOf, keyOf } from '../tickets-shared.ts'
import { type Need, needOf, type Pip, pipsOf } from './lane.ts'
import type { Client } from './types.ts'

const runLog = (i: FactoryItem, log: FactoryLog[]) =>
  log.filter((l) => l.project === i.project && l.key === i.key && l.run === i.run).sort((a, b) => a.ts - b.ts)

export const needText = (n: Need) =>
  n.k === 'resolve'
    ? n.paths
      ? t('lane.need.paths', { paths: n.paths })
      : n.why || t('factory.state.waiting-human')
    : n.k === 'watch'
      ? n.note
      : n.k === 'dispute'
        ? t('lane.need.dispute', { id: n.criterion })
        : t(`lane.need.${n.k}`)

// The chat's item: the one it builds or reviews, else the newest run of the key its workspace branch names.
export function itemOf(items: FactoryItem[], s: Pick<Session, 'id' | 'workspace'>): FactoryItem | undefined {
  const own = items.find((i) => i.session === s.id || i.reviewer === s.id)
  if (own) return own
  const k = keyOf(s.workspace.branch)
  return k
    ? items.filter((i) => i.key === k && i.project === s.workspace.projectId).sort((a, b) => b.run - a.run)[0]
    : undefined
}
// The chat that builds the item: its lane (cards, needs, the brief) is its alone. A reviewer's chat holds only its own
// review, the builder's lane is not its (the human's decision, 2026-11-17).
const runsIt = (i: FactoryItem, s: Pick<Session, 'id'>) => i.session === s.id

// The task card: the ticket as the run read it. criteria: each with the latest verdict on it (pass undefined: none
// yet); left: what the previous run's last verdict failed.
export interface Task {
  key: string
  title: string
  body: string
  read: number
  criteria: { text: string; pass?: boolean; evidence?: string }[]
  left: string[]
}
// "KEY: title" (tickets.ts draftOf's first line) off a prompt; the rest is the body.
export function splitPrompt(key: string, prompt: string): { title: string; body: string } {
  const [first = '', ...rest] = prompt.split('\n')
  return {
    title: first.startsWith(`${key}: `) ? first.slice(key.length + 2).trim() : first.trim(),
    body: rest.join('\n').trim(),
  }
}
// run: the chat runs the item (its prompt is the ticket as that run read it, at its enqueue); else the tracker's
// reading now, the item's verdicts still on its criteria.
export function taskOf(
  key: string,
  ticket: { title: string; body: string; read: number } | null,
  i: FactoryItem | undefined,
  log: FactoryLog[],
  run = !ticket,
): Task | null {
  const src = i && run ? { ...splitPrompt(i.key, i.prompt), read: runLog(i, log)[0]?.ts ?? i.createdAt } : ticket
  if (!src) return null
  const v: FactoryVerdict | undefined = i?.verdict
  const now = v && i && v.run === i.run ? v : undefined,
    prev = v && i && v.run < i.run ? v : undefined
  const judged = (text: string) => now?.criteria.find((c) => c.text === text)
  const own = acceptanceOf(src.body)
  const criteria = (now ? now.criteria.map((c) => c.text) : own).map((text) => {
    const c = judged(text)
    return { text, ...(c && { pass: c.pass, evidence: c.evidence }) }
  })
  return {
    key,
    title: src.title,
    body: src.body,
    read: src.read,
    criteria,
    left: prev ? prev.criteria.filter((c) => !c.pass).map((c) => c.text) : [],
  }
}

// This run's events as cards, oldest first (by the item's log; only entries of its run). verdict: the run's latest
// review, on the last reviewer card when it is that one's.
export type Card =
  | { k: 'check'; ts: number; why: string } // the project's check failed
  | { k: 'reviewers'; ts: number; pass: boolean; why: string | null; v?: FactoryVerdict }
  | { k: 'parked'; ts: number; why: string; paths?: string }
  | { k: 'pr'; ts: number; url: string | null }
  | { k: 'merged' | 'closed'; ts: number; sha: string | null; url: string | null } // url: the run's PR
  | { k: 'delivered' | 'accepted'; ts: number }
  | { k: 'review'; ts: number; r: FactoryReview } // a review round on the run's PR (factory.reviews)
  | { k: 'reviewing'; ts: number; round: number; seat: number; seats: number } // the round under way (FactoryItem.review), last
// reviews: the run's PR's rounds (factory.reviews), each a card at its time.
export function cardsOf(i: FactoryItem, log: FactoryLog[], reviews: FactoryReview[] = []): Card[] {
  const out: Card[] = []
  let pr: string | null = null
  for (const l of runLog(i, log)) {
    const prot = /^protected paths changed: (.+)$/.exec(l.reason ?? '')
    if (l.from === 'reviewing' && l.to === 'working' && l.reason?.startsWith('check failed'))
      out.push({ k: 'check', ts: l.ts, why: l.reason })
    // a park for protected paths is the parked card's to say: no failed reviewers card beside it
    else if (l.from === 'reviewing' && l.to !== 'reviewing' && !prot)
      out.push({
        k: 'reviewers',
        ts: l.ts,
        pass: l.to === 'pr' || l.to === 'delivered',
        why: l.to === 'pr' ? null : l.reason,
      })
    if (l.to === 'waiting-human' && l.from !== 'waiting-human') {
      // a note on a parked item ("to PR by the human") is no new park
      out.push({ k: 'parked', ts: l.ts, why: l.reason ?? '', ...(prot && { paths: prot[1] }) })
    }
    if (l.to === 'pr' && l.from !== 'pr')
      out.push({ k: 'pr', ts: l.ts, url: (pr = l.reason && /^https:\/\/\S+$/.test(l.reason) ? l.reason : null) })
    if (l.to === 'merged' || l.to === 'closed')
      out.push({ k: l.to, ts: l.ts, sha: l.to === 'merged' ? l.reason : null, url: pr })
    if (l.to === 'delivered' || l.to === 'accepted') out.push({ k: l.to, ts: l.ts })
  }
  const v = i.verdict?.run === i.run ? i.verdict : undefined,
    last = out.findLast((c) => c.k === 'reviewers')
  if (v && last?.k === 'reviewers' && last.pass === v.pass) last.v = v
  return [
    ...[...out, ...reviews.map((r): Card => ({ k: 'review', ts: r.ts, r }))].sort((a, b) => a.ts - b.ts),
    ...(i.review ? [{ k: 'reviewing' as const, ts: Infinity, ...i.review }] : []),
  ]
}
// A card opens by itself only where the human is wanted (a failed check, a park). Reviews stay one line, their
// verdict and findings a click away: the chat is the builder's, not the reviewers'.
export const opens = (c: Card) => c.k === 'check' || c.k === 'parked'

// The pin: the ticket at a glance.
export interface Pin {
  key: string
  title: string
  pips: Pip[] | null
  criteria: { pass: number; n: number } | null
  blockers: string[]
  need: Need | null
}
export function pinOf(
  key: string,
  title: string,
  i: FactoryItem | undefined,
  log: FactoryLog[],
  live: (k: string) => boolean = () => true,
): Pin {
  const v = i?.verdict && i.verdict.run === i.run ? i.verdict : undefined
  return {
    key,
    title,
    pips: i ? pipsOf(i) : null,
    criteria: v ? { pass: v.criteria.filter((c) => c.pass).length, n: v.criteria.length } : null,
    // open blockers only: blocked says the item still waits; without it none is open
    blockers: i?.blocked ? i.blockedBy.filter(live) : [],
    need: i ? needOf(i) : null,
  }
}

// The chat's lane from its project's factory.list (null: not come yet) and the tracker's reading of the ticket (null:
// none); null when the chat belongs to no ticket. title: the tracker listing's, for a chat with neither.
export interface LaneData {
  pin: Pin
  task: Task | null
  cards: Card[]
  item?: FactoryItem
  log: FactoryLog[]
  mine: boolean
  config?: FactorySettings // the item's project's [factory], with the defaults
}
export function chatLane(
  s: Pick<Session, 'id' | 'workspace'>,
  fl: { items: FactoryItem[]; log: FactoryLog[]; configured?: Record<string, FactorySettings> } | null,
  ticket: { title: string; body: string; read: number } | null,
  title = '',
  reviews: FactoryReview[] = [],
): LaneData | null {
  const key = keyOf(s.workspace.branch)
  if (!key) return null
  const items = fl?.items ?? [],
    log = fl?.log ?? [],
    item = itemOf(items, s),
    mine = !!item && runsIt(item, s),
    judges = item?.reviewer === s.id // the run's reviewer: its task is the run's, no need of the builder's is its
  // an open blocker: not landed on this line (one off it is the tracker's to say; hostd keeps the item blocked)
  const live = (k: string) => {
    const b = items.find((x) => x.key === k)
    return !b || !landed(b.state, !!b.doc)
  }
  const name = (item && taskOf(key, null, item, log)?.title) || ticket?.title || title
  return {
    pin: ((p) => (judges ? { ...p, need: null } : p))(pinOf(item?.key ?? key, name, item, log, live)),
    task: taskOf(key, ticket, item, log, mine || judges || !ticket),
    cards: item && mine ? cardsOf(item, log, reviews) : [],
    item,
    log,
    mine,
    config: item && fl?.configured?.[item.project],
  }
}

// A factory.list is read again on hostd's factory notification, and every FACTORY_FALLBACK_MS besides (one missed over
// a reconnect). onFactory: fn on that notification from host about project (any when unset); returns the unsubscribe.
export const FACTORY_FALLBACK_MS = 30_000
export const onFactory = (c: Pick<Client, 'on'>, fn: () => void, host?: string, project?: ProjectId) =>
  c.on((u) => void (u.type === 'factory' && (!host || u.host === host) && (!project || u.project === project) && fn()))

// What get gives, every LANE_POLL_MS while get is set (its run's reviews, hostd caching them a minute), and again on
// bump (after an answer). on: what else reads it again (onFactory), polled then every FACTORY_FALLBACK_MS only.
// dep: whose; another's never shows.
export const LANE_POLL_MS = 3000
export function usePolled<T>(
  get: (() => Promise<T>) | undefined,
  dep: string,
  on?: (load: () => void) => () => void,
): [T | null, () => void] {
  const [got, setGot] = useState<{ dep: string; v: T } | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!get) return
    let live = true
    const load = () =>
      void get().then(
        (v) => live && setGot({ dep, v }),
        () => {},
      )
    load()
    const iv = setInterval(load, on ? FACTORY_FALLBACK_MS : LANE_POLL_MS),
      off = on?.(load)
    return () => ((live = false), clearInterval(iv), off?.())
  }, [dep, n, !get])
  return [got?.dep === dep ? got.v : null, () => setN((x) => x + 1)]
}
// A run with a PR: its log moved it to pr with the URL.
export const hasPr = (i: FactoryItem | undefined, log: FactoryLog[]) =>
  !!i && runLog(i, log).some((l) => l.to === 'pr' && l.reason?.startsWith('https://'))

// The run's brief to the builder: its first user message, hostd's instructions around the prompt (its first line in
// it), shown folded under the task card. undefined: the chat runs no item, or that message is not loaded.
export function briefOf(l: LaneData, events: { type: string; seq: number; text?: string }[]): number | undefined {
  const first = l.item && l.mine ? l.item.prompt.split('\n', 1)[0]! : undefined
  const u = first ? events.find((e) => e.type === 'user') : undefined
  return u && first && u.text?.includes(first) ? u.seq : undefined
}
