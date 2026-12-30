import { type Dialogue, dialogueOf, recipientsOf } from '../../client/factory/talk.ts'
import { clock, clockWidth } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem, Talk } from '../../protocol.ts'
import { width } from '../keys.ts'
import type { Line } from '../ticket-page.ts'
import type { Pop, SetPop } from './pop.ts'

// A ticket's dialogue (the app's app/work/ticket-talk.tsx) over its page: scrolled, w a message to one of its chats. The need
// that waits stays in it as it was said: its keys are the page's.
export function talkPop(
  { host, i, talk, up }: { host: string; i: FactoryItem; talk: Talk[]; up?: Pop },
  {
    setPop,
    call,
    relist,
    again,
  }: { setPop: SetPop; call: Client['call']; again: () => unknown } & Pick<Extract<Pop, { k: 'choose' }>, 'relist'>,
): Pop {
  const to = recipientsOf(i, state.hosts.find((h) => h.name === host)?.sessions ?? [])
  const write = (r: (typeof to)[number]) =>
    setPop({
      k: 'rename',
      text: [`→ ${r.name}.`, t('talk.noDecision'), r.waits && t('talk.waits', { name: r.name })]
        .filter(Boolean)
        .join(' '),
      q: '',
      save: (x) =>
        x.trim()
          ? call(host, 'session.send', { session: r.session, text: x.trim() }).then(
              () => (notify(`✓ → ${r.name}`), void setTimeout(again)),
            )
          : Promise.resolve(),
    })
  return {
    k: 'choose',
    at: Date.now(),
    up,
    title: `${i.key} · ${t('talk.title')}`,
    text: i.key,
    note: '',
    doc: '',
    talk: dialogueOf(talk, i, undefined),
    relist,
    hint: [`↑↓ ${t('factory.scroll')}`, to.length > 0 && `w ${t('talk.write')}`].filter(Boolean).join(' · '),
    opts: to.length
      ? {
          w: () =>
            to.length === 1
              ? write(to[0]!)
              : setPop({
                  k: 'menu',
                  kind: 'statuses',
                  q: '',
                  idx: 0,
                  title: t('talk.to'),
                  rows: to.map((r) => ({ left: r.name, right: '', run: () => write(r) })),
                }),
        }
      : {},
  }
}

const WHO = 24
export function talkLines(d: Dialogue, cols: number): Line[] {
  const at = clockWidth() + 1,
    wide = Math.max(20, cols - at - WHO)
  const wrap = (s: string, w = wide) => Bun.wrapAnsi(s, w, { hard: true }).split('\n')
  // whole on one line in its colours, else wrapped in the first one's
  const wrapMark = (m: Line, w = wide): Line[] => {
    const s = m.map(([x]) => x).join('')
    return width(s) <= w ? [m] : wrap(s, w).map((x): Line => [[x, m[0]?.[1]]])
  }
  const pad = (s: string, w: number) => s + ' '.repeat(Math.max(1, w - width(s)))
  const out: Line[] = []
  for (const { run, rows } of d.runs) {
    if (d.runs.length > 1) out.push([[t('page.st.run', { n: run }), 'muted']])
    for (const r of rows) {
      if ('round' in r) {
        out.push([[`── ${t('talk.round', { n: r.round })} `, 'muted']])
        continue
      }
      const body: Line[] = [
        ...(r.mark ? wrapMark(r.mark) : []),
        ...wrap(r.text ?? '').map((x): Line => [[x]]),
        ...(r.crits ?? []).flatMap((c) => wrap(`${c.id} ${c.evidence}`).map((x): Line => [[x, 'muted']])),
      ].filter((l) => l.some(([x]) => x))
      const who = pad(r.who, WHO)
      out.push(
        [[pad(clock(r.ts), at), 'muted'], [who], ...(body[0] ?? [])],
        ...body.slice(1).map((l): Line => [[' '.repeat(at + WHO)], ...l]),
      )
    }
  }
  if (d.rounds)
    out.push(
      [],
      [[t('talk.rounds', { n: d.rounds.rows.length }), 'muted']],
      ...d.rounds.rows.flatMap((r): Line[] => [
        [[t('talk.round', { n: r.round }), 'muted']],
        ...[...r.cells, r.builder].flatMap((c, n): Line[] => {
          const who = `  ${pad(d.rounds!.seats[n] ?? t('talk.builder'), WHO)}`,
            w = Math.max(20, cols - WHO - 2)
          const said: Line[] = c
            ? [...wrapMark([c.mark], w), ...(c.note ? wrap(c.note, w).map((x): Line => [[x, 'muted']]) : [])]
            : [[[n < r.cells.length ? t('talk.notJudged') : '—', 'muted']]]
          return said.map((l, k): Line => [[k ? ' '.repeat(width(who)) : who], ...l])
        }),
      ]),
    )
  return out
}
