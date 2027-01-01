// hostd's RPC params of the factory domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import { FACTORY_KINDS, MAX_ASK, type Method, PLACES, TALK_DOES } from '../../protocol.ts'
import { bool, intRange, isStr, oneOf, rule, str, typed, upTo } from '../settings.ts'
import {
  P,
  agent,
  ask,
  askOptions,
  chars,
  epoch,
  filled,
  hubName,
  int,
  item,
  keys30,
  num,
  overZero,
  posInt,
  project,
  projectId,
  result,
  rid,
  sessionId,
  ticketKey,
  token,
} from './base.ts'

// A new task's title (factory_propose) and its text.
const taskTitle = typed(
  (e) => z.string(e),
  'one line of 1 to 200 characters',
  (v) => !!v.trim() && !v.includes('\n') && v.length <= 200,
).describe('One line')
const taskText = chars(1, 30_000)
// What a host's foreman knows of its lines (factory.chat_facts). The human has one foreman over all their hosts: their
// client gives the facts of the others to the one that answers.
const talkTask = z.strictObject({
  project: projectId,
  key: str,
  at: num, // its place in its project's queue, from 0; -1: not queued
  title: str,
  place: oneOf(PLACES),
  waits: str, // what it waits for, in hostd's words
  human: bool, // it waits for the human
  can: z.array(oneOf(TALK_DOES)), // the steps that it is open to now
  seen: str, // it as it stands now: a step on it names this, and one that moved since refuses it
  blockedBy: z.array(str),
  usd: num,
})
const talkLine = z.strictObject({
  id: projectId,
  name: str,
  queued: num,
  landed: z.array(z.strictObject({ title: str, ts: num })), // newest first
  money: str,
  halted: bool,
  notes: z.array(str), // what it remembers for the project
  offers: z.array(str), // the questions that wait for the human beside the tasks
})
const foremanFacts = z.strictObject({
  lines: z.array(talkLine).max(100),
  tasks: z.array(talkTask).max(5000),
  // its last answers, none from a chat; saw: the projects that each was made from
  talk: z.array(z.strictObject({ ask: str, say: str, ts: num, saw: z.array(projectId) })).max(1000),
})
// away: the projects of the hosts that gave no facts now. Any other project without a line is off or gone.
const othersFacts = foremanFacts.extend({ away: z.array(projectId).max(1000) })
export type OthersFacts = z.infer<typeof othersFacts>
export type ForemanFacts = z.infer<typeof foremanFacts>

// The human's act on an item (factory.act), each with its own fields; what opens it: ACTS (protocol/factory/acts.ts).
const note = str.optional(),
  kind = str.optional()
const act = z.discriminatedUnion(
  'do',
  [
    z.strictObject({ do: z.literal('answer'), text: filled }),
    z.strictObject({ do: z.literal('keep'), note }),
    z.strictObject({ do: z.literal('dropCriterion'), note }),
    z.strictObject({ do: z.literal('choose'), outcome: str, note }),
    z.strictObject({ do: z.literal('return'), note }), // an accepted document, back to its builder
    // rows: a write batch's checked rows
    z.strictObject({
      do: z.literal('go'),
      note,
      kind,
      class: str.optional(),
      blockedBy: keys30.optional(),
      rows: z.array(int, { error: 'a list of rows' }).optional(),
    }),
    z.strictObject({ do: z.literal('kill'), note }),
    z.strictObject({ do: z.literal('defer'), note, kind }),
    z.strictObject({ do: z.literal('clarify'), note, kind }),
    z.strictObject({ do: z.literal('research'), note }),
    z.strictObject({ do: z.literal('sign'), note }),
    z.strictObject({ do: z.literal('rerun') }),
    z.strictObject({ do: z.literal('skip') }),
    z.strictObject({ do: z.literal('rework'), note: filled.optional() }), // note: to the builder
    z.strictObject({ do: z.literal('swap'), note: filled.optional() }),
    z.strictObject({ do: z.literal('already') }),
    z.strictObject({ do: z.literal('reviewAgain') }),
    z.strictObject({ do: z.literal('amend'), criterion: filled, to: chars(1, 1000) }), // criterion: its id
    z.strictObject({ do: z.literal('requeue') }),
    z.strictObject({ do: z.literal('toPr') }),
    z.strictObject({ do: z.literal('drop') }),
    z.strictObject({ do: z.literal('stop') }),
    z.strictObject({ do: z.literal('settle') }),
    z.strictObject({ do: z.literal('escape'), reason: filled }),
    z.strictObject({ do: z.literal('class'), class: str }),
    z.strictObject({ do: z.literal('rank'), before: str.nullable() }),
  ],
  { error: 'an act with its fields' },
)

export const FACTORY_PARAMS = {
  'factory.enqueue': P({
    ...project,
    key: ticketKey,
    agent: agent.optional(),
    model: chars(1, 200).optional(),
    before: ticketKey.nullable().optional(), // its place in its project's queue: before this queued key, null last (as the act rank's)
    hub: hubName.optional(),
    epoch: epoch.optional(),
    ...rid,
  }),
  'factory.ready': P({ ...project, key: ticketKey }),
  'factory.line': P({ ...project, key: ticketKey.optional() }),
  'factory.room': P({}),
  'factory.intake': P(project),
  'factory.release': P({ ...project, key: ticketKey, to: upTo(200), hub: hubName, epoch, ...rid }),
  'factory.list': P({ project: projectId.optional() }),
  'factory.counts': P({}),
  'factory.halt': P({ ...project, on: bool }),
  'factory.reviews': P(item),
  'factory.talk': P(item),
  'factory.act': P({ ...rid, ...item, wait: str.optional(), advice: int.optional(), act }), // advice: the foreman's that it carries out
  // advice: the one that the human read. pick: which of the answers that its question offers, text its label
  'factory.foreman_ask': P({ ...rid, ...item, wait: str, advice: int, text: chars(1, 4000), pick: int.optional() }),
  'factory.foreman_past': P(project),
  'factory.foreman_undo': P({ ...rid, ...project, id: num, text: chars(1, 4000).optional() }),
  'factory.release_signoff': P({
    ...rid,
    ...project,
    sha: rule<string>('7 to 40 hex digits', (v) => isStr(v) && /^[0-9a-f]{7,40}$/i.test(v.trim())),
  }),
  'factory.metrics': P({ project: projectId.optional(), days: overZero.optional() }),
  'factory.route': P({ project: projectId.optional() }),
  'factory.verdict': P({
    ...token,
    criteria: z.array(z.object({ id: str, pass: bool, evidence: str.optional() }), { error: 'a list' }),
    notes: str.optional(),
    findings: z
      .array(z.object({ file: str.describe('A repo path'), line: posInt, text: str }), { error: 'a list' })
      .describe("A reviewer's: each defect at its place in the repo")
      .optional(),
  }),
  'factory.propose': P({
    ...token,
    title: taskTitle,
    prompt: taskText.describe(
      'The task, as a builder would get it: what and why, then an `## Acceptance criteria` heading with a list of checks',
    ),
    kind: str
      .describe(
        `What its result is: code (the default), a document (${FACTORY_KINDS.filter((k) => k !== 'code').join(', ')}), or a kind of this project's own`,
      )
      .optional(),
  }),
  'factory.submit': P({ ...token, key: ticketKey.describe('Ticket key like ENG-123') }),
  'factory.result': P({ ...token, text: result.describe('The document, markdown') }),
  'factory.ask': P({
    ...token,
    question: ask.describe(`Up to ${MAX_ASK} characters, with what the answer needs`),
    options: askOptions
      .describe('The choices, if the answer is one of a few; a pick answers with its label')
      .optional(),
  }),
  'factory.already': P({
    ...token,
    ref: chars(1, 200).describe('What did it, up to 200 characters: a PR, commit or ticket (#189, say)'),
    evidence: ask.describe(`Up to ${MAX_ASK} characters: what you ran or read that shows each criterion holds already`),
  }),
  'factory.blocked': P({
    ...token,
    why: chars(1, 300).describe('What only the human can do, in one plain sentence of up to 300 characters'),
  }),
  'factory.dispute_open': P({
    ...token,
    criterion: str.describe('Its id, as the review named it (c2, say)'),
    why: ask.describe(`Up to ${MAX_ASK} characters: why it does not belong to this task`),
  }),
  'factory.decisions': P({ project: projectId.optional(), query: str.optional(), limit: intRange(1, 1000).optional() }),
  'factory.providerResume': P({ key: str }),
  'factory.causes': P(project),
  'factory.cause': P({ ...project, id: num, at: num, do: oneOf(['make', 'decline', 'ask']), text: str.optional() }),
  'factory.offer': P({
    ...project,
    id: num,
    at: num,
    do: oneOf(['take', 'decline', 'ask', 'undo']),
    text: str.optional(),
  }),
  'factory.chat': P({}),
  'factory.chat_facts': P({}),
  'factory.chat_ask': P({
    ...{ ...rid, text: chars(1, 4000), again: num.optional(), session: sessionId.optional() },
    also: othersFacts.optional(),
  }),
  'factory.chat_do': P({
    ...{ id: num.optional(), do: oneOf([...TALK_DOES, 'keep', 'leave']) },
    ...{ project: projectId.optional(), key: str.optional(), seen: str.optional() },
  }),
} satisfies Partial<Record<Method, z.ZodType>>
