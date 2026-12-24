import {
  because,
  settled,
  MAX_ASKS,
  type FactoryItem,
  HostError,
  type Params,
  type Result,
  type AskOption,
  type ProjectId,
  waitOf,
  placeOf,
} from '../protocol.ts'
import { COMMENT_MAX } from '../tickets.ts'
import type { Effects } from './factory-acts.ts'
import { overOf } from './factory-policy-rules.ts'
import { fixedCriterion } from './factory-policy-verdict.ts'
import { gist } from './factory-policy.ts'
import { askingOf, droppedOf, type Dispute, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const HUMAN = { by: 'the human' }
const DISPUTES = 2 // a run's at most
// A builder's question with its options, as the journal keeps it.
const askText = (q: { question: string; options?: AskOption[] }) =>
  q.question
  + (q.options?.length
    ? `\n\nOptions:\n${q.options.map((o) => `- ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n')}`
    : '')

// What the human answers: the builder's questions and disputes, and whether a delivered document is accepted.
export function createAnswers(cx: Deps, mods: () => Ctx) {
  const {
    chat,
    config,
    get,
    gone,
    halted,
    logHere,
    advance,
    leads,
    must,
    hold,
    raw,
    resultOf,
    send,
    sessions,
    patch,
    settings,
    store,
    tell,
    verdictOf,
  } = cx
  // The human's answer to the builder's question, or their verdict on its dispute, to the builder once its chat is idle,
  // from the item as stored (tick, the answer, each turn's end).
  async function replyStep(at: ItemRow) {
    const r = get(at.project, at.key)
    if (!r || halted(r.project) || placeOf(r) !== 'build') return
    const d: Dispute | null = r.dispute ? JSON.parse(r.dispute) : null
    if (d?.verdict) return disputeReply(r, { ...d, verdict: d.verdict })
    if (!r.asking) return
    const over = overOf(r, config(r.project))
    if (over) return hold(r, over)
    if (r.answer != null) return reply(r, askingOf(r.asking)!)
  }
  // The verdict on the dispute to the builder, once its chat is idle (or failed), as an answer is. by: a rule's
  // keep (disputeBy).
  async function disputeReply(
    r: ItemRow,
    d: { criterion: string; verdict: 'keep' | 'drop'; note?: string; by?: string },
  ) {
    const s = chat(r)
    if (!s) return gone(r)
    if (!settled(s.status)) return // its turn's end comes back here
    patch(r, { dispute: null })
    if (d.by)
      return void (await send(
        r,
        s.id,
        `duckdock factory: the factory keeps criterion ${d.criterion}: meet it. Carry on with your task.`,
        'answer',
        { dispute: { criterion: d.criterion, verdict: d.verdict } },
      ))
    await send(
      r,
      s.id,
      d.verdict === 'drop'
        ? `duckdock factory: the human dropped criterion ${d.criterion} for this task: the next review leaves it out.${d.note ? ` The human's note: ${d.note}` : ''} Carry on with your task.`
        : `duckdock factory: the human keeps criterion ${d.criterion}: ${d.note ?? 'it stays'}. Carry on with your task: meet it.`,
      'answer',
      { dispute: { criterion: d.criterion, verdict: d.verdict } },
    )
  }
  // The answer to the builder as its next message, once its chat is idle (or failed: a send starts it again).
  async function reply(r: ItemRow, q: { ts: number }) {
    const s = chat(r)
    if (!s) return gone(r)
    if (!settled(s.status)) return // its turn's end comes back here
    const text = settings.redactStored(r.answer as string)
    logHere(
      r,
      {
        code: 'humanAnswered',
        text: `answered by human after ${Math.round((Date.now() - q.ts) / 60_000)}m: ${gist(text)}`,
      },
      HUMAN,
    )
    patch(r, { asking: null, answer: null })
    await send(
      r,
      s.id,
      `duckdock factory: the human's answer to your question:\n\n---\n${text}\n---\n\nCarry on with your task.`,
      'answer',
      { reply: { by: 'human', text } },
    )
  }
  // The human's verdict on a delivered document. accept: off the line, its ticket told (the document as a comment, then
  // done) unless tracker = false. reject: an attempt, as a review's fail; nothing else is reset.
  async function acceptance(r: ItemRow, accept: boolean, note: string | null) {
    const c = config(r.project),
      text = resultOf(r) ?? '',
      by = HUMAN.by
    if (accept) {
      raw.transaction(
        () => (
          advance(
            r,
            'accept',
            note ? because('byNote', { by, note }) : because('by', { by }),
            { accepted_by: 'human' },
            HUMAN,
          ),
          mods().credit(r, 'helped')
        ),
      )() // its log row, its state and its lessons' credit, as one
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
    const s = chat(r),
      back = !!c && leads(r, 'reject') !== 'hold' && !!s
    // The document dropped (never delivered again unrevised) and the move, as one: a crash between them would
    // leave it delivered with no document.
    raw.transaction(() => {
      patch(r, { doc: null })
      if (!c) hold(r, because('noSettings', {}))
      else if (leads(r, 'reject') === 'hold') advance(r, 'reject', what, {}, HUMAN)
      else if (!s) gone(r)
      else advance(r, 'reject', what, { stall: 0 }, HUMAN)
    })()
    if (back)
      await send(
        r,
        s!.id,
        `duckdock factory: your document was not accepted${note ? `: ${note}` : '.'}\n\nRevise it and hand it in again with the factory_result tool, then stop.`,
        'rework',
      )
  }

  // The human's words as the thread keeps them: the builder gets them whole.
  const safe = (r: ItemRow, text: string) => {
    const s = chat(r)
    return settings.redact(text, s ? sessions.secrets(s.id) : {})
  }
  // An answer to the builder's question; sent once its turn is over.
  function answerIn(p: { project: ProjectId; key: string; text: string }): FactoryItem {
    const r = must(p.project, p.key.toUpperCase())
    if (!p.text.trim()) throw new Error('text must be a non-empty string')
    if (placeOf(r) !== 'build' || !r.asking || r.answer != null) throw new Error(`${r.key} asks the human nothing now`)
    patch(r, { answer: p.text.trim() })
    store.talk(r, 'answer', { by: 'the human', text: safe(r, p.text.trim()) })
    mods().soon(r, () => replyStep(r))
    return mods().view(r)
  }
  // On the open dispute, by the human or a rule of the foreman's level (it only keeps, with no note); the builder is
  // told once its turn is over (replyStep). drop: the criterion out of this run's reviews from the next round on, by its text; a kind's
  // two fixed criteria never (6b), whoever says so.
  function disputeBy(
    p: { project: ProjectId; key: string; verdict: 'keep' | 'drop'; note?: string },
    by: string,
  ): FactoryItem {
    const r = must(p.project, p.key.toUpperCase())
    const d = placeOf(r) === 'build' && r.dispute ? (JSON.parse(r.dispute) as Dispute) : null
    if (!d || d.verdict) throw new HostError('stale', `${r.key} has no open dispute`)
    if (p.verdict === 'drop' && fixedCriterion(r, d.text))
      throw new Error(`${d.criterion} always holds for this kind of task: it is never dropped`)
    const note = p.note?.trim() || undefined
    raw.transaction(() => {
      logHere(r, `dispute ${p.verdict === 'keep' ? 'kept' : 'dropped'} by ${by}${note ? `: ${note}` : ''}`, { by })
      if (p.verdict === 'drop') logHere(r, `criterion dropped: ${d.text}`)
      store.talk(r, 'ruling', { by, criterion: d.criterion, verdict: p.verdict, ...(note && { note: safe(r, note) }) })
      const dropped: string[] = droppedOf(r.dropped_criteria).filter((x) => x !== d.text)
      patch(r, {
        dispute: JSON.stringify({ ...d, verdict: p.verdict, ...(note && { note }), ...(by !== 'the human' && { by }) }),
        ...(p.verdict === 'drop' && { dropped_criteria: JSON.stringify([...dropped, d.text]) }),
      })
    })()
    mods().soon(r, () => replyStep(r))
    return mods().view(r)
  }
  // The human's verdict on the open dispute (disputeBy), journaled.
  function ruled(r: ItemRow, verdict: 'keep' | 'drop', note?: string) {
    const i = disputeBy({ project: r.project, key: r.key, verdict, note }, 'the human'),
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
            answer: null,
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
        if (r.dispute)
          throw new Error("factory_dispute: a dispute is open already: end your turn, the human's verdict comes next")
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
          logHere(r, { code: 'forHuman', text: `dispute ${c.id}: ${gist(why)}` })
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
      // Under [factory.merge]: the human's accept on the pr item's sha, a fact of its merge by rule (M1, M5, M6).
      sign(r, a) {
        const note = a.note?.trim()
        patch(r, { signed: r.sha })
        logHere(r, `accepted by the human at ${r.sha!.slice(0, 12)}${note ? `: ${note}` : ''}`, {
          by: 'the human',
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
    replyStep,
    disputeBy,
  }
}
