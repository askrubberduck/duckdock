// hostd's server: the socket, its connections, and the dispatch that parses a method's params and calls its handler.
// Start at startServer: it builds each domain and joins their handlers. A domain's handlers are in its own file here
// (server/<domain>.ts), and the domain itself is in hostd/<domain>.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import type { Socket } from 'bun'

import { adapterOf, loginOf, modules, moduleOf } from '../../adapters/index.ts'
import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { remoteBin } from '../../client/hosts/hosts.ts'
import { routeOf } from '../../client/hosts/route.ts'
import { isEngineTool } from '../../install-cmd.ts'
import { ttlCache } from '../../lib/cache.ts'
import { lifetime } from '../../lib/lifetime.ts'
import { errorHead } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { lockNow } from '../../node/flock.ts'
import { ensureHome } from '../../node/home.ts'
import { fit, limits } from '../../node/limits.ts'
import { reloadPath, transcriptRoots, userHome, which, within } from '../../node/proc.ts'
import { versionNumber } from '../../node/versions.ts'
import { lastMark, mark } from '../../node/watchdog.ts'
import {
  AGENTS,
  channelOf,
  ALIVE,
  BOT_KINDS,
  BOTS,
  type AdapterFactory,
  type AgentLogin,
  type AgentId,
  type AgentKind,
  chatKind,
  type HostSettings,
  type ListCommands,
  type ListModels,
  type ListUsage,
  type Method,
  type Notifications,
  type Params,
  type Result,
  type RpcRequest,
  type Session,
  type SessionId,
  type SessionEvent,
  isAcpId,
  isAgentMethod,
  LOAD_EVERY_MS,
  agentOn,
  type AcpId,
  type AgentChannel,
  ONCE,
  type HelperId,
  HostError,
  type NoteOwner,
  hubPlaced,
  secretRef,
  type Workspace,
  type ProjectId,
  type Tool,
} from '../../protocol.ts'
import { fitLibrary } from '../../schema/before-0.18.ts'
import { PARAMS } from '../../schema/params/params.ts'
import { parse } from '../../schema/settings.ts'
import { resolveAccount } from '../agents/accounts.ts'
import { createAcpRegistry } from '../agents/acp-registry.ts'
import { authProbe } from '../agents/auth-probe.ts'
import { createAgentCatalog } from '../agents/catalog.ts'
import { findAcp, findAllAcp, findTools, homeEnv, toolVersion } from '../agents/host-status.ts'
import { createUpdates, readChannel } from '../agents/updates.ts'
import { createArchive } from '../archive/archive.ts'
import { createPrune } from '../archive/prune.ts'
import { createRestore, restoreTrees, takeRestore } from '../archive/restore.ts'
import { createAutoUpdate } from '../auto-update.ts'
import { createAutomations } from '../automation/automation.ts'
import { createAutomationDraft } from '../automation/draft.ts'
import { createBlobs } from '../blob.ts'
import { createOutbox } from '../board-store.ts'
import { type BotChats, createBotChats } from '../bots/chats.ts'
import { createHelpers } from '../bots/helpers.ts'
import { createJournal } from '../bots/journal.ts'
import { createBotLook } from '../bots/look.ts'
import { createBotMail } from '../bots/mail.ts'
import { createOffers } from '../bots/offers.ts'
import { createSift } from '../bots/sift.ts'
import { type BotTalk, createBotTalk } from '../bots/talk.ts'
import { createBoxTerms } from '../box-terms.ts'
import { appleThere } from '../box/apple.ts'
import { createBoxes } from '../box/box.ts'
import { boxDocker } from '../box/docker.ts'
import type { Places } from '../box/host.ts'
import { openDb, readsOnly } from '../db.ts'
import { createFactory } from '../factory/factory.ts'
import { createFolderFiles } from '../folders/files.ts'
import { createFolderSync } from '../folders/folders.ts'
import { createFolderHost } from '../folders/host.ts'
import { createFolderLink, type FolderEnds } from '../folders/link.ts'
import { createMutagenFiles } from '../folders/mutagen-files.ts'
import { createMutagen, forgetPairs } from '../folders/mutagen.ts'
import { createPlaces } from '../folders/place.ts'
import { keepWatching } from '../folders/watch.ts'
import { createHostOps } from '../host-ops.ts'
import { createHub } from '../hub/hub.ts'
import { createHubMember, dropHubKeys } from '../hub/member.ts'
import { createKitAgent } from '../kits/agent.ts'
import { createKitCapture } from '../kits/capture.ts'
import { createKits } from '../kits/kits.ts'
import { createKitLibrary } from '../kits/library.ts'
import { createMarketplaces } from '../kits/marketplaces.ts'
import { createKitRun } from '../kits/run.ts'
import { createMcpAgent } from '../mcp/agent.ts'
import { createMcpRelay } from '../mcp/relay.ts'
import { createMcpRunner } from '../mcp/run.ts'
import { createNotesAgent } from '../notes/agent.ts'
import { createNotesLook } from '../notes/look.ts'
import { createNotes, notesHandlers } from '../notes/notes.ts'
import { createOnce, PRUNE_MS } from '../once.ts'
import { startedByUs } from '../peer.ts'
import { createPrs } from '../prs/prs.ts'
import { createRemote, type Remote } from '../remote-control.ts'
import { createReview } from '../review.ts'
import { createAndroidScreens } from '../screens/android.ts'
import { createIosScreens } from '../screens/ios.ts'
import { createScreens, devicesOf } from '../screens/screens.ts'
import { createWebScreens } from '../screens/web.ts'
import { createScripts } from '../scripts.ts'
import { BOARD_TOOLS } from '../sessions/board.ts'
import { createCheckpoints } from '../sessions/checkpoints.ts'
import { createSessions } from '../sessions/sessions.ts'
import { type Broadcast, createSettings } from '../settings/settings.ts'
import { createVault } from '../settings/vault.ts'
import type { End } from '../splice.ts'
import { sampleHist } from '../system.ts'
import { termsWatch } from '../terms.ts'
import { issuesApi } from '../trackers/issues-api.ts'
import { createTrackers } from '../trackers/trackers.ts'
import { createScanner } from '../usage/scan.ts'
import { settlePending } from '../usage/usage.ts'
import { botHandlers } from './bot.ts'
import { factoryHandlers } from './factory.ts'
import { folderHandlers } from './folders.ts'
import { gitHandlers } from './git-run.ts'
import { hostHandlers } from './host.ts'
import { boardHandlers, hubHandlers } from './hub.ts'
import { kitsHandlers } from './kits.ts'
import { screenHandlers } from './screen.ts'
import { sessionHandlers } from './session.ts'
import { termHandlers } from './term.ts'
import { workspaceHandlers } from './workspace.ts'

interface Conn {
  dec: TextDecoder
  buf: string
  out: Uint8Array[] // unsent messages, flushed on drain
  outBytes: number
  subs: Set<string>
  silence: Timer // ALIVE.deadMs without a byte from it: closed (a hung client); each chunk restarts it
  ours?: boolean // the client is a process this hostd started (peer.ts); asked once: a broadcast, or a method past AGENT_METHODS
  load?: boolean // it asked for the load notification (host.load)
  here?: boolean // the human is at its computer (host.here)
  agent?: boolean // each method it called is an agent's (src/mcp/mcp.ts) or a machine's folders.join: it gets no broadcast
  forgot?: true // open when host.forget came: its vault.secrets is refused
  raw?: { push(b: Uint8Array): void; close(): void } // a raw stream's (term.attach, folders.pipe, box.join, screen.attach): its bytes are no RPC
  wake?: (closed?: boolean) => void // raw's write, waiting for the queue to fall: each flush and the close call it
}
const RAW_QUEUE = 1 << 20 // a raw connection's queue, each way, past which its writer waits
export type Sock = Socket<Conn>
// Bun's socket has its file descriptor at run time, but its types leave it out: ours() asks the kernel for its peer.
declare module 'bun' {
  interface Socket<Data> {
    readonly fd: number
  }
}
// A handler called inside hostd, with no connection: only for the ones that read none (kits, blobs, host.status).
const NO_SOCK = null as never
export type Handlers = { [M in Method]: (p: Params<M>, s: Sock) => Result<M> | Promise<Result<M>> }

const FACTORY_FULL_MS = 30_000 // factorySeen's backstop: a full pass this often, its inputs still or not
// Starts hostd on <home>/hostd.sock. Returns null when another hostd holds <home>/hostd.lock: it runs, or starts.
// onShutdown runs after host.shutdown stopped the server (hostd main exits the process).
export async function startServer(
  home: string,
  factory: (a: AgentId) => AdapterFactory = adapterOf,
  onShutdown = () => {},
  lister: (a: AgentId) => ListModels = (a) => async (o) => (await moduleOf(a)).listModels(o),
  usager: (a: AgentKind) => ListUsage = (a) => async (o) => (await modules[a]()).usage(o),
  commander: (a: AgentId) => ListCommands = (a) => async (o) => (await moduleOf(a)).listCommands(o),
  ours: (fd: number) => boolean = startedByUs, // a test whose own process is hostd spawns its clients as children
  loginer: (a: AgentKind) => AgentLogin | undefined = loginOf,
  folderEnds: Partial<FolderEnds> = {}, // a test's own
) {
  ensureHome(home)
  // First, before any side effect: two hostds started at once (two bridges) would each clean tmp and reap scripts.
  const lock = openSync(join(home, 'hostd.lock'), 'a', 0o600)
  if (!lockNow(lock)) return (closeSync(lock), null)
  const path = join(home, 'hostd.sock')
  if (existsSync(path)) unlinkSync(path) // a dead hostd's: a live one holds the lock
  const tmp = join(home, 'tmp') // git snapshot indexes; whatever is here was left by a killed hostd
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { mode: 0o700 })

  const conns = new Set<Sock>()
  const flush = (s: Sock) => {
    const d = s.data
    while (d.out.length) {
      const c = d.out[0]!
      const n = Math.max(s.write(c), 0)
      d.outBytes -= n
      if (n < c.length) {
        d.out[0] = c.subarray(n)
        break
      }
      d.out.shift()
    }
    d.wake?.()
  }
  const encode = (msg: unknown) => new TextEncoder().encode(JSON.stringify(msg) + '\n')
  const write = (s: Sock, line: Uint8Array) => {
    s.data.out.push(line)
    s.data.outBytes += line.length
    flush(s)
    if (s.data.outBytes > limits.outBytes) drop(s)
  }
  // A notification to many: encoded once, the same bytes to each (flush only takes views of them).
  // ponytail: a notification over limits.outBytes is only logged here and in send; params schemas bound every known
  // source (board text, tracker args, mcp.relay params). A "dropped a" line in hostd.log means a new one: then add a
  // `dropped {method, ids}` notification so the client reads the lost state again.
  const notify = (to: (s: Sock) => boolean, msg: { method: string; params: unknown }) => {
    let line: Uint8Array | undefined
    for (const s of conns) {
      if (!to(s)) continue
      line ??= encode(msg)
      if (line.length > limits.outBytes)
        return console.warn(`duckdock hostd: dropped a ${line.length >> 20} MB ${msg.method} notification`)
      write(s, line)
    }
  }
  const send = (s: Sock, msg: unknown) => {
    if (!conns.has(s)) return
    let line = encode(msg)
    // One message over the cap would cut the connection again on every retry: an answer becomes an error saying
    // so, a notification is dropped (never an event: those come fitted, see fit).
    if (line.length > limits.outBytes) {
      const id = (msg as { id?: unknown }).id
      if (id === undefined)
        return console.warn(
          `duckdock hostd: dropped a ${line.length >> 20} MB ${(msg as { method?: string }).method} notification`,
        )
      line = encode({
        id,
        error: {
          code: -32000,
          message: `answer too large (${line.length >> 20} MB); ask for less (session.events takes limit)`,
        },
      })
    }
    write(s, line)
  }
  // Whether the human is at a computer of some connection (host.here); a change is told to all.
  let here = false
  const presence = () => {
    const now = [...conns].some((c) => c.data.here)
    if (now !== here) broadcast('here', { here: (here = now) })
    return { here }
  }
  // A connection gone, or closed by hostd: its offers and asks end now, not at Bun's close after terminate().
  const gone = (s: Sock) => {
    clearTimeout(s.data.silence)
    conns.delete(s)
    trackers.closed(s)
    relay.closed(s)
    member.closed(s)
    folders.closed(s)
    sessions.heavyClosed(s)
    presence()
  }
  const drop = (s: Sock) => (gone(s), s.terminate())
  // s as one end of a raw stream. Once its answer is written (answered), no RPC, ping or broadcast comes any more. A
  // client that does not keep up makes the stream wait, so tmux pauses its terminal; a stream that does not, s.
  // Its call may have waited: a connection that closed meanwhile, is raw already or sent more before the answer is no
  // stream, and its other end ends at once.
  const raw = (s: Sock): End => {
    if (!conns.has(s) || s.data.raw || s.data.buf) {
      drop(s)
      return { read: (async function* () {})(), write: () => undefined, end() {}, kill() {} }
    }
    // resolves once the queue is at most max bytes, or the connection is closed
    const below = (max: number) =>
      new Promise<void>((r) => {
        const d = s.data
        d.wake = (closed) => void ((closed || d.outBytes <= max) && ((d.wake = undefined), r()))
        d.wake(s.readyState <= 0)
      })
    const read = new ReadableStream<Uint8Array>(
      {
        start: (c) =>
          void (s.data.raw = {
            push: (b) => {
              c.enqueue(b)
              if (c.desiredSize! <= 0) s.pause()
            },
            close: () => c.close(),
          }),
        pull: () => void s.resume(),
        cancel: () => void (s.data.raw = { push() {}, close() {} }),
      },
      new ByteLengthQueuingStrategy({ highWaterMark: RAW_QUEUE }),
    )
    return {
      read,
      write(b) {
        if (s.readyState <= 0) return
        s.data.out.push(b)
        s.data.outBytes += b.length
        flush(s)
        if (s.data.outBytes > RAW_QUEUE) return below(RAW_QUEUE)
      },
      // Only this half closes, then the peer once it has read all. A full close loses the last bytes of a peer that is a
      // Bun process and does not keep up: its paused socket sees the close before them, as a reset.
      end: async () => {
        await below(0)
        if (s.readyState <= 0) return
        const closed = new Promise<void>((r) => (s.data.wake = (gone) => void (gone && r())))
        s.shutdown()
        await within(closed, ALIVE.deadMs, () => {})
      },
      kill: () => s.terminate(),
    }
  }

  const restored = takeRestore(home) // before the DB opens: a restore's state.db in place
  let trees: Promise<void> | undefined // a restored start's restoreTrees, while it runs
  const db = openDb(home)
  if (restored) {
    db.setSettings('hold', { on: true })
    db.setSettings('trees', { on: true })
    // another machine's: its human let that one join and open its folders, not this; and what it knew of its sync
    // nor did its human let anybody run commands here
    for (const k of ['boxGrants', 'boxPool', 'boxHosts', 'folderHub', 'folders', 'folderHosts', 'folderSync'] as const)
      db.deleteSettings(k)
    forgetPairs(home)
  }
  let remote: Remote | undefined // made once sessions are: it sends through them, they report to it
  let line: ReturnType<typeof createFactory> | undefined // the factory, as remote
  let review: ReturnType<typeof createReview> | undefined // as remote
  let folderSync: ReturnType<typeof createFolderSync> | undefined // as remote
  let automations: ReturnType<typeof createAutomations> | undefined // as remote
  let botChats: BotChats | undefined // as remote
  let botLook: ReturnType<typeof createBotLook> | undefined // as remote
  let botTalk: BotTalk | undefined // as remote
  let notesAgent: ReturnType<typeof createNotesAgent> | undefined // as remote
  const broadcast: Broadcast = (method, params, clients) => {
    if (method === 'output' || method === 'pending' || method === 'live') {
      const id = (params as Notifications['output']).session
      return notify((s) => s.data.subs.has(id), { method, params })
    }
    // an agent's MCP server reads only its answers and ping (src/mcp/mcp.ts); nor does a process this hostd started hear
    // of the host, whatever it called
    notify((s) => !s.data.agent && !(s.data.ours ??= ours(s.fd)), { method, params })
    // the groups, this host's own one, the members, or its own hub
    if (method === 'kits' || method === 'hub' || method === 'member') folderSync?.push()
    if (clients) return
    if (method === 'removed') {
      const id = (params as Notifications['removed']).session
      // a live socket keeps its subscriptions until it closes: a removed chat's would stay
      conns.forEach((s) => s.data.subs.delete(id))
      remote?.drop(id)
      line?.onRemoved(id)
      review?.onRemoved(id)
      automations?.onRemoved(id)
    }
    if (method === 'workspace' && (params as Workspace).archivedAt) remote?.archived((params as Workspace).id)
    if (method === 'session') {
      line?.onSession(params as Session)
      automations?.onSession(params as Session)
      botChats?.onSession(params as Session)
      botLook?.onSession(params as Session)
    }
    if (method === 'scriptExit') automations?.onScriptExit(params as Notifications['scriptExit'])
  }
  const settings = createSettings(db, home, broadcast)
  // What the host keeps: a ONCE row and an idle chat's events, the host's retentionDays after their end (off: for good),
  // read at each prune, after createSettings swept a saved value the schema refuses. Pruned at the start and every
  // PRUNE_MS (below).
  const keepMs = () => {
    const d = settings.retentionDays()
    return d === 'off' ? Infinity : d * Duration.Day
  }
  const once = createOnce(db.raw, Date.now, keepMs)
  // ponytail: script output goes to every client; subscribe per workspace if it gets chatty.
  const scripts = createScripts(db, settings, broadcast)
  const event = (e: SessionEvent) => {
    const fitted = fit(e)
    notify((s) => s.data.subs.has(e.session), { method: 'event', params: fitted })
    line?.onEvent(e)
    review?.onEvent(e)
    botTalk?.onEvent(e)
    if (e.type === 'turn_end') (trackers.settled(e.session), void trackers.todos(e.session))
  }
  const blobs = createBlobs(tmp)
  const trackers = createTrackers<Sock>({
    home,
    settings,
    session: (id) => db.get(id),
    origin: (pid) => {
      const p = db.project(pid)
      return p && settings.approvedOrigin(p)
    },
    ask: (s, p) => send(s, { method: 'tracker.ask', params: p }),
    hub: (s) => member.joined(s),
    note: (ws) => db.ticketTodos(ws),
    setNote: (ws, v) => db.setTicketTodos(ws, v),
    factory: (id) => !!line?.holds(id),
    write: (id, op, args) => line!.write(id, op, args),
    verdict: (id) => {
      const o = db.sessionOpts(id)
      return o.reviewer === true || !!o.reviewOf // a review's reviewer answers as the factory's
    },
    reviewer: (id) => !!db.sessionOpts(id).reviewOf,

    builder: (id) => chatKind(db.sessionOpts(id)) === 'builder',
    doc: (id) => !!line?.documents(id),

    once,
    login: (host) => (host ? hub.login(host) : (p) => issuesApi(p, settings.hostEnv().env)),
  })
  const runner = createMcpRunner(
    () => {
      const { all, missing } = settings.mcp()
      return Object.fromEntries(Object.entries(all).filter(([n]) => !missing[n]))
    },
    settings.mcpEnv,
    home,
    settings.redact,
  )
  // A chat that gets the relay's servers and tools: no reviewer's or read-only (they only read)
  const relayAllowed = (id: SessionId) => !readsOnly(db.sessionOpts(id))
  const chatOrigin = (id: SessionId) => {
    const s = db.get(id),
      p = s && db.project(s.workspace.projectId)
    return p && settings.approvedOrigin(p)
  }
  const relay = createMcpRelay<Sock>({
    run: runner,
    who: (t) => trackers.who(t),
    origin: chatOrigin,
    allowed: relayAllowed,
    skipped: () => {
      const { all, missing } = settings.mcp()
      return Object.entries(missing).map(([name, m]) => ({ name, repos: all[name]!.repos, missing: m }))
    },
    note: (id, text) => {
      const s = db.get(id)
      if (s) broadcast('notice', { workspace: s.workspace.id, text })
    },
    ask: (s, p) => send(s, { method: 'mcp.ask', params: p }),
  })
  // sshd reads this user's own file; another hostd of theirs (a test's, a second home) leaves it alone.
  const hubKeys = (drop: (key: string) => boolean) => {
    const user = userHome()
    if (home === join(user, '.duckdock'))
      dropHubKeys(join(user, '.ssh'), drop, (s) => console.error(`duckdock hostd: ${s}`))
  }
  const member = createHubMember<Sock>({
    get: () => db.settings('host').hub,
    set: (h) => {
      settings.setHost({ patch: { hub: h } })
      broadcast('member', { hub: db.settings('host').hub ?? null })
    },
    send: (s, p) => send(s, { method: 'hub.ask', params: p }),
    post: (s, p) => send(s, { method: 'hub.post', params: p }),
    outbox: createOutbox(db.raw),
    joined: () => sessions.handlesAgain(),
    keys: hubKeys,
  })
  // A blob's bytes for a kit, the blob gone.
  const takeBlob = (token: string) => {
    const b = readFileSync(blobs.path(token))
    blobs.remove(token)
    return b
  }
  const kitsChanged = () => (
    commandCache.clear(),
    mcpChanged(undefined),
    broadcast('kits', { library: false }),
    hub.kitsChanged(false)
  )
  // The env that the agent's chats get (agents/host-status.ts), where its config is.
  const chatEnv = (a: AgentKind) => ({
    ...process.env,
    ...homeEnv(settings.get({}).host, a),
    ...settings.listEnv(a).env,
  })
  // The last failure to write the human's channel into an agent's config (channelsChanged), by agent.
  const chanErr = new Map<AgentKind, string>()
  // A tool's channel (agents/updates.ts readChannel), from the agent's config, with that failure.
  const tagOf = async (t: Tool | AcpId): Promise<AgentChannel> => {
    const e = isAgent(t) ? chanErr.get(t) : undefined
    return { ...(await readChannel(t, isAgent(t) ? chatEnv(t) : process.env)), ...(e && { error: e }) }
  }
  const acp = createAcpRegistry({
    home,
    host: () => db.settings('host'),
    setHost: (patch) => handlers['settings.setHost']({ patch }, NO_SOCK),
  })
  acp.sweep()
  // The host's one queue: tool installs and updates, the kits' calls and runs (host-ops.ts).
  const ops = createHostOps({
    changed: (l) => broadcast('hostOps', { ops: l }),
    lines: () => settings.secretLines(),
    env: (t) => (t === 'floorplan' ? homeEnv(settings.get({}).host, 'claude') : {}),
    status: async (t) => {
      if (isAcpId(t)) return findAcp(home, settings.get({}).host, t, true)
      if (t === 'apple-container') return appleThere(home) ? { path: 'container', version: null } : null
      if (t !== 'gvisor') return (await findTools(settings.get({}).host, true))[t]
      const s = await boxDocker({ id: 'none', pulls: true }).state()
      return s.state === 'ready' ? { path: 'docker', version: s.version ?? null } : null
    },
    reload: () => reloadPath(console.error),
    updated: async () => updates({ refresh: true }),
    tag: async (t) => (isEngineTool(t) ? 'latest' : (await tagOf(t)).channel),
    acp: acp.plan,
  })
  const markets = createMarketplaces({
    home,
    host: () => db.settings('host'),
    env: () => settings.hostEnv().env,
    redact: settings.redact,
  })
  const kits = createKits({
    home,
    ops,
    raw: db.raw,
    host: () => db.settings('host'),
    hasSecret: (n) => Object.hasOwn(settings.secretValues(), n),
    take: takeBlob,
    run: createKitRun({
      home,
      raw: db.raw,
      // the host env and the kit's secrets this host has, resolved: a missing one is left out, its run says so
      env: (names) =>
        settings.mcpEnv(
          Object.fromEntries(
            names.filter((n) => Object.hasOwn(settings.secretValues(), n)).map((n) => [n, secretRef(n)]),
          ),
        ),
      lines: settings.secretLines,
      redact: settings.redactStored,
      changed: () => (broadcast('kits', { library: false }), hub.kitsChanged(false)),
      plugins: markets,
      on: (a) => agentOn(db.settings('host'), a),
    }),
    changed: kitsChanged,
  })
  const capture = createKitCapture({
    host: () => db.settings('host'),
    pluginSkills: markets.pluginSkills,
    hold: (b) => blobs.info(blobs.hold(b)),
    secrets: () => [...settings.secretAll(), ...Object.values(vault.values()), ...vault.fileLines()],
  })
  settings.kits.instructions = kits.instructions
  settings.kits.mcp = kits.mcp
  settings.kits.root = kits.root
  const vault = createVault({
    home,
    raw: db.raw,
    host: settings.secrets,
    // a vault secret moved: factory.list's text is redacted with it too
    changed: () => (broadcast('kits', { library: true }), hub.kitsChanged(true), factorySeen(true)),
    notPending: () => library.notPending(),
    main: () => library.groups().main,
  })
  settings.vault.redaction = vault.redaction
  settings.vault.strays = vault.strays
  const kitsDir = (s: HostSettings) => s.kits?.dir ?? join(home, 'kits')
  const library = createKitLibrary({
    marks: join(home, 'library.json'),
    replaced: join(home, 'replaced'),
    vault: vault.dir,
    vaultFiles: () => vault.snapshot(),
    path: (t) => blobs.path(t),
    secrets: () => [...settings.secretAll(), ...Object.values(vault.values()), ...vault.fileLines()],
    dir: () => kitsDir(db.settings('host')),
    take: takeBlob,
    hold: blobs.hold,
    info: blobs.info,
    changed: () => (broadcast('kits', { library: true }), hub.kitsChanged(true)),
    unassign: (g) => vault.unassign(g),
  })

  // As an agent of the host layers would run (a key in host settings is its account), in that config dir.
  const hostAccount = (a: AgentKind, dir?: string) => {
    let env: Record<string, string> = {},
      binary: string | undefined
    try {
      ;({ env, binary } = settings.listEnv(a))
    } catch {} // a missing secret: hostd's own env
    return resolveAccount(a, { ...process.env, ...env, ...(dir && { [AGENT_TRAITS[a].homeEnv]: dir }) }, { binary })
  }
  // Each chat's agent layers: the host settings, each project's local ones, each repo's and each chat's own (live or archived).
  const roots = () =>
    transcriptRoots((a) => {
      const h = db.settings('host')
      return [
        h.env,
        h.agents?.[a]?.env,
        ...db.projects().map((p) => db.settings(`local:${p.id}`).env),
        ...settings.repoLayers().map((r) => r.env),
        ...db.chatEnvs(),
      ]
    })
  const archive = createArchive({ home, db: db.raw, roots, hidden: () => vault.hidden() })
  const restore = createRestore({ home, roots })
  const scanner = createScanner({
    db: db.raw,
    dbApi: db,
    home,
    roots,
    account: hostAccount,
    running: (id) => sessions.turnStarted(id),
  })
  // Live rows a hostd stopped before their account resolved: the host's account now.
  void settlePending(db.raw, hostAccount)
  // host.shutdown's hold: this start, once, starts no chat by itself and halts the factory lines.
  const held = !!db.settings('hold').on
  // The project has a factory: none while its settings are broken.
  const hasLine = (id: ProjectId) => {
    try {
      return !!db.project(id)?.git && !!settings.effective(id).factory
    } catch {
      return false
    }
  }
  // The messengers that the human linked, by name: a link stays while a connection is lost.
  const reach = () => BOT_KINDS.filter((k) => mail.home(k)).map((k) => BOTS[k].name)
  let reached = ''
  const mail = createBotMail({
    db: db.raw,
    tokens: settings.botTokens,
    on: settings.botsOn,
    redact: (s) => settings.redact(s),
    changed() {
      broadcast('bots', {})
      broadcast('automations', {})
      const now = reach().join()
      if (now !== reached) ((reached = now), botChats?.reached()) // the bots' instructions name them
    },
    got: (kind) => botTalk?.got(kind),
    hint: (kind, lang) => botTalk?.hint(lang),
  })
  reached = reach().join()
  const helpers = createHelpers({
    db: db.raw,
    on: settings.botsOn,
    redact: (v) => settings.redact(v),
    redactStored: settings.redactStored,
    project: (id) => !!db.project(id),
    unsafe: settings.unsafe,
    projects: () =>
      db
        .projects()
        .filter((p) => !settings.isAuto(p))
        .map((p) => ({ ...p, factory: hasLine(p.id) })),
    kits: () => kits.helpers(),
    reach,
  })
  const sessions = createSessions({
    db,
    home,
    factory,
    event,
    notify: broadcast,
    settings,
    scripts,
    blobs,
    usage: (agent, e) => isAgent(agent) && liveUsage(agent, e),
    mcp: { ...trackers, servers: relay.specs },
    remote: {
      started: (id, a) => remote?.started(id, a),
      lost: (id, message, final) => remote?.lost(id, message, final),
    },
    done: once.done,
    boxes: (to) => boxes.open(to),
    places: {
      room: () => boxes.places.room(),
      reserve: (...a: Parameters<Places['reserve']>) => boxes.places.reserve(...a),
      reserveNow: (...a: Parameters<Places['reserveNow']>) => boxes.places.reserveNow(...a),
    },
    boxPicks: () => automations?.boxHosts() ?? [],
    pool: () => (boxes.pool.on() ? boxes.pool.hosts() : undefined),
    memory: (id) => notesAgent?.of(id) ?? null,
    helpers,
    held,
  })
  remote = createRemote(db, sessions)
  line = createFactory({
    db,
    sessions,
    settings,
    // made below
    memory: {
      recall: (w, p) => notes.recall(w, p),
      save: (w, d, from) => notes.save(w, d, from),
      list: (w) => notes.list(w),
    },
    helpers,
    track: trackers.move,
    fileTicket: trackers.create,
    tell: trackers.comment,
    answered: () => botTalk?.look(),
    botItem: (e) => botLook?.onItem(e),
    ticketOf: trackers.get,
    released: trackers.release,
    listOf: trackers.list,
    writeOf: trackers.write,
    // An out provider's probe: its usage read now with the project's env (uncached: agent.usage's is the host's), as
    // it comes; factory-policy's probed judges it.
    probe: async (agent, project) => {
      const { env, binary, secrets } = settings.listEnv(agent, project)
      return timed(agent, (signal) => usager(agent)({ binary, env, cwd: home, signal })).catch((e) => ({
        windows: [],
        error: failure(e, secrets),
      }))
    },
    // Its hub, itself if it is one: a tracker key's claim, from its own claims in process or from its hub.
    member: {
      claim: (origin, key, rid) =>
        hub.ask({ op: 'claim', origin, key, ...(rid && { rid }) }) ?? member.claim(origin, key, rid),
      drop: (origin, key, epoch) => hub.ask({ op: 'drop', origin, key, epoch }) ?? member.drop(origin, key, epoch),
      epoch: () => hub.epoch() || member.epoch(),
      hubbed: () => hub.epoch() > 0 || member.hubbed(),
    },
    held,
  })
  if (held) db.deleteSettings('hold') // taken once both started held: a start that throws before keeps it
  review = createReview(db, sessions, settings, () => signedOut())
  void scanner.run()

  const redact = settings.redact
  const failure = (e: unknown, secrets: Record<string, string>) => errorHead(e, (x) => redact(x, secrets))
  // A trust change stops the project's idle agents, to restart with it (sessions.trustChanged).
  const trusted = <T>(project: ProjectId, r: T) => (sessions.trustChanged(project), r)
  const {
    timed,
    checkModel,
    agentModels,
    agentCommands,
    noteCommands,
    agentProviders,
    agentUsage,
    pollUsage,
    agentLogin,
    liveUsage,
    commandCache,
    signins,
  } = createAgentCatalog({
    db,
    home,
    settings,
    broadcast,
    hostAccount,
    lister,
    usager,
    commander,
    loginer,
    redact,
    failure,
  })

  const prs = createPrs({ db, settings, sessions, failure })
  const life = lifetime(globalThis, mark)
  const journal = createJournal({ db: db.raw, redact: (s) => settings.redact(s), redactStored: settings.redactStored }),
    offers = createOffers({ db, settings })
  const bots = (botChats = createBotChats({
    ...{ db, home, settings, sessions, helpers, checkModel },
    changed: () => (botTalk?.meet(), broadcast('bots', {})),
    ...{ did: journal.did, once: journal.once },
    line: { has: hasLine, put: (t) => line!.putBot(t), of: (id) => line!.ofBot(id), retry: (p) => line!.retryBot(p) },
  }))
  const sift = createSift({
    ...{ db, settings, notes: () => notes, rules: (x) => helpers.state(x.id) },
    paid: (x, usd) => helpers.paid(x.id, usd),
  })
  life.add(sift.stop)
  const looks = (botLook = createBotLook({
    ...{ db, settings, sessions, helpers, chats: bots },
    items: () => line.list({}).items,
    changed: () => broadcast('bots', {}),
    did: journal.did,
    sift: sift.wakes,
  }))
  const factories = () => db.projects().filter((p) => !!settings.effective(p.id).factory)
  const messengers = (botTalk = createBotTalk({
    ...{ db, mail, sessions, helpers, chats: bots },
    redact: (s) => settings.redact(s),
    line: { projects: factories, chat: line.chat, ask: line.lineAsk, act: line.chat_do },
    cards: {
      projects: factories,
      rev: () => line!.rev(),
      items: (project) => line!.list({ project }).items,
      act: line.act,
      tell: line.foreman_ask,
    },
  }))
  const auto: ReturnType<typeof createAutomations> = (automations = createAutomations({
    home,
    db,
    settings,
    sessions,
    checkModel,
    helpers,
    bots,
    woken: bots.woken,
    machine: () => library.state().id,
    broadcast,
    async fileTicket(project, title, body) {
      if (!settings.effective(project).factory) throw new Error('this project has no factory line')
      const r = await trackers.create(project, [{ ref: 'a', title, body }])
      const key = r?.created[0]?.key
      if (!key) throw new Error(r?.error ?? 'no tracker for this repository here')
      return key
    },
    enqueue: (project, key) => line.enqueue({ project, key }),
    scriptLog: (p) => scripts.log(p).text,
    factoryRev: () => line.rev(),
    factoryItems: () => line.list({}).items,
    held,
  }))
  if (restored) (auto.forget(), mail.forget(), BOT_KINDS.forEach(messengers.drop)) // another machine's: the library sends this one its own
  life.add(auto.stop)
  const notes = createNotes({
    db: db.raw,
    redact: (s) => settings.redact(s),
    redactStored: settings.redactStored,
    known: (w) =>
      w.kind === 'automation' ? auto.has(w.id) : w.kind === 'helper' ? helpers.has(w.id) : !!db.project(w.id),
  })
  const remembers = (w: NoteOwner) =>
    w.kind === 'automation' ? auto.remembers(w.id) : settings.botsOn() && helpers.has(w.id as HelperId)
  notesAgent = createNotesAgent({ db, notes, sessions, settings, remembers })
  life.every(PRUNE_MS, notes.sweep, { unref: true, name: 'timer notes' })
  const look = createNotesLook({ db, notes, sessions, settings, remembers })
  life.add(look.stop)
  const terms = termsWatch(() => broadcast('terms', {}))
  life.add(terms.stop)
  life.every(limits.notesTickMs, () => void look.tick(), { unref: true, name: 'timer look back' })
  life.every(limits.botCardsTickMs, messengers.tick, { unref: true, name: 'timer bot cards' })
  life.every(limits.botLookTickMs, () => void looks.tick(), { unref: true, name: 'timer bot looks' })
  life.every(limits.automationTickMs, auto.tick, { unref: true, name: 'timer automations' })
  remote.resume(life)
  // Event-loop lag: a 100 ms tick over 250 ms late goes to hostd.log with the work begun last (mark), to find what
  // blocks (a *Sync call), and the CPU time this process had meanwhile: far under the block, the machine was busy with
  // others or it waited on a disk. A loop that never comes back is the watchdog's.
  let tickAt = performance.now(),
    cpu = process.cpuUsage()
  life.every(
    100,
    () => {
      const now = performance.now(),
        late = now - tickAt - 100,
        used = process.cpuUsage(cpu)
      tickAt = now
      cpu = process.cpuUsage()
      if (late > 250)
        console.warn(
          `${new Date().toISOString()} duckdock hostd: event loop blocked ${Math.round(late)} ms, ${Math.round((used.user + used.system) / 1000)} ms of CPU, last: ${lastMark()}`,
        )
    },
    { unref: true },
  )
  const hub = createHub(
    home,
    (s) => console.error(`duckdock hostd: hub: ${s}`),
    (strict) => settings.trackers(strict),
    db.raw,
    () => db.settings('dock'),
    runner,
    // the kit and blob methods it calls read no connection: none is theirs
    (m, p) => Promise.resolve(handlers[m](p, NO_SOCK)),
    (p) => sessions.boardRelay(p),
    settings.copy,
    () => folderSync?.push(),
  )
  const folderLog = (s: string) => console.error(`duckdock hostd: ${s}`)
  const mutagenFiles = createMutagenFiles(home, folderLog, () => foldersMoved())
  life.add(mutagenFiles.stop)
  // What is open here, or can sync here, is another now: the sync of this hostd hears of it, and the hub that it joined.
  const foldersMoved = () => {
    folderSync?.push()
    folders.tell()
  }
  const ownGroup = () => db.settings('host').group
  const places = createPlaces((path, at) => {
    folderHost.seen(path, at)
    folderSync?.seen(path, at)
  })
  const folderHost = createFolderHost({
    home,
    places,
    list: {
      get: () => db.settings('folders').open ?? [],
      set: (open) => {
        db.setSettings('folders', { open })
        foldersMoved()
      },
    },
    mutagen: mutagenFiles,
    self: () => {
      const group = ownGroup()
      return { machine: library.state().id, ...(group && { group }) }
    },
    joins: () => !!db.settings('folderHub').alias,
  })
  life.add(folderHost.stop)
  // A hub calls its members alone, by its own ssh_config; any other hostd calls by the human's hosts.
  const isHub = () => hub.members().length > 0
  const wayTo = (host: string) => {
    if (isHub()) return { argv: hub.bridge(host) }
    const r = routeOf(host)
    return { argv: r.bridge(host, remoteBin(host)), forget: () => r.forget?.(host) }
  }
  const folders = createFolderLink<Sock>({
    start: folderHost.start,
    pair: (id) => folderSync!.pair(id),
    approved: (id) => folderSync!.approved(id),
    ...folderEnds,
    home,
    machine: () => library.state().id,
    isHub,
    member: () => member.hubbed(),
    way: wayTo,
    self: async () => ({
      machine: library.state().id,
      name: hostname() || 'unnamed',
      folders: await folderHost.forHub(),
    }),
    known: (m) => folderSync?.known(m),
    joined: (p) => folderSync?.joined(p),
    left: () => folderSync?.push(),
    hub: {
      get: () => db.settings('folderHub').alias,
      set: (alias) => {
        if (alias) db.setSettings('folderHub', { alias })
        else db.deleteSettings('folderHub')
        folderSync?.push()
      },
    },
    raw,
    send,
    drop,
    log: folderLog,
  })
  life.add(folders.stop)
  const boxes = createBoxes<Sock>({
    home,
    life,
    machine: () => library.state().id,
    settings: () => settings.host().box,
    alive: (w) => {
      const x = db.workspace(w)
      return !!x && !x.archivedAt
    },
    grants: {
      get: () => db.settings('boxGrants').from ?? [],
      set: (from) => db.setSettings('boxGrants', { from }),
    },
    pool: { get: () => db.settings('boxPool'), set: (l) => db.setSettings('boxPool', l) },
    poolChanged: () => hub.poolChanged(),
    gvisor: {
      tried: () => !!db.settings('boxGvisor').tried,
      install: () => {
        db.setSettings('boxGvisor', { tried: true })
        ops['tool.install']({ tool: 'gvisor' })
      },
    },
    way: wayTo,
    raw,
    redact,
    log: folderLog,
  })
  const folderEngine = createMutagen({
    home,
    files: mutagenFiles,
    env: folders.env,
    halted: (id, why) => folderSync?.halted(id, why),
    log: folderLog,
  })
  life.add(folderEngine.stop)
  const centerOf = (folderSync = createFolderSync({
    home,
    engine: folderEngine,
    places,
    kept: { get: () => db.settings('folderSync'), set: (k) => db.setSettings('folderSync', k) },
    // a member's center is its hub, and so is that of a machine that joined one
    groups: () => library.folderGroups(member.hubbed() || !!db.settings('folderHub').alias),
    me: () => library.state().id,
    hosts: () => {
      const all = db.settings('folderHosts').hosts ?? []
      if (!isHub()) return all
      const off = new Set(all.filter((h) => h.off).map((h) => h.host))
      return hub.folderHosts().map((h) => ({ ...h, ...(off.has(h.host) && { off: true as const }) }))
    },
    joins: isHub,
    joinedUp: (m) => !!folders.reach(m)?.up,
    call: (host, method, params) =>
      isHub()
        ? within(hub.call(host, method, params), limits.folderDialMs, () => {
            throw new HostError('disconnected', `${host} gave no answer`)
          })
        : folders.call(wayTo(host), method, params),
    here: {
      group: ownGroup,
      open: folderHost.open,
      refresh: folderHost.refresh,
      allow: folderHost.handlers['folders.allow'],
    },
    cut: folders.cut,
    log: folderLog,
  }))
  life.add(centerOf.stop)
  life.every(limits.folderPassMs, centerOf.tick, { unref: true, name: 'timer folder sync' })
  // The open folders here, as a machine and as the center: one that vanished loses its stream and its history.
  life.every(limits.folderCheckMs, () => void centerOf.check(), { unref: true, name: 'timer folder check' })
  const failed = (what: string) => (e: unknown) => folderLog(`folders: ${what}: ${(e as Error).message}`)
  keepWatching(life, {
    rewatch: () => {
      folderHost.rewatch()
      void folderEngine.rewatch().catch(failed('watch anew'))
    },
    recheck: () => void folderEngine.recheck().catch(failed('look at all files')),
    log: folderLog,
  })
  const screens = createScreens({
    port: createWebScreens({
      dir: join(home, 'screens'),
      projects: () => db.projects().map((p) => p.id),
      browser: () => settings.screen().browser,
    }),
    devices: devicesOf({ android: createAndroidScreens(home), ios: createIosScreens(home) }),
    workspace: sessions.workspaceTerm,
    live: (id) => db.workspaces().some((w) => w.id === id && !w.archivedAt),
    idleMs: () => settings.screen().idle * Duration.Minute,
  })
  life.add(screens.stop)
  life.every(Duration.Minute, screens.tick, { unref: true, name: 'timer screens' })
  const kitAgent = createKitAgent({
    library,
    chat: (t) => db.get(sessions.chatCaller(t))!,
    opts: (s) => db.sessionOpts(s.id),
    at: (s, path) => sessions.fileIn(s.workspace, path).real,
    hubbed: () => member.hubbed(),
  })
  const draft = createAutomationDraft({
    library,
    caller: kitAgent.caller,
    readOnly: (s) => !!db.sessionOpts(s.id).readOnly,
    place: (s) => {
      const p = db.project(s.workspace.projectId)!,
        origin = settings.approvedOrigin(p)
      return origin ? { kind: 'repo', origin } : { kind: 'folder', path: p.path }
    },
  })
  // This host's feed posts: to its members if it is a hub, else to its hub (hub/member.ts outbox), else nowhere.
  sessions.boardRelayTo((p) => void (hub.post(p) || member.post(p)))
  // Its chats' handles: from its line if it is a hub, else from its hub (DD-237), else this host's alone.
  sessions.handlesVia((q) => hub.handle(q) ?? member.handle(q))
  life.add(hub.stop)
  life.add(() => signins.forEach((s) => s.cancel()))
  // The host env layer for git's network calls; a missing secret leaves hostd's own env, as gh's callers do.
  const netEnv = () => {
    try {
      return settings.hostEnv()
    } catch {
      return { env: {}, secrets: {} }
    }
  }
  const prune = createPrune({
    db,
    sessions,
    once,
    keepMs,
    archivedDays: settings.archivedDays,
    named: (id) => !line || line.named(id),
  })
  const checkpoints = createCheckpoints({
    db,
    settings: settings.checkpoints,
    home,
    hostEnv: netEnv,
    log: (s) => console.error(`duckdock hostd: ${s}`),
    paused: () => trees !== undefined,
  })
  life.add(checkpoints.stop)
  life.every(
    limits.checkpointTickMs,
    () => checkpoints.tick().catch((e: Error) => console.error(`duckdock hostd: checkpoints: ${e.message}`)),
    { unref: true, name: 'timer checkpoints' },
  )
  life.every(
    limits.prPollMs,
    () => hub.tick().catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`)),
    { unref: true, name: 'timer hub' },
  )
  life.add(runner.stop)
  // autoArchiveOnMerge with no client listing PRs (prs/prs.ts poll).
  life.every(limits.prPollMs, prs.poll, { unref: true, name: 'timer PRs' })

  // factory {project} when a project's part of factory.list changed: whatever wrote it (a call, the line's own tick, a
  // settings file), the list says so. Compared only while a client is connected, and built only when what it reads
  // moved: another connection's commit (data_version), the factory tables' own writes (rev), a project's settings rows,
  // file or git config (settings.stamp), an item going to PR (memory); a chat's events and rows move none of them.
  // Every FACTORY_FULL_MS a full pass anyway, for what moves with none of these: an item's outage (its chat's limit
  // row, written in sessions, and canSchedule, false once resetAt passes with no write: sessions/limits.ts limitOf),
  // and, by the clock or the line's memory alone, a project's week and held and the host's next.
  const factoryMarks = new Map<string, number | bigint>()
  let factoryGate = '',
    factoryAt = 0
  // all: after a factory call, whose write this pass's gate may predate.
  const factorySeen = (all = false) => {
    if (!conns.size || !line) return
    const ps = db.projects()
    const g = [line.rev(), line.goingToPr(), ...ps.map((p) => settings.stamp(p.id))].join(',')
    if (!all && g === factoryGate && Date.now() - factoryAt < FACTORY_FULL_MS) return
    factoryGate = g
    factoryAt = Date.now()
    // By construction every field of the list: a project's record, its rows of each list (lists: any field but the named
    // ones), and the host's out providers. No stamp stands for the rows: a renamed key or a moved secret changes old ones.
    const { projects, host, providers, ...lists } = line.list({}),
      rows = Object.values(lists).map((xs: readonly { project: ProjectId }[]) => Map.groupBy(xs, (x) => x.project))
    const moved = (key: string, x: unknown) => {
      const m = Bun.hash(JSON.stringify(x)),
        was = factoryMarks.get(key)
      factoryMarks.set(key, m)
      return was !== m
    }
    const told = ps.filter(({ id }) => moved(id, [projects[id], rows.map((r) => r.get(id) ?? []), providers]))
    // The host's own facts are one list's to every project: one notice, when no project's said it.
    if (moved('', host) && !told.length) told.push(...ps.slice(0, 1))
    for (const { id } of told) broadcast('factory', { project: id })
  }
  life.every(2000, () => factorySeen(), { unref: true, name: 'timer factory list' })
  life.every(limits.usagePollMs, pollUsage, { unref: true, name: 'timer usage' })
  life.every(PRUNE_MS, () => (mail.sweep(), bots.sweep()), { unref: true, name: 'timer bots' })
  bots.held()
  life.every(PRUNE_MS, prune.run, { unref: true, name: 'timer prune' }) // as at the start, on an idle host too
  // The load, sampled and sent while a connection asked for it (host.load): an agent's MCP or a hub's link does not.
  const loadTick = async () => {
    const to = [...conns].filter((s) => s.data.load),
      load = await sampleHist(to.length > 0)
    if (load) for (const s of to) if (conns.has(s)) send(s, { method: 'load', params: { load } })
  }
  life.every(LOAD_EVERY_MS, () => void loadTick().catch(() => {}), { unref: true, name: 'timer load' })

  // ALIVE: a ping to each connection; one silent for deadMs (its silence timer) is closed, its tracker and MCP offers
  // with it.
  let pings = 0
  life.every(
    ALIVE.pingMs,
    () => {
      const n = ++pings
      for (const s of conns) send(s, { method: 'ping', params: { n } })
    },
    { unref: true, name: 'timer ping' },
  )

  const updates = createUpdates(
    async () => {
      const host = settings.get({}).host
      const [tools, acp] = await Promise.all([findTools(host), findAllAcp(home, host)])
      return { ...tools, ...acp }
    },
    tagOf,
    acp.latest,
  )
  const autoUpdate = createAutoUpdate({
    rule: settings.autoUpdate,
    busy: () => sessions.busy() > 0,
    updates: () => updates({}),
    idle: () => ops.serial(() => {}),
    update: (tool) => void ops['tool.install']({ tool, up: true }),
  })
  life.add(autoUpdate.stop)
  life.every(
    limits.autoUpdateMs,
    () => autoUpdate.tick().catch((e: Error) => console.error(`duckdock hostd: tool updates: ${e.message}`)),
    { unref: true, name: 'timer tool updates' },
  )
  // Each agent's channel as the human set it (channelOf), into the agent's config, where the agent is on and installed;
  // a write or a new failure drops the kept update check, as the channel picks what it offers. None set: the agent's
  // config stays as it is. One at a time: a later setting's write goes after an earlier one's.
  // The commands of the agents over ACP: a changed one drops the check too.
  const acpNow = () =>
    JSON.stringify(Object.entries(db.settings('host').agents ?? {}).map(([a, x]) => isAcpId(a) && [a, x?.command]))
  let acpWas = acpNow()
  let channelsRun = Promise.resolve()
  const channelsChanged = () =>
    void (channelsRun = channelsRun
      .then(async () => {
        const host = db.settings('host'),
          dock = db.settings('dock'),
          wrote = db.settings('channels')
        let changed = acpWas !== (acpWas = acpNow())
        for (const a of AGENTS) {
          const pick = AGENT_TRAITS[a].channel && agentOn(host, a) ? channelOf(dock, host, a) : 'unset'
          // installed: its settings path, else on hostd's PATH (as host.status finds it)
          const bin = host.agents?.[a]?.binary ?? which(AGENT_TRAITS[a].exe)
          if (!bin || (pick === 'unset' && !wrote[a])) continue
          const c = pick === 'unset' ? null : pick,
            was = chanErr.get(a)
          try {
            const pin = c === 'stable' ? versionNumber(await toolVersion(a, bin)) : undefined
            const did = (await modules[a]()).setChannel?.(chatEnv(a), c, { was: wrote[a], pin }) ?? false
            // what duckdock wrote, so an unset takes back only that; none once it is unset
            if (did || !c) {
              changed ||= did
              if (c) wrote[a] = c
              else delete wrote[a]
              db.setSettings('channels', wrote)
            }
            chanErr.delete(a)
          } catch (e) {
            chanErr.set(a, String((e as Error)?.message ?? e))
            console.error(`duckdock hostd: ${chanErr.get(a)}`)
          }
          if (chanErr.get(a) !== was) changed = true
        }
        if (changed) updates.forget()
      })
      .catch((e: unknown) => console.error(`duckdock hostd: ${(e as Error)?.message ?? e}`)))
  channelsChanged()

  // The MCP servers changed (a layer, a secret): a server changed or gone stops; the members get the new list.
  // Only when they did: the servers, what they miss, the env they resolve over, or a secret one of them names (a
  // rotated value). Each client's connect sets secrets: a re-offer for each would re-sync every hub member.
  const mcpNow = () => JSON.stringify([settings.mcp(), settings.baseEnv()])
  let mcpWas = mcpNow()
  const mcpChanged = <T>(r: T, ...secrets: string[]) => {
    const now = mcpNow()
    if (now === mcpWas && !secrets.some((n) => now.includes(secretRef(n)))) return r
    mcpWas = now
    relay.forget()
    runner.prune()
    void hub.trackersChanged()?.catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`))
    return r
  }
  // The agents whose login or program is gone (host.status), kept a minute or till a login's check: a task's pick leaves them out.
  const outLast = ttlCache<Promise<AgentKind[]>>(Duration.Minute, 1)
  const signedOut = () =>
    outLast.once('', false, async () => {
      const { agents, tools } = await handlers['host.status']({}, NO_SOCK)
      return AGENTS.filter(
        (a) => agents[a].auth === 'missing' || (!tools[a]?.version && agents[a].auth === 'unknown' && !authProbe.fixed),
      )
    })
  const handlers: Handlers = {
    ...hostHandlers({
      home,
      workspaceList: () => handlers['workspace.list'],
      db,
      settings,
      sessions,
      scripts,
      hub,
      member,
      line,
      boxes,
      library,
      blobs,
      archive,
      restore,
      scanner,
      ops,
      restored,
      conns,
      presence,
      outLast,
      broadcast,
      stop: () => server.stop(),
      onShutdown,
      terms,
      drop,
      raw,
      updates,
      failure,
      kitsDir,
      trusted,
      mcpChanged,
      factorySeen,
      channelsChanged,
      catalog: acp.catalog,
      agentModels,
      agentCommands,
      agentUsage,
      agentLogin,
      agentProviders,
      signins,
      forgetAutomations: auto.forget,
      botsTurned: () => (mail.turned(), messengers.start()),
    }),
    ...workspaceHandlers({ settings, sessions, scripts, line, review, prs, trusted, checkModel }),
    ...sessionHandlers({
      tmp,
      db,
      sessions,
      line,
      review,
      remote,
      trackers,
      signedOut,
      checkModel,
      noteCommands,
      agentModels,
    }),
    ...boardHandlers({ sessions, member }),
    ...factoryHandlers({ db, sessions, line, review }),
    ...hubHandlers({
      db,
      settings,
      hub,
      member,
      line,
      boxes,
      relay,
      mcpAgent: createMcpAgent({
        db,
        settings,
        chat: (t) => sessions.chatCaller(t), // a line's chat refused
        allowed: relayAllowed,
        origin: chatOrigin,
        ask: (id, input) => sessions.hostAsk(id, 'mcp__duckdock__mcp_relay_put', input),
        setHost: (patch) => handlers['settings.setHost']({ patch }, NO_SOCK),
      }),
      trackers,
      folders,
      broadcast,
      hubKeys,
    }),
    ...kitsHandlers({
      db,
      settings,
      hub,
      kits,
      capture,
      kitAgent,
      draft,
      library,
      vault,
      markets,
      broadcast,
      mcpChanged,
      factorySeen,
    }),
    ...folders.handlers,
    ...boxes.handlers,
    'heavy.start': sessions.heavyStart,
    'heavy.end': sessions.heavyEnd,
    'pool.explain': sessions.poolExplain,
    ...folderHost.handlers,
    ...createFolderFiles({
      home,
      root: async (x) => (await centerOf.copy(x)) ?? folderHost.root(x),
      redact: (s) => settings.redact(s),
    }),
    ...auto.handlers,
    ...helpers.handlers,
    ...bots.handlers,
    ...looks.handlers,
    'helper.did': ({ id }) => ({ deeds: journal.list(id) }),
    'helper.offers': offers,
    ...notesHandlers(notes),
    ...notesAgent.handlers,
    ...botHandlers({ mail, talk: messengers, known: helpers.has }),
    ...folderHandlers({ db, centerOf, folders }),
    ...screenHandlers({
      screens,
      raw,
      on: settings.screenOn,
      agents: () => settings.screen().agents,
      caller: (t) => db.get(sessions.chatCaller(t))!,
      reads: (s) => readsOnly(db.sessionOpts(s.id)),
      clean: (s, x) => redact(x, sessions.liveSecrets(s.id) ?? {}),
      ask: (s, tool, input) => sessions.hostAsk(s.id, `mcp__duckdock__${tool}`, input),
    }),
    ...gitHandlers({
      caller: (t) => db.get(sessions.chatCaller(t))!,
      sandboxed: (s) => !!sessions.boxed(s)?.sandbox,
      reads: (s) => readsOnly(db.sessionOpts(s.id)),
      rules: (s) => settings.commandRules(s.workspace.projectId),
      ask: (s, input) => sessions.hostAsk(s.id, 'mcp__duckdock__git_run', input),
      parts: (s) => sessions.partsOf(s.workspace),
      env: (s) => settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id)).env ?? {},
      clean: (s, x) => redact(x, sessions.liveSecrets(s.id) ?? {}),
    }),
    ...termHandlers({
      agents: settings.termAgents,
      caller: (t) => db.get(sessions.chatCaller(t))!,
      chat: (id) => (db.sessionOpts(id).factory ? undefined : db.get(id)),
      reads: (s) => readsOnly(db.sessionOpts(s.id)),
      rules: (s) => settings.commandRules(s.workspace.projectId),
      ask: (s, input) => sessions.hostAsk(s.id, 'mcp__duckdock__term_send', input),
      boxed: sessions.boxed,
      boxes: createBoxTerms({ home, open: sessions.boxTerm, redact }),
      raw,
      dir: (s) => sessions.workspaceTerm(s.workspace.id).dir,
      clean: (s, x) => redact(x, sessions.liveSecrets(s.id) ?? {}),
      watch: terms.watch,
      changed: () => broadcast('terms', {}),
    }),
  }
  hub.start() // it places its kits here through handlers

  // A hub's member takes kits, the vault, the shared settings, its automations and its open folders from its hub alone: another client's
  // would fight it.
  const fromHub = (_: unknown, s: Sock) => {
    if (member.hubbed() && !member.joined(s))
      throw new HostError(
        'hub',
        "this host's kits, secrets, folders, automations and shared settings come from its hub; refused from another connection",
      )
  }
  // What host.forget erased: a kit-sync pass under way then must not bring it back.
  const toKept = (p: unknown, s: Sock) => {
    fromHub(p, s)
    if (s.data.forgot) throw new HostError('hub', 'this host was removed; connect again')
  }
  // A method's check before its rid is looked up, so an old hub's retry is refused too. hubPlaced's calls go to
  // member.check (hub/member.ts) first.
  const before: Partial<Record<Method, (p: never, s: Sock) => void>> = {
    'kit.apply': fromHub,
    'kit.drop': fromHub,
    'vault.put': fromHub,
    'vault.drop': fromHub,
    'vault.secrets': toKept,
    'settings.dock': fromHub,
    'settings.labs': fromHub,
    'settings.group': fromHub,
    'folders.allow': fromHub,
    'automation.sync': toKept,
  }

  function handle(s: Sock, line: string) {
    let req: RpcRequest
    try {
      req = JSON.parse(line)
    } catch {
      return send(s, { id: 0, error: { code: -32700, message: 'parse error' } })
    }
    // Every stored secret redacted: a message may quote the caller's params or a tool's output.
    const fail = (e: unknown) =>
      send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: redact((e as Error)?.message ?? String(e)).trim(),
          ...(e instanceof HostError && { kind: e.kind, ...(e.host && { host: e.host }) }),
        },
      })
    const h = (
      typeof req.method === 'string' && Object.hasOwn(handlers, req.method) ? handlers[req.method as Method] : undefined
    ) as ((p: unknown, s: Sock) => unknown) | undefined
    if (!h)
      return send(s, {
        id: req.id,
        error: { code: -32601, message: redact(`unknown method ${req.method}`), kind: 'unknown_method' },
      })
    if (req.method !== 'pong') {
      mark(`rpc ${req.method}`)
      s.data.agent = (isAgentMethod(req.method) || req.method === 'folders.join') && (s.data.agent ?? true)
    }
    // pong: anyone's, an agent's MCP server too; it does nothing.
    if (req.method !== 'pong' && !isAgentMethod(req.method) && (s.data.ours ??= ours(s.fd))) {
      return send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: `${req.method} is the human's: refused to a process this hostd started (an agent, its shell or a script) or one it could not tell`,
        },
      })
    }
    try {
      if (req.method === 'automation.sync') fitLibrary(req.params) // before 0.18.0: the hub's list may hold a bot
      const p = parse(PARAMS[req.method as Method], req.params ?? {}, ''),
        rid = 'rid' in p && ONCE.includes(req.method as Method) ? p.rid : undefined
      if (hubPlaced(req.method, p)) member.check(p, s)
      ;(before[req.method as Method] as ((p: unknown, s: Sock) => void) | undefined)?.(p, s)
      const r = rid ? once('act' in p ? `${req.method}:${p.act.do}` : req.method, rid, () => h(p, s)) : h(p, s)
      const seen0 =
        req.method.startsWith('factory.') && req.method !== 'factory.list' && req.method !== 'factory.counts'
          ? () => factorySeen(true)
          : () => {}
      // A line chat's factory_* call, once it succeeded, goes on its project's board too.
      const tool = BOARD_TOOLS.has(req.method as Method) && 'token' in p ? p : null
      const seen = tool ? () => (seen0(), sessions.boardTool(tool.token, req.method, tool)) : seen0
      // Results are not redacted wholesale: what holds agent output was redacted where it was stored, and file
      // contents and diffs (workspace.read…) are the user's own files on their own host, open to the shell anyway.
      // Sync results go out immediately so no notification can overtake the response.
      const answered = (result: unknown) => {
        send(s, { id: req.id, result })
        if (s.data.raw) gone(s)
        seen()
      }
      if (r instanceof Promise) r.then(answered, fail)
      else answered(r)
    } catch (e) {
      fail(e)
    }
  }

  const listener = Bun.listen<Conn>({
    unix: path,
    socket: {
      open(s) {
        const silence = setTimeout(() => drop(s), ALIVE.deadMs)
        silence.unref()
        s.data = { dec: new TextDecoder(), buf: '', out: [], outBytes: 0, subs: new Set(), silence }
        conns.add(s)
      },
      data(s, chunk) {
        if (s.data.raw) return s.data.raw.push(chunk)
        s.data.silence.refresh()
        const str = s.data.dec.decode(chunk, { stream: true })
        if (s.data.buf.length + str.length > limits.inBytes && !str.includes('\n')) {
          // No request is this long: the connection is broken (or hostile); it reconnects.
          send(s, { id: 0, error: { code: -32600, message: `request over ${limits.inBytes >> 20} MB` } })
          gone(s)
          return void s.end()
        }
        if (!str.includes('\n')) return void (s.data.buf += str) // a big line (images) comes in many chunks: split once
        const lines = (s.data.buf + str).split('\n')
        s.data.buf = lines.pop()!
        for (const [i, l] of lines.entries()) {
          if (l.trim()) handle(s, l)
          // a raw connection now: nothing may follow its request before the answer
          if (s.data.raw) return void ((i < lines.length - 1 || s.data.buf) && drop(s))
        }
      },
      drain: flush,
      close: (s) => (gone(s), s.data.raw?.close(), s.data.wake?.(true)),
    },
  })

  // One ordered add, last: these stop in this order, before the two polls (all at once, nothing runs between).
  life.add(() => {
    line!.stop()
    review!.stop()
    listener.stop(true)
    // Now, not after stopAll: no client connects to a hostd that winds down (a successor starts once the lock is free).
    if (existsSync(path)) unlinkSync(path)
    for (const s of conns) clearTimeout(s.data.silence)
    conns.clear()
  })

  let stopped: Promise<void> | undefined
  const server = {
    path,
    folders,
    onStop: life.add, // runs as a stop begins
    // Idempotent: host.shutdown and a signal may both stop it.
    stop: () =>
      (stopped ??= (async () => {
        life.stop()
        await prune.stop()
        // An agent that will not stop must not keep this hostd (and its DB) alive beside a successor.
        const done = Promise.all([sessions.stopAll(), scripts.stopAll()]).then(() => true)
        if (!(await Promise.race([done, Bun.sleep(limits.stopMs).then(() => false)])))
          console.warn(`duckdock hostd: stop took over ${limits.stopMs / 1000} s; exiting anyway`)
        await scanner.stop() // it stops at its next file
        db.close()
        // Last: a successor started meanwhile exits at once instead of reaping this one's scripts, which may still run.
        closeSync(lock)
      })()),
  }
  // A restored start, and each start after till all are back: the projects and worktrees its archive had, from their
  // origins, while it already serves. One that failed (a clone, a fetch, a worktree add) is tried again next start.
  const say = (m: string) => console.error(`duckdock hostd: ${m}`)
  if (db.settings('trees').on)
    trees = Promise.resolve()
      .then(() => restoreTrees(db, say, netEnv().env))
      .then((left) => void (left || (db.setSettings('trees', {}), broadcast('trees', { pending: false }))))
      .catch((e: Error) => say(`restore: ${e.message}`))
      .finally(() => (trees = undefined))
  mail.start()
  messengers.start()
  life.add(mail.stop)
  prune.run()
  centerOf.push()
  return server
}
