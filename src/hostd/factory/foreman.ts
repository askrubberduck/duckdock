// The foreman: a model that reads each ticket before its start (specTicket), and a builder's question: it answers by the
// human's own earlier words, or advises the human. An advice belongs to the wait it was asked on; a wait closed since
// shows it no more. A parked item is the ladder's (ladder.ts).
import { existsSync } from 'node:fs'

import { flights } from '../../lib/cache.ts'
import { Duration, isoDay } from '../../lib/time.ts'
import {
  ACTS,
  actOfAnswer,
  actsOn,
  ADVISED,
  askedBy,
  advisesOn,
  FOREMAN_BY,
  FOREMAN_USD,
  placeOf,
  waitOf,
  needOf,
  foremanKind,
  actsOf,
  type ActId,
  type Advice,
  type AdvisedAct,
  type FactoryItem,
  type ForemanKind,
  HostError,
  noteHolds,
  isOffLine,
  atGate,
  titleOf,
  type Params,
  type ProjectId,
  type Need,
  type Note,
  type Opinion,
} from '../../protocol.ts'
import { draftOf, kindOfBody, ticketOpen, type TicketView } from '../../trackers/tickets.ts'
import { backendOf } from '../decide.ts'
import type { Ctx, Deps } from './factory.ts'
import {
  foremanSystem,
  READ_TURNS,
  foremanModel,
  foremanCase,
  foremanFacts,
  foremanSays,
  type ForemanCase,
  specAsk,
  specBody,
  specSays,
  SPEC_SYSTEM,
  KEEP_SYSTEM,
  keepsAsk,
  keepsSay,
  keptText,
  memoryFacts,
  sameStops,
  stopText,
  type TicketWait,
} from './policy/foreman.ts'
import { limitsOf } from './policy/line.ts'
import { cut, descOf } from './policy/policy.ts'
import { signalFacts } from './policy/signals.ts'
import { repeatOf } from './policy/verdict.ts'
import { createRoles } from './roles.ts'
import { createScriptFacts } from './scripts.ts'
import { nearest } from './similar.ts'
import { isDoc } from './store/rows.ts'
import {
  adviceOf,
  askingOf,
  closing,
  keysOf,
  whyOf,
  type AdviceRow,
  type ItemRow,
  type SpecRow,
} from './store/store.ts'
import { clarifying } from './waits.ts'

const READS_MS = 5 * Duration.Minute // a call that reads files takes several turns
const EARLIER = 5,
  NEAR = 3 // the open tasks most like a ticket, read with their text

export function createForeman(cx: Deps, mods: () => Ctx) {
  const { bindings, config, get, halted, logHere, must, sessions, settings, store } = cx
  // The projects with a call under way, one at a time: the next park waits for the tick, and counts what this one cost.
  // A row still asked with no call under way was cut by a restart.
  const flying = new Set<ProjectId>()
  const roles = createRoles(cx, mods),
    scripts = createScriptFacts(cx)
  // The human's words on r, for the foreman's next cases in the project; whether they are kept. about: what they answer: a
  // new answer takes the place of their earlier one. Not kept (too long to keep whole, a full memory): the log says why,
  // and the words still count here.
  const remember = (r: ItemRow, about: string, words: string, x: { until?: number; was?: Note } = {}): boolean => {
    const clean = cleaner(r),
      note = keptText(clean(about), clean(words))
    try {
      if (!note) throw new Error('it is too long for a note')
      const was = x.was ?? (note.asked ? decisions(r.project).find((y) => y.text.startsWith(note.asked)) : undefined)
      cx.memory.save(
        { kind: 'foreman', id: r.project },
        { kind: 'decision', text: note.text, ...(x.until && { until: x.until }), ...(was && { was: was.id }) },
        { by: 'human', task: r.key },
      )
      return true
    } catch (e) {
      logHere(r, `the foreman did not remember the answer: ${cut((e as Error).message, 200)}`)
      return false
    }
  }
  const decisions = (project: ProjectId) =>
    cx.memory
      .list({ kind: 'foreman', id: project })
      .notes.filter((x) => x.kind === 'decision' && noteHolds(x, Date.now()))
  // The human's own words at a choice: the foreman's model says whether they hold for other tasks, and hostd keeps them
  // as they are. A failed call or no dollars left: they are not kept.
  async function keepWords(r: ItemRow, about: string, words: string) {
    if (!words) return
    const known = decisions(r.project),
      told = cleaner(r)({ ticket: r.prompt, about, words })
    const out = await askModel(
      r.project,
      'factory: foreman',
      KEEP_SYSTEM,
      keepsAsk({ ...told, known, today: isoDay(Date.now()) }),
    )
    const x = out && keepsSay(out.text, known, Date.now())
    if (!x || !remember(r, about, words, x)) return
    const now = get(r.project, r.key) // it may be gone, or elsewhere, by now
    if (now) logHere(now, "the foreman remembers the human's words", { by: FOREMAN_BY }) // the screens read the memory again
  }
  // What r waits for the human for, if the foreman may advise on it.
  const stopOf = (r: ItemRow) => {
    const i = isDoc(r) && r.hold ? mods().view(r) : mods().lightView(r), // a document's acts need its text
      q = r.hold ? null : askingOf(r.asking),
      // one that it leads is not the human's
      n =
        needOf(i) ?? ((r.hold ? waitOf(i, 'hold') : q && !closing(r, q) && waitOf(i, 'question')) as Need | undefined),
      kind = foremanKind(n)
    // a write batch is no ticket: its rows are the human's to read
    return kind && n && !(n.kind === 'go' && (r.writes || clarifying(whyOf(r.why)))) ? { i, n, id: n.id, kind } : null
  }
  // The acts open on the stop. A question that it leads is not the human's to answer yet: the answer is open to it.
  const openOn = ({ i, kind }: NonNullable<ReturnType<typeof stopOf>>): ActId[] => {
    const xs = actsOf(i, Date.now())
    return kind === 'question' && !xs.includes('answer') ? [...xs, 'answer'] : xs
  }
  // Several items' in one pass: a value may hold another.
  const cleaner: Ctx['cleaner'] = (...rs) => {
    const sec = rs
      .flatMap((r) => (r ? store.chatsOf(r) : []))
      .flatMap((b) => (b.session ? [sessions.secrets(b.session)] : []))
    return <T>(v: T) => settings.redact(v, ...sec)
  }
  // share: of the day's dollars.
  const spent = (project: ProjectId, more = 0, share = 1) =>
    store.adviceUsd(project, Date.now() - Duration.Day) + more
    >= (config(project)?.foreman?.maxUsd ?? FOREMAN_USD) * share
  async function askModel(project: ProjectId, title: string, system: string, text: string, share = 1) {
    const model = foremanModel(config(project)?.foreman)
    if (!model || cx.down || spent(project, 0, share)) return null
    const out = await backendOf(model, mods().modelEnv(project, title))
      .call(system, text, [])
      .catch(() => null)
    if (!out || cx.down) return null
    store.putForemanUsd(project, out.usd, Date.now())
    return out
  }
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
            say: was.say,
            quotes: was.quotes,
            proof: was.proof,
            opinions: was.opinions,
            state: 'ready',
          }
        : { state: 'none' }),
      why,
      usd,
    })
  }
  // The items whose question it answers now.
  const acting = new Set<string>()
  // It answers a builder's question by the human's own earlier words, where their level for it allows that.
  const leadsOn = (project: ProjectId) => {
    const f = config(project)?.foreman
    return actsOn(f, 'question') && !!foremanModel(f)
  }
  // Whether r's builder's question is with the foreman now: it reads the case, or its answer goes ahead. The human owes
  // nothing meanwhile.
  function leading(r: ItemRow): boolean {
    const q = askingOf(r.asking)
    if (!q || r.hold || halted(r.project)) return false
    if (acting.has(`${r.project}/${r.key}`)) return true
    const a = store.adviceOn(r)
    return !r.ask && leadsOn(r.project) && (a?.wait !== String(q.ts) || (a.state === 'asked' && !a.ask))
  }
  // Answers the builder's question by itself, where the advice has its proof; else false, and the question is the human's.
  function answers(r: ItemRow, stop: NonNullable<ReturnType<typeof stopOf>>): boolean {
    const id = `${r.project}/${r.key}`
    if (acting.has(id)) return true
    const a = store.adviceOn(r)
    // the human who spoke to the foreman on this question decides
    if (stop.kind !== 'question' || a?.wait !== stop.id || a.state !== 'ready' || a.ask || a.act !== 'answer')
      return false
    const { proof, note } = adviceOf(a)
    const may = (x: ItemRow) =>
      !cx.down
      && !halted(x.project)
      && leadsOn(x.project)
      && !store.ruledOn(x).some((y) => y.kind === 'question' && y.ts >= a.ts)
    if (!proof || !note || !may(r)) return false
    acting.add(id)
    setTimeout(
      () =>
        void mods()
          .serial(r, async () => {
            const now = get(r.project, r.key)
            if (!now || stopOf(now)?.id !== stop.id || store.adviceOn(now)?.id !== a.id || !may(now)) return
            const row = store.putRuled(now, {
              ...{ kind: 'question', act: 'answer', words: note, stop: null },
              about: askingOf(now.asking)!.question,
              proof: JSON.stringify(proof),
            })
            try {
              mods().answerBy({ project: now.project, key: now.key, text: note }, proof.text)
            } catch (e) {
              if (cx.down) return
              store.ruledDone(row, 'failed')
              logHere(now, `the foreman's answer failed: ${(e as Error)?.message ?? e}`)
            }
          })
          .finally(() => {
            acting.delete(id)
            bindings.shown(r)
          }),
    )
    return true
  }
  // Asks on r's wait, once each, and once a word of the human's. The halted line asks nothing.
  function look(r: ItemRow) {
    const c = config(r.project),
      model = foremanModel(c?.foreman)
    if (r.hold || !r.asking) return // a park is the ladder's (ladder.ts)
    if (!c || cx.down || halted(r.project)) return
    const stop = stopOf(r)
    if (!stop || answers(r, stop)) return
    if (!model || flying.has(r.project) || !advisesOn(c.foreman, stop.kind)) return
    const { i, n, id: wait } = stop,
      last = store.adviceOn(r)
    const fresh = last?.wait !== wait
    if (!fresh && last.state !== 'asked') return
    const acts = openOn(stop),
      open = ADVISED.filter((a) => ACTS[a].on === n.kind && acts.includes(a)), // a parked item's question: its answer alone
      own = waitOf(i, 'hold')?.criteria ?? []
    if (fresh) store.putAdvice(r, wait)
    const a = store.adviceOn(r)!
    if (spent(r.project)) {
      none(a, 'limit')
      return bindings.shown(r)
    }
    flying.add(r.project)
    void ask({ ...r }, a, model, n, open, own, stop.kind)
      .catch(() => !cx.down && none(a, 'failed'))
      .finally(() => {
        flying.delete(r.project)
        const now = !cx.down && get(r.project, r.key)
        if (!now) return
        look(now) // what a rule may do at once
        bindings.shown(now)
      })
    bindings.shown(r)
  }
  // Still its wait, on a line that runs: worth a second paid try.
  const waits = (r: ItemRow, wait: string) => {
    const now = get(r.project, r.key)
    return !!now && !halted(r.project) && stopOf(now)?.id === wait
  }
  async function ask(
    r: ItemRow,
    a: AdviceRow,
    model: Parameters<typeof backendOf>[0],
    n: Need,
    all: AdvisedAct[],
    own: { id: string; text: string }[],
    kind: ForemanKind,
  ) {
    const ran = await scripts.facts(r)
    if (cx.down || !waits(r, a.wait)) return // closed meanwhile
    const clean = cleaner(r),
      was = store.adviceBefore(a),
      vs = store.verdictsAfter(r, 0),
      thread = store.talkOf(r.project, r.key).filter((x) => x.run === r.run),
      links = store.linksOf(r.project),
      // each task's text redacted whole, with its own chats' secrets, before its title is cut from it
      line = signalFacts({
        me: r.key,
        tasks: links.map((x) => {
          const wipe = cleaner(r, get(r.project, x.key))
          return {
            key: x.key,
            title: titleOf(wipe(x.prompt)),
            place: placeOf(x),
            blockedBy: x.blocked ? keysOf(x.blocked_by) : [], // blocked_by outlives the wait
          }
        }),
      }),
      asked = a.ask && was ? askedBy(adviceOf(was)) : undefined,
      known = memoryFacts(cx.memory.recall({ kind: 'foreman', id: r.project }, r.project)),
      facts = [...known, ...line, ...ran, ...foremanFacts(thread)].map((q) => ({
        ...q,
        text: clean(q.text),
      })),
      c = config(r.project),
      cap = c && limitsOf(r, c).maxUsd,
      open = all
    const about: ForemanCase = {
      key: r.key,
      ticket: clean(r.prompt),
      facts,
      criteria: (vs.at(-1)?.criteria ?? []).map((x) => ({ id: x.id, text: clean(x.text) })),
      shas: [...new Map(vs.map((v) => [v.round, { round: v.round, sha: v.sha }])).values()],
      repeat: repeatOf(vs),
      stop: clean(stopText(n, whyOf(r.why))),
      spent: `Spent $${r.spent.toFixed(2)} in this run${cap ? `; one attempt may cost $${cap}` : ''}.`,
      open,
      leads: [],
      own,
      earlier: store.adviceTaken(r.project, EARLIER),
      same: sameStops(
        store.adviceOfTask(a, 4 * EARLIER).map((x) => ({
          ...{ run: x.run, wait: x.wait, skip: !!x.why, act: x.act, did: x.did, ask: x.ask && clean(x.ask) },
          said: clean((x.say && (JSON.parse(x.say) as NonNullable<Advice['say']>).question) || x.reason || ''),
        })),
        EARLIER,
      ),
      talk: thread.flatMap((x) =>
        x.kind === 'foreman' && x.advice !== a.id ? [{ by: x.by, text: clean(x.text) }] : [],
      ),
      now: a.ask && was ? clean(adviceOf(was)) : null,
      ask: a.ask && clean(a.ask),
      asks: !!asked,
      opinions: [],
    }
    // The helpers' opinions, once a wait: the human's word asks for none anew. A stop that the foreman may settle itself
    // shows no card, so nobody would read them.
    const kept = a.opinions ?? store.opinionsBefore(a),
      got = kept ? (JSON.parse(kept) as Opinion[]) : [],
      keep = (xs: Opinion[]) => store.setAdvice(a.id, { opinions: JSON.stringify(xs) })
    if (a.ask || !advisesOn(c?.foreman, kind)) {
      about.opinions = got
      if (got.length) keep(got)
    } else about.opinions = await roles.opinions(r, kind, about, clean, got, keep)
    if (cx.down || !waits(r, a.wait)) return // closed meanwhile; a halted line asks again once it runs
    const text = foremanCase(about)
    // the task's own folder, where its builder works and reads already. Gone (archived): it answers from the facts alone.
    const dir = r.workspace && cx.db.workspace(r.workspace)?.dir,
      reads = dir && existsSync(dir) ? { dir, turns: READ_TURNS } : undefined
    const env = mods().modelEnv(r.project, 'factory: foreman')
    let usd = 0,
      bad = ''
    for (let tries = 0; tries < 2; tries++) {
      // the second try reads nothing: it must answer, and a first one that ran out of turns is not paid for twice
      const may = !tries && reads
      const out = await backendOf(model, { ...env, ...(may && { reads: may, timeoutMs: READS_MS }) })
        .call(foremanSystem(!!may), bad ? `${text}\n\nYour last answer was refused: ${bad}. Answer again.` : text, [])
        .catch((e: { usd?: number }) => ((usd += e?.usd ?? 0), null)) // out of turns has its cost too; a call past its time reports none
      if (cx.down) return
      usd += out?.usd ?? 0
      const said = out ? foremanSays(out.text, facts, open, own, clean, !!a.ask) : { bad: 'no answer' }
      if ('ok' in said) {
        const { act, reason, missing, note, amend, quotes, answer, say, proof } = said.ok
        // one of the answers offered is remembered already, at the call
        if (said.ok.settled && asked && !asked.answers?.some((x) => x.label === a.ask))
          remember(r, asked.question, a.ask!)
        return void store.setAdvice(a.id, {
          state: 'ready',
          act,
          reason,
          missing: missing ?? null,
          note: note ?? null,
          amend: amend ? JSON.stringify(amend) : null,
          say: say ? JSON.stringify(say) : null,
          quotes: JSON.stringify(quotes),
          proof: proof ? JSON.stringify(proof) : null,
          ...(answer && { answer, answered: Date.now() }),
          usd,
        })
      }
      bad = said.bad
      if (!waits(r, a.wait) || spent(r.project, usd)) break
    }
    none(a, 'failed', usd)
  }
  // A ticket as the foreman reads it, once for its very text (desc: the hash of the tracker's own): the kind and the
  // criteria that it lacks, and why it does not start, if so (wait). fill: read now, when it can go on the line; force: the
  // human lets it go, so a kind that the project lacks is none. No model, no answer or the day's dollars spent: the ticket
  // as it is, and it starts. An answer that does not parse is kept as an empty one: the same text never pays again.
  const reading = flights<void>()
  async function specTicket(
    project: ProjectId,
    key: string,
    fill: boolean | 'force' = false,
  ): Promise<(TicketView & { desc: string; wait?: TicketWait | null }) | null> {
    const v = await cx.ticketOf(project, key)
    if (!v) return null
    const ks = cx.kindsOf(project),
      desc = descOf(v),
      at = [project, v.ticket.key.toUpperCase(), desc] as const,
      model = foremanModel(config(project)?.foreman),
      own = kindOfBody(v.body),
      foreign = !!own && !Object.hasOwn(ks, own)
    const put = (x: Pick<SpecRow, 'kind' | 'criteria' | 'wait' | 'usd'>) =>
      store.putSpec({ project, key: at[1], desc, ...x, ts: Date.now() })
    if (fill && ticketOpen(v.ticket) && !v.children?.length && (!foreign || fill === 'force') && !store.specOn(...at))
      await reading.run(at.join('\n'), async () => {
        const r = get(project, at[1]),
          open = store
            .linksOf(project)
            .filter((x) => x.key !== at[1] && !isOffLine(placeOf(x)) && !atGate(placeOf(x)))
            .toSorted((x, y) => y.created_at - x.created_at)
            .map((x) => ({ key: x.key, prompt: cleaner(r, get(project, x.key))(x.prompt) })),
          ticket = settings.redact(draftOf(v))
        const out =
          model && !spent(project)
            ? await backendOf(model, mods().modelEnv(project, 'factory: foreman'))
                .call(
                  SPEC_SYSTEM,
                  specAsk({
                    ticket,
                    kinds: ks,
                    open,
                    near: nearest(ticket, open, NEAR),
                    known: memoryFacts(cx.memory.recall({ kind: 'foreman', id: project }, project)),
                  }),
                  [],
                )
                .catch(() => null)
            : null
        if (cx.down) return
        const said =
          out
          && specSays(
            out.text,
            ks,
            open.map((x) => x.key),
            settings.redact,
          )
        if (out || foreign)
          put({
            kind: said?.kind ?? 'code',
            criteria: said?.criteria ?? '[]',
            wait: JSON.stringify(said?.wait ?? null),
            usd: out?.usd ?? 0,
          })
      })
    const x = !cx.down && store.specOn(...at)
    return {
      ...v,
      desc,
      ...(x && { body: specBody(v.body, x, ks), wait: JSON.parse(x.wait) as TicketWait | null }),
    }
  }
  // The question that a ticket leaves open, on its wait for the human: a pick or their own words let it go to work.
  function asks(r: ItemRow, q: Extract<TicketWait, { to: 'ask' }>) {
    const stop = stopOf(r)
    if (stop?.n.kind !== 'go') return
    store.setAdvice(store.putAdvice(r, stop.id), {
      state: 'ready',
      reason: q.text,
      say: JSON.stringify({ question: q.text, answers: q.answers.map((label) => ({ label, act: 'go' })) }),
      quotes: '[]',
    })
    bindings.shown(r)
  }
  return {
    specTicket,
    asks,
    askModel,
    cleaner,
    // An item parked before a start, a halt or a setting: no move of this process told of it (tick).
    foreman: look,
    leading,
    spent,
    keepWords,
    factFails: scripts.fails,
    api: {
      // The human's word to it: a new row, which it answers with a new advice.
      foreman_ask(p: Params<'factory.foreman_ask'>): FactoryItem | Promise<FactoryItem> {
        const r = must(p.project, p.key.toUpperCase()),
          last = store.adviceOn(r)
        const stop = stopOf(r)
        if (stop?.id !== p.wait || last?.wait !== p.wait || last.id !== p.advice || (stop.n.kind === 'go' && last.did))
          throw new HostError('stale', `${r.key} is at ${placeOf(r)}: what this asks about is closed or has changed`)
        if (last.state === 'asked') throw new HostError('busy', `${r.key}: the foreman still answers`)
        const q = askedBy(adviceOf(last)),
          text = p.text.trim(),
          one = p.pick === undefined ? q?.answers?.find((x) => x.label === text) : q?.answers?.[p.pick]
        if (p.pick !== undefined && one?.label !== text) throw new Error(`${r.key}: the question has no such answer`)
        // typed, the same words show no act beforehand: the foreman advises it
        // one on a ticket lets it go: their own words too
        const does = p.pick === undefined ? undefined : one?.act
        if (q && (does || stop.n.kind === 'go')) {
          const keep = (i: FactoryItem) => (remember(r, q.question, text), i)
          const act = actOfAnswer(q.question, { label: text, act: does ?? 'go' })
          const done = mods().act({ project: r.project, key: r.key, act, wait: p.wait })
          return done instanceof Promise ? done.then(keep) : keep(done)
        }
        const c = config(r.project)
        if (!c || !stop || !advisesOn(c.foreman, stop.kind))
          throw new Error('the foreman does not advise on this in this project')
        if (halted(r.project)) throw new Error('the line is halted: the foreman answers once it runs')
        if (spent(r.project)) throw new Error("the foreman's daily limit is spent")
        if (q && one) remember(r, q.question, one.label)
        else if (!q) void keepWords(r, '', text)
        store.putAdvice(r, p.wait, cleaner(r)(text))
        bindings.shown(r)
        look(r) // or the tick, after the call under way
        return mods().view(r)
      },
    },
  }
}
