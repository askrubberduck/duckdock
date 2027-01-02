// The Factory page, the app's and the TUI's alike: what needs the human, what goes on, what is put off and what got done,
// in plain words, with what the human may press on each. The facts are screen.ts's. The frontends only render it and
// carry out a press (press, or what they open themselves).
import { t, tn } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import {
  actsOf,
  atGate,
  baseOf,
  builderOf,
  FACTORY_DEFAULTS,
  type FactoryItem,
  type FactoryWhy,
  type FactoryWhyCode,
  isJudging,
  isOffLine,
  needOf,
  needsHuman,
  perKind,
  placeOf,
  type Need,
  type Session,
  waitOf,
} from '../../protocol.ts'
import { trimDollars } from '../look.ts'
import type { Client } from '../types.ts'
import { answerOffer, askForeman, enqueueAll, sendTold } from './act.ts'
import { didsOf, didText } from './foreman-did.ts'
import { foremanOf, mainFirst, type Told } from './foreman.ts'
import { gateAct } from './gate.ts'
import { candidateOf, critsOf, dropAsk, outcomeText, pathText, queueIn, trailOf } from './lane.ts'
import { offerText } from './offer.ts'
import { projectName, type factoryScreen, type ScreenOther, type ScreenProject, type ScreenTok } from './screen.ts'
import { resolveLabel, titleOf, whyLine } from './words.ts'

// What a press does. told: an act on the item or the human's word to the foreman. open: the frontend's own places.
export type PageDo =
  | { told: Told }
  | { say: string } // the human's words to the foreman
  | { offer: 'take' | 'decline' | 'ask'; text?: string }
  | { signoff: true }
  | { resume: true } // the provider that the item waits for, tried now
  | { take: string[] } // tickets that nobody gave the factory
  | { open: 'chat' | 'ticket' | 'pr' | 'settings' }
// A button, a menu's row or an answer. words: a line to type first, the act's note (needed: no act without it). sure: asked
// first. done: what the page says after it went through.
export interface PageAct {
  id: string
  label: string
  tip?: string
  main?: true
  danger?: true
  words?: { label: string; needed?: true }
  sure?: { text: string; label: string }
  done?: string
  go: (words: string) => PageDo
}
// Whom a press is for.
export type PageOn = { k: string; p?: ScreenProject; i?: FactoryItem; other?: ScreenOther }
export type PageNeed = PageOn & {
  ask: string // this very question: what is typed for it never goes to the next one
  from: string // its key, its project where there are several
  title: string
  q: string
  why: string
  answers: PageAct[] // numbered
  own?: PageAct // the human's own words
  acts: PageAct[]
  menu: PageAct[]
  detail?: 'changes' | 'doc' | 'release'
}
export type PageRow = PageOn & {
  p: ScreenProject
  i: FactoryItem
  title: string
  from: string
  say: string
  run?: number // it goes on, since when
  at?: number // it got done
  act?: PageAct
  menu: PageAct[]
}

const open = (to: Extract<PageDo, { open: unknown }>['open'], label: string): PageAct => ({
  id: to,
  label,
  go: () => ({ open: to }),
})
const noted = (words: string) => (words.trim() ? { note: words.trim() } : {})
const upper = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1)
const sentence = (s: string) => (s ? upper(/[.!?…»]$/.test(s) ? s : `${s}.`) : '')

// The reasons for the human's accept, in words without the codes that hostd's facts have.
const ACCEPT: Partial<
  Record<
    FactoryWhyCode,
    `factory.page.why.${'paths' | 'unlisted' | 'big' | 'binary' | 'near' | 'deep' | 'rest' | 'bot' | 'unmet' | 'unread' | 'rule'}`
  >
> = {
  M1: 'factory.page.why.unread',
  M1unmet: 'factory.page.why.unmet',
  M5: 'factory.page.why.paths',
  M5unlisted: 'factory.page.why.unlisted',
  M6: 'factory.page.why.rule',
  M6big: 'factory.page.why.big',
  M6binary: 'factory.page.why.binary',
  M6near: 'factory.page.why.near',
  M6deep: 'factory.page.why.deep',
  M6rest: 'factory.page.why.rest',
  M6bot: 'factory.page.why.bot',
}
const acceptWhy = (why: FactoryWhy | null) => {
  const k = why && ACCEPT[why.code]
  return [k ? t(k, why.args) : '', t('factory.page.why.green')].filter(Boolean).join(' ')
}

// What a stop on a failed review lacks, in the criteria's own words.
const unmetOf = (i: FactoryItem) => {
  const failed = i.why?.args.ids ? critsOf(i.prompt, i.verdict).filter((c) => c.mark === 'fail') : []
  return failed.length
    ? t('factory.page.why.unmet', { what: failed.map((c) => c.text.replace(/\.$/, '')).join('; ') })
    : ''
}

// What the human may do with a ticket beside its one main thing. first: its project's queue has others before it.
function menuOf({ p, i }: ScreenTok, now: number, shown: readonly string[] = []): PageAct[] {
  const can = new Set(actsOf(i, now).filter((a) => !shown.includes(a))),
    gone = { sure: (({ text, label }) => ({ text, label }))(dropAsk(i.key, () => {})), danger: true as const }
  const said = (id: 'defer' | 'requeue' | 'drop'): PageAct => ({
    id,
    label: t(`factory.page.${id}`),
    done: t(`factory.page.did.${id}`),
    go: () => ({ told: { do: id } }),
  })
  const queue = queueIn(p.items, p.id)
  return [
    ...(builderOf(i)?.session ? [open('chat', t('work.openChat'))] : []),
    ...(i.url ? [open('ticket', t('work.menu.openTicket'))] : []),
    ...(i.pr ? [open('pr', t('factory.page.openPr'))] : []),
    ...(can.has('rank') && queue.indexOf(i) > 0
      ? [
          {
            id: 'first',
            label: t('factory.page.first'),
            go: () => ({ told: { do: 'rank' as const, before: queue[0]!.key } }),
          },
        ]
      : []),
    ...(waitOf(i, 'outage')
      ? [{ id: 'resume', label: t('factory.page.resume'), go: () => ({ resume: true as const }) }]
      : []),
    ...(can.has('return')
      ? [
          {
            id: 'return',
            label: t('factory.page.back'),
            words: { label: t('factory.page.backWhy') },
            done: t('factory.page.did.return'),
            go: (words: string) => ({ told: { do: 'return' as const, ...noted(words) } }),
          },
        ]
      : []),
    ...(can.has('defer') ? [said('defer')] : []),
    ...(can.has('requeue') ? [said('requeue')] : []),
    ...(can.has('escape')
      ? [
          {
            id: 'escape',
            label: t('factory.page.escape'),
            words: { label: t('factory.page.escapeWhy'), needed: true as const },
            go: (reason: string) => ({ told: { do: 'escape' as const, reason: reason.trim() } }),
          },
        ]
      : []),
    ...(can.has('settle')
      ? [
          {
            id: 'settle',
            label: t('factory.page.settle'),
            tip: t('factory.settleWhy'),
            go: () => ({ told: { do: 'settle' as const } }),
          },
        ]
      : []),
    ...(can.has('drop') ? [{ ...said('drop'), ...gone }] : []),
    ...(can.has('kill') ? [{ ...said('drop'), ...gone, go: () => ({ told: { do: 'kill' as const } }) }] : []),
  ]
}

type Form = Pick<PageNeed, 'q' | 'why' | 'answers' | 'acts'> & Partial<Pick<PageNeed, 'own' | 'detail'>>
// What a ticket's wait asks the human, and what they may press.
function formOf(i: FactoryItem, n: Need, now: number): Form {
  const f = foremanOf(i),
    plain = f?.plain
  const answers = (to: 'answer' | 'say'): Pick<Form, 'answers' | 'own'> => ({
    answers: (plain?.answers ?? []).map((a, x) => ({
      id: `answer${x}`,
      label: a.label,
      tip: a.words && a.words !== a.label ? `«${a.words}». ${a.does}` : a.does,
      done: t('factory.page.did.answer'),
      go: () => ({ told: a.send }),
    })),
    own: {
      id: 'own',
      label: t('factory.page.own'),
      words: { label: t('factory.page.own'), needed: true },
      done: t('factory.page.did.answer'),
      go: (words) => (to === 'answer' ? { told: { do: 'answer', text: words.trim() } } : { say: words.trim() }),
    },
  })
  return perKind<Need['kind'], Form>(
    {
      question: (n) => {
        const a = answers('answer')
        return {
          q: plain?.question ?? n.text,
          why: f?.reason ?? t('factory.page.why.question'),
          acts: [],
          ...a,
          // the builder's own options, where the foreman gives none
          ...(!a.answers.length && {
            answers: (n.options ?? []).map((o, x) => ({
              id: `option${x}`,
              label: o.label,
              ...(o.description && { tip: o.description }),
              done: t('factory.page.did.answer'),
              go: () => ({ told: { do: 'answer' as const, text: o.label } }),
            })),
          }),
        }
      },
      approval: (n) => ({
        q: n.questions[0]?.text ?? t('factory.feed.q.approval'),
        why: t('factory.page.why.approval'),
        answers: [],
        acts: [{ ...open('chat', t('work.openChat')), main: true }],
      }),
      step: (n) => ({
        q: n.question ?? t('factory.feed.q.step'),
        why: '',
        answers: [],
        detail: 'doc',
        acts: n.outcomes.map((outcome, x) => ({
          id: outcome,
          label: outcomeText(outcome),
          ...(x ? { words: { label: t('factory.page.backWhy') } } : { main: true as const }),
          go: (words) => ({ told: { do: 'choose', outcome, ...noted(words) } }),
        })),
      }),
      hold: ({ why }) => ({
        q: t(why?.code === 'protected' ? 'factory.page.q.ci' : 'factory.page.q.hold'),
        why: unmetOf(i) || sentence(whyLine(why)),
        answers: [],
        detail: 'changes',
        acts: mainFirst(i)
          .filter((a) => a !== 'drop')
          .map((a, x) => ({
            id: a,
            label: a === 'requeue' ? t('factory.page.requeue') : resolveLabel(i, a),
            ...(!x && { main: true as const }),
            ...(a === 'requeue' && { done: t('factory.page.did.requeue') }),
            go: () => ({ told: { do: a } }),
          })),
      }),
      go: () =>
        i.why?.code === 'asks'
          ? { q: plain?.question ?? whyLine(i.why), why: f?.reason ?? '', acts: [], ...answers('say') }
          : {
              q: t(i.writes ? 'factory.page.q.writes' : 'factory.feed.q.go'),
              why: i.writes ? [...new Set(i.writes.map((w) => w.why))].join('; ') : sentence(whyLine(i.why)),
              answers: [],
              acts: [
                {
                  id: 'go',
                  label: t(i.writes ? 'factory.page.apply' : 'factory.page.take'),
                  main: true,
                  ...(!i.writes && { done: t('factory.page.did.go') }),
                  go: () => ({ told: gateAct(i, 'go', {}, undefined) }),
                },
              ],
            },
      watch: (n) => ({
        q: t('factory.page.q.watch'),
        why: n.note,
        answers: [],
        acts: [
          { ...open('chat', t('work.openChat')), main: true },
          { id: 'requeue', label: t('factory.page.requeue'), go: () => ({ told: { do: 'requeue' } }) },
        ],
      }),
      merge: (n) => {
        const unmet = n.why?.code === 'M1unmet'
        if (n.why?.code === 'M3timeout')
          return {
            q: t('factory.page.q.retest'),
            why: t('factory.page.why.retest', n.why.args),
            answers: [],
            acts: [
              {
                id: 'retest',
                label: t('factory.retest'),
                main: true,
                done: t('factory.page.did.retest'),
                go: () => ({ told: { do: 'retest' } }),
              },
            ],
          }
        if (!n.sign)
          return {
            q: t('factory.page.q.stuck'),
            why: sentence(whyLine(n.why)),
            answers: [],
            acts: i.pr ? [{ ...open('pr', t('factory.page.openPr')), main: true }] : [],
          }
        return {
          q: t(unmet ? 'factory.page.q.unmet' : 'factory.page.q.accept'),
          why: acceptWhy(n.why),
          answers: [],
          detail: 'changes',
          acts: [
            {
              id: 'sign',
              label: t(unmet ? 'factory.page.acceptUnmet' : 'factory.accept'),
              main: true,
              done: t('factory.page.did.sign'),
              go: () => ({ told: { do: 'sign' } }),
            },
            ...(actsOf(i, now).includes('return')
              ? [
                  {
                    id: 'return',
                    label: t('factory.return'),
                    words: { label: t('factory.page.backWhy'), needed: true as const },
                    done: t('factory.page.did.return'),
                    go: (words: string): PageDo => ({ told: { do: 'return', ...noted(words) } }),
                  },
                ]
              : []),
          ],
        }
      },
    },
    n,
  )
}

const WEEK = 7 * Duration.Day
const movesOf = ({ p, i }: ScreenTok) => p.log.filter((l) => l.key === i.key && l.run === i.run && l.from !== l.to)
const WAITING: readonly FactoryWhyCode[] = ['M3', 'M3none', 'M3late', 'M3untested']
// What goes on with a ticket that needs nobody, in a few words.
function goesOn({ p, i }: ScreenTok): string {
  if (p.halted) return t('factory.page.on.halted')
  if (waitOf(i, 'outage')) return t('factory.page.on.outage')
  const at = placeOf(i),
    own = i.steps.find((x) => x.id === at)?.title
  if (own) return own
  if (at === 'proposed') return t('factory.page.on.read')
  if (at === 'hold') return t('factory.page.on.again')
  if (waitOf(i, 'question')) return t('factory.page.on.question')
  if (baseOf(at) === 'build')
    return t(
      i.attempts > 0 || i.verdict?.pass === false
        ? 'factory.page.on.fix'
        : i.doc
          ? 'factory.page.on.write'
          : 'factory.page.on.build',
    )
  if (isJudging(at)) return t(baseOf(at) === 'check' ? 'factory.page.on.check' : 'factory.page.on.review')
  if (baseOf(at) === 'pr') return t('factory.page.on.pr')
  const why = waitOf(i, 'merge')?.why?.code
  return t(
    why === 'mergeQueue'
      ? 'factory.page.on.line'
      : why && WAITING.includes(why)
        ? 'factory.page.on.ci'
        : 'factory.page.on.merge',
  )
}
// Why a ticket stands in the queue.
function queues({ p, i }: ScreenTok, first: boolean): string {
  const on = waitOf(i, 'blockers')
  if (p.halted) return t('factory.page.on.halted')
  if (on) return t('factory.page.on.after', { keys: on.keys.join(', ') })
  return i.why?.code === 'week' ? sentence(whyLine(i.why)) : t(first ? 'factory.page.on.next' : 'factory.page.on.queue')
}
const DONE: Partial<
  Record<
    string,
    | 'factory.page.end.doc'
    | 'factory.page.end.writes'
    | 'factory.page.end.already'
    | 'factory.page.end.undone'
    | 'factory.page.end.closed'
  >
> = {
  accepted: 'factory.page.end.doc',
  applied: 'factory.page.end.writes',
  already: 'factory.page.end.already',
  escaped: 'factory.page.end.undone',
  closed: 'factory.page.end.closed',
}
function ended(x: ScreenTok): string {
  const { i } = x,
    as = DONE[placeOf(i)]
  if (as) return t(as)
  if (i.release) return t('factory.feed.done.released', { tag: i.release })
  if (i.signed && i.signed === i.sha) return t('factory.page.end.yours')
  const alone = x.p.log.some(
    (l) => l.key === i.key && l.run === i.run && /^merged(Small|Usual|Big)$/.test(l.code ?? ''),
  )
  return t(alone ? 'factory.page.end.alone' : 'factory.page.end.merged')
}

type FactoryPage = ReturnType<typeof factoryPage>
export function factoryPage(s: ReturnType<typeof factoryScreen>, now: number) {
  const many = s.projects.length > 1,
    from = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(' · '),
    name = (p: ScreenProject) => many && projectName(s.projects, p)
  const needs: PageNeed[] = [
    ...s.yous.map(({ k, p, i }): PageNeed => {
      const n = needOf(i)!,
        form = formOf(i, n, now)
      return {
        ...{ k, p, i, ask: `${i.run}/${n.kind}/${n.id}`, from: from(i.key, name(p)), title: titleOf(i), ...form },
        menu: menuOf(
          { k, p, i },
          now,
          form.acts.map((a) => a.id),
        ).filter((m) => !form.acts.some((a) => a.id === m.id)),
      }
    }),
    ...s.signoffs.map((p): PageNeed => {
      const tag = p.releases?.next ?? '',
        n = candidateOf(p.items).length
      return {
        ...{ k: `${p.host}/${p.id}/signoff`, p, ask: tag, from: from(tag, name(p)), title: t('factory.page.release') },
        ...{ q: t('factory.feed.q.signoff', { tag }), why: tn('factory.page.why.release', n) },
        ...{ answers: [], menu: [], detail: 'release' as const },
        acts: [
          {
            id: 'signoff',
            label: t('factory.page.ship'),
            main: true,
            done: t('factory.page.did.ship', { tag }),
            go: () => ({ signoff: true }),
          },
        ],
      }
    }),
    ...s.others.map((other): PageNeed => {
      const at = { k: other.k, ask: other.k, other, from: many ? other.name : '', answers: [], menu: [] }
      if (other.what === 'offer') {
        const x = offerText(other.offer)
        return {
          ...{ ...at, title: t('factory.offer.name'), q: x.question, why: other.offer.rule },
          answers: [
            { id: 'take', label: x.yes.label, tip: x.yes.does, go: () => ({ offer: 'take' }) },
            { id: 'decline', label: x.no.label, tip: x.no.does, go: () => ({ offer: 'decline' }) },
          ],
          own: {
            id: 'own',
            label: t('factory.page.own'),
            words: { label: t('factory.page.own'), needed: true },
            go: (text) => ({ offer: 'ask', text: text.trim() }),
          },
          acts: [],
        }
      }
      return other.what === 'approval'
        ? {
            ...{ ...at, title: other.q, q: t('factory.feed.q.approval'), why: t('factory.page.why.approval') },
            acts: [{ ...open('chat', t('work.openChat')), main: true }],
          }
        : {
            ...{ ...at, title: other.name, q: t('factory.page.q.settings'), why: sentence(other.q) },
            acts: [{ ...open('settings', t('factory.settingsOpen')), main: true }],
          }
    }),
  ]
  const sections = {
    doing: [] as PageRow[],
    queue: [] as PageRow[],
    off: [] as PageRow[],
    ideas: [] as PageRow[],
    done: [] as PageRow[],
  }
  for (const x of s.toks) {
    const { k, p, i } = x,
      at = placeOf(i)
    if (needsHuman(i) || at === 'dropped') continue
    const row = { ...{ k, p, i }, title: titleOf(i), from: from(i.key, name(p)), menu: menuOf(x, now) },
      since = Math.max(...movesOf(x).map((l) => l.ts), i.createdAt)
    if (isOffLine(at)) {
      // when it landed: a held window's end moves it once more
      const ts = movesOf(x).find((l) => isOffLine(l.to))?.ts ?? i.updatedAt
      if (now - ts < WEEK || i.unsettled) sections.done.push({ ...row, say: ended(x), at: ts })
    } else if (i.phase === 'deferred' || waitOf(i, 'go')?.by === 'ticket') {
      const idea = i.source === 'agent' && !builderOf(i)
      const act: PageAct = {
        id: 'go',
        label: t(idea ? 'factory.page.take' : 'factory.page.anyway'),
        done: t('factory.page.did.go'),
        go: () => ({ told: gateAct(i, 'go', {}, undefined) }),
      }
      sections[idea ? 'ideas' : 'off'].push({
        ...{ ...row, act, menu: row.menu.filter((m) => m.id !== 'go') },
        say: idea ? t('factory.page.idea', { key: i.spawnedFrom ?? '' }) : sentence(putOff(i.why)),
      })
    } else if (i.phase === 'queued') {
      // another copy of the repository may have them on its line
      const off = (waitOf(i, 'blockers')?.off ?? []).filter(
        (key) => !s.toks.some((y) => y.i.key === key && (y.p === p || (p.origin && y.p.origin === p.origin))),
      )
      sections.queue.push({
        ...{ ...row, say: queues(x, !sections.queue.some((y) => y.p === p)) },
        // it never moves until someone gives these to the factory
        ...(off.length && {
          act: { id: 'take', label: t('factory.page.takeToo', { keys: off.join(', ') }), go: () => ({ take: off }) },
        }),
      })
    } else sections.doing.push({ ...row, say: goesOn(x), ...(!p.halted && { run: since }) })
  }
  const cap = s.projects.map((p) => p.config?.weekUsd ?? FACTORY_DEFAULTS.weekUsd),
    spent = { usd: trimDollars(Math.round(s.projects.reduce((n, p) => n + p.week, 0))) }
  return {
    needs,
    doing: sections.doing,
    queue: sections.queue,
    off: sections.off,
    ideas: sections.ideas,
    done: sections.done.toSorted((a, b) => b.at! - a.at!),
    stopped: s.stopped,
    week: cap.every((c) => c !== false)
      ? t('factory.page.week', { ...spent, max: trimDollars(cap.reduce<number>((n, c) => n + Number(c), 0)) })
      : t('factory.page.weekOpen', spent),
  }
}
// Why it was put off: the reason alone, the section says the rest.
const putOff = (why: FactoryWhy | null) =>
  !why
    ? ''
    : why.code === 'aside' || why.code === 'blocked'
      ? String(why.args.text)
      : why.code === 'deferredNote'
        ? String(why.args.note)
        : why.code === 'deferred'
          ? t('factory.page.yours')
          : whyLine(why)

// What an opened task shows: what was checked, what the foreman did by itself, its way and its cost.
export function detailsOf({ p, i }: ScreenTok) {
  return {
    // what no tracker shows: an agent's proposal, whose words nobody has read yet
    brief: atGate(placeOf(i)) || !i.url ? i.prompt : '',
    checked: critsOf(i.prompt, i.verdict).map((c) => ({
      text: c.text,
      ok: c.mark === 'none' ? null : c.mark === 'pass',
      ...(c.evidence && { proof: c.evidence }),
    })),
    notes: i.verdict?.notes ?? '',
    did: didsOf([p])
      .filter((x) => x.d.key === i.key)
      .map(({ d }) => ({ d, x: didText(d) })),
    steps: trailOf(i, p.log)
      .filter((x) => x.ts)
      .map((x) => ({ ts: x.ts!, text: pathText(x), ...(x.mark === 'x' && { bad: true }) })),
    cost: t('factory.page.cost', { usd: trimDollars(i.costUsd), max: trimDollars(i.limits.maxUsd), turns: i.turns }),
  }
}
export const releaseNotes = (p: ScreenProject) => candidateOf(p.items).map(titleOf)
// The line moves it by itself: its project runs, and it waits for no provider, tracker, forge or merge by hand.
const copes = ({ run, i }: PageRow) => !!run && baseOf(placeOf(i)) !== 'pr' && i.waits.every((w) => w.by === 'line')
// The empty page's words: nothing waits for the human. none: no task at all.
export const calm = (x: Pick<FactoryPage, 'doing' | 'queue' | 'stopped'>) =>
  x.doing.length + x.queue.length
    ? {
        title: t(x.doing.length && x.doing.every(copes) ? 'factory.feed.calm' : 'factory.feed.none'),
        text: x.stopped ? '' : x.doing.length ? tn('factory.page.calm', x.doing.length) : t('factory.page.calmQueue'),
      }
    : { title: t('factory.page.free'), text: t('factory.page.freeHow') }

// Carries out a press that is a call; the frontend does those that open a place.
export function press(
  call: Client['call'],
  { p, i, other }: PageOn,
  d: Exclude<PageDo, { open: unknown }>,
): Promise<unknown> {
  const host = p?.host ?? other!.host
  if ('told' in d) return sendTold(call, host, i!, d.told)
  if ('say' in d) return askForeman(call, host, i!, d.say)
  if ('offer' in d)
    return other?.what === 'offer'
      ? answerOffer(call, host, other.offer, { do: d.offer, text: d.text })
      : Promise.resolve()
  if ('signoff' in d) return call(host, 'factory.release_signoff', { project: p!.id, sha: p!.signoff! })
  if ('take' in d) return enqueueAll(call, host, p!.id, d.take)
  const agent = waitOf(i!, 'outage')?.agent
  return Promise.all(
    p!.r.providers
      .filter((x) => !agent || x.agent === agent)
      .map((x) => call(host, 'factory.providerResume', { key: x.key })),
  )
}
export const chatOn = (sessions: readonly Session[], { i, other }: PageOn) =>
  other?.what === 'approval'
    ? sessions.find((x) => x.id === other.chat.id)
    : i && sessions.find((x) => x.id === builderOf(i)?.session)
