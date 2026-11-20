import { creditsText, resetText, usageNote, windowLabel } from '../../client/models.ts'
import { ctxLevel, ctxPct, notify, span, tokens, windowLevel } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { locale, t } from '../../i18n/index.ts'
import { midTurn, type AgentUsage } from '../../protocol.ts'
import { bar } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cur, Item, Run, SetPop } from './pop.ts'

type Usage = Record<string, AgentUsage> // by "host/agent" (uKey)

const lvl = (l: string) => (l === 'err' ? C.err : l === 'warn' ? C.warn : C.text)
export const line = (left: string, fg: string = C.text, indent = ''): Item => ({
  left: indent + left,
  right: '',
  fg,
  keep: true,
})
// A reading's plan windows as bars, its credits, else why there are none.
export function limitRows(u: AgentUsage, now: number, indent = ''): Item[] {
  const w = Math.max(...u.windows.map((y) => windowLabel(y.label).length))
  return [
    ...u.windows.map((x) =>
      line(
        `${windowLabel(x.label).padEnd(w)} ${bar(x.usedPercent ?? 0, 10)} ${x.usedPercent === null ? '?' : `${x.usedPercent}%`}  ${x.resetsAt ? resetText(x.resetsAt, now) : ''}`,
        lvl(windowLevel(x)),
        indent,
      ),
    ),
    ...(u.credits ? [line(`${t('usage.credits')}  ${creditsText(u.credits)}`, C.text, indent)] : []),
    ...(!u.windows.length && !u.credits ? [line(usageNote(u), C.dim, indent)] : []),
  ]
}

// The usage popup's rows: the chat's context and its agent's plan limits, then compact and refresh.
export function usageItems(
  { cur, usage, uKey, now }: { cur: Cur | undefined; usage: Usage; uKey: string | undefined; now: number },
  {
    setPop,
    call,
    run,
    setUsage,
  }: { setPop: SetPop; call: Client['call']; run: Run; setUsage: (f: (m: Usage) => Usage) => void },
): Item[] {
  if (!cur) return []
  const u = usage[uKey!],
    c = cur.session.context,
    pct = c ? ctxPct(c) : 0
  const L = (left: string, fg: string = C.text) => line(left, fg)
  const host = cur.host.name,
    sid = cur.session.id,
    k = uKey!,
    agent = cur.session.agent,
    status = cur.session.status
  return [
    L(
      `${t('ctx.title')}  ${c ? `${bar(pct, 10)} ${tokens(c.used)} / ${tokens(c.window)} (${pct}%)` : '—'}`,
      c ? lvl(ctxLevel(pct)) : C.text,
    ),
    L(
      `${!c ? t('ctx.none') : c.compactAt ? t('ctx.untilCompact', { n: tokens(Math.max(0, c.compactAt - c.used)) }) : t('ctx.left', { n: tokens(Math.max(0, c.window - c.used)) })} · ${t('ctx.age', { d: span(now - cur.session.createdAt) })}`,
      C.dim,
    ),
    L(`${t('ctx.limits')}${u?.account?.plan ? ` · ${u.account.plan}` : ''}`),
    ...(!u
      ? [L(t('common.loading'), C.dim)]
      : u.account?.kind === 'apiKey'
        ? [L(t('usage.perToken'), C.dim)]
        : [
            ...limitRows(u, now),
            L(
              t('usage.updated', {
                time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }),
              }) + (u.live ? ` · ${t('usage.live')}` : ''),
              C.dim,
            ),
          ]),
    {
      left: t('tui.compactRow'),
      right: '/compact',
      run: () =>
        midTurn(status)
          ? notify(`✕ ${t('ctx.busy')}`)
          : !c
            ? notify(`✕ ${t('ctx.none')}`)
            : setPop({
                k: 'choose',
                text: t('tui.compactAsk', { id: sid }),
                opts: { y: () => call(host, 'session.compact', { session: sid }) },
                at: now,
              }),
    },
    {
      left: t('tui.refreshRow'),
      right: '',
      keep: true,
      run: () =>
        run(call(host, 'agent.usage', { agent, refresh: true }).then((u) => setUsage((m) => ({ ...m, [k]: u })))),
    },
  ]
}
