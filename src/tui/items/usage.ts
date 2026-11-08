import { creditsText, resetText, usageNote, windowLabel } from '../../client/models.ts'
import { ctxLevel, ctxPct, notify, span, tokens, windowLevel } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { locale, t } from '../../i18n/index.ts'
import { midTurn, type AgentUsage } from '../../protocol.ts'
import { bar } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cur, Item, Run, SetPop } from './pop.ts'

type Usage = Record<string, AgentUsage> // by "host/agent" (uKey)

// The usage popup's rows: the chat's context and its agent's plan limits, then compact and refresh.
export function usageItems(
  { cur, usage, uKey }: { cur: Cur | undefined; usage: Usage; uKey: string | undefined },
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
    pct = c ? ctxPct(c) : 0,
    now = Date.now()
  const lvl = (l: string) => (l === 'err' ? C.err : l === 'warn' ? C.warn : C.text)
  const L = (left: string, fg: string = C.text): Item => ({ left, right: '', fg, keep: true })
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
            ...u.windows.map((x, _, ws) =>
              L(
                `${windowLabel(x.label).padEnd(Math.max(...ws.map((y) => windowLabel(y.label).length)))} ${bar(x.usedPercent ?? 0, 10)} ${x.usedPercent === null ? '?' : `${x.usedPercent}%`}  ${x.resetsAt ? resetText(x.resetsAt, now) : ''}`,
                lvl(windowLevel(x)),
              ),
            ),
            ...(u.credits ? [L(`${t('usage.credits')}  ${creditsText(u.credits)}`)] : []),
            ...(!u.windows.length && !u.credits ? [L(usageNote(u), C.dim)] : []),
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
                at: Date.now(),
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
