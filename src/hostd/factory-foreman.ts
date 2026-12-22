import {
  ADVISED,
  FOREMAN_USD,
  isReviewFail,
  placeOf,
  waitOf,
  whyText,
  actsOf,
  type AdvisedAct,
  type ProjectId,
} from '../protocol.ts'
import { backendOf } from './decide.ts'
import { FOREMAN_SYSTEM, foremanCase, foremanFacts, foremanSays } from './factory-policy-foreman.ts'
import { repeatOf } from './factory-policy-verdict.ts'
import { DAY } from './factory-policy.ts'
import { whyOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const EARLIER = 5

// The foreman: a model without tools that advises on an item parked by a failed review. It moves nothing: the human's
// button acts. An advice belongs to the wait it was asked on; a wait closed since shows it no more.
export function createForeman(cx: Deps, mods: () => Ctx) {
  const { bindings, config, get, halted, on, sessions, settings, store } = cx
  // The projects with a call under way, one at a time: the next park waits for the tick, and counts what this one cost.
  // A row still asked with no call under way was cut by a restart.
  const flying = new Set<ProjectId>()
  const holdOf = (r: ItemRow) => {
    const i = mods().lightView(r)
    return { i, id: waitOf(i, 'hold')?.id }
  }
  // Asks on r's park, once a wait. The halted line asks nothing.
  function look(r: ItemRow) {
    const c = config(r.project),
      model = c?.foreman?.model ?? { agent: 'claude' as const }
    if (!c || !model || cx.down || r.race || halted(r.project) || flying.has(r.project)) return
    if (placeOf(r) !== 'hold' || !isReviewFail(whyOf(r.why))) return
    const { i, id: wait } = holdOf(r),
      last = store.adviceOn(r)
    if (!wait || (last?.wait === wait && last.state !== 'asked')) return
    const open = ADVISED.filter((a) => actsOf(i, Date.now()).includes(a))
    const id = last?.wait === wait ? last.id : store.putAdvice(r, wait)
    if (store.adviceUsd(r.project, Date.now() - DAY) >= (c.foreman?.maxUsd ?? FOREMAN_USD)) {
      store.setAdvice(id, { state: 'none', why: 'limit' })
      return bindings.shown(r)
    }
    flying.add(r.project)
    void ask({ ...r }, id, wait, model, open)
      .catch(() => !cx.down && store.setAdvice(id, { state: 'none', why: 'failed' }))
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
  async function ask(r: ItemRow, id: number, wait: string, model: Parameters<typeof backendOf>[0], open: AdvisedAct[]) {
    // Its chats' secrets too: a value rotated since they started is still one to them.
    const sec = store.chatsOf(r).flatMap((b) => (b.session ? [sessions.secrets(b.session)] : [])),
      clean = <T>(v: T) => settings.redact(v, ...sec)
    const vs = store.verdictsAfter(r, 0),
      facts = foremanFacts(store.talkOf(r.project, r.key).filter((x) => x.run === r.run)).map((q) => ({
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
      earlier: store.adviceTaken(r.project, EARLIER),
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
      const said = out ? foremanSays(out.text, facts, open, clean) : { bad: 'no answer' }
      if ('ok' in said) {
        const { act, reason, missing, note, quotes } = said.ok
        return void store.setAdvice(id, {
          state: 'ready',
          act,
          reason,
          missing: missing ?? null,
          note: note ?? null,
          quotes: JSON.stringify(quotes),
          usd,
        })
      }
      bad = said.bad
      if (!waits(r, wait)) break
    }
    store.setAdvice(id, { state: 'none', why: 'failed', usd })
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
  }
}
