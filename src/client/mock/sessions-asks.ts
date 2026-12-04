// The human's answers to a chat's asks: an approval, a plan, a question (hostd's sessions-asks.ts).

import { AGENT_TRAITS } from '../../agents.ts'
import { CODEX_PLAN, implementPlan, MAX_QUEUED, handOffOk, HostError, planOf } from '../../protocol.ts'
import { commandOf } from '../../rules.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import type { Step } from './seed.ts'
import type { Core, Later } from './sessions-core.ts'
import type { Queue } from './sessions-queue.ts'
import type { Send } from './sessions-send.ts'
import type { Turns } from './sessions-turns.ts'

export function createAsks(cx: Deps, mods: () => Ctx, c: Core, q: Queue, t: Turns, s: Send, later: Later) {
  const { H } = cx
  const { log, turns, runAsks, find } = c
  const { qOf } = q
  const { turn, reviewAgain } = t
  const { send } = s
  const { push, play } = later
  const api = {
    'session.approve': (host, p) => {
      const { s } = find(host, p.session)
      const event = log.get(p.session)?.findLast((e) => e.type === 'approval_request' && e.id === p.id)
      const ask = event?.type === 'approval_request' ? event : undefined
      const plan = planOf(ask)
      // hostd's, first: an ask answered, closed, or released with its chat waits no more
      if (
        !ask
        || s.status !== 'needs-approval'
        || log.get(p.session)?.some((e) => e.type === 'approval_resolved' && e.id === p.id)
      )
        throw new Error(`no pending approval ${p.id} in session ${p.session}`)
      if (p.stop && (p.decision !== 'deny' || p.to || plan !== undefined))
        throw new Error('stop goes with deny, on a request that is no plan')
      const atts =
        p.images?.length || p.files?.length
          ? { session: p.session, text: 'Attachments for my comment on the plan.', images: p.images, files: p.files }
          : undefined
      if (atts && (p.decision !== 'deny' || p.to || plan === undefined))
        throw new Error('attachments go with a plan comment: deny, no hand-off')
      // the mock steers them through its queue: a full one refuses before the plan is answered, not after
      if (atts && ask?.tool !== CODEX_PLAN && qOf(s.id).length >= MAX_QUEUED)
        throw new HostError('busy', `the queue is full (at most ${MAX_QUEUED} messages)`)
      if (p.to) {
        if (
          !plan
          || !handOffOk(
            p.session,
            p.decision,
            H(host).sessions.find((x) => x.id === p.to),
            p.host,
          )
        )
          throw new HostError('stale', `session ${p.to} is no chat this plan was handed off to`)
      }
      if (ask?.tool === CODEX_PLAN && plan) {
        if (s.approval?.id !== p.id) throw new Error(`no pending approval ${p.id} in session ${p.session}`)
        const allow = p.decision === 'allow' || p.decision === 'always'
        const message = p.to ? undefined : p.message
        if (allow) delete s.plan
        push(host, p.session, {
          type: 'approval_resolved',
          id: p.id,
          decision: allow ? 'allow' : 'deny',
          ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
          ...(message && { message }),
        })
        const text = allow ? [implementPlan(plan), message].filter(Boolean).join('\n\n') : message
        // hostd's: the attachments go in the one send that opens the next turn
        if (atts || !text) push(host, s.id, { type: 'status', status: 'idle' })
        if (atts) send(host, { ...atts, text: [text, atts.text].filter(Boolean).join('\n\n') })
        else if (text) play(host, s.id, turn(host, s.id, text, false))
        return {}
      }
      if (p.to || p.stop) {
        push(host, p.session, {
          type: 'approval_resolved',
          id: p.id,
          decision: p.decision,
          ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
          ...(p.stop && { stop: true }),
        })
        push(host, p.session, { type: 'status', status: 'working' })
        return cx.call(host, 'session.interrupt', { session: p.session })
      }
      // hostd's: a plan's deny reason goes on its answer, others as a user message (a plan's allow: steered in)
      const reason = plan && p.decision === 'deny' && !!p.message
      if (p.decision === 'allow' || p.decision === 'always') reviewAgain(host, s)
      const call =
        ask && !plan ? { name: ask.tool, input: ask.input } : { name: 'Bash', input: { command: 'rm -rf build' } }
      // a "run <command>" ask says what it ran; the scripted ones keep their build dir lines
      const run = runAsks.delete(`${s.id}/${p.id}`) ? commandOf(call.input) : undefined
      play(host, p.session, [
        [
          0,
          {
            type: 'approval_resolved',
            id: p.id,
            decision: p.decision,
            ...(reason && { message: p.message }),
          },
        ],
        ...(p.message && !reason ? ([[0, { type: 'user', text: p.message }]] as Step[]) : []),
        [0, { type: 'status', status: 'working' }],
        ...(p.decision === 'deny' || p.decision === 'never'
          ? ([
              [300, { type: 'assistant_text', text: run ? 'OK, not running it.' : 'OK, leaving the build dir alone.' }],
            ] as Step[])
          : ([
              [300, { type: 'tool_call', id: p.id, ...call }],
              [300, { type: 'tool_result', id: p.id, output: '', isError: false }],
              [300, { type: 'assistant_text', text: run ? `Ran ${run}.` : 'Build dir removed and rebuilt.' }],
            ] as Step[])),
        [200, { type: 'turn_end', turn: 1, costUsd: 0.02, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      // hostd's steer into the turn the deny goes on with: an agent that takes no message mid-turn gets it after
      if (atts) {
        const n = qOf(s.id).length
        send(host, atts)
        const q = qOf(s.id).length > n ? qOf(s.id).at(-1) : undefined
        if (q && AGENT_TRAITS[s.agent].steersMidTurn)
          void Promise.resolve()
            .then(() => cx.call(host, 'session.queue', { session: s.id, id: q.id, action: 'steer' }))
            .catch(() => {}) // busy: it waits in the queue, as hostd's
      }
      return {}
    },
    'session.answer': (host, p) => {
      find(host, p.session)
      mods().answered(p.session, p.id) // the line's question, answered
      play(host, p.session, [
        [0, { type: 'answered', id: p.id, answers: p.answers }],
        [0, { type: 'status', status: 'working' }],
        [
          300,
          {
            type: 'assistant_text',
            text: p.answers
              ? `Going with ${p.answers.map((a) => a.join(', ') || 'none').join('; ')}.`
              : "OK, I won't ask.",
          },
        ],
        [200, { type: 'turn_end', turn: turns.get(p.session) ?? 1, costUsd: 0.01, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      return {}
    },
  } satisfies Partial<Handlers>
  return { api }
}
