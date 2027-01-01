// The foreman: a model that advises on an item that waits for the human: a ticket at the gate, a park, a builder's question, a
// dispute. The human's button acts, or hostd itself where the human's level for the kind is
// rule: only RULED's acts, only while its own facts allow it (mayRule). The model picks the act and words the note. An advice belongs to the wait it was asked on; a wait closed since shows it no more.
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
  because,
  deadBlockerOf,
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
  RULE_REST,
  type RuledKind,
  titleOf,
  type Params,
  type ProjectId,
  type Need,
  type Note,
  type Opinion,
  type Quote,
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
  specLacks,
  specSays,
  SPEC_SYSTEM,
  gateFacts,
  KEEP_SYSTEM,
  keepsAsk,
  keepsSay,
  keptText,
  faultAct,
  leadsBy,
  memoryFacts,
  needsAsk,
  needsSay,
  mayRule,
  restsTill,
  ruledWent,
  sameStops,
  stopText,
} from './policy/foreman.ts'
import { limitsOf, overWeek } from './policy/line.ts'
import { cut, descOf } from './policy/policy.ts'
import { signalFacts } from './policy/signals.ts'
import { repeatOf } from './policy/verdict.ts'
import { createRoles } from './roles.ts'
import { createScriptFacts } from './scripts.ts'
import { nearest } from './similar.ts'
import { isDoc } from './store/rows.ts'
import { adviceOf, askingOf, closing, disputeOf, keysOf, whyOf, type AdviceRow, type ItemRow } from './store/store.ts'
import { clarifying, holdId } from './waits.ts'

const SPEC_AGAIN = Duration.Hour
const READS_MS = 5 * Duration.Minute // a call that reads files takes several turns
const EARLIER = 5,
  NEAR = 3 // the open tasks most like a ticket, read with their text

export function createForeman(cx: Deps, mods: () => Ctx) {
  const { bindings, config, get, halted, logHere, must, on, sessions, settings, store, verdictOf, transition } = cx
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
  // Its builder's dispute, not ruled yet.
  const openDispute = (r: ItemRow) => {
    const d = disputeOf(r)
    return !!d && !closing(r, d)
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
  // share: of the day's dollars. The gate asks nothing by itself past a half: a backlog of proposals
  // leaves the rest to the work under way and to the human's own words.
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
    store.putCauseUsd(project, out.usd, Date.now())
    return out
  }
  const shareOf = (n: Need, ask: string | null) => (n.kind === 'go' && !ask ? 0.5 : 1)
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
  // The task that a twin repeats is on the line still. proof: as stored too.
  const onLine = (project: ProjectId, proof: Quote | string | null | undefined) => {
    const id = (typeof proof === 'string' ? (JSON.parse(proof) as Quote) : proof)?.id,
      x = id && get(project, id)
    return !!x && !isOffLine(placeOf(x))
  }
  // The latest review passed on the work as it stands: what broke came after it.
  const passed = (r: ItemRow) => {
    const v = verdictOf(r)
    return v?.pass && v.sha === r.sha
  }
  // The items that a rule acts on now.
  const acting = new Set<string>()
  // The advices whose human said what to do (told): the act goes ahead as they said.
  const told = new Set<number>()
  // The foreman's model leads after a failed review: it picks the act that a rule takes. A builder's question it answers
  // by the human's own earlier words.
  const leadsOn = (project: ProjectId, kind: 'review' | 'question') => {
    const f = config(project)?.foreman
    return actsOn(f, kind) && !!foremanModel(f)
  }
  const rests = (project: ProjectId, kind: RuledKind) => !!restsTill(store.ruledLast(project, kind), Date.now())
  // It reads the wait before a rule may act on it: no answer yet, but to the human's own words.
  const reads = (r: ItemRow, wait: string) => {
    const a = store.adviceOn(r)
    return a?.wait !== wait || (a.state === 'asked' && !a.ask)
  }
  // Whether r's stop, or its builder's question, is with the foreman now: it reads the case, or its act goes ahead. The
  // human owes nothing meanwhile.
  function leading(r: ItemRow): boolean {
    if (halted(r.project)) return false
    if (acting.has(`${r.project}/${r.key}`)) return !!r.hold || !!r.asking
    const why = whyOf(r.why),
      q = askingOf(r.asking)
    if (!r.hold && q)
      return (
        !openDispute(r) // the human's first: it reads one stop at a time
        && !r.ask
        && leadsOn(r.project, 'question')
        && !rests(r.project, 'question')
        && reads(r, String(q.ts))
      )
    if (!r.hold || !leadsBy(why).length || !leadsOn(r.project, 'review') || rests(r.project, 'review')) return false
    return reads(r, holdId(r)) // the wait's id, as waitsOf makes a park's
  }
  // Takes one of the kind's acts on r's stop by itself, where the human's level and hostd's facts allow it; else false,
  // and the stop is advised on as any.
  function rules(r: ItemRow, stop: NonNullable<ReturnType<typeof stopOf>>): boolean {
    const id = `${r.project}/${r.key}`,
      { kind } = stop
    if (acting.has(id)) return true
    if (!actsOn(config(r.project)?.foreman, kind)) return false
    const last = store.adviceOn(r),
      a = last?.wait === stop.id ? last : null
    // a dispute, a fault: before any advice. A question, a twin: on an advice with its proof. A review: once the model has
    // answered, or gave none. The human who spoke to the foreman on this stop decides, unless they said what to do
    const proof = a?.state === 'ready' ? adviceOf(a).proof : undefined
    if (
      kind === 'dispute' || kind === 'fault'
        ? a
        : kind === 'review'
          ? leadsOn(r.project, 'review') && (!a || a.state === 'asked')
          : !proof
    )
      return false
    if (a?.ask && !told.has(a.id)) return false
    // an act that failed is not tried again on this review's findings, however many stops it makes: only a new verdict or
    // the human's word lets the next one go
    const since = a && told.has(a.id) ? a.ts : (store.verdictsAfter(r, 0).at(-1)?.ts ?? 0)
    if (store.ruledOn(r).some((x) => x.kind === kind && x.result === 'failed' && x.ts >= since)) return false
    const pick = a?.state === 'ready' ? a.act : undefined
    // read anew at each call: the level, the halt and the week may have changed
    const may = (x: ItemRow, at: typeof stop) => {
      const c = config(x.project)
      if (
        !c
        || cx.down
        || halted(x.project)
        || !actsOn(c.foreman, kind)
        || rests(x.project, kind)
        || (kind === 'twin' && !onLine(x.project, proof))
      )
        return null
      const open = openOn(at)
      const act = mayRule(
        x,
        kind,
        store.ruledOn(x).map((y) => y.kind),
        kind === 'fault' ? faultAct(x, open, !!passed(x)) : pick,
        !!a && told.has(a.id),
      )
      return act
        && open.includes(act)
        && overWeek({ cap: c.weekUsd, spent: () => mods().weekSpent(x.project), usd: limitsOf(x, c).maxUsd }) === null
        ? act
        : null
    }
    if (!may(r, stop)) return false
    acting.add(id)
    let done = false
    setTimeout(
      () =>
        void mods()
          .serial(r, async () => {
            const now = get(r.project, r.key),
              open = now && stopOf(now)
            const act = now && open?.id === stop.id ? may(now, open) : null
            if (!now || !act || (a && store.adviceOn(now)?.id !== a.id)) return
            const why = whyOf(now.why)
            let row: number | undefined
            const put = () =>
                (row ??= store.putRuled(now, {
                  kind,
                  act,
                  about:
                    kind === 'dispute'
                      ? disputeOf(now)!.text
                      : kind === 'question'
                        ? askingOf(now.asking)!.question
                        : null,
                  words: (pick && a?.note) || null,
                  proof: proof ? JSON.stringify(proof) : null,
                  stop: kind === 'fault' ? JSON.stringify(why) : null,
                })),
              // on record right before the move: a stop of hostd after it takes no second turn
              still = () => may(now, open!) === act && !!put()
            try {
              if (act === 'rework' || act === 'swap') {
                const by = act === 'swap' ? mods().swapBy : mods().reworkBy
                await by(now, (pick && a?.note) || undefined, FOREMAN_BY, still)
              } else if (act === 'reviewAgain') await mods().judgeAgainBy(now, FOREMAN_BY, still)
              else if (act === 'requeue') {
                put()
                mods().requeueBy(now, FOREMAN_BY)
              } else if (act === 'answer') {
                put()
                mods().answerBy({ project: now.project, key: now.key, text: a!.note! }, proof!.text)
              } else if (act === 'defer') {
                const id = put()
                transition(
                  now,
                  'deferred',
                  because('deferredNote', { by: FOREMAN_BY, note: `the same as ${proof!.id}` }),
                  {},
                  { by: FOREMAN_BY },
                )
                store.ruledDone(id, 'good') // till the human brings it back (on move)
              } else {
                put()
                mods().disputeBy({ project: now.project, key: now.key, verdict: 'keep' }, FOREMAN_BY)
              }
              done = row !== undefined
            } catch (e) {
              if (cx.down) return
              store.ruledDone(put(), 'failed')
              done = true
              logHere(now, `the foreman's rule failed: ${(e as Error)?.message ?? e}`)
            }
          })
          .finally(() => {
            acting.delete(id)
            if (a) told.delete(a.id)
            const now = done && !cx.down && get(r.project, r.key)
            if (now) look(now) // failed: advised on
          }),
    )
    return true
  }
  // Asks on r's wait, once each, and once a word of the human's. The halted line asks nothing.
  function look(r: ItemRow) {
    const c = config(r.project),
      model = foremanModel(c?.foreman)
    if (!(r.hold || r.asking || r.dispute || placeOf(r) === 'proposed')) return
    if (!c || cx.down || halted(r.project)) return
    const stop = stopOf(r)
    if (!stop || rules(r, stop)) return
    // a ticket's twin shows only once it is read
    if (
      !model
      || flying.has(r.project)
      || !(advisesOn(c.foreman, stop.kind) || (stop.kind === 'gate' && advisesOn(c.foreman, 'twin')))
    )
      return
    const { i, n, id: wait } = stop,
      last = store.adviceOn(r)
    // a clarify keeps the wait: back at the gate, its text is new
    const fresh = last?.wait !== wait || (n.kind === 'go' && !!last.did)
    if (!fresh && last.state !== 'asked') return
    if (fresh && n.kind === 'go' && spent(r.project, 0, shareOf(n, null))) return // tomorrow, or the human's own reading
    const acts = openOn(stop),
      open = ADVISED.filter((a) => ACTS[a].on === n.kind && acts.includes(a)), // a parked item's question: its answer alone
      own = waitOf(i, 'hold')?.criteria ?? []
    if (fresh) store.putAdvice(r, wait)
    const a = store.adviceOn(r)!
    if (spent(r.project, 0, shareOf(n, a.ask))) {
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
      others =
        n.kind === 'go'
          ? links
              .filter((x) => x.key !== r.key && !isOffLine(placeOf(x)))
              .toSorted((x, y) => y.created_at - x.created_at) // the newest first
              .map((x) => ({ key: x.key, prompt: cleaner(r, get(r.project, x.key))(x.prompt) }))
          : [],
      // at the gate nothing was built: the ticket itself and the line's other tasks are what there is. Redacted whole: a
      // title or a paragraph may cut a secret in two
      at = n.kind === 'go' ? gateFacts(clean(r.prompt), others, nearest(r.prompt, others, NEAR)) : [],
      // each task's text redacted whole, with its own chats' secrets, before its title is cut from it
      line = signalFacts({
        me: { key: r.key, dead: deadBlockerOf(whyOf(r.why)) },
        tasks: links.map((x) => {
          const wipe = cleaner(r, get(r.project, x.key)),
            dead = deadBlockerOf(whyOf(x.why)) // a link made after its enqueue is in its park alone
          return {
            key: x.key,
            title: titleOf(wipe(x.prompt)),
            place: placeOf(x),
            why: x.reason && wipe(x.reason),
            blockedBy: x.blocked ? [...keysOf(x.blocked_by), ...(dead === null ? [] : [dead])] : [], // blocked_by outlives the wait
            done: whyOf(x.why)?.code === 'outside',
          }
        }),
      }),
      asked = a.ask && was ? askedBy(adviceOf(was)) : undefined,
      known = memoryFacts(cx.memory.recall({ kind: 'foreman', id: r.project }, r.project)),
      facts = [...known, ...line, ...at, ...ran, ...foremanFacts(thread)].map((q) => ({
        ...q,
        text: clean(q.text),
      })),
      c = config(r.project),
      cap = c && limitsOf(r, c).maxUsd,
      open = all.includes('swap') && !(c && (await mods().canSwap(r, c))) ? all.filter((x) => x !== 'swap') : all,
      leads =
        kind === 'review' && leadsOn(r.project, 'review') ? leadsBy(whyOf(r.why)).filter((x) => open.includes(x)) : []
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
      leads,
      own,
      earlier: store.adviceTaken(r.project, EARLIER),
      // none at the gate: an advice on a stop may hold what its model read in a file. The gate's words go to the tracker
      // by the human's act alone, and this keeps the most of such text away from them
      same: sameStops(
        (n.kind === 'go' ? [] : store.adviceOfTask(a, 4 * EARLIER)).map((x) => ({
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
    if (a.ask || leads.length || !advisesOn(c?.foreman, kind)) {
      about.opinions = got
      if (got.length) keep(got)
    } else about.opinions = await roles.opinions(r, kind, about, clean, got, keep)
    if (cx.down || !waits(r, a.wait)) return // closed meanwhile; a halted line asks again once it runs
    const text = foremanCase(about)
    // the task's own folder, where its builder works and reads already. Gone (archived): it answers from the facts alone.
    // Never at the gate: there the ticket is all there is, its words go back to the tracker (clarify), and the
    // project's own folder may hold what no ticket's author should get
    const dir = n.kind !== 'go' && r.workspace && cx.db.workspace(r.workspace)?.dir,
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
        // a ticket that it read for a twin alone, or a twin that the human decides on without it: no advice shows
        const f = config(r.project)?.foreman
        if (n.kind === 'go' && !a.ask && !advisesOn(f, act === 'defer' && proof ? 'twin' : 'gate'))
          return void store.setAdvice(a.id, { state: 'none', usd })
        // one of the answers offered is remembered already, at the call
        if (said.ok.settled && asked && !asked.answers?.some((x) => x.label === a.ask))
          remember(r, asked.question, a.ask!)
        if (said.ok.told && kind === 'review' && leadsOn(r.project, 'review')) told.add(a.id)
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
      if (!waits(r, a.wait) || spent(r.project, usd, shareOf(n, a.ask))) break
    }
    none(a, 'failed', usd)
  }
  on('move', (r, was, to) => {
    // a twin that the human brings back while the other task is on the line was none; closed, it was one
    if (placeOf(was) === 'deferred' && (to === 'proposed' || to === 'queued'))
      for (const x of store.ruledOn(was))
        if (x.kind === 'twin' && !x.undone && onLine(r.project, x.proof)) store.ruledUndone(x.id)
    // how the acts of a rule went
    const why = whyOf(r.why),
      failed = (verdictOf(r)?.criteria ?? []).filter((x) => !x.pass).map((x) => x.text)
    // an act under way whose send failed parks the item again: its own catch settles it
    for (const x of acting.has(`${r.project}/${r.key}`) ? [] : store.ruledOn(r)) {
      const went = x.result ? null : ruledWent(x, to, why, failed, leadsOn(r.project, 'review'))
      if (!went) continue
      store.ruledDone(x.id, went)
      if (went === 'bad' && rests(r.project, x.kind))
        logHere(
          r,
          `the foreman's rule for ${x.kind} rests for ${RULE_REST.days} days: ${RULE_REST.bad} times in a row it did not help`,
          { by: FOREMAN_BY },
        )
    }
    if (to === 'hold')
      setTimeout(() => {
        const now = !cx.down && get(r.project, r.key)
        if (now) look(now)
      })
  })
  // A ticket with its kind and criteria, those it lacks as the foreman wrote them for this very text; fill: written now,
  // when it can go on the line. No model, no answer or the day's dollars spent: the ticket as it is. An answer that does
  // not parse is kept as one without criteria, and a read after SPEC_AGAIN may ask again. desc: the hash of the tracker's own text.
  const writing = flights<void>()
  async function specTicket(
    project: ProjectId,
    key: string,
    fill = false,
  ): Promise<(TicketView & { desc: string; unsaid?: string | null }) | null> {
    const v = await cx.ticketOf(project, key)
    if (!v) return null
    const ks = cx.kindsOf(project),
      lacks = specLacks(v.body),
      desc = descOf(v),
      at = [project, v.ticket.key.toUpperCase(), desc] as const,
      model = foremanModel(config(project)?.foreman)
    const own = kindOfBody(v.body)
    if ((!lacks.kind && !lacks.criteria) || (own && !Object.hasOwn(ks, own))) return { ...v, desc }
    // an answer with neither criteria nor a reason was no answer: a read after SPEC_AGAIN may ask again
    const was = store.specOn(...at),
      again = was && lacks.criteria && was.criteria === '[]' && !was.why && Date.now() - was.ts > SPEC_AGAIN
    if (fill && model && ticketOpen(v.ticket) && !v.children?.length && (!was || again) && !spent(project))
      await writing.run(at.join('\n'), async () => {
        const out = await backendOf(model, mods().modelEnv(project, 'factory: foreman'))
          .call(SPEC_SYSTEM, specAsk(settings.redact(draftOf(v)), ks), [])
          .catch(() => null)
        if (!out || cx.down) return
        const x = specSays(out.text, ks, settings.redact) ?? { kind: 'code', criteria: '[]', why: null }
        // with the earlier ask's dollars: the day's sum loses none
        store.putSpec({ project, key: at[1], desc, ...x, usd: out.usd + (was?.usd ?? 0), ts: Date.now() })
      })
    const x = !cx.down && store.specOn(...at)
    // unsaid: it read the ticket and found nothing to build, which is no list that the human forgot. null: it was asked,
    // or would be, and gave no answer (a failed call, the day's dollars)
    const empty = lacks.criteria && (x ? x.criteria === '[]' : fill && !!model)
    return {
      ...v,
      desc,
      ...(x && { body: specBody(v.body, lacks, x) }),
      ...(empty && { unsaid: (x && x.why) || null }),
    }
  }
  // What the ticket needs that only the human can give, asked once for its very text, right before its first start; none:
  // []. No model, no answer or the day's dollars spent: none, and it starts.
  async function ownerNeeds(r: ItemRow, v: TicketView & { desc: string }): Promise<string[]> {
    const f = config(r.project)?.foreman,
      model = foremanModel(f),
      at = [r.project, r.key, v.desc] as const
    if (!model || !advisesOn(f, 'gate') || store.needsAsked(...at) || spent(r.project)) return []
    const out = await backendOf(model, mods().modelEnv(r.project, 'factory: foreman'))
      .call(SPEC_SYSTEM, needsAsk(settings.redact(draftOf(v))), [])
      .catch(() => null)
    if (!out || cx.down) return []
    store.putNeedsAsked(...at, out.usd, Date.now())
    return needsSay(out.text, settings.redact)
  }
  return {
    specTicket,
    ownerNeeds,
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
        if (q && one?.act && p.pick !== undefined) {
          const keep = (i: FactoryItem) => (remember(r, q.question, one.label), i)
          const act = actOfAnswer(q.question, { label: one.label, act: one.act })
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
