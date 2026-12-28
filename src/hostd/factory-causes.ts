import {
  landed,
  isDead,
  HostError,
  placeOf,
  type FactoryCause,
  type FactoryCauseSeen,
  type Params,
  type ProjectId,
} from '../protocol.ts'
import { backendOf } from './decide.ts'
import {
  byTask,
  CAUSE_KNOWN,
  CAUSE_SYSTEM,
  counting,
  fixAsk,
  fixSaid,
  isDue,
  namesAsk,
  namesSaid,
  standing,
  trailOf,
  type Failed,
  headOf,
  type FixAt,
} from './factory-policy-causes.ts'
import { foremanModel } from './factory-policy-foreman.ts'
import type { CauseRow, FailureRow, ItemRow, RunRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { gitLimits } from './git.ts'
import { runFile } from './proc.ts'

// Why reviews fail: each failure's cause, named by the foreman's model from hostd's facts. A cause of CAUSE_TASKS tasks
// becomes a proposal, a check or a rule for the project; the human's yes makes an ordinary task of it.
export function createCauses(cx: Deps, mods: () => Ctx) {
  const { config, get, raw, sessions, settings, store } = cx
  // A project's failures one after another: the next one may pick the cause that this one names.
  const last = new Map<ProjectId, Promise<unknown>>()
  const inTurn = <T>(project: ProjectId, f: () => Promise<T>): Promise<T> => {
    const p = (last.get(project) ?? Promise.resolve()).then(f, f)
    last.set(
      project,
      p.catch(() => {}),
    )
    return p
  }
  // share: of the foreman's dollars a day. Past a half hostd asks nothing here by itself: the rest is the foreman's advice.
  const ask = async (project: ProjectId, text: string, share = 0.5) => {
    const model = foremanModel(config(project)?.foreman)
    if (!model || cx.down || mods().spent(project, 0, share)) return null
    const out = await backendOf(model, mods().modelEnv(project, 'factory: causes'))
      .call(CAUSE_SYSTEM, text, [])
      .catch(() => null)
    if (!out || cx.down) return null
    store.putCauseUsd(project, out.usd, Date.now())
    return out.text
  }
  // Redacted, with the run's chats' own secrets: a value rotated since they started is still one to them.
  const cleaner = (r: ItemRow | RunRow) => {
    const sec = store.chatsOf(r).flatMap((b) => (b.session ? [sessions.secrets(b.session)] : []))
    return <T>(v: T) => settings.redact(v, ...sec)
  }
  const fixOf = (c: CauseRow): FixAt | null => {
    if (!c.item) return null
    const i = get(c.project, c.item),
      at = i ? placeOf(i) : null
    if (!i || !at || isDead(at)) return { to: 'dead', at: i?.updated_at ?? c.updated_at }
    return landed(at, false) ? { to: 'landed', at: i.merged_at ?? i.updated_at } : { to: 'going' }
  }
  const failsOf = (c: CauseRow) => counting(c.since, fixOf(c), store.failuresOf(c.id))
  const told = (fails: readonly FailureRow[]) => byTask(fails).map(({ title, what, quote }) => ({ title, what, quote }))
  // The model words the change for a cause that is due; none stops it: the count starts again.
  // ponytail: a call cut short by a restart proposes nothing; the next failure of the cause does.
  async function propose(id: number) {
    const c = store.cause(id),
      fails = c && c.state !== 'proposed' ? failsOf(c) : null
    if (!c || !fails || !isDue(fails)) return
    const fix = fixOf(c),
      // a dropped fix: the one that landed before it, if any, still stands
      [was, landedAt] = fix?.to === 'landed' ? [c.form, fix.at] : [c.was, c.landed]
    const text = await ask(
      c.project,
      settings.redact(fixAsk({ name: c.name, fails: told(fails), was, now: null, words: null })),
    )
    const said = text === null ? null : fixSaid(text, told(fails), settings.redact)
    if (said === 'none') store.setCause(id, { since: Date.now() })
    else if (said)
      store.setCause(id, {
        ...said,
        state: 'proposed',
        was,
        landed: landedAt,
      })
  }
  // A run's failure (its review's fail, its escape): its causes kept, each due one proposed. No model, a failed call: none.
  async function causeOf(
    r: ItemRow | RunRow,
    what: string,
    facts: { failed: Failed[]; notes: string },
    stat: { dir?: string; args: string[] } | null,
  ) {
    if (cx.down) return
    await inTurn(r.project, async () => {
      const diff = stat?.dir
        ? (await runFile(['git', ...stat.args], { cwd: stat.dir, timeoutMs: gitLimits.shortMs })).stdout.trim()
        : ''
      if (cx.down) return
      const clean = cleaner(r),
        // redacted whole, before any cut: a secret on the edge leaves no part
        seen = clean({ title: headOf(r), what, ...facts, diff }),
        all = store.causesOf(r.project),
        known = all.filter((c, i) => i < CAUSE_KNOWN || c.item)
      const text = await ask(r.project, namesAsk({ ...seen, known: settings.redact(known) }))
      if (text === null) return
      const now = Date.now()
      const ids = raw.transaction(() =>
        namesSaid(text, seen.failed, all, clean).map((x) => {
          const id = x.id ?? store.putCause(r.project, x.name, now)
          store.putFailure(id, r, { title: seen.title, what: x.what, quote: x.quote }, now)
          return id
        }),
      )()
      for (const id of ids) await propose(id)
    }).catch(() => {}) // a failed git call: no cause
  }
  const causeView = (c: CauseRow): FactoryCause => {
    const fails = byTask(failsOf(c) ?? [])
    return {
      id: c.id,
      project: c.project,
      ...settings.redactStored({
        name: c.name,
        question: c.question ?? c.name,
        change: c.change ?? '',
        task: c.task ?? '',
        fails: fails.map(({ key, title, what, quote, ts }) => ({ key, title, what, quote, ts })),
      }),
      form: c.form ?? 'rule',
      was: c.was,
      landed: c.landed,
      trail: trailOf(store.judged(c.project), store.failuresOf(c.id), c.landed),
      ts: c.ts,
      updatedAt: c.updated_at,
    }
  }
  // As the human's list has it, not redacted yet; one task's is no habit: not in it.
  const seenOf = (c: CauseRow, judged: ReturnType<typeof store.judged>): FactoryCauseSeen | null => {
    const rows = store.failuresOf(c.id),
      fails = byTask(rows)
    if (!isDue(rows)) return null
    const now = standing(c, fixOf(c))
    return {
      id: c.id,
      project: c.project,
      name: c.name,
      fails: fails.map(({ key, title, what, quote, ts }) => ({ key, title, what, quote, ts })),
      ...now,
      trail: trailOf(judged, rows, now.landed),
    }
  }
  const open = (p: { project: ProjectId; id: number; at: number }): CauseRow => {
    const c = store.cause(p.id)
    if (!c || c.project !== p.project) throw new Error(`no cause ${p.id} in project ${p.project}`)
    if (c.state !== 'proposed' || c.updated_at !== p.at)
      throw new HostError('stale', 'this proposal is answered or has changed')
    return c
  }
  return {
    api: {
      causes: (p: Params<'factory.causes'>): FactoryCauseSeen[] => {
        const judged = store.judged(p.project)
        const seen = store.causesOf(p.project).flatMap((c) => seenOf(c, judged) ?? [])
        // in one call: a call reads the secrets' files
        const said = settings.redactStored(seen.map(({ name, fails }) => ({ name, fails })))
        return seen.map((c, i) => ({ ...c, ...said[i]! }))
      },
      // The human's answer to a proposed cause, on the text that they read (at): make its task, decline it, or have the
      // model word it again by their words.
      async cause(p: Params<'factory.cause'>): Promise<{ key?: string }> {
        const c = open(p)
        if (p.do === 'make') {
          const from = store.failuresOf(c.id).at(-1)!.key
          const key = raw.transaction(() => {
            const key = mods().putMade(c.project, from, settings.redactStored(c.task!), 'a repeated cause')
            store.setCause(c.id, { state: 'open', item: key })
            return key
          })()
          return { key }
        }
        if (p.do === 'decline') {
          // was: the landed one's stays; a task gone from the line made nothing
          store.setCause(c.id, {
            state: 'open',
            since: Date.now(),
            form: c.was,
            ...(fixOf(c)?.to === 'dead' && { item: null }),
          })
          return {}
        }
        const said = p.text?.trim()
        if (!said) throw new Error('say what to change')
        const fails = told(failsOf(c) ?? [])
        if (mods().spent(c.project)) throw new Error("the foreman's daily limit is spent")
        await inTurn(c.project, async () => {
          open(p)
          const text = await ask(
            c.project,
            settings.redact(
              fixAsk({
                name: c.name,
                fails,
                was: c.was,
                now: { question: c.question!, form: c.form!, change: c.change!, task: c.task! },
                words: said,
              }),
            ),
            1,
          )
          const fix = text === null ? null : fixSaid(text, fails, settings.redact)
          if (!fix || fix === 'none') throw new Error('the foreman gave no other proposal: say it in other words')
          open(p) // answered meanwhile: that answer stands
          store.setCause(c.id, fix)
        })
        return {}
      },
    },
    causeOf,
    causeView,
  }
}
