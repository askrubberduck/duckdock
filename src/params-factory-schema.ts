// hostd's RPC params of the factory domain (params-schema.ts PARAMS).
import { z } from 'zod'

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
  ticketKey,
  token,
} from './params-base-schema.ts'
import { FACTORY_KINDS, MAX_ASK, MAX_SUBTASKS, type Method } from './protocol.ts'
import { bool, intRange, isStr, oneOf, rule, str, typed, upTo } from './settings-schema.ts'

// A new task's title (factory_propose, a plan's subtask) and its text.
const taskTitle = typed(
  (e) => z.string(e),
  'one line of 1 to 200 characters',
  (v) => !!v.trim() && !v.includes('\n') && v.length <= 200,
).describe('One line')
const taskText = chars(1, 30_000)
// The human's act on an item (factory.act), each with its own fields; what opens it: ACTS (protocol/factory-acts.ts).
const note = str.optional(),
  kind = str.optional()
const act = z.discriminatedUnion(
  'do',
  [
    z.strictObject({ do: z.literal('answer'), text: filled }),
    z.strictObject({ do: z.literal('keep'), note }),
    z.strictObject({ do: z.literal('dropCriterion'), note }),
    z.strictObject({ do: z.literal('choose'), outcome: str, note }),
    z.strictObject({ do: z.literal('seen'), note }),
    z.strictObject({ do: z.literal('defect') }),
    z.strictObject({ do: z.literal('notDefect') }),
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
    acceptor: rule<'human'>(
      ` can only be "human" (an item's acceptor is only lowered)`,
      (v) => v === 'human',
    ).optional(),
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
  'factory.foreman_ask': P({ ...rid, ...item, wait: str, text: chars(1, 4000) }),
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
    to: typed(
      (e) => z.string(e),
      `a role's name or "human"`,
      (v) => !!v.trim(),
    ).describe('A role\'s name, or "human"; a role the project does not have asks the human'),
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
  'factory.role_answer': P({ ...token, text: result.describe('The answer, markdown') }),
  'factory.plan': P({
    ...token,
    plan: result.describe('The plan, markdown'),
    subtasks: z
      .array(
        z.object({
          title: taskTitle,
          body: taskText
            .describe('What and why, then an `## Acceptance criteria` heading with a list of checks')
            .optional(),
        }),
        { error: 'a list' },
      )
      .min(2, 'at least 2 subtasks')
      .max(MAX_SUBTASKS, `at most ${MAX_SUBTASKS} subtasks`)
      .describe(
        `Only when the task is too big for one PR: 2 to ${MAX_SUBTASKS} smaller tasks, in the order to build them. Each waits for the one before it`,
      )
      .optional(),
  }),
  'factory.dispute_open': P({
    ...token,
    criterion: str.describe('Its id, as the review named it (c2, say)'),
    why: ask.describe(`Up to ${MAX_ASK} characters: why it does not belong to this task`),
  }),
  'factory.outcome': P({
    ...token,
    outcome: str.describe('One of the outcomes that the step names').optional(),
    note: chars(0, MAX_ASK, `up to ${MAX_ASK} characters`).describe(`Up to ${MAX_ASK} characters`).optional(),
    revert: bool.describe('Revert the document you accepted (outcome is then ignored)').optional(),
  }),
  'factory.decide': P({
    ...rid,
    ...token,
    subject: str.describe("The item's key, as the matter names it (FP-3, say)"),
    verdict: str,
    reason: ask.describe(`Up to ${MAX_ASK} characters`),
    text: str.describe("With answer: the answer to the builder's question, or one of the step's outcomes").optional(),
  }),
  'factory.confirm': P({ ...rid, ...project, decision: num, ok: bool }),
  'factory.decisions': P({ project: projectId.optional(), query: str.optional(), limit: intRange(1, 1000).optional() }),
  'factory.resume': P(project),
  'factory.providerResume': P({ key: str }),
  'factory.revise': P({
    ...rid,
    ...token,
    decision: num.describe("The decision's # in the journal"),
    verdict: str,
    why: ask.describe(`Up to ${MAX_ASK} characters`),
  }),
  'factory.watch_eval': P(project),
  'factory.decide_eval': P(project),
  'factory.lessons': P(project),
  'factory.lesson': P({ ...project, id: num, verdict: oneOf(['approve', 'reject', 'retire']), text: str.optional() }),
} satisfies Partial<Record<Method, z.ZodType>>
