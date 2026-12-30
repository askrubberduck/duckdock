import {
  creditsText,
  gaugeTicks,
  limitScale,
  paceText,
  spentText,
  usageNote,
  windowLabel,
  windowTicks,
} from '../../client/agents/models.ts'
import { tokens } from '../../client/format.ts'
import { ctxHint, ctxParts } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { loadUsage } from '../../client/scope.ts'
import { CTX_AT, ctxLevel, ctxPct } from '../../client/store.ts'
import { clock, resetText } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { midTurn, type AgentUsage } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Cur, Item, Run, SetPop } from './pop.ts'

type Usage = Record<string, AgentUsage> // by "host/agent" (uKey)
const CTX_TICKS = 10

const lvl = (l: string) => (l === 'err' ? C.err : l === 'warn' ? C.warn : C.text)
export const line = (left: string, fg: string = C.text, indent = ''): Item => ({
  left: indent + left,
  right: '',
  fg,
  keep: true,
})
// Text as lines of that width.
export const wrapped =
  (wide: number) =>
  (s: string, fg?: string): Item[] =>
    Bun.wrapAnsi(s, wide, { hard: true, trim: false })
      .split('\n')
      .map((x) => line(x, fg))
// A tick's colour by its heat (client gaugeTicks), rounded to a step: text, warn, err.
export const heatColor = (h: number) => [C.text, C.warn, C.err][Math.round(h)]!
// A gauge as coloured cells (client gaugeTicks): ▮ lit, ▯ the one pct falls inside, · the rest, each by its heat;
// the mark ┃ in the accent.
function gaugeSpans(pct: number | null, n: number, at: readonly [number, number], mark?: number | null): Cell[] {
  const out: [string, string][] = []
  for (const k of gaugeTicks(pct, n, at, mark)) {
    const [g, fg] = k.mark
      ? ['┃', C.accent]
      : k.on
        ? ['▮', heatColor(k.heat)]
        : k.half
          ? ['▯', heatColor(k.heat)]
          : ['·', C.faint]
    const last = out.at(-1)
    if (last?.[1] === fg) last[0] += g
    else out.push([g, fg])
  }
  return out
}
function limitSpans(w: AgentUsage['windows'][number], n: number, now: number): Cell[] {
  const { used, mark, state } = limitScale(w, now)
  const marker = mark === null ? -1 : Math.min(n - 1, Math.floor((mark / 100) * n))
  const fill = ((used ?? 0) / 100) * n
  return Array.from({ length: n }, (_, k) => {
    if (k === marker) return [state === 'done' ? '▏' : '┃', state === 'done' ? C.err : C.text]
    const glyph = k + 1 <= fill ? '▮' : k < fill ? '▯' : '·'
    const color = state === 'done' ? C.err : k >= fill ? C.faint : state === 'ahead' && k > marker ? C.warn : C.dim
    return [glyph, color]
  })
}
const pctText = (p: number | null) => (p === null ? '?' : `${Math.round(p)}%`).padStart(4)
// A reading's plan windows as gauges (3 ticks an hour, 2 a day; ┃ the window's time now), each with its pace and
// reset; its credits, else why none.
export function limitRows(u: AgentUsage, now: number, indent = ''): Item[] {
  const w = Math.max(...u.windows.map((y) => windowLabel(y.label).length))
  const gw = Math.max(...u.windows.map((y) => windowTicks(y.label)))
  return [
    ...u.windows.map((x): Item => {
      const { state } = limitScale(x, now)
      const fg = state === 'done' ? C.err : state === 'ahead' ? C.warn : C.text,
        n = windowTicks(x.label),
        tail = `  ${[paceText(x, now), x.resetsAt && resetText(x.resetsAt, now)].filter(Boolean).join(' · ')}`
      return {
        ...line(`${windowLabel(x.label).padEnd(w)} ${pctText(x.usedPercent)}${tail}`, fg, indent),
        lines: [
          [
            [`${indent}${windowLabel(x.label).padEnd(w)} `, fg],
            ...limitSpans(x, n, now),
            [`${' '.repeat(gw - n)} ${pctText(x.usedPercent)}`, fg],
            [tail, C.dim],
          ],
        ],
      }
    }),
    ...(u.credits ? [line(`${t('usage.credits')}  ${creditsText(u.credits)}`, C.text, indent)] : []),
    ...(!u.windows.length && !u.credits ? [line(usageNote(u), C.dim, indent)] : []),
  ]
}

// The usage popup's rows: the chat's context and its agent's plan limits, then compact and refresh.
export function usageItems(
  { cur, usage, uKey, now }: { cur: Cur | undefined; usage: Usage; uKey: string | undefined; now: number },
  { setPop, call, run }: { setPop: SetPop; call: Client['call']; run: Run },
): Item[] {
  if (!cur) return []
  const u = usage[uKey!],
    c = cur.session.context,
    pct = c ? ctxPct(c) : 0
  const parts = c ? ctxParts(c) : [],
    wide = Math.max(0, ...parts.map(([name]) => name.length))
  const L = (left: string, fg: string = C.text) => line(left, fg)
  const host = cur.host.name,
    sid = cur.session.id,
    agent = cur.session.agent,
    status = cur.session.status
  // The chat's age ticks (Elapsed, a since cell) inside its copy: the copy has {d} once, first.
  const [ageAt, ageEnd = ''] = t('ctx.age', { d: '\0' }).split('\0')
  return [
    c
      ? {
          ...L(`${t('ctx.title')}  ${tokens(c.used)} / ${tokens(c.window)} (${pct}%)`, lvl(ctxLevel(pct))),
          lines: [
            [
              [`${t('ctx.title')}  `, C.text],
              ...gaugeSpans(
                pct,
                CTX_TICKS,
                CTX_AT,
                c.compactAt && c.compactAt < c.window ? c.compactAt / c.window : null,
              ),
              [` ${tokens(c.used)} / ${tokens(c.window)} (${pct}%)`, lvl(ctxLevel(pct))],
            ],
          ],
        }
      : L(`${t('ctx.title')}  —`),
    ...parts.map(([name, n]) => L(`  ${name.padEnd(wide)} ${n.padStart(5)}`, C.dim)),
    {
      ...L(ctxHint(c), C.dim),
      lines: [
        [
          [`${ctxHint(c)} · ${ageAt}`, C.dim, 'since', cur.session.createdAt, true],
          [ageEnd, C.dim],
        ],
      ],
    },
    L(`${t('ctx.limits')}${u?.account?.plan ? ` · ${u.account.plan}` : ''}`),
    ...(!u
      ? [L(t('common.loading'), C.dim)]
      : u.account?.kind === 'apiKey'
        ? u.spent
          ? [L(`${spentText(u.spent).month}  ${spentText(u.spent).foot}`), L(t('usage.perToken'), C.dim)]
          : [L(t('usage.spendUnavailable'), C.dim), L(t('usage.perToken'), C.dim)]
        : [
            ...limitRows(u, now),
            L(
              t('usage.updated', {
                time: clock(u.fetchedAt),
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
      run: () => run(loadUsage(call, host, agent, true)),
    },
  ]
}
