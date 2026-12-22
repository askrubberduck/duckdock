import {
  ADVISED,
  advisesOn,
  FOREMAN_USD,
  isReviewFail,
  placeOf,
  waitOf,
  whyText,
  actsOf,
  type AdvisedAct,
  type FactoryItem,
  HostError,
  type Params,
  type ProjectId,
} from '../protocol.ts'
import { backendOf } from './decide.ts'
import { FOREMAN_SYSTEM, foremanCase, foremanFacts, foremanSays } from './factory-policy-foreman.ts'
import { repeatOf } from './factory-policy-verdict.ts'
import { DAY } from './factory-policy.ts'
import { adviceOf, whyOf, type AdviceRow, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const EARLIER = 5

// The foreman: a model without tools that advises on an item parked by a failed review. It moves nothing: the human's
// button acts. An advice belongs to the wait it was asked on; a wait closed since shows it no more.
export function createForeman(cx: Deps, mods: () => Ctx) {
  const { bindings, config, get, halted, must, on, sessions, settings, store } = cx
  // The projects with a call under way, one at a time: the next park waits for the tick, and counts what this one cost.
  // A row still asked with no call under way was cut by a restart.
  const flying = new Set<ProjectId>()
  const holdOf = (r: ItemRow) => {
    const i = mods().lightView(r)
    return { i, id: waitOf(i, 'hold')?.id }
  }
  // Redacted, its chats' secrets too: a value rotated since they started is still one to them.
  const cleaner = (r: ItemRow) => {
    const sec = store.chatsOf(r).flatMap((b) => (b.session ? [sessions.secrets(b.session)] : []))
    return <T>(v: T) => settings.redact(v, ...sec)
  }
  const spent = (project: ProjectId, more = 0) =>
    store.adviceUsd(project, Date.now() - DAY) + more >= (config(project)?.foreman?.maxUsd ?? FOREMAN_USD)
  // No answer: the human's word leaves the advice that they asked about as it was.
  const none = (a: AdviceRow, why: 'limit' | 'failed', usd = 0) => {
    const was = a.ask ? store.adviceBefore(a) : null
    store.setAdvice(a.id, {
      ...(was
        ? {
            act: was.act,
            reason: was.reason,
            missing: was.missing,
            note: was.note,
            amend: was.amend,
            quotes: was.quotes,
            state: 'ready',
          }
        : { state: 'none' }),
      why,
      usd,
    })
  }
  // Asks on r's park, once a wait, and once a word of the human's. The halted line asks nothing.
  function look(r: ItemRow) {
    const c = config(r.project),
      model = c?.foreman?.model || { agent: 'claude' as const }
    if (!c || !advisesOn(c.foreman, 'review') || cx.down || r.race || halted(r.project) || flying.has(r.project)) return
    if (placeOf(r) !== 'hold' || !isReviewFail(whyOf(r.why))) return
    const { i, id: wait } = holdOf(r),
      last = store.adviceOn(r)
    if (!wait || (last?.wait === wait && last.state !== 'asked')) return
    const open = ADVISED.filter((a) => actsOf(i, Date.now()).includes(a)),
      own = waitOf(i, 'hold')?.criteria ?? []
    if (last?.wait !== wait) store.putAdvice(r, wait)
    const a = store.adviceOn(r)!
    if (spent(r.project)) {
      none(a, 'limit')
      return bindings.shown(r)
    }
    flying.add(r.project)
    void ask({ ...r }, a, model, open, own)
      .catch(() => !cx.down && none(a, 'failed'))
      .finally(() => {
        flying.delete(r.project)
        const now = !cx.down && get(r.project, r.key)
        if (now) bindings.shown(now)
      })
    bindings.shown(r)
  }
  // Still its park, on a line that runs: worth a second paid try.
  const waits = (r: ItemRow, wait: string) => {
    const now = get(r.project, r.key)
    return !!now && !halted(r.project) && holdOf(now).id === wait
  }
  async function ask(
    r: ItemRow,
    a: AdviceRow,
    model: Parameters<typeof backendOf>[0],
    open: AdvisedAct[],
    own: { id: string; text: string }[],
  ) {
    const clean = cleaner(r),
      was = store.adviceBefore(a),
      vs = store.verdictsAfter(r, 0),
      thread = store.talkOf(r.project, r.key).filter((x) => x.run === r.run),
      facts = foremanFacts(thread).map((q) => ({
        ...q,
        text: clean(q.text),
      })),
      c = config(r.project)
    const text = foremanCase({
      key: r.key,
      ticket: clean(r.prompt),
      facts,
      criteria: (vs.at(-1)?.criteria ?? []).map((x) => ({ id: x.id, text: clean(x.text) })),
      shas: [...new Map(vs.map((v) => [v.round, { round: v.round, sha: v.sha }])).values()],
      repeat: repeatOf(vs),
      why: clean(whyText(whyOf(r.why)!)),
      spent: `Spent $${r.spent.toFixed(2)} in this run${c?.maxUsd ? `; one attempt may cost $${r.max_usd ?? c.maxUsd}` : ''}.`,
      open,
      own,
      earlier: store.adviceTaken(r.project, EARLIER),
      talk: thread.flatMap((x) =>
        x.kind === 'foreman' && x.advice !== a.id ? [{ by: x.by, text: clean(x.text) }] : [],
      ),
      now: a.ask && was ? clean(adviceOf(was)) : null,
      ask: a.ask && clean(a.ask),
    })
    const b = backendOf(model, mods().modelEnv(r.project, 'factory: foreman'))
    let usd = 0,
      bad = ''
    for (let n = 0; n < 2; n++) {
      const out = await b
        .call(FOREMAN_SYSTEM, bad ? `${text}\n\nYour last answer was refused: ${bad}. Answer again.` : text, [])
        .catch(() => null)
      if (cx.down) return
      usd += out?.usd ?? 0
      const said = out ? foremanSays(out.text, facts, open, own, clean, !!a.ask) : { bad: 'no answer' }
      if ('ok' in said) {
        const { act, reason, missing, note, amend, quotes, answer } = said.ok
        return void store.setAdvice(a.id, {
          state: 'ready',
          act,
          reason,
          missing: missing ?? null,
          note: note ?? null,
          amend: amend ? JSON.stringify(amend) : null,
          quotes: JSON.stringify(quotes),
          ...(answer && { answer, answered: Date.now() }),
          usd,
        })
      }
      bad = said.bad
      if (!waits(r, a.wait) || spent(r.project, usd)) break
    }
    none(a, 'failed', usd)
  }
  on('move', (r, _, to) => {
    // after the caller's own writes on the park
    if (to === 'hold')
      setTimeout(() => {
        const now = !cx.down && get(r.project, r.key)
        if (now) look(now)
      })
  })
  return {
    // An item parked before a start, a halt or a setting: no move of this process told of it (tick).
    foreman: look,
    api: {
      // The human's word to it: a new row, which it answers with a new advice.
      foreman_ask(p: Params<'factory.foreman_ask'>): FactoryItem {
        const r = must(p.project, p.key.toUpperCase()),
          last = store.adviceOn(r)
        if (holdOf(r).id !== p.wait || last?.wait !== p.wait)
          throw new HostError('stale', `${r.key} is at ${placeOf(r)}: what this asks about is closed or has changed`)
        if (last.state === 'asked') throw new HostError('busy', `${r.key}: the foreman still answers`)
        const c = config(r.project)
        if (!c || !advisesOn(c.foreman, 'review'))
          throw new Error('the foreman does not advise on this in this project')
        if (halted(r.project)) throw new Error('the line is halted: the foreman answers once it runs')
        if (spent(r.project)) throw new Error("the foreman's daily limit is spent")
        store.putAdvice(r, p.wait, cleaner(r)(p.text.trim()))
        bindings.shown(r)
        look(r) // or the tick, after the call under way
        return mods().view(r)
      },
    },
  }
}
