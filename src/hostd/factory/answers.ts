// What the human answers: the builder's questions and disputes, and whether a delivered document is accepted.
import { Duration } from '../../lib/time.ts'
import {
  answerParts,
  because,
  FOREMAN_BY,
  MAX_ASKS,
  type FactoryItem,
  HostError,
  type Params,
  type Result,
  type AskOption,
  type ProjectId,
  waitOf,
  placeOf,
  HUMAN_BY,
} from '../../protocol.ts'
import { COMMENT_MAX } from '../../trackers/tickets.ts'
import type { Effects } from './acts.ts'
import type { Ctx, Deps } from './factory.ts'
import { gist } from './policy/policy.ts'
import { fixedCriterion } from './policy/verdict.ts'
import {
  askingOf,
  droppedOf,
  closing,
  dueAdd,
  disputeOf,
  type Due,
  type ItemPatch,
  type ItemRow,
} from './store/store.ts'

const HUMAN = { by: HUMAN_BY }
const FACTORY = 'review'
const DISPUTES = 2 // a run's at most
// A builder's question with its options, as the journal keeps it.
const askText = (q: { question: string; options?: AskOption[] }) =>
  q.question
  + (q.options?.length
    ? `\n\nOptions:\n${q.options.map((o) => `- ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n')}`
    : '')

export function createAnswers(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    config,
    halted,
    logHere,
    advance,
    transition,
    leads,
    must,
    hold,
    raw,
    resultOf,
    sessions,
    patch,
    settings,
    store,
    tell,
    verdictOf,
  } = cx
  // The human's verdict on a delivered document. accept: off the line, its ticket told (the document as a comment, then
  // done) unless tracker = false. reject: an attempt, as a review's fail; nothing else is reset.
  async function acceptance(r: ItemRow, accept: boolean, note: string | null, by = HUMAN.by) {
    const c = config(r.project),
      text = resultOf(r) ?? ''
    if (accept) {
      advance(
        r,
        'accept',
        note ? because('byNote', { by, note }) : because('by', { by }),
        { accepted_by: by === HUMAN.by ? 'human' : 'review' },
        { by },
      )
      // The ticket goes to done only once it has the document: a failed comment is a log note, the ticket stays.
      if (c && c.tracker !== false) {
        const at = { ...r },
          cut = '\n\n(cut here: the whole document is on the line)'
        const full = settings.redactStored(
          `duckdock factory: ${r.key}'s result, accepted${note ? ` (${note})` : ''}\n\n${text}`,
        ) // the note too, before the cap
        const body = full.length > COMMENT_MAX ? full.slice(0, COMMENT_MAX - cut.length) + cut : full
        void tell(r.project, r.key, body).then(
          () => !cx.down && mods().ticket(at, 'done'),
          (e) => void (!cx.down && logHere(at, `tracker: ${(e as Error)?.message ?? e}`)),
        )
      }
      return
    }
    const what = note ? because('rejectedNote', { by, note }) : because('rejected', { by })
    if (!c) return (patch(r, { doc: null }), hold(r, because('noSettings', {})))
    if (leads(r, 'reject') === 'hold') return void advance(r, 'reject', what, { doc: null }, HUMAN)
    await mods().sendBack(
      r,
      'reject',
      what,
      {
        note: 'rework',
        text: `duckdock factory: your document was not accepted${note ? `: ${note}` : '.'}\n\nRevise it and hand it in again with the factory_result tool, then stop.`,
      },
      {},
      HUMAN,
    )
  }

  // The human returns an accepted document: its run goes on, with new limits. Its chat may be gone by now.
  function returned(r: ItemRow, note: string | null) {
    const here = !!mods().liveBuilder(r)
    raw.transaction(() => {
      const why = note ? because('rejectedNote', { by: HUMAN.by, note }) : because('rejected', HUMAN),
        text = `duckdock factory: the human returned your document${note ? `: ${note}` : '.'}\n\nRevise it and hand it in again with the factory_result tool, then stop.`,
        f = { attempts: 0, turns: 0, cost_usd: 0, stall: 0, doc: null, accepted_by: null, chain: mods().chainMark(r) }
      if (!transition(r, 'build', why, { ...f, due: dueAdd(r, { note: 'rework', text }) }, HUMAN)) return
      if (!here) bindings.unbind(r)
    })()
    mods().ticket(r, 'started')
    setTimeout(mods().tick)
  }

  // The human's words as the thread keeps them: the builder gets them whole.
  const safe = (r: ItemRow, text: string) => {
    const s = chat(r)
    return settings.redact(text, s ? sessions.secrets(s.id) : {})
  }
  // A message owed to the builder with no move: sent once its turn is over (judgeNow).
  const owe = (r: ItemRow, m: Due, f: ItemPatch = {}) => {
    patch(r, { ...f, due: dueAdd(r, m) })
    bindings.shown(r) // its chat's row: the question is answered
    mods().soon(r, () => mods().judgeNow(r))
  }
  // An answer to the builder's question; sent once its turn is over. proof: the foreman's rule answers, by these earlier
  // words of the human's.
  function answerIn(p: { project: ProjectId; key: string; text: string }, proof?: string): FactoryItem {
    const r = must(p.project, p.key.toUpperCase())
    if (!p.text.trim()) throw new Error('text must be a non-empty string')
    const q = askingOf(r.asking)
    if (placeOf(r) !== 'build' || !q || closing(r, q)) throw new Error(`${r.key} asks the human nothing now`)
    const text = settings.redactStored(p.text.trim()),
      was = proof === undefined ? null : answerParts(settings.redactStored(proof)),
      by = proof === undefined ? HUMAN : { by: FOREMAN_BY }
    raw.transaction(() => {
      logHere(
        r,
        {
          code: 'humanAnswered',
          text: `answered by ${proof === undefined ? 'human' : 'the foreman'} after ${Math.round((Date.now() - q.ts) / Duration.Minute)}m: ${gist(text)}`,
        },
        by,
      )
      store.talk(r, 'answer', { ...by, text: safe(r, p.text.trim()) })
      owe(r, {
        note: 'answer',
        reply: text,
        closes: q.ts,
        text: `duckdock factory: ${proof === undefined ? "the human's answer to your question" : 'the foreman answers your question, by what the human decided before'}:\n\n---\n${text}\n---\n\n${was ? `${was.asked ? `The human was asked: "${was.asked}"\n\n` : ''}The human's own words then:\n\n---\n${was.words}\n---\n\n` : ''}Carry on with your task.`,
      })
    })()
    return mods().view(r)
  }
  // The human's answer in place of the one that the foreman gave; sent once the builder's turn is over.
  function correct(r: ItemRow, asked: string, words: string) {
    const text = settings.redactStored(words)
    raw.transaction(() => {
      logHere(r, `the human answered otherwise than the foreman: ${gist(text)}`, HUMAN)
      store.talk(r, 'answer', { ...HUMAN, text: safe(r, words) })
      owe(r, {
        note: 'answer',
        reply: text,
        text: `duckdock factory: the foreman's answer to your question was wrong. Your question was:\n\n---\n${asked}\n---\n\nThe human's answer:\n\n---\n${text}\n---\n\nChange what you did by the wrong answer, then carry on with your task.`,
      })
    })()
  }
  // On the open dispute, by the human or a rule of the foreman's level (it only keeps, with no note); the builder is
  // told once its turn is over. drop: the criterion out of this run's reviews from the next round on, by its text; a kind's
  // two fixed criteria never (6b), whoever says so.
  function disputeBy(
    p: { project: ProjectId; key: string; verdict: 'keep' | 'drop'; note?: string },
    by: string,
  ): FactoryItem {
    const r = must(p.project, p.key.toUpperCase())
    const d = placeOf(r) === 'build' ? disputeOf(r) : null
    if (!d || closing(r, d)) throw new HostError('stale', `${r.key} has no open dispute`)
    if (p.verdict === 'drop' && fixedCriterion(r, d.text))
      throw new Error(`${d.criterion} always holds for this kind of task: it is never dropped`)
    const note = p.note?.trim() || undefined
    raw.transaction(() => {
      logHere(r, `dispute ${p.verdict === 'keep' ? 'kept' : 'dropped'} by ${by}${note ? `: ${note}` : ''}`, { by })
      if (p.verdict === 'drop') logHere(r, `criterion dropped: ${d.text}`)
      store.talk(r, 'ruling', { by, criterion: d.criterion, verdict: p.verdict, ...(note && { note: safe(r, note) }) })
      const dropped: string[] = droppedOf(r.dropped_criteria).filter((x) => x !== d.text)
      const said =
        by !== HUMAN.by
          ? `the factory keeps criterion ${d.criterion}: meet it. Carry on with your task.`
          : p.verdict === 'drop'
            ? `the human dropped criterion ${d.criterion} for this task: the next review leaves it out.${note ? ` The human's note: ${note}` : ''} Carry on with your task.`
            : `the human keeps criterion ${d.criterion}: ${note ?? 'it stays'}. Carry on with your task: meet it.`
      owe(
        r,
        {
          note: 'answer',
          closes: d.ts,
          dispute: { criterion: d.criterion, verdict: p.verdict },
          text: `duckdock factory: ${said}`,
        },
        p.verdict === 'drop' ? { dropped_criteria: JSON.stringify([...dropped, d.text]) } : {},
      )
    })()
    return mods().view(r)
  }
  // The human's verdict on the open dispute (disputeBy), journaled.
  function ruled(r: ItemRow, verdict: 'keep' | 'drop', note?: string) {
    const i = disputeBy({ project: r.project, key: r.key, verdict, note }, HUMAN_BY),
      d = waitOf(i, 'dispute')!,
      now = must(r.project, r.key)
    const matter = `${d.criterion}: ${d.text}`
    store.journalHuman(now, 'dispute', matter, verdict, note?.trim() || null, null, d.criterion, Date.now())
  }
  return {
    api: {
      // The builder's question: only a working item's own chat, one open at a time, MAX_ASKS an attempt. Its text is
      // untrusted: stored redacted, shown.
      ask(p: Params<'factory.ask'>): Result<'factory.ask'> {
        const id = sessions.caller(p.token),
          r = mods().bySession(id)
        if (!r) throw new Error('factory_ask: this chat builds no item now')
        if (r.asking) throw new Error('factory_ask: a question is open already: end your turn, its answer comes next')
        const n = r.asks_attempt === r.attempts ? r.asks : 0
        if (n >= MAX_ASKS) throw new Error(`factory_ask: ${MAX_ASKS} questions asked this attempt already`)
        const question = settings.redact(p.question.trim(), sessions.secrets(id)),
          ts = Date.now(),
          options = p.options?.length
            ? settings.redact(
                p.options.map((o) => ({
                  label: o.label.trim(),
                  ...(o.description?.trim() && { description: o.description.trim() }),
                })),
                sessions.secrets(id),
              )
            : undefined
        raw.transaction(() => {
          logHere(r, { code: 'toHuman', text: `asked human: ${gist(question)}` })
          patch(r, {
            asking: JSON.stringify({
              question,
              ...(options && { options }),
              ts,
            }),
            asks: n + 1,
            asks_attempt: r.attempts,
          })
          store.talk(r, 'ask', { text: question, ...(options && { options }) })
        })()
        return {}
      },
      // The builder's dispute of a criterion its run's latest verdict failed: only a working item's own chat, never one of
      // its kind's two fixed criteria, one open at a time, DISPUTES a run. why: untrusted, stored redacted, shown.
      disputeOpen(p: Params<'factory.dispute_open'>): Result<'factory.dispute_open'> {
        const id = sessions.caller(p.token),
          r = mods().bySession(id)
        if (!r) throw new Error('factory_dispute: this chat builds no item now')
        if (r.dispute) throw new Error('factory_dispute: a dispute is open already: the next review judges it first')
        if (r.disputes >= DISPUTES)
          throw new Error(`factory_dispute: this run has disputed ${DISPUTES} criteria already`)
        const v = verdictOf(r),
          c = v?.criteria.find((x) => x.id === p.criterion && !x.pass)
        if (!c)
          throw new Error(
            `factory_dispute: ${String(p.criterion).slice(0, 20)} is no criterion the latest review failed`,
          )
        if (droppedOf(r.dropped_criteria).includes(c.text))
          throw new Error(`factory_dispute: ${c.id} is dropped already`)
        if (fixedCriterion(r, c.text))
          throw new Error(`factory_dispute: ${c.id} always holds for this kind of task: it cannot be disputed`)
        const why = settings.redact(p.why.trim(), sessions.secrets(id))
        raw.transaction(() => {
          logHere(r, { code: 'disputed', text: `dispute ${c.id}: ${gist(why)}` })
          patch(r, {
            dispute: JSON.stringify({
              criterion: c.id,
              text: c.text,
              why,
              evidence: c.evidence,
              ts: Date.now(),
            }),
            disputes: r.disputes + 1,
          })
          store.talk(r, 'dispute', { criterion: c.id, text: c.text, why })
        })()
        return {}
      },
    },
    acts: {
      // The human's word on a delivered document.
      async choose(r, { outcome, note }) {
        if (halted(r.project)) throw new Error(`the line is halted: ${r.key} waits for it to run again`)
        await acceptance(r, outcome === 'accept', note?.trim() || null)
      },
      return: (r, { note }) => returned(r, note?.trim() || null),
      // Under [factory.merge]: the human's accept on the pr item's sha, a fact of its merge by rule (M1, M5, M6).
      sign(r, a) {
        const note = a.note?.trim()
        patch(r, { signed: r.sha })
        logHere(r, `accepted by the human at ${r.sha!.slice(0, 12)}${note ? `: ${note}` : ''}`, {
          by: HUMAN_BY,
        })
      },
      // The human's answer to the builder's question (answerIn), journaled.
      answer(r, { text }) {
        const i = answerIn({ project: r.project, key: r.key, text }),
          q = waitOf(i, 'question')!,
          now = must(r.project, r.key)
        store.journalHuman(
          now,
          'question',
          askText({ ...q, question: q.text }),
          'answer',
          null,
          text.trim(),
          '',
          Date.now(),
        )
      },
      keep: (r, { note }) => ruled(r, 'keep', note),
      dropCriterion: (r, { note }) => ruled(r, 'drop', note),
    } satisfies Partial<Effects>,
    accepted: (r: ItemRow) => void acceptance(r, true, null, FACTORY),
    answerBy: answerIn,
    correct,
  }
}
