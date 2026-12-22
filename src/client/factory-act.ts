import { t } from '../i18n/index.ts'
import { adviceFor, type FactoryAct, type FactoryItem, HostError, isKind, type Session, waitIdOf } from '../protocol.ts'
import { readFactory } from './factory-reads.ts'
import type { Client } from './types.ts'

// The human's act on an item, at: the item, or its builder chat's question, as the screen shows it. Pass the one it
// drew, never one read at the click: its wait's id says what the human saw. draft: the wait that the human began to
// write for, when it may have changed since. Refused as stale, the line is read again.
// Its run's product decision is confirmed or not by the decision's own number (Ruling).
export type Ruling = { do: 'confirm'; decision: number; ok: boolean }
export function doAct(
  call: Client['call'],
  host: string,
  at: FactoryItem | NonNullable<Session['asking']>,
  act: FactoryAct | Ruling,
  draft?: string,
) {
  if (act.do === 'confirm')
    return call(host, 'factory.confirm', { project: at.project, decision: act.decision, ok: act.ok })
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
