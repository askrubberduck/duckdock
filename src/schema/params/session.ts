// hostd's RPC params of the session domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import { HANDLE } from '../../lib/ducks.ts'
import {
  ALARM_CHECKS_MIN,
  ALARM_MAX_MIN,
  ALARM_NOTE,
  ALARM_PRS,
  AWAY_MAX,
  MAX_WAIT_SEC,
  type Method,
} from '../../protocol.ts'
import { bool, boxChoice, isStr, oneOf, rule, str, typed, upTo } from '../settings.ts'
import {
  MAX_SEND,
  P,
  agent,
  chatAgent,
  blob,
  chars,
  files,
  filled,
  helperId,
  images,
  name100,
  nonEmpty200,
  nonNeg,
  num,
  orNull,
  ownAgentName,
  permission,
  posInt,
  project,
  rid,
  session,
  sessionId,
  sessionOpts,
  token,
  workspaceId,
} from './base.ts'

export const SESSION_PARAMS = {
  'session.create': sessionOpts
    .extend({
      ...rid,
      workspace: workspaceId,
      agent: chatAgent,
      permission: permission.optional(),
      prompt: str.optional(),
      images: images.optional(),
      files: files.optional(),
      box: boxChoice.optional(),
      helper: helperId.optional(), // the chat works in its name: Session.helper
      // a plan's hand-off: the chat it comes from, and the plan; title: that chat's, when it is on another host;
      // again: a decided plan, handed off once more
      from: sessionId.optional(),
      handed: z
        .object({ plan: chars(1, MAX_SEND), title: chars(1, 100).optional(), again: z.literal(true).optional() })
        .optional(),
    })
    .refine((p) => !p.from === !p.handed, { error: 'from and handed go together' }),
  'session.configure': P({
    ...session,
    agent: chatAgent.optional(), // the chat goes on with it
    permission: permission.optional(), // with agent: only while Session.agentOpen
    model: orNull('a non-empty string', nonEmpty200).optional(),
    effort: orNull('a non-empty string', nonEmpty200).optional(),
    fast: rule<boolean | null>('true, false or null', (v) => v === null || typeof v === 'boolean').optional(),
    plan: rule<boolean | null>('true, false or null', (v) => v === null || typeof v === 'boolean').optional(),
    readOnly: bool.optional(), // a subchat's (Session.readOnly): its agent restarts with it
    box: boxChoice.optional(), // Session.box; {}: on the chat's host, no sandbox
    aside: rule<false>('false', (v) => v === false).optional(), // Keep: an aside becomes a plain subchat
    keepWarm: bool.optional(), // Session.keepWarm, alone: no agent restart
    // A bad key is the table's: its path would end in it, empty or 200+ characters.
    options: z
      .record(z.string(), orNull('a non-empty string', nonEmpty200), { error: 'a table of strings or nulls' })
      .refine((o) => Object.keys(o).every(nonEmpty200), { error: 'a table keyed by 1 to 200 characters' })
      .optional(),
  }),
  'session.away': P({
    sessions: z
      .array(sessionId)
      .min(1, `must be 1 to ${AWAY_MAX} chats`)
      .max(AWAY_MAX, `must be 1 to ${AWAY_MAX} chats`),
    away: P({
      until: z
        .union([posInt, z.literal('turn'), P({ pr: posInt, ...project })], {
          error: "a time, 'turn' or a pull request",
        })
        .optional(),
    }).nullable(),
    back: z.boolean().optional(), // with away null, the undo's: at its term again
  }),
  'session.rename': P({
    ...session,
    title: name100.optional(),
    handle: rule<string>(
      'lower case letters, digits and -, a letter first, 2 to 40',
      (v) => isStr(v) && HANDLE.test(v),
    ).optional(),
  }).refine((p) => p.title !== undefined || p.handle !== undefined, { error: 'title or handle is needed' }),
  'session.rewind': P({ ...session, seq: num }), // the handler's eventAt says which seq
  'session.fork': P({
    ...rid,
    ...session,
    seq: num,
    newWorkspace: bool.optional(),
    sub: bool.optional(),
    ask: chars(1, MAX_SEND).optional(), // a /btw: the subchat's first message, sent in this call (Session.aside)
  }).refine((p) => !p.ask || p.sub, { error: 'ask needs sub' }),
  'session.return': P({ ...rid, ...session, seq: num }),
  'session.import': P({
    ...rid,
    agent,
    agentSessionId: str,
    permission: permission.optional(),
    workspace: workspaceId.optional(),
  }),
  'session.list': P({}),
  'session.send': P({
    ...rid,
    ...session,
    text: str,
    images: images.optional(),
    files: files.optional(),
  }),
  'session.queue': P({
    ...rid,
    ...session,
    id: str,
    action: oneOf(['delete', 'edit', 'steer', 'up', 'down', 'resume', 'clear']),
  }),
  'session.image': P({ ...session, id: str }), // images.read checks the name
  'session.file': P({ ...session, id: str }), // files.read checks the name
  'session.shell': P({
    ...rid,
    ...session,
    command: rule<string>('a non-empty string', (v) => isStr(v) && !!v.trim() && v.length <= 100_000),
  }),
  'session.interrupt': P(session),
  'session.resumeLimit': P({ ...session, ...rid, seq: posInt }),
  'session.scheduleLimit': P({ ...session, seq: posInt, on: bool }),
  'session.approve': P({
    ...session,
    id: str,
    decision: oneOf(['allow', 'deny', 'always', 'never']),
    message: upTo(MAX_SEND).optional(),
    // A plan's hand-off to that chat: the turn stops; the message goes to the agent alone, no user message.
    to: sessionId.optional(),
    // to's host, when it is another one (client/chat/handoff.ts): hostd does not see that chat
    host: filled.optional(),
    // with deny: the turn stops too ("Deny and stop"); never a plan's
    stop: z.literal(true).optional(),
    // a plan comment's (deny, no to): they go into the same turn as the comment
    images: images.optional(),
    files: files.optional(),
  }),
  // The handler checks them against the questions.
  'session.answer': P({
    ...session,
    id: str,
    answers: rule<string[][] | null>(
      'null or one array per question',
      (v) => v === null || (Array.isArray(v) && v.every((a) => Array.isArray(a) && a.every(isStr))),
    ),
  }),
  'session.deliver': P({ ...rid, ...session, id: str.optional(), deliver: bool }),
  'session.compact': P({ ...rid, ...session, note: filled.optional() }),
  'session.commands': P(session),
  'session.events': P({ ...session, since: nonNeg, limit: posInt.optional(), before: posInt.optional() }),
  'session.dump': P({ ...session, seq: posInt }),
  'session.search': P({
    q: chars(1, 500),
    mode: oneOf(['best', 'recent']),
    after: z.object({ ts: nonNeg, session: sessionId, seq: posInt }, { error: 'an object' }).optional(),
  }),
  'session.taskOutput': P({ ...session, task: str }),
  'session.stopTask': P({ ...session, task: str }),
  'session.mcpRestart': P({ ...session, server: str }),
  'session.release': P(session),
  'session.reclaim': P(session),
  'session.remove': P({ ...session, force: bool.optional() }),
  'session.archive': P({ ...session, force: bool.optional() }),
  'session.restore': P(session),
  'session.export': P({ ...session, to: filled }),
  'session.land': P({ ...project, chats: blob, fromHost: filled }),
  'session.remote': P({ ...session, on: bool }),
  'session.peers': P(token),
  'session.start': P({
    ...rid,
    ...token,
    ticket: typed(
      (e) => z.string(e),
      'a ticket key, like ENG-123',
      (v) => !!v.trim(),
    )
      .describe('Ticket key like ENG-123: the subchat reads the ticket itself')
      .optional(),
    agent: agent.describe('The agent; or set task').optional(),
    task: str.describe('A task of session_options: duckdock picks the agent and model').optional(),
    model: str.describe("The agent's model id (session_options lists them); its default if unset").optional(),
    effort: str.optional(),
    write: bool
      .describe('It may change files, in a new worktree of its own. Unset: as its task says, else read-only')
      .optional(),
    workspace: z
      .enum(['same', 'new'], { error: 'same or new' })
      .describe('same (default): reads the files in your workspace; new: a fresh worktree')
      .optional(),
    prompt: filled.describe("The subchat's first message: all it needs to know, as it does not see this chat"),
    history: bool.describe("true: its first message holds this chat's history before your prompt").optional(),
    as: ownAgentName
      .describe("The name of one of your own agents (its .md file): the subchat acts by that agent's instructions")
      .optional(),
    alone: bool
      .describe(
        'true: it judges on its own, out of the project feed and with no sight of other chats (an independent reviewer)',
      )
      .optional(),
  }),
  'session.tell': P({ ...rid, ...token, ...session, prompt: filled.describe('The message') }),
  'session.close': P({ ...token, ...session }),
  'session.options': P(token),
  'session.read': P({ ...token, ...session }),
  'session.wait': P({
    ...token,
    ...session,
    timeoutSec: typed(z.int, `an integer of 1 to ${MAX_WAIT_SEC}`, (v) => v >= 1 && v <= MAX_WAIT_SEC)
      .describe(`Seconds to wait, at most ${MAX_WAIT_SEC} (the default)`)
      .optional(),
  }),
  'session.wake': P({
    ...token,
    minutes: typed(z.number, `a number of 1 to ${ALARM_MAX_MIN}`, (v) => v >= 1 && v <= ALARM_MAX_MIN)
      .describe(
        `Wake after so many minutes, 1 to ${ALARM_MAX_MIN}. With prs: the longest wait, ${ALARM_CHECKS_MIN} if unset`,
      )
      .optional(),
    prs: z
      .array(posInt)
      .min(1, `must be 1 to ${ALARM_PRS} numbers`)
      .max(ALARM_PRS, `must be 1 to ${ALARM_PRS} numbers`)
      .describe('Numbers of pull requests: wake once the checks of all of them ended, or one failed')
      .optional(),
    repo: str.describe('With prs, in a task of several repositories: the folder of theirs').optional(),
    note: chars(1, ALARM_NOTE).describe('What to do then. It comes back to you with the message').optional(),
  }),
  'session.subagent': P({
    ...token,
    tool: str,
    check: oneOf(['model', 'chat', 'unknown', 'none']),
    model: str.optional(),
    type: str.optional(),
    call: str.optional(),
    aliases: z.record(str, str, { error: 'an object of strings' }).optional(),
    // spawn.native duckdock (hostd/sessions/subagents.ts subagentAsk)
    open: bool.optional(),
    about: chars(0, 4000).optional(),
  }),
  'session.denied': P({ ...token, id: str, tool: str, input: z.unknown() }),
  'session.review': P({ ...rid, ...token }),
  'session.review_read': P(token),
} satisfies Partial<Record<Method, z.ZodType>>
