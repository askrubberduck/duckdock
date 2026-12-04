import { findingNote } from '../../client/look.ts'
import { TODO_GLYPH } from '../../client/steps.ts'
import { key } from '../../client/store.ts'
import { planOf } from '../../client/tools.ts'
import { type Client } from '../../client/types.ts'
import { liveEvents } from '../../hostd/handoff.ts'
import { t } from '../../i18n/index.ts'
import { type Chat } from '../hooks/use-chat.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { TODO_FG } from '../transcript-parts.tsx'
import { C } from '../views.tsx'
import { type Item, type Cur, type SetPop, type Run, type TurnsHow } from './pop.ts'

// The open chat's menus: its review findings, its tasks, its turns to fork or rewind at.
// /findings: the chat's review findings (its latest card); enter opens the changes at the file, /dismiss takes the id.
export function findingItems(
  { evs }: { evs: Chat['evs'] },
  { setFilePath, focusOn }: { setFilePath: (p: string | undefined) => void; focusOn: Nav['focusOn'] },
): Item[] {
  const v = evs?.findLast((e) => e.type === 'review')
  const fs = v?.type === 'review' ? v.review.rounds.flatMap((r) => r.findings) : []
  return fs.length
    ? fs.map((f) => ({
        left: `${f.file}:${f.line} ${f.text}`,
        right: f.state === 'open' ? f.id : findingNote(f),
        fg: f.state === 'open' ? C.text : C.dim,
        run: () => (setFilePath(f.file), focusOn('changes')),
      }))
    : [{ left: t('review.none'), right: '', keep: true, fg: C.dim }]
}

// /todos: the chat's latest task list, done ones too.
export function todoItems({ cur }: { cur: Cur | undefined }): Item[] {
  const xs = cur?.session.todos ?? []
  return xs.length
    ? xs.map((x) => ({
        left: x.text,
        right: '',
        keep: true,
        fg: TODO_FG[x.status][1],
        glyph: [TODO_GLYPH[x.status], TODO_FG[x.status][0]],
      }))
    : [{ left: t('todos.none'), right: '', keep: true, fg: C.dim }]
}

// A row per turn_end: its number and its user message's first line; acting at its seq as the app's ⋯ does. A fork
// also lists the plans (a waiting one has no turn_end yet). Reset skips the latest: nothing after it to rewind.
export function turnItems(
  {
    how,
    cur,
    evs,
    now,
  }: {
    how: TurnsHow
    cur: Cur | undefined
    evs: Chat['evs']
    now: number
  },
  {
    review,
    setPop,
    call,
    run,
    pickChat,
    copyTo,
  }: {
    review: (turn?: number) => unknown
    setPop: SetPop
    call: Client['call']
    run: Run
    pickChat: Nav['pickChat']
    copyTo: (seq: number) => void
  },
): Item[] {
  if (!cur) return []
  const host = cur.host.name,
    session = cur.session.id,
    rows: Item[] = []
  let ask = ''
  const fork = how === 'tab' || how === 'workspace' || how === 'host' || how === 'sub'
  for (const e of liveEvents(evs ?? [])) {
    if (e.type === 'user') ask = (e.origin?.body ?? e.text).trim().split('\n', 1)[0] ?? ''
    const plan = fork && e.type === 'tool_call' && planOf({ tool: e.name, input: e.input }) // forks mid-turn too
    if (e.type !== 'turn_end' && !plan) continue
    const seq = e.seq
    const turn = e.type === 'turn_end' ? e.turn : 0
    rows.unshift({
      left: plan ? `◇ ${t('ap.planTitle')} · ${ask}` : t('tui.turnRow', { n: turn, text: ask }),
      right: '',
      run: () =>
        how === 'review'
          ? void review(turn)
          : how === 'host'
            ? copyTo(seq)
            : how === 'reset'
              ? setPop({
                  k: 'choose',
                  at: now,
                  text: t('fork.resetConfirm'),
                  opts: { y: () => call(host, 'session.rewind', { session, seq }) },
                })
              : run(
                  call(host, 'session.fork', {
                    session,
                    seq,
                    ...(how === 'workspace' && { newWorkspace: true }),
                    ...(how === 'sub' && { sub: true }),
                  }).then((n) => pickChat(key(host, n.id))),
                ),
    })
  }
  return how === 'reset' ? rows.slice(1) : rows
}
