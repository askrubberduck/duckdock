import { t } from '../../i18n/index.ts'
import {
  type FactoryAct,
  type FactoryCause,
  type FactoryOffer,
  type FactoryItem,
  HostError,
  isKind,
  needOf,
  waitIdOf,
  type Params,
  type ProjectId,
  type Session,
} from '../../protocol.ts'
import { itemDraft, noteMoved, noteSent } from '../scope.ts'
import type { Client } from '../types.ts'
import type { Told } from './foreman.ts'
import { readFactory } from './reads.ts'
import { actParams, askParams, whyLine } from './words.ts'

// The human's act on an item, at: the item, or its builder chat's question, as the screen shows it. Pass the one it
// drew, never one read at the click: its wait's id says what the human saw. draft: the wait that the human began to
// write for, when it may have changed since. Refused as stale, the line is read again.
export function doAct(
  call: Client['call'],
  host: string,
  at: FactoryItem | NonNullable<Session['asking']>,
  act: FactoryAct,
  draft?: string,
) {
  const p = 'waits' in at ? actParams(at, act) : { project: at.project, key: at.key, wait: at.id, act }
  return orStale(call, host, at, call(host, 'factory.act', { ...p, ...(draft !== undefined && { wait: draft }) }))
}
// An act with the note of the form k (scope.ts itemDraft), on the wait that the note was begun for. Refused as stale, the
// words stay for the wait open by then: the human has seen that it changed.
export async function sendNoted(call: Client['call'], host: string, k: string, i: FactoryItem, a: FactoryAct) {
  const { note, wait } = itemDraft(k)
  try {
    await doAct(call, host, i, a, note?.trim() ? wait : undefined)
    noteSent(k, note)
  } catch (e) {
    const r = isKind(e, 'stale') && (await readFactory(call, host).catch(() => null)),
      now = r && r.items.find((x) => x.project === i.project && x.key === i.key)
    if (r) noteMoved(k, now ? (waitIdOf(now, a.do) ?? needOf(now)?.id) : undefined)
    throw e
  }
}
// The human's word to the foreman, on the stop that the item was drawn with.
export const askForeman = (call: Client['call'], host: string, i: FactoryItem, text: string, pick?: number) =>
  orStale(call, host, i, call(host, 'factory.foreman_ask', askParams(i, text, pick)))
// What a button of the question sends.
export const sendTold = (call: Client['call'], host: string, i: FactoryItem, x: Told) =>
  x.do === 'tell' ? askForeman(call, host, i, x.text, x.pick) : doAct(call, host, i, x)
// A call on what the screen drew: refused as stale, the line is read again and the human told so.
export const orStale = <T>(
  call: Client['call'],
  host: string,
  at: { project?: ProjectId; key: string },
  sent: Promise<T>,
) =>
  sent.catch((e: unknown): never => {
    if (!isKind(e, 'stale')) throw e
    for (const p of new Set([undefined, at.project])) void readFactory(call, host, p).catch(() => {})
    throw new HostError('stale', t('factory.stale', { key: at.key }))
  })
// The human's answer to a repeated cause, on the text that they read.
export const answerCause = (
  call: Client['call'],
  host: string,
  c: Pick<FactoryCause, 'project' | 'id' | 'updatedAt' | 'name'>,
  a: Pick<Params<'factory.cause'>, 'do' | 'text'>,
) =>
  orStale(
    call,
    host,
    { project: c.project, key: c.name },
    call(host, 'factory.cause', { project: c.project, id: c.id, at: c.updatedAt, ...a }),
  )
// The human's answer to the foreman's proposal, on the text that they read.
export const answerOffer = (
  call: Client['call'],
  host: string,
  o: Pick<FactoryOffer, 'project' | 'id' | 'updatedAt'>,
  a: Pick<Params<'factory.offer'>, 'do' | 'text'>,
) =>
  orStale(
    call,
    host,
    { project: o.project, key: t('factory.offer.name') },
    call(host, 'factory.offer', { project: o.project, id: o.id, at: o.updatedAt, ...a }),
  )
// Puts tickets on the line one after another, each as the human's own enqueue; those refused, skipped or not ready are
// told in one error.
export async function enqueueAll(call: Client['call'], host: string, project: ProjectId, keys: readonly string[]) {
  const refused: string[] = []
  for (const key of keys)
    await call(host, 'factory.enqueue', { project, key }).then(
      (r) => {
        for (const x of r.skipped) refused.push(`${x.key}: ${x.reason}`)
        for (const i of r.items) if (i.why?.code === 'notReady') refused.push(`${i.key}: ${whyLine(i.why)}`)
      },
      (e: Error) => refused.push(`${key}: ${e.message}`),
    )
  if (refused.length) throw new Error(refused.join('; '))
}
