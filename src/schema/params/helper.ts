// A helper (hostd/bots/helpers.ts): a lasting participant with an instruction, a memory and limits of its own. Also hostd's
// RPC params of the helper domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import type { Method } from '../../protocol.ts'
import { FORGE_AUTHORS, FORGE_EVENTS } from '../../protocol/automation.ts'
import { FOREMAN_KINDS } from '../../protocol/factory/foreman.ts'
import { SIZES } from '../../protocol/factory/size.ts'
import {
  HELPER_CHARS,
  HELPER_EVENTS,
  HELPER_MAY,
  LOOK_MINUTES,
  MAX_WAKES,
  WATCH_MINUTES,
} from '../../protocol/helper.ts'
import { bool, str } from '../settings.ts'
import { automationId, forge, schedule } from './automation.ts'
import { MAX_SEND, P, chars, chatAgent, helperId, overZero, permission, projectId, sessionId, token } from './base.ts'

export const helper = z
  .strictObject(
    {
      id: helperId,
      name: chars(1, 100),
      prompt: chars(1, HELPER_CHARS), // what it does and how
      projects: z.array(projectId).max(100).optional(), // where it works; absent: every project of the host
      agent: chatAgent,
      permission,
      model: str.optional(),
      effort: str.optional(),
      fast: bool.optional(),
      maxUsd: overZero.optional(), // its dollars a day; absent: no limit
      from: z // the kit's file that it was enabled from; sha: of the text that the human took last
        .strictObject({ kit: chars(1, 100), file: chars(1, 64), sha: chars(64, 64) }, { error: 'a table' })
        .optional(),
      kinds: z // the kinds of decision that it gives the foreman an opinion on
        .array(z.enum(FOREMAN_KINDS, { error: `one of ${FOREMAN_KINDS.join(', ')}` }))
        .max(FOREMAN_KINDS.length)
        .optional(),
    },
    { error: 'a table' },
  )
  .refine((x) => !x.kinds?.length || x.agent === 'claude', { error: 'claude, for a bot that advises the foreman' })
export type Helper = z.infer<typeof helper>

// When a bot starts by itself, and what it does then. project: where a forge's event happens.
export const wake = z
  .strictObject(
    {
      id: automationId,
      text: chars(1, 4000),
      on: z.discriminatedUnion('kind', [schedule, forge], { error: 'a time or an event' }),
      project: projectId.optional(),
    },
    { error: 'a table' },
  )
  .refine((w) => (w.on.kind === 'forge') === !!w.project, {
    error: 'a project for an event of a forge, and for it only',
  })
export type Wake = z.infer<typeof wake>
export const wakes = z.array(wake).max(MAX_WAKES)

const MAX_ASKS = 20
const MINUTES = `${LOOK_MINUTES.least} to ${LOOK_MINUTES.most} minutes`
const wakeAsked = z
  .strictObject(
    {
      text: chars(1, 4000).describe('What you do then'),
      cron: chars(1, 200).describe('A cron expression of 5 fields. Give cron or event, not both').optional(),
      tz: chars(1, 100).describe("The IANA time zone of cron; this computer's if unset").optional(),
      event: z
        .enum(FORGE_EVENTS, { error: 'an event' })
        .describe('An event of GitHub or GitLab that starts a task of yours')
        .optional(),
      project: chars(1, 200).describe('The name of the project of a GitHub or GitLab event').optional(),
      // never all: a stranger's words would start its tasks without the human's word
      author: z
        .enum(FORGE_AUTHORS)
        .exclude(['all'], { error: 'me or team' })
        .describe("Whose; team if unset. Only the human's own automation hears everyone")
        .optional(),
      branch: chars(1, 250).describe("A pull request's base").optional(),
      label: chars(1, 250).optional(),
    },
    { error: 'a table' },
  )
  .refine((w) => !w.cron !== !w.event, { error: 'cron or event' })

const every = z.int({ error: MINUTES }).min(LOOK_MINUTES.least, MINUTES).max(LOOK_MINUTES.most, MINUTES)

export const HELPER_PARAMS = {
  'helper.list': P({}),
  'helper.put': P({ helper, wakes: wakes.optional() }),
  'helper.remove': P({ id: helperId }),
  'helper.new': P({ helper }),
  'helper.talk': P({ id: helperId, anew: bool.optional() }),
  'helper.decide': P({ id: helperId, at: z.number(), helper: helper.optional(), rules: bool.optional() }),
  'helper.set': P({ id: helperId, off: bool.optional(), quiet: bool.optional(), every: every.optional() }),
  'helper.did': P({ id: helperId }),
  'helper.offers': P({}),
  'helper.call': P({ id: helperId, session: sessionId, text: chars(1, MAX_SEND) }),
  'helper.agent_ask': P({
    ...token,
    name: chars(1, 100).describe('Your name, short').optional(),
    task: chars(1, HELPER_CHARS)
      .describe('Your whole instruction, in the words of the human: what you do and how')
      .optional(),
    projects: z
      .array(chars(1, 200))
      .max(100)
      .describe('The names of the projects that you work in; empty: every project of this host')
      .optional(),
    permission: permission.describe('ask: every command asks the human; auto: the risky ones; bypass: none').optional(),
    maxUsd: overZero.describe('Your dollars a day').optional(),
    every: every.describe('The minutes between your own looks at what goes on').optional(),
    wakes: z
      .array(wakeAsked)
      .max(MAX_WAKES)
      .describe('Every exact time and event of GitHub or GitLab that starts you, those that stay too')
      .optional(),
    on: z
      .array(z.enum(HELPER_EVENTS, { error: `one of ${HELPER_EVENTS.join(', ')}` }))
      .max(HELPER_EVENTS.length)
      .describe(
        'What makes you look at once, all that stay too: a chat of the human asks a question, stopped with an error, or is done',
      )
      .optional(),
    may: z
      .array(z.enum(HELPER_MAY, { error: `one of ${HELPER_MAY.join(', ')}` }))
      .max(HELPER_MAY.length)
      .describe(
        'The whole list. answer: you may answer questions of the chats of the human with bot_answer. build: you may put small and usual tasks on the factory with bot_build. merge-small, merge-usual: your own tasks of the factory up to that size merge without the human, if the project lets them',
      )
      .optional(),
    asks: z
      .array(chars(1, 100))
      .max(MAX_ASKS)
      .describe(
        'What you always leave to the human, the whole list. Each is one to three words in the language of the human that go after "about": money, search',
      )
      .optional(),
    needs: z
      .strictObject(
        {
          name: chars(1, 60).describe('The service, like Sentry'),
          why: chars(1, 300).describe('What you cannot see or do without it, and what you would do with it'),
        },
        { error: 'a table' },
      )
      .describe('A service that your tasks lack. Give it alone')
      .optional(),
  }),
  'helper.agent_look': P({ ...token }),
  'helper.agent_watch': P({
    ...token,
    after: z
      .int({ error: `${WATCH_MINUTES.least} to ${WATCH_MINUTES.most} minutes` })
      .min(WATCH_MINUTES.least, { error: `${WATCH_MINUTES.least} to ${WATCH_MINUTES.most} minutes` })
      .max(WATCH_MINUTES.most, { error: `${WATCH_MINUTES.least} to ${WATCH_MINUTES.most} minutes` })
      .describe('The minutes from now'),
    text: chars(1, 500).describe('What you check then, and what you do if it still holds'),
    chat: sessionId
      .describe('A chat from bot_look: you are woken only if it did not move till then. None: you are woken anyway')
      .optional(),
  }),
  'helper.agent_say': P({
    ...token,
    chat: sessionId.describe('The id of the chat, from bot_look'),
    text: chars(1, 4000).describe('What you tell its agent'),
  }),
  'helper.agent_answer': P({
    ...token,
    chat: sessionId.describe('The id of the chat, from bot_look'),
    id: chars(1, 200).describe('The id of its question, from bot_look'),
    answers: z
      .array(z.array(chars(1, 4000)).min(1).max(20))
      .min(1)
      .max(20)
      .describe('For each question the label of the option, or your words if it has no options'),
    why: chars(1, 500).describe('Where the answer comes from: the ticket, the code, a decision of the human'),
    sure: z
      .number()
      .min(0)
      .max(1)
      .describe(
        'How sure you are that the human would answer the same, from 0 to 1. Be honest: a wrong one costs more',
      ),
    undo: z.enum(['easy', 'hard'], { error: 'easy or hard' }).describe('How hard a wrong answer is to undo'),
    human: bool.describe('Is it of taste, money, plans, a merge, or of what you leave to the human'),
  }),
  'helper.agent_retry': P({
    ...token,
    where: chars(1, 200).describe('The name of one of your projects that has the factory'),
    key: chars(1, 100).describe('The key of the task that stopped, as bot_look shows it'),
  }),
  'helper.agent_build': P({
    ...token,
    where: chars(1, 200).describe('The name of one of your projects that has the factory'),
    title: chars(1, 100).describe('What changes, short, in the language of the human'),
    prompt: chars(1, MAX_SEND).describe(
      'The whole task: what is wrong or missing, where, and why. Its builder does not see this conversation',
    ),
    criteria: z
      .array(chars(1, 500))
      .min(1)
      .max(20)
      .describe('What must hold when it is done. The reviewers check each one against the code'),
    size: z
      .enum(SIZES, { error: `one of ${SIZES.join(', ')}` })
      .describe(
        'small: a fix in one place; usual: a change with its tests; big: more than that, it waits for the human',
      ),
  }),
  'helper.agent_task': P({
    ...token,
    where: chars(1, 200).describe('The name of one of your projects'),
    title: chars(1, 100).describe('What the task does, short, in the language of the human'),
    prompt: chars(1, MAX_SEND).describe('All that the task needs: it does not see this conversation'),
  }),
} satisfies Partial<Record<Method, z.ZodType>>
