// What the foreman did by its rules (ForemanDid) in the words that the app and the TUI show, and the human's way back.
import { locale, t } from '../i18n/index.ts'
import { answerParts, type ForemanDid, type Params, type ProjectId } from '../protocol.ts'
import { whyLine } from './lane.ts'
import type { Client } from './types.ts'

const what = (d: ForemanDid) => {
  switch (d.kind) {
    case 'question':
      return t('foreman.did.answer', { words: d.words ?? '' })
    case 'fault':
      return t('foreman.did.fault', { why: whyLine(d.stop ?? null) })
    case 'twin':
      return t('foreman.did.twin', { of: d.of ?? d.proof?.id ?? '' })
    case 'dispute':
      return t('foreman.did.dispute')
    case 'review':
      return t(d.act === 'swap' ? 'foreman.did.swap' : 'foreman.did.rework')
  }
}
// quote: what it rests on, or what the builder was told; rule: the setting that let it, and how it went; undo: the button;
// note: why there is none, or what the button does not take back.
export function didText(d: ForemanDid) {
  const said = d.kind === 'question' && d.proof && answerParts(d.proof.text)
  const quote = said
    ? {
        by: said.asked ? t('foreman.did.asked', { asked: said.asked }) : t('foreman.from.human'),
        text: said.words,
      }
    : d.kind === 'review' && d.words
      ? { by: t('foreman.did.note'), text: d.words }
      : null
  const note = d.undone
    ? t('foreman.did.undone')
    : d.kind === 'fault'
      ? t('foreman.did.goneFault')
      : !d.undo
        ? t('foreman.did.gone')
        : d.undo === 'answer'
          ? t('foreman.did.works')
          : ''
  return {
    what: what(d),
    ...(quote && { quote }),
    rule: [
      t('foreman.did.by', { kind: t(`foreman.kind.${d.kind}`) }),
      d.result && !d.undone && d.kind !== 'twin' && t(`foreman.did.${d.result}`),
    ]
      .filter(Boolean)
      .join(' '),
    ...(d.undo && { undo: t(`foreman.did.undo.${d.undo}`) }),
    note,
    when: new Date(d.ts).toLocaleString(locale(), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }),
  }
}
// The acts of every project, the newest first.
export const didsOf = <P extends { id: ProjectId; r: { did: ForemanDid[] } }>(projects: readonly P[]) =>
  projects
    .flatMap((p) => p.r.did.filter((d) => d.project === p.id).map((d) => ({ p, d })))
    .toSorted((a, b) => b.d.ts - a.d.ts)
export const undoDid = (
  call: Client['call'],
  host: string,
  d: Pick<ForemanDid, 'project' | 'id'>,
  text?: Params<'factory.foreman_undo'>['text'],
) => call(host, 'factory.foreman_undo', { project: d.project, id: d.id, ...(text && { text }) })
