import { t } from '../i18n/index.ts'
import {
  adviceFor,
  type FactoryAct,
  type FactoryCause,
  type FactoryOffer,
  type FactoryItem,
  HostError,
  isKind,
  type Params,
  type ProjectId,
  type Session,
  waitIdOf,
} from '../protocol.ts'
import { readFactory } from './factory-reads.ts'
import { whyLine } from './lane.ts'
import type { Client } from './types.ts'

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
  const wait = draft ?? ('waits' in at ? waitIdOf(at, act.do) : at.id)
  const advice = 'waits' in at ? adviceFor(at, act.do) : undefined
  return orStale(
    call,
    host,
    at,
    call(host, 'factory.act', {
      project: at.project,
      key: at.key,
      ...(wait !== undefined && { wait }),
      ...(advice !== undefined && { advice }),
      act,
    }),
  )
}
// A call on what the screen drew: refused as stale, the line is read again and the human told so.
export const orStale = <T>(
  call: Client['call'],
  host: string,
  at: Pick<FactoryItem, 'project' | 'key'>,
  sent: Promise<T>,
) =>
  sent.catch((e: unknown): never => {
    if (!isKind(e, 'stale')) throw e
    for (const p of [undefined, at.project]) void readFactory(call, host, p).catch(() => {})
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
