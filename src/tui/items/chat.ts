import { TODO_GLYPH } from '../../client/chat/steps.ts'
import { planOf } from '../../client/chat/tools.ts'
import { findingNote } from '../../client/look.ts'
import { key } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { liveEvents } from '../../protocol.ts'
import { type Chat } from '../hooks/use-chat.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { TODO_FG } from '../transcript/parts.tsx'
import { C } from '../views.tsx'
import { type Item, type Cur, type SetPop, type Run, type TurnsHow } from './pop.ts'

// The open chat's menus: its review findings, its tasks, its turns to fork or rewind at.
// /findings: the chat's review findings (its latest card); enter opens the changes at the file, /dismiss takes the id.
export function findingItems(
  { evs }: { evs: Chat['evs'] },
  { setFilePath, focusOn }: { setFilePath: (p: string | undefined) => void; focusOn: Nav['focusOn'] },
): Item[] {
  const v = evs?.findLast((e) => e.type === 'review')
  const rounds = v?.type === 'review' ? v.review.rounds : [],
    fs = rounds.flatMap((r) => r.findings),
    judged = (rounds.at(-1)?.pass ?? null) !== null // else no review has looked yet
  return fs.length
    ? fs.map((f) => ({
        left: `${f.file}:${f.line} ${f.text}`,
        right: f.state === 'open' ? f.id : findingNote(f),
        fg: f.state === 'open' ? C.text : C.dim,
        run: () => (setFilePath(f.file), focusOn('changes')),
      }))
    : [{ left: t(judged ? 'review.none' : 'review.noneYet'), right: '', keep: true, fg: C.dim }]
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

// A row per turn_end: its number and its user message's first line; acting at its seq as the app's Fork and ⋯ do. A
// fork also lists the plans (a waiting one has no turn_end yet); a hand-off lists only the decided ones (a waiting one
// goes from its prompt). Reset skips the latest: nothing after it to rewind.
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
    planTo,
  }: {
    review: (turn?: number) => unknown
    setPop: SetPop
    call: Client['call']
    run: Run
    pickChat: Nav['pickChat']
    copyTo: (seq: number) => void
    planTo: (plan: string) => void
  },
): Item[] {
  if (!cur) return []
  const host = cur.host.name,
    session = cur.session.id,
    rows: Item[] = []
  let ask = ''
  const fork = how === 'chat' || how === 'workspace' || how === 'host' || how === 'sub',
    hand = how === 'handoff',
    plans = new Set<string>(), // a plan's ask and its call share an id: one row (a denied one has no call)
    live = liveEvents(evs ?? []),
    decided = new Set(live.flatMap((e) => (e.type === 'approval_resolved' ? [e.id] : [])))
  for (const e of live) {
    if (e.type === 'user') ask = (e.origin?.body ?? e.text).trim().split('\n', 1)[0] ?? ''
    const plan =
      (fork || hand) && e.type === 'tool_call'
        ? planOf({ tool: e.name, input: e.input }) // forks mid-turn too
        : hand && e.type === 'approval_request'
          ? planOf(e)
          : undefined
    const id = e.type === 'tool_call' || e.type === 'approval_request' ? e.id : ''
    if (hand ? plan === undefined || !decided.has(id) || plans.has(id) : e.type !== 'turn_end' && !plan) continue
    if (hand) plans.add(id)
    const seq = e.seq
    const turn = e.type === 'turn_end' ? e.turn : 0
    rows.unshift({
      left: plan ? `◇ ${t('ap.planTitle')} · ${ask}` : t('tui.turnRow', { n: turn, text: ask }),
      right: '',
      run: () =>
        how === 'review'
          ? void review(turn)
          : how === 'handoff'
            ? plan !== undefined && planTo(plan)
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
