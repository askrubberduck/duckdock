/** @jsxImportSource react */
// The controls that answer an item's wait, the same on the Factory page, in the chat's lane and on the ticket page: the
// note's field and the buttons of a document, a stopped task, a proposal and a merge. Each screen puts them
// into its own card. The unsent note is one for all the screens (client/domains/answers.ts).
import type { ReactNode } from 'react'

import type { ItemDraft } from '../../client/domains/answers.ts'
import { mainAct } from '../../client/factory/foreman.ts'
import { gateAct } from '../../client/factory/gate.ts'
import {
  dropAsk,
  gateVerdicts,
  outcomeText,
  type ResolveAct,
  resolveActs,
  resolveLabel,
  type Shown,
  short,
} from '../../client/factory/lane.ts'
import { noteOf, typeNote, useItemDrafts } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { type FactoryAct, type FactoryItem, waitOf, type WaitOf } from '../../protocol.ts'

type AnswerCx = {
  i: FactoryItem
  k: string // the item's drafts: host/project/key
  drafts: Record<string, ItemDraft>
  send: (a: FactoryAct, k?: string) => unknown // k: the form whose note goes with it
  confirm: (a: ReturnType<typeof dropAsk>) => void // an act that no call undoes, asked first
  prim?: (f: () => unknown) => () => unknown // the main button's act, for a page's own key
  busy?: boolean // a call is under way
}
const same = (f: () => unknown) => f

// The note k of the wait.
function noteField(
  { drafts }: Pick<AnswerCx, 'drafts'>,
  { k, wait, label }: { k: string; wait: string | undefined; label: string },
) {
  return (
    <input
      className="input grow"
      aria-label={label}
      placeholder={label}
      value={noteOf(drafts[k], wait) ?? ''}
      onChange={(e) => typeNote(k, e.target.value, wait)}
    />
  )
}
const noteArg = (words: string | undefined) => (words?.trim() ? { note: words } : {})

type Button = { id: string; label: string; act: () => unknown; main?: boolean; danger?: boolean }
const button = ({ busy, prim = same }: Pick<AnswerCx, 'busy' | 'prim'>, { id, label, act, main, danger }: Button) => (
  <button
    key={id}
    disabled={busy}
    className={danger ? 'btn danger sm' : main ? 'btn sm solid' : 'btn sm'}
    onClick={main ? prim(act) : act}
  >
    {label}
  </button>
)

const stepActs = (cx: AnswerCx, n: WaitOf<'step'>) => (
  <>
    {noteField(cx, { k: cx.k, wait: n.id, label: t('factory.rejectNote') })}
    {n.outcomes.map((outcome, nth) =>
      button(cx, {
        id: outcome,
        label: outcomeText(outcome),
        main: !nth,
        act: () => cx.send({ do: 'choose', outcome, ...noteArg(noteOf(cx.drafts[cx.k], n.id)) }, cx.k),
      }),
    )}
  </>
)

// A stopped task's acts; extra: a screen's own, before its way past the line.
function holdActs(cx: AnswerCx, extra?: ReactNode) {
  const { i, send, confirm } = cx,
    acts = resolveActs(i),
    main = mainAct(i)
  const one = (x: ResolveAct) => {
    const go = () => send({ do: x })
    return button(cx, {
      id: x,
      label: resolveLabel(i, x),
      main: x === main,
      danger: x === 'drop',
      act: x === 'drop' ? () => confirm(dropAsk(i.key, go)) : go,
    })
  }
  return (
    <>
      {acts.filter((x) => x === 'requeue').map(one)}
      {extra}
      {acts.filter((x) => x !== 'requeue').map(one)}
    </>
  )
}

// A proposal's verdicts and a merge's accept, where the screen has no form of its own (the Factory's: gate.tsx). A write
// batch goes on only there, where its rows show.
function gateActs(cx: AnswerCx, n: WaitOf<'go' | 'merge'>) {
  const { i, k, drafts, send, confirm } = cx
  if (n.kind === 'merge') {
    // no accept mends it: the work is the human's to finish or to give up
    if (!('sign' in n)) {
      const d = dropAsk(i.key, () => send({ do: 'drop' }))
      return (
        <>
          {waitOf(i, 'merge')?.why?.code === 'M3timeout'
            && button(cx, { id: 'retest', label: t('factory.retest'), main: true, act: () => send({ do: 'retest' }) })}
          {button(cx, { id: 'drop', label: t('factory.drop'), danger: true, act: () => confirm(d) })}
        </>
      )
    }
    return button(cx, {
      id: 'sign',
      label: t('factory.accept.sha', { sha: short(n.id) }),
      main: true,
      act: () => send({ do: 'sign' }),
    })
  }
  const go = (v: Parameters<typeof gateAct>[1]) => () => send(gateAct(i, v, {}, noteOf(drafts[k], n.id)), k)
  return (
    <>
      {noteField(cx, {
        k,
        wait: n.id,
        label: t('factory.note'),
      })}
      {!i.writes && button(cx, { id: 'go', label: t('factory.enqueue'), main: true, act: go('go') })}
      {gateVerdicts(i).map((v) =>
        button(cx, {
          id: v,
          label: t(`factory.${v}`),
          danger: v === 'kill',
          act:
            v === 'kill'
              ? () => confirm({ text: t('factory.killAsk', { key: i.key }), label: t('factory.kill'), act: go(v) })
              : go(v),
        }),
      )}
    </>
  )
}

// The controls of what the item waits for; null: its card has its own (a question), or it is answered elsewhere.
export function answerActs(cx: AnswerCx, n: Shown): ReactNode {
  switch (n.kind) {
    case 'step':
      return stepActs(cx, n)
    case 'hold':
      return holdActs(cx)
    case 'go':
    case 'merge':
      return gateActs(cx, n as WaitOf<'go' | 'merge'>)
    default:
      return null
  }
}
// The same as a component, for a page that a letter in the note must not draw again.
export function Answer({ n, ...cx }: Omit<AnswerCx, 'drafts'> & { n: Shown }) {
  return answerActs({ ...cx, drafts: useItemDrafts() }, n)
}
