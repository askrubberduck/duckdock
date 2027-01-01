// The Factory page's menus and an item's acts.
import { foremanOf } from '../../client/factory/foreman.ts'
import {
  actsFor,
  type CardAct,
  CLASS_NAMES,
  failedReview,
  haltText,
  outcomeText,
  type PlainAct,
  PUSH,
  queueIn,
  rankBefore,
  resolveActs,
  short,
} from '../../client/factory/lane.ts'
import { t } from '../../i18n/index.ts'
import { type FactoryAct, type FactoryItem, type GateVerdict, rankable, waitOf } from '../../protocol.ts'
import type { InspectAct } from '../factory/inspect.tsx'
import { type FactoryProject } from '../factory/parts.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// The bar's menu (⋯): the enqueue form, then a submenu a project (Halt or Resume, its settings).

type LineMenuModel = {
  projects: FactoryProject[]
  form: boolean // the enqueue form open under the bar
}
export type LineMenuActions = {
  toggleForm: () => void
  halt: (ps: FactoryProject[], on: boolean) => void
  setUp: (host: string, id: string) => void
}

export const lineMenu = (
  { projects, form }: LineMenuModel,
  { toggleForm, halt, setUp }: LineMenuActions,
): MenuItems => {
  return [
    { label: t('factory.putOnGate'), kbd: 'G', checked: form, act: toggleForm },
    ...(projects.length ? [null] : []),
    ...projects.map((p) => {
      return {
        label: `${p.name} · ${p.host}`,
        hint: p.halted ? t('factory.halted') : undefined,
        sub: [
          p.halted
            ? { label: t('factory.resume'), hint: haltText(p.halted), act: () => halt([p], false) }
            : { label: t('factory.halt'), act: () => halt([p], true) },
          ...(p.config ? [] : [{ label: t('factory.notSetUp'), disabled: true }]),
          null,
          { label: t('factory.settings'), act: () => setUp(p.host, p.id) },
        ],
      }
    }),
  ]
}

// A backlog chip's menu (right-click, ⋯ on a phone): put it last in the queue of each project of its tracker that
// does not have it on its line (the drop's, by keys).
export const chipMenu = (
  { key, projects }: { key: string; projects: FactoryProject[] },
  { put }: { put: (p: FactoryProject) => void },
): MenuItems =>
  projects.map((p) => ({ label: t('factory.pool.putIn', { project: p.name }), title: key, act: () => put(p) }))

// A queued ticket's place in its project's queue without a drag (the act rank's before): up, down, to the top; an end
// disables its own. Not in the queue: none.
export const rankMenu = (
  { items, i }: { items: FactoryItem[]; i: FactoryItem },
  { rank }: { rank: (before: string | null) => void },
): MenuItems => {
  if (!rankable(i)) return []
  const up = rankBefore(items, i, -1),
    down = rankBefore(items, i, 1),
    top = queueIn(items, i.project)[0]!
  return [
    { label: t('menu.moveUp'), disabled: up === undefined, act: () => rank(up ?? null) },
    { label: t('menu.moveDown'), disabled: down === undefined, act: () => rank(down ?? null) },
    { label: t('factory.moveTop'), disabled: top === i, act: () => rank(top.key) },
    null,
  ]
}

type ItemActsModel = {
  i: FactoryItem
  own: boolean // the open card's own row, where a note's act has its form below it already
  going: boolean // a To PR under way here: busy before its list says so
  halted: boolean // its project
  release: boolean // its project's release waits for a sign-off
}
type ItemActsActions = {
  open: () => unknown // its card, for an act with a form there
  send: (a: FactoryAct) => unknown
  resolve: (a: PlainAct) => unknown
  verdict: (v: GateVerdict) => unknown
  signoff: () => InspectAct
  refine: () => unknown
  stop: (go: () => unknown) => unknown // asked first
  escape: () => unknown // its reason's field, on its card
  openTicket?: () => unknown
  openChat?: () => unknown
  halt: () => unknown
}
// An item's acts: its card's buttons and its chip's menu, client/factory/lane.ts actsFor's; then its ticket, its chat
// and its project's halt.
export const itemActs = (
  { i, own, going, halted, release }: ItemActsModel,
  { open, send, resolve, verdict, signoff, refine, stop, escape, openTicket, openChat, halt }: ItemActsActions,
): InspectAct[] => {
  const call = (a: FactoryAct) => () => send(a),
    plain = (a: PlainAct) => () => resolve(a)
  const ACT: Record<CardAct, () => InspectAct[]> = {
    answer: () => (own ? [] : [{ label: t('factory.answer'), act: open }]),
    keep: () => [{ label: t('factory.keep'), act: call({ do: 'keep' }) }],
    dropCriterion: () => [{ label: t('factory.dropCriterion'), act: call({ do: 'dropCriterion' }) }],
    choose: () =>
      (waitOf(i, 'step')?.outcomes ?? []).map((outcome, n) => ({
        label: outcomeText(outcome),
        act: call({ do: 'choose', outcome }),
        ...(!n && { primary: true }),
      })),
    go: () => [{ label: t('factory.go'), act: () => verdict('go'), primary: true }],
    goAll: () => [
      { label: t('factory.writes.goAll'), act: call({ do: 'go', rows: (i.writes ?? []).map((_, n) => n) }) },
    ],
    kill: () => [{ label: t('factory.kill'), act: () => verdict('kill'), danger: true }],
    defer: () => [{ label: t('factory.defer'), act: () => verdict('defer') }],
    research: () => [{ label: t('factory.research'), act: () => verdict('research') }],
    clarify: () => (own ? [] : [{ label: t('factory.clarify'), act: open }]),
    sign: () => [
      {
        label: t('factory.accept.sha', { sha: short(i.sha!) }),
        title: i.sha!,
        act: call({ do: 'sign' }),
        primary: true,
      },
    ],
    signoff: () => [signoff()],
    refine: () => [{ label: t('factory.refine'), title: t('factory.refineTip'), act: refine }],
    rework: () => (own ? [] : [{ label: t('factory.rework'), act: open }]),
    return: () => [{ label: t('factory.return'), act: call({ do: 'return' }) }],
    rerun: () => [{ label: t('factory.rerun'), act: plain('rerun'), primary: true }],
    skip: () => [{ label: t('factory.skip'), act: plain('skip') }],
    swap: () => [{ label: t('factory.swap'), act: plain('swap') }],
    already: () => [{ label: t('factory.doneAlready'), act: plain('already') }],
    reviewAgain: () => [{ label: t('factory.reviewAgain'), act: plain('reviewAgain') }],
    amend: () => (own ? [] : [{ label: t('factory.amend'), title: t('factory.amendTip'), act: open }]),
    requeue: () => [{ label: t('factory.requeue'), act: plain('requeue') }],
    toPr: () => [{ label: t(failedReview(i) ? 'factory.toPrAnyway' : 'factory.toPr'), act: plain('toPr') }],
    drop: () => [{ label: t('factory.drop'), act: plain('drop'), danger: true }],
    stop: () => [{ label: t('factory.stop'), act: () => stop(call({ do: 'stop' })), danger: true }],
    settle: () => [{ label: t('factory.settle'), title: t('factory.settleWhy'), act: call({ do: 'settle' }) }],
    escape: () => [{ label: t('factory.escape'), act: escape }],
    class: () =>
      CLASS_NAMES.filter((c) => c !== i.class).map((c) => ({
        label: t('factory.classSet', { cls: c }),
        act: call({ do: 'class', class: c }),
        cls: c,
      })),
  }
  return [
    ...actsFor(going ? { ...i, waits: [PUSH] } : i, { signoff: release }, Date.now())
      // the foreman's card below has them
      .filter((k) => !own || !foremanOf(i)?.act || !resolveActs(i).some((a) => a === k))
      .flatMap((k) => ACT[k]())
      // one primary: the first
      .map((y, n, all) => (y.primary && all.findIndex((z) => z.primary) !== n ? { ...y, primary: false } : y)),
    ...(openTicket && i.url ? [{ label: t('work.menu.openTicket'), act: openTicket }] : []),
    // the card has its own in its head
    ...(openChat && !own ? [{ label: t('work.openChat'), act: openChat }] : []),
    { label: t(halted ? 'factory.resume' : 'factory.halt'), act: halt },
  ]
}
