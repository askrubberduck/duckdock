import { Duration } from '../lib/time.ts'
import { ASK_IDLE, ASK_MS, type SessionEvent } from '../protocol.ts'

// Mutable for tests. A client this far behind is dropped; it reconnects and resyncs (a session.image answer is ~7 MB). agent.models: cache
// lifetime and how long one listing may take (a cold `opencode serve` alone took 17-30 s on a dev Mac).
// prPollMs, factoryTickMs (the line's tick), hubLeaveMs (the hub's joins and leaves): read at start. factoryCheckMs: a factory check's cap ([factory] check); factoryReleaseMs: a release recipe's.
// inBytes: the longest request line taken (a send with images is ~28 MB of base64). stopMs: how long a stop may take.
// diffFileBytes, diffBytes: one file's part of a workspace.diff patch, and all of it; a file past either is sent
// as its header alone (DiffStat.cut), so a generated file or a lockfile neither stalls a client nor nears outBytes.
export const limits = {
  outBytes: 16 << 20,
  inBytes: 64 << 20,
  stopMs: 15_000,
  factoryTickMs: 2000,
  factoryTurnMs: 2 * Duration.Minute, // how long a builder's turn may take to show, after a message or the end of its background tasks
  factoryCiMs: 30 * Duration.Minute, // how long a PR's CI may run before the line says that it is late
  modelsTtl: 10 * Duration.Minute,
  modelsTimeout: 1 * Duration.Minute,
  acpStartMs: 1 * Duration.Minute, // how long an agent over ACP may say nothing at its start (adapters/acp.ts); a cold one took 10 s
  usageTtl: 1 * Duration.Minute,
  autoUpdateMs: 5 * Duration.Minute, // how often hostd asks whether to update its tools now (auto-update.ts); read at start
  botCardsTickMs: 3000, // how often the bots look at the foreman's questions (hostd/bots/cards.ts); read at start
  botLookTickMs: 10_000, // how often hostd asks whether a bot's own look is due (hostd/bots/look.ts); read at start
  botInHandMs: 30 * Duration.Minute, // the human wrote in a chat so lately: they work in it (hostd/bots/look.ts)
  botMorning: 8, // the hour from which a bot takes stock of the day (hostd/bots/helpers.ts)
  botSiftMs: 15_000, // the deadline of the cheap model that reads a bot's news first; 0: none is asked (hostd/bots/sift.ts)
  blindTurnUsd: 0.25, // what a limit counts for a turn whose agent reports neither dollars nor tokens (chargeOf)
  botNudgeMs: 1 * Duration.Minute, // a bot that an event wakes looks at most once in so long (hostd/bots/look.ts)
  botOffersMs: 8000, // how long a new bot's offers wait for GitHub and GitLab (hostd/bots/offers.ts)
  automationTickMs: 10_000, // how often the schedules and the running chats are looked at (automation.ts); read at start
  automationForgeMs: 1 * Duration.Minute, // how often a repository of GitHub or GitLab is asked for news (hostd/automation/forge.ts)
  automationCheckMs: 10 * Duration.Minute, // an automation's check's cap
  automationRunMs: 1 * Duration.Hour, // and its command's
  alarmTickMs: 5000, // how often hostd looks at what chats wait for (hostd/alarms.ts); read at start
  alarmChecksMs: 30_000, // how often it reads the checks of a PR that one waits for
  alarmNoneMs: 5 * Duration.Minute, // a PR with no check for so long has none
  notesQuietMs: 30 * Duration.Minute, // how long a talk is quiet before its look back (hostd/notes/look.ts)
  offersTickMs: 10 * Duration.Minute, // how often the foreman looks whether a proposal of its own is due (hostd/factory/offers.ts); read at start
  notesTickMs: 1 * Duration.Minute, // how often the quiet ones are looked for; read at start
  usagePollMs: 15 * Duration.Minute, // how often a logged-in agent's usage is read again; read at start
  prsTtl: 1 * Duration.Minute,
  prPollMs: 5 * Duration.Minute,
  remoteTickMs: 1 * Duration.Minute, // how often hostd/remote-control.ts makes lost Remote Control links again; read at start
  hubLeaveMs: 5000, // how often a hub joins new connections and tries a dropped member's hub.leave
  hubHandleMs: 3000, // how long a chat's start waits for its hub's handle (hostd/hub/member.ts handle)
  checkpointTickMs: 1 * Duration.Minute, // how often hostd/sessions/checkpoints.ts looks whether a round is due; read at start
  diffFileBytes: 256 << 10,
  diffBytes: 4 << 20,
  factoryCheckMs: 20 * Duration.Minute,
  factoryReleaseMs: 1 * Duration.Hour,
  askIdleMs: ASK_IDLE, // a kit run's output still this long, its last line not ended: a question (host-ops.ts execPty)
  askMs: ASK_MS, // how long it waits for the answer
  folderDialMs: 20_000, // how long a machine has to open a folder's stream once asked (hostd/folders/link.ts)
  folderRetryMs: 1000, // a machine's first wait to join its hub again; it doubles up to 30 s
  folderPassMs: 1 * Duration.Minute, // how often the center of a folder sync looks at its machines again (hostd/folders/folders.ts); read at start
  folderCheckMs: 2000, // how often a folder with an open stream is checked to be still there; read at start
  folderProbeMs: 5000, // how long a synced folder's disk has to answer (hostd/folders/place.ts)
  mutagenRetryMs: 1 * Duration.Minute, // a failed install of Mutagen waits so long (hostd/folders/mutagen-files.ts); read at start
  boxLinkMs: 10 * Duration.Minute, // a connection to the host that runs commands, without a stream so long, ends (hostd/box/link.ts)
  boxLostMs: 15_000, // a sandbox's host in the pool that does not answer, before the sandbox goes to another one
  boxStraightMs: 5000, // a host that has another way too, to answer straight
  boxDirectMs: 5 * Duration.Minute, // a host that did not answer straight: for so long no stream waits for that way if there is another (hostd/box/link.ts)
  boxRetryMs: 1000, // a host's first wait to call again one that it runs commands for (hostd/box/link.ts); it doubles up to 30 s
  boxAnswerMs: 40_000, // box_run answers by then to an agent whose MCP client waits no longer
  boxTickMs: 1 * Duration.Minute, // how often the containers are looked at (hostd/box/host.ts); read at start
  boxIdleMs: 15 * Duration.Minute, // one without a command so long stops
  boxIdleVmMs: 1 * Duration.Minute, // the same for one that is a VM: it holds its memory until then (hostd/box/apple.ts)
  poolLoadMs: 3000, // how long what a host does now holds for its places (hostd/box/host.ts), and how often one that waits looks
  poolRoomMs: 5000, // another host's word on its places; docker's own stats take two seconds
  poolHomeMs: 2 * Duration.Minute, // a command waits no longer for a place at home: its agent's shell has a limit
  poolExpireMs: 1 * Duration.Hour, // between two looks for lists of the pool that nobody gives any more
  poolPatienceMs: 1 * Duration.Minute, // the longest wait for another host that gets ready, while the command could run here
  poolReadyMs: 5000, // a host just in the pool, before it gets what the pool needs (hostd/box/box.ts)
  boxRoomMs: 10_000, // how often the disk under the running ones is looked at; read at start
  boxRoom: 2 * 2 ** 30, // bytes: with less free there, what runs in them ends
  eofMs: 5000, // a gone program's stdout silent this long has ended (splice.ts)
  screenHumanMs: 30_000, // after the human's last input an agent may not act on a screen so long
  screenAgentMs: 10_000, // and the screen says so long after an agent's last act that it has it
  termAgentsMs: 1000, // between two looks at what the agents in the terminals do (hostd/term-agents.ts)
  termEndMs: 3000, // how long an archive or a remove waits for a killed terminal's program to exit
}
// What one session.events reply carries at most (the newest events that fit, at least one), and one event: a quarter
// of the cap, so a reply never hits it.
export const eventBytes = () => limits.outBytes / 4
// An event over eventBytes (a message of megabytes) goes out with its long strings cut, live and in replies alike; one
// still over it with its heavy payload left out, its type and the fields that tie it to the rest (ids, turn, success,
// cost) kept and `omitted` saying what went; only one still over it after that as an error saying so. An approval is
// never cut: its patterns and paths are what allowing grants (sessions.ts refuses one too large to show), so one over
// it can only be that error; a question too (sessions.ts declines one too large).
export const HEAVY: Partial<Record<SessionEvent['type'], string[]>> = {
  user: ['text', 'images', 'planComment'],
  assistant_text: ['text'],
  thinking: ['text'],
  progress: ['text'],
  tool_call: ['input'],
  tool_result: ['diff', 'output'],
  turn_end: ['diffstat'],
  error: ['message'],
  usage_limit: ['message'],
  shell: ['command'],
  shell_end: ['output'],
}
const size = (x: unknown) => Buffer.byteLength(JSON.stringify(x))
const mb = (n: number) => `${(n / (1 << 20)).toFixed(1)} MB`
export function fit(e: SessionEvent): SessionEvent {
  const max = eventBytes(),
    n = size(e)
  if (n <= max) return e
  if (e.type === 'approval_request' || e.type === 'question') return tooLarge(e, n)
  const keep = max >> 4 // characters: up to 6 bytes each in JSON, room for a few such strings
  const cut = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.length > keep
        ? `${v.slice(0, keep)}…`
        : v
      : Array.isArray(v)
        ? v.map(cut)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)]))
          : v
  const c = cut(e) as Record<string, unknown>
  const omitted: string[] = []
  for (const k of HEAVY[e.type] ?? []) {
    if (size(c) <= max) break
    if (c[k] === undefined) continue
    omitted.push(`${k} (${mb(size((e as Record<string, unknown>)[k]))})`)
    if (typeof c[k] === 'string') c[k] = `[${k} too large to show]` // a text the event must have
    else if (k === 'input') c[k] = null
    else delete c[k]
    c.omitted = omitted.join(', ')
  }
  return size(c) <= max ? (c as SessionEvent) : tooLarge(e, n)
}
const tooLarge = (e: SessionEvent, n: number): SessionEvent => ({
  type: 'error',
  message: `${e.type} event too large (${mb(n)}) to show`,
  session: e.session,
  seq: e.seq,
  ts: e.ts,
})
