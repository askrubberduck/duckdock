// Real Client: one NDJSON connection per host (local socket, or ssh running `hostd --bridge`).
// Owns reconnects; what a chat missed meanwhile its store reads again (store.ts).

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'

import { ttlCache } from '../cache.ts'
import { connectHostd, shutdownHeld } from '../hostd/bridge.ts'
import { exitOf, runFile } from '../hostd/proc.ts'
import { redact } from '../hostd/redact.ts'
import { t as tr } from '../i18n/index.ts'
import { lifetime } from '../lifetime.ts'
import { lineBuffer, rpcLine } from '../lines.ts'
import {
  ALIVE,
  dockBefore010,
  type DockSettings,
  HostError,
  type HostInfo,
  isKind,
  atWork,
  FOLDERS_FORMAT,
  type Method,
  type Notifications,
  ONCE,
  type Params,
  readsLibrary,
  type Result,
  rpcError,
  type RpcResponse,
  TRACKER_OPS,
  TRACKER_SECRETS,
  TRACKER_WRITES,
  VERSION,
} from '../protocol.ts'
import { quote } from '../shell-words.ts'
import { runOp } from '../tickets-acts.ts'
import { hasTracker, loginsFor, signsIn, syncedOf, tokenOf, trackerSecrets, withoutIssues } from '../tickets-config.ts'
import { createTickets, TRACKERS, type Trackers } from '../tickets.ts'
import { deploy, ssh } from './deploy.ts'
import { loginLog } from './held.ts'
import { applyRow } from './host-rows.ts'
import { interactiveLogin } from './hostlogin.ts'
import { remoteBin } from './hosts.ts'
import { hubPlaced } from './kit-look.ts'
import { sharedLabs } from './labs.ts'
import { dockCopied, readHubTook, readLabs, readOff, writeHubTook } from './prefs.ts'
import { ALIVE_OPTS, memberBridge, mux, routeOf } from './route.ts'
import { hostScreen } from './screens.ts'
import { hostTerm } from './terms.ts'
import { downText, passes, type Client, type ClientUpdate, type HostState, type RowChange } from './types.ts'

// A hostd notification, typed by its method.
type Note = { [K in keyof Notifications]: { method: K; params: Notifications[K] } }[keyof Notifications]

interface Transport {
  write(line: string): void
  close(): void
}

// A connection made from another ssh_config than duckdock's own (the hub's, hostd/hub.ts): its blocks name the hosts
// and their binaries, and nothing is deployed or replaced over them.
// mcp: the MCP servers it runs (hostd/mcp-run.ts), offered to each host and run for their chats' mcp.ask. ask: the
// hub's answer to a member's hub.ask (hostd/hub-line.ts), sent back as hub.answer. post: a member's hub.post.
type Via = {
  config: string
  ask?: (host: string, p: Notifications['hub.ask']) => Params<'hub.answer'>
  out?: (host: string) => boolean // let go: nothing is answered, offered or taken there
  post?: (host: string, p: Notifications['hub.post']) => void // a member's feed post to relay (hostd/hub-feed.ts)
  mcp?: {
    servers(): { name: string; repos: string[] }[]
    call(server: string, method: string, params: unknown, origin: string): Promise<unknown>
  }
}

// Remote: onClose gets ssh's last stderr line, if any.
async function open(
  host: string,
  onData: (s: string) => void,
  onClose: (why?: string) => void,
  via?: Via,
): Promise<Transport> {
  if (host === 'local') {
    // Off (prefs.ts setHostOn): no client starts it. One that started it meanwhile stops it held, as the off did.
    if (readOff().includes('local')) throw new Error('local is off')
    const s = await connectHostd()
    if (readOff().includes('local')) {
      s.destroy()
      await shutdownHeld()
      throw new Error('local is off')
    }
    s.setEncoding('utf8')
    s.on('data', onData)
    s.on('close', () => onClose()) // not its hadError flag as a reason
    return { write: (l) => void s.write(l), close: () => s.destroy() }
  }
  const p = Bun.spawn(
    via ? memberBridge(via.config, host) : routeOf(host).bridge(host, remoteBin(host)),
    { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, // stderr: kept as a tail, never printed (it would garble the TUI)
  )
  let closed = false,
    err = ''
  const errRead = (async () => {
    const dec = new TextDecoder()
    for await (const c of p.stderr) err = (err + dec.decode(c, { stream: true })).slice(-4000)
  })()
  const close = async () => {
    if (closed) return
    closed = true
    await Promise.race([errRead, Bun.sleep(1000)])
    onClose(
      err
        .split('\n')
        .map((l) => l.trim())
        .findLast(Boolean),
    )
  }
  void (async () => {
    const dec = new TextDecoder()
    for await (const c of p.stdout) onData(dec.decode(c, { stream: true }))
    void close()
  })()
  void exitOf(p)
    .then(() => Bun.sleep(1000))
    .then(close) // ssh gone with its stdout EOF lost
  return {
    // ssh gone: EPIPE, ignored. Its close reports why, with its stderr; a failed rpc would report the EPIPE.
    write: (l) => {
      try {
        void p.stdin.write(l)
        void Promise.resolve(p.stdin.flush()).catch(() => {})
      } catch {}
    },
    close: () => p.kill(),
  }
}

// argv that runs `argv` on host with a terminal attached (TUI interactive(), serve PTYs); tty false: without one (a
// hidden run, duckdock's own update).
export const terminalArgv = (host: string, argv: string[], tty = true) =>
  host === 'local' ? argv : [...ssh(), ...mux(), ...ALIVE_OPTS, ...(tty ? ['-t'] : []), host, argv.map(quote).join(' ')]

const built = (v: string) => Number(/\+(\d+)\./.exec(v)?.[1] ?? 0) // 0: unstamped ("+dev"), or predates build times
// What a client at `self` does about a hostd at `version` (unless it's busy): nothing, replace it,
// or leave it alone as newer than the client. Only older builds are replaced, so two clients (app,
// CLI, or from source, which main.ts stamps too) never take turns replacing one hostd.
export function verdict(version: string, self = VERSION): 'ok' | 'restart' | 'newer' {
  if (version === self) return 'ok'
  return built(version) < built(self) ? 'restart' : 'newer'
}

// The factory's reads: their wire gets no compatibility, so an older hostd's answer is not one this build can render.
const FACTORY_READS: readonly Method[] = [
  'factory.list',
  'factory.counts',
  'factory.line',
  'factory.ready',
  'factory.reviews',
  'factory.talk',
  'factory.metrics',
  'factory.route',
  'factory.decisions',
  'factory.lessons',
]

// initMs: silence allowed in host.info and the lists after a connect; retryMs: the reconnect backoff's start and floor;
// onceMs: how long a ONCE call cut by a disconnect waits for the reconnect to send it again; askMs: how long a
// tracker.ask's answer is kept by its id
export const connLimits = { initMs: 30_000, retryMs: 1000, onceMs: 60_000, askMs: 600_000 }

// One run at a time; asked for meanwhile, one more runs after it: the last run sees the latest state.
const latest = (run: () => Promise<void>) => {
  let running: Promise<void> | null = null,
    again = false
  return (): Promise<void> => {
    if (running) return ((again = true), running)
    return (running = (async () => {
      try {
        do {
          again = false
          await run()
        } while (again)
      } finally {
        running = null
      }
    })())
  }
}

// trackers: the client's trackers.json (prefs.ts readTrackers), read at each use, for the hosts' agents (tickets.ts
// AgentsMode); without it, hosts are left as they are. dock: the client's dock.json (prefs.ts readDock), the app layer
// every host but a hub's members gets (settings.dock; the hub sends them its copy), undefined when unreadable (none sent then), null for a moved panel's copy (nor the Labs); without it, none is sent. fetch: tests'. log: where serve --remote traces the link to each
// hostd (its phone once showed removed chats and no new events until it restarted; cause not found yet). via: the
// hub's hosts (Via).
export function createClient(
  names: string[],
  // read: strict, for a call with a token: a hub's throws while its secrets.json does not read
  // warn: what this client could not set on a host (log without it)
  trackers?: {
    read: (strict?: boolean) => Trackers
    known?: () => boolean
    fetch?: typeof fetch
    warn?: (s: string) => void
    here?: (p: Params<'issues.api'>) => Promise<Result<'issues.api'>> // a hub's own gh or glab login (host '')
  },
  log?: (s: string) => void,
  via?: Via,
  dock?: () => DockSettings | undefined | null,
  hubTook = { read: readHubTook, write: writeHubTook }, // kept over a restart
): Client {
  const listeners = new Set<(u: ClientUpdate) => void>()
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u))
  trackers ??= via && { read: () => ({}) } // a via connection offers its MCP servers with no trackers too
  const warned = trackers?.warn ?? log ?? (() => {}) // never console: the TUI's stderr is its screen
  const tickets =
    trackers
    && createTickets(
      () => trackers.read(true),
      trackers.fetch,
      (host, p) => (host === '' && trackers.here ? trackers.here(p) : byName(host).call('issues.api', p)),
    )
  const reaches = (host: string) =>
    host === '' ? !!trackers?.here : hosts.some((h) => h.state.name === host && h.state.connected)

  const host = (name: string) => {
    let removed = false,
      stale = false // stale: restart() asked while a connect was opening
    // No deploy here: a hub's member (via), or one reached through a route that cannot (route.ts).
    const noDeploy = !!via || (name !== 'local' && !routeOf(name).deploys)
    // Replaced on each change, never changed in place: a reader's snapshot stays as it was (hosts()).
    let state: HostState = { name, connected: false, projects: [], workspaces: [], sessions: [] }
    const set = (p: Partial<HostState>) => void (state = { ...state, ...p })
    const notice = (text: string) => emit({ type: 'notice', host: name, workspace: '', text })
    let t: Transport | null = null
    const life = lifetime() // stop: the pending reconnect cancelled, then the connection closed
    life.add(() => t?.close())
    let id = 0
    let delay = connLimits.retryMs
    let upAt = 0 // when it last came up; a connection that drops sooner keeps the backoff growing
    let timer: (() => void) | undefined // the pending reconnect's cancel
    let waiting = false // timer is armed: no connect under way
    let skip = false // a bad line closed this connection: ignore the rest of its data
    let info: HostInfo | null = null
    let treesNoted = false // a trees notification came after host.info or host.bootstrap was read: it wins
    let memberNoted = false // so a member one
    let replaced = false // replaced since the last connect at VERSION: don't again (stale dist on a remote)
    let deployed = false // this build uploaded since then: a retried replace (busy at shutdown) doesn't upload again
    let said = '' // the failure last noticed: one notice per distinct reason, not per retry
    const forwarded = new Set<string>() // remote versions this run deployed over: once each, no loop
    const pending = new Map<number, { res: (r: unknown) => void; rej: (e: Error) => void }>()
    const ups = new Set<() => void>() // each connect that comes up calls them
    // Resolves at the next connect that comes up within ms; else rejects with err.
    const nextUp = (ms: number, err: () => Error) => {
      let up: () => void, timer: Timer | undefined
      return new Promise<void>((res, rej) => {
        ups.add((up = res))
        timer = setTimeout(() => rej(err()), ms)
      }).finally(() => (ups.delete(up), clearTimeout(timer)))
    }

    // apply: run on the reply as it is read, in order with the notifications around it.
    const rpc = <M extends Method>(method: M, params: Params<M>, apply?: (r: Result<M>) => void) =>
      new Promise<Result<M>>((res, rej) => {
        if (!t) return rej(new HostError('disconnected', downText(name), name))
        const at = Date.now(),
          slow = log && setTimeout(() => log(`${name}: ${method} unanswered for 30 s`), 30_000)
        const done = () => {
          clearTimeout(slow)
          if (log && Date.now() - at > 10_000)
            log(`${name}: ${method} answered in ${Math.round((Date.now() - at) / 1000)} s`)
        }
        pending.set(++id, {
          res: (r) => (done(), apply?.(r as Result<M>), res(r as Result<M>)),
          rej: (e) => (done(), rej(e)),
        })
        t.write(rpcLine({ id, method, params }))
      })

    let deadline: Timer | undefined // a connect's init stalled: data arriving restarts it (a big reply is coming in)
    let silence: Timer | undefined // ALIVE: no line from hostd for deadMs (it pings), a hung hostd: closed, reconnected
    const undeadline = () => (clearTimeout(deadline), (deadline = undefined))
    const buf = lineBuffer()
    const row = (change: RowChange) => ((state = applyRow(state, change)), emit({ type: 'hosts', host: name, change }))
    const onData = (chunk: string) => {
      deadline?.refresh()
      silence?.refresh()
      if (skip) return
      for (const l of buf.push(chunk)) {
        if (!l.trim()) continue
        let m: RpcResponse | Note
        try {
          m = JSON.parse(l)
          if (!m || typeof m !== 'object') throw new Error('not an object')
        } catch {
          // Not hostd talking (a shell banner over ssh, a cut line): drop this connection, not the process.
          void failed(`unreadable reply from hostd (${l.slice(0, 80)})`) // the close then says nothing more
          skip = true
          buf.clear()
          t?.close() // -> onClose -> retry with backoff
          return
        }
        if ('id' in m) {
          const p = pending.get(m.id)
          pending.delete(m.id)
          if ('error' in m && m.error) p?.rej(rpcError(m.error))
          else p?.res('result' in m ? m.result : undefined)
        } else if (m.method === 'event') emit({ type: 'event', host: name, event: m.params })
        else if (m.method === 'session') {
          const was = quiet()
          row({ session: m.params })
          if (!was && quiet()) tryReplace(false)
        } else if (m.method === 'removed') {
          const { session } = m.params
          log?.(`${name}: removed ${session}`)
          const was = quiet()
          row({ removed: session })
          if (!was && quiet()) tryReplace(false)
        } else if (m.method === 'project') row({ project: m.params })
        else if (m.method === 'projectRemoved') row({ projectRemoved: m.params.project })
        else if (m.method === 'workspace') row({ workspace: m.params })
        else if (passes(m.method)) {
          emit({ type: m.method, host: name, ...m.params } as ClientUpdate) // TS does not correlate method and params here
          if (m.method === 'scriptExit' && quiet()) tryReplace(false)
        } else if (m.method === 'ping') {
          void rpc('pong', m.params).catch(() => {})
        } else if (m.method === 'tracker.ask') {
          void answer(m.params)
        } else if (m.method === 'mcp.ask') {
          const a = m.params
          void (async () => {
            let r: { result?: unknown; error?: string; kind?: 'unknown' }
            try {
              if (!via?.mcp || via.out?.(name)) throw new Error('this connection runs no MCP servers')
              r = { result: (await via.mcp.call(a.server, a.method, a.params, a.origin)) ?? null }
            } catch (e) {
              r = {
                error: String((e as Error)?.message ?? e),
                ...(isKind(e, 'unknown') && { kind: 'unknown' as const }),
              }
            }
            await rpc('mcp.answer', { id: a.id, ...r }).catch(() => {})
          })()
        } else if (m.method === 'hub.ask') {
          if (via?.ask && !via.out?.(name)) void rpc('hub.answer', via.ask(name, m.params)).catch(() => {})
        } else if (m.method === 'hub.post') {
          if (!via?.out?.(name)) via?.post?.(name, m.params)
        } else if (m.method === 'trees') {
          treesNoted = true // newer than a host.info read before it
          set({ trees: m.params.pending || undefined })
          emit({ type: 'hosts', host: name })
        } else if (m.method === 'member') {
          memberNoted = true // newer than a host.info read before it
          set({ member: m.params.hub ?? undefined })
          emit({ type: 'hosts', host: name })
          // a connect syncs at its end, its hub known by then; a hub's own offer (via) does not hang on it
          if (trackers && !via && state.connected) void syncTrackers()
          if (dock && state.connected) void syncDock()
        } else if (m.method === 'hub') {
          set({ hub: m.params.members.length ? m.params.members : undefined })
          emit({ type: 'hosts', host: name })
          if (trackers) void syncTrackers()
          if (dock && state.connected) void syncDock()
        } else if (m.method === 'workspaceRemoved') row({ workspaceRemoved: m.params.workspace })
      }
    }

    // The host's agents and the trackers, as the agents setting says. relay: this client answers their tracker.ask
    // (it offers when a tracker is set); sync: the tokens go to the host as secrets, and which trackers are set with
    // tracker.sync (hostd then calls the trackers itself); off: neither. What another mode left there is removed. One
    // run at a time per host, each with the config as it is when it starts; asked for meanwhile, one more runs after
    // it: the host ends as the latest config says.
    // A hub (hub.ts) gets the tokens whatever the mode, short of off: it serves its members' agents. Through via (the
    // hub's own connections) only the offer: the member's secrets and synced trackers stay its client's to set. A
    // member gets neither from a client: its hub serves its agents, the client only offers, and takes off what it left
    // there before. No trackers.json, or none that reads (known): the hosts' tokens stay as they are, another client's.
    const syncTrackers = latest(() => syncOnce())
    const syncOnce = async () => {
      if (removed) return // a hub stopped: read() would ask its closed DB
      const c = trackers!.read(),
        mode = state.hub?.length && c.agents !== 'off' ? 'sync' : (c.agents ?? 'relay')
      const warn = (e: unknown) =>
        warned(redact(`duckdock: ${name}: trackers not synced: ${(e as Error)?.message ?? e}`, trackerSecrets(c)))
      if (via) {
        if (via.out?.(name)) return
        await rpc('tracker.offer', { on: hasTracker(c) }).catch(warn)
        // removed: the hub stopped meanwhile, and its hostd may have closed the DB servers() reads.
        if (via.mcp && !removed) await rpc('mcp.offer', { servers: via.mcp.servers() }).catch(warn)
        return
      }
      if (trackers!.known?.() ?? true)
        try {
          const had = await rpc('secret.list', {})
          const sync = mode === 'sync' && !hubPlaced(state) // a hub is none's member
          const want = sync ? tokenOf(c) : undefined
          for (const x of TRACKERS) {
            const name = TRACKER_SECRETS[x],
              value = want?.[x]
            if (value) await rpc('secret.set', { name, value })
            else if (had.some((h) => h.name === name)) await rpc('secret.delete', { name })
          }
          const send = (t: Trackers) =>
            rpc('tracker.sync', { trackers: sync && hasTracker(t) ? syncedOf(t, name) : null })
          await send(c).catch((e) => {
            // before 0.13.0: a hostd that knows no issue tracker refuses the whole; it keeps the others
            const old = withoutIssues(c)
            return old ? send(old) : Promise.reject(e)
          })
        } catch (e) {
          warn(e)
        }
      // sync: a tracker that signs in on one host is asked of this client by the others
      const serves = mode === 'relay' ? hasTracker(c) : mode === 'sync' && TRACKERS.some((x) => signsIn(c, x))
      await rpc('tracker.offer', { on: serves }).catch(warn)
    }
    // Only TRACKER_OPS; writes only for a trusted project (hostd refuses them too); only while relaying. An ask with an
    // id already answered (or under way) gets that answer again: its write is not made twice. Swept: ask ids never repeat.
    const asked = ttlCache<Promise<{ result?: unknown; error?: string; pass?: true }>>(
      connLimits.askMs,
      Infinity, // a dedupe: swept by its ttl alone
      () => performance.now(),
      true,
    )
    const answer = async (a: Notifications['tracker.ask']) => {
      const r = await asked.once(a.id, false, async () => {
        try {
          const c = trackers!.read(),
            logins = loginsFor(c, a.args ?? {}),
            mode = c.agents ?? 'relay'
          if (!tickets || via?.out?.(name) || !(mode === 'relay' || (mode === 'sync' && logins.length)))
            throw new Error('this duckdock client does not relay tickets')
          if (!TRACKER_OPS.includes(a.op)) throw new Error(`tracker op ${a.op} refused`)
          if (TRACKER_WRITES.includes(a.op) && a.trusted !== true)
            throw new Error(`ticket ${a.op} refused: the project is not trusted`)
          const off = logins.find((x) => !reaches(x))
          if (off !== undefined && a.op !== 'search')
            return { error: `its tracker signs in on ${off || 'the hub'}, which is not connected`, pass: true }
          // a listing still has the other trackers': kept unless another connection reaches them all
          const result = (await runOp(tickets, a.op, a.args ?? {})) ?? null
          return { result, ...(off !== undefined && { pass: true as const }) }
        } catch (e) {
          return { error: String((e as Error)?.message ?? e) }
        }
      })
      await rpc('tracker.answer', { id: a.id, ...r }).catch(() => {})
    }

    // What this client has to send: the app layer (undefined: no readable file) and the Labs hostd acts on.
    const toSend = () => {
      const d = dock!(),
        labs = sharedLabs(readLabs())
      return {
        d,
        labs,
        sha: createHash('sha256')
          .update(JSON.stringify([d, labs]))
          .digest('hex'),
      }
    }
    // HostState.dockWait: this host is the hub (off line since the start: the one that took the last push) and has not
    // taken these.
    const waits = (sha: string) => {
      const took = hubTook.read(name)
      const on = (!!state.hub?.length || (!state.connected && !!took)) && took !== sha
      if (!!state.dockWait === on) return
      set({ dockWait: on || undefined })
      emit({ type: 'hosts', host: name })
    }
    // Both, whole, on each connect and change, with or without a readable dock.json; neither of a moved panel's copy (null). A hub's member gets neither: its hub
    // sends them. dockError: the last push's failure, none when it went through.
    let dockError: string | undefined
    const syncDock = latest(async () => {
      dockError = undefined
      const hub = !!state.hub?.length,
        { d, labs, sha } = toSend()
      if (d === null) return
      if (!hub && hubTook.read(name)) hubTook.write(name, null, warned) // a hub no more
      waits(sha)
      if (hubPlaced(state)) return
      let labsOk = true
      const labsSent = rpc('settings.labs', labs).catch((e: unknown) => {
        labsOk = false
        log?.(`${name}: labs not synced: ${(e as Error)?.message ?? e}`)
      })
      // a missing or unparseable file wipes nothing
      if (!d) log?.(`${name}: no readable dock.json: app settings not sent`)
      else
        dockError = await rpc('settings.dock', { dock: d })
          .catch((e: unknown) => {
            const old = state.outdated === 'hostd' && dockBefore010(d)
            if (!old) throw e
            return rpc('settings.dock', { dock: old })
          })
          .then(
            () => undefined,
            (e: unknown) => {
              log?.(`${name}: app settings not synced: ${(e as Error)?.message ?? e}`)
              // it joined a hub meanwhile, and says so (member): the hub's to send
              return isKind(e, 'hub') ? undefined : String((e as Error)?.message ?? e)
            },
          )
      await labsSent
      if (hub && labsOk && !dockError) hubTook.write(name, sha, warned)
      waits(sha)
    })

    const onClose = () => {
      log?.(
        `${name}: connection closed${upAt ? ` after ${Math.round((Date.now() - upAt) / 1000)} s` : ''}, ${pending.size} calls pending`,
      )
      t = null
      buf.clear()
      skip = false
      if (delay && upAt && Date.now() - upAt > 10_000) delay = connLimits.retryMs // 0: replace() wants it back at once
      upAt = 0
      for (const p of pending.values()) p.rej(new HostError('disconnected', downText(name), name))
      pending.clear()
      if (state.connected) {
        set({ connected: false })
        emit({ type: 'hosts', host: name })
      }
      retry()
    }
    const retry = () => {
      if (removed) return
      timer?.()
      waiting = true
      timer = life.after(delay, () => ((waiting = false), connect()))
      delay = Math.min(Math.max(delay * 2, connLimits.retryMs), 30000)
    }

    const busy = () => !!info && info.busy.sessions + info.busy.scripts > 0

    // Stops hostd with host.shutdown, which rechecks busy itself (remote: deploys this build first), and lets
    // the reconnect start the new one.
    const replace = async (force: boolean) => {
      const at = t
      if (name !== 'local') {
        if (!deployed) await deploy(name, notice, false)
        deployed = true
      }
      // Reconnected during the upload (a restart, another client): that hostd is not the one this replace was for.
      if (t !== at) throw new Error('reconnected meanwhile')
      await rpc('host.shutdown', { force })
      replaced = true
      delay = 0
      t?.close() // -> onClose -> reconnect
    }
    // An outdated hostd is replaced on connect unless busy, else once it turns quiet: a chat settles or its background
    // work ends, a script exits. Its host.shutdown rechecks busy (scripts too) and refuses till then; say: notice that.
    const quiet = () => !state.sessions.some(atWork)
    let replacing = false
    const tryReplace = (say: boolean) => {
      if (replacing || replaced || noDeploy || !state.connected || state.outdated !== 'hostd') return
      if (name !== 'local' && !Bun.main.includes('$bunfs')) return // from source: dist would be pushed every launch
      replacing = true
      void replace(false)
        .catch((e: Error) => void (say && notice(`${name}: hostd not replaced yet: ${e.message}`)))
        .finally(() => (replacing = false))
    }
    let shutdown: Promise<{}> | null = null
    const restartHostd = async (force: boolean) => {
      const old = info!.version
      deployed = false // asked for: upload whatever this build ships now
      await replace(force) // the reconnect starts on a timer: after the next line
      await nextUp(30000, () => new Error(`${name}: hostd did not come back`))
      if (info!.version === old && old !== VERSION)
        throw new Error(
          name === 'local' ? `hostd is still ${old}` : `deploy didn't change the version (${old}); is dist outdated?`,
        )
      return {}
    }

    // A connect that ended before it was up (hostd failed to start or died during init, ssh failed, no reply). A remote binary older than this
    // compiled client is replaced with this build (forward only: nothing kept to roll back to).
    const failed = async (why: string) => {
      if (removed) return
      set({ error: why })
      emit({ type: 'hosts', host: name })
      if (why === said) return
      said = why
      let hint = ''
      if (name !== 'local' && !noDeploy && Bun.main.includes('$bunfs')) {
        const r = await runFile([...ssh(), name, remoteBin(name), '--version'], { timeoutMs: 15_000 })
        const remote = r.code === 0 ? r.stdout.trim() : ''
        if (remote && verdict(remote) === 'restart' && !forwarded.has(remote)) {
          forwarded.add(remote)
          notice(`✕ ${name}: ${why}; deploying ${VERSION} over ${remote}`)
          try {
            await deploy(name, notice, false)
            deployed = true // a replace on the next connect doesn't upload it again
            delay = 0
            if (!t) retry() // now, unless a connect is under way
          } catch (e) {
            notice(`✕ ${name}: ${(e as Error).message}`)
          }
          return
        }
        if (remote)
          hint = remote === VERSION ? `; the remote is already ${remote}` : `; a newer duckdock replaces it on connect`
      }
      notice(`✕ ${name}: ${why}${hint}`)
    }

    async function connect() {
      if (removed) return
      const at = performance.now()
      let closed = false,
        up = false,
        why: string | undefined // why: this side's reason to close it
      try {
        t = await open(
          name,
          onData,
          (err) => {
            closed = true
            undeadline()
            clearTimeout(silence)
            silence = undefined
            const garbled = skip // failed() already
            if (why && !via && name !== 'local') routeOf(name).forget?.(name) // timed out: a dead link to drop
            onClose()
            if (!up && !garbled) void failed(why ?? err ?? 'hostd closed the connection')
          },
          via,
        )
        if (removed) return t.close()
        if (stale) return ((stale = false), (delay = 0), (skip = true), t.close())
        deadline = setTimeout(
          () => ((why = `no reply from hostd in ${connLimits.initMs / 1000} s`), t?.close()),
          connLimits.initMs,
        ) // idle, not total
        silence = setTimeout(() => {
          why = `no line from hostd in ${ALIVE.deadMs / 1000} s`
          log?.(`${name}: ${why}; reconnecting`)
          t?.close()
        }, ALIVE.deadMs)
        treesNoted = false
        memberNoted = false
        // Each list lands as its reply is read: a notification read after it is newer and must not be overwritten.
        // A hub's link (via) reads only the chats: its archive watches their turns (archive-run.ts).
        info = await rpc('host.bootstrap', via ? { chatsOnly: true } : {}, (r) => {
          treesNoted = memberNoted = false // a trees or member notification before the reply is older
          set({ sessions: r.sessions, projects: r.projects, workspaces: r.workspaces })
        }).catch((e: unknown) => (isKind(e, 'unknown_method') ? null : Promise.reject(e)))
        if (!info) {
          // before 0.10.0: a 0.9.x hostd has no host.bootstrap
          info = await rpc('host.info', {})
          await Promise.all([
            !via && rpc('project.list', {}, (r) => set({ projects: r })),
            !via && rpc('workspace.list', {}, (r) => set({ workspaces: r })),
            rpc('session.list', {}, (r) => set({ sessions: r })),
          ])
        }
        const v = verdict(info!.version)
        if (v === 'ok') replaced = deployed = false
        undeadline()
        up = true
        set({
          version: info!.version,
          home: info!.home,
          root: info!.root,
          ...(!treesNoted && { trees: info!.trees }),
          hub: info!.hub?.map((m) => m.name),
          ...(!memberNoted && { member: info!.member }),
          outdated: v === 'ok' ? undefined : v === 'newer' ? 'client' : 'hostd',
          connected: true,
          error: undefined,
        })
        said = ''
        upAt = Date.now()
        log?.(
          `${name}: connected to hostd ${info!.version} in ${Math.round(performance.now() - at)} ms, ${state.sessions.length} chats`,
        )
        if (dock) void syncDock() // sent first: a settings.get after the emit finds the app layer
        emit({ type: 'hosts', host: name })
        // a frontend's load, live (the hosts domain keeps its history); a hub's link to its member shows none
        if (!via) void rpc('host.load', { on: true }).catch(() => {})
        ups.forEach((f) => f())
        if (trackers) void syncTrackers()
        // After connecting: the host stays usable while a remote upload runs. A failed replace (busy meanwhile,
        // deploy error) leaves it flagged; tried again once it turns quiet, or on the next connect.
        if (!busy() || (!info!.busy.scripts && quiet())) tryReplace(true) // or a chat settled since host.info
      } catch (e) {
        stale = false // this connect is over: the next one starts on the new config anyway
        if (closed) return // onClose already scheduled the retry
        if (t) return ((why ??= (e as Error).message), t.close()) // -> onClose
        void failed((e as Error).message) // local: connectHostd's error, with hostd.log's line
        retry()
      }
    }
    if (dock && dock() !== null) waits(toSend().sha)
    void connect()

    return {
      get state() {
        return state
      },
      async call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
        if (!state.connected) throw new HostError('disconnected', downText(name), name)
        // the replaced hostd's connect reads them again (factory-reads.ts)
        if (state.outdated === 'hostd' && FACTORY_READS.includes(method))
          throw new HostError('refused', tr('factory.upgrade', { host: name }))
        if (
          !info?.workspaceTickets
          && (method === 'workspace.setTicket'
            || (method === 'workspace.create' && 'ticket' in params && params.ticket))
        )
          throw new HostError('refused', tr('ticket.upgrade'))
        // a 0.10 hostd drops the folders without a word
        if (
          method === 'group.put'
          && 'folders' in params
          && params.folders
          && !readsLibrary((await rpc('library.state', {})).format, FOLDERS_FORMAT)
        )
          throw new HostError('refused', tr('folders.upgrade', { host: name }))
        if (method === 'term.attach' || method === 'screen.attach')
          throw new HostError('refused', `${method} takes a connection of its own`)
        // A remote gets this build first. Resolves once reconnected to the new hostd. Asked again meanwhile (a second
        // click during a slow upload): the same restart, not a second one.
        if (method === 'host.shutdown')
          return (shutdown ??= restartHostd(!!(params as Params<'host.shutdown'>).force).finally(
            () => (shutdown = null),
          )) as Promise<Result<M>>
        if (!ONCE.includes(method)) return rpc(method, params)
        // Its answer lost to a disconnect, it may have run: sent again with its rid, hostd answers as the first run did.
        const p = { rid: crypto.randomUUID(), ...params }
        return rpc(method, p).catch(async (e: unknown) => {
          if (!(e instanceof Error) || !isKind(e, 'disconnected') || removed) throw e
          await nextUp(connLimits.onceMs, () => e)
          return rpc(method, p)
        })
      },
      trackersChanged: () => (trackers && state.connected ? syncTrackers() : Promise.resolve()),
      // The push's failure, if any; a host not connected gets it on connect.
      dockChanged: async () => {
        if (!dock) return
        if (state.connected) return (await syncDock(), dockError)
        if (dock() !== null) waits(toSend().sha)
      },
      // Asked for (Reconnect now): the pending retry runs at once, its backoff starts over, and a failure is noticed again.
      retryNow() {
        if (!waiting || removed) return
        timer?.()
        waiting = false
        delay = connLimits.retryMs
        said = ''
        void connect()
      },
      // The ssh config changed: a live bridge closes and comes back on it at once, a waiting one retries now. The host
      // keeps its place and state (removeHost + addHost would drop both).
      restart() {
        if (removed) return
        said = ''
        // skip: closed on purpose, no failure to report and nothing more to read from it
        if (t) return ((delay = 0), (skip = true), t.close()) // -> onClose -> connect
        if (!waiting) return void (stale = true) // its ssh is starting on the old config: closed once open
        timer?.()
        waiting = false
        delay = connLimits.retryMs
        void connect()
      },
      stop() {
        removed = true
        life.stop()
      },
    }
  }
  const hosts = names.map(host)
  const byName = (h: string) => {
    const x = hosts.find((x) => x.state.name === h)
    if (!x) throw new Error(`unknown host ${h}`)
    return x
  }

  return {
    hosts: () => hosts.map((h) => h.state),
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    // async: an unknown host rejects, as every other failure does
    call: async (host, method, params) => {
      // a moved panel's copy: the shared list (dock.json, the vault's secrets, the groups' env) is read-only here
      if (['vault.set', 'vault.delete', 'group.put', 'group.delete'].includes(method) && dockCopied())
        throw new HostError('copy', tr('settings.dockCopy'))
      return byName(host).call(method, params)
    },
    async interactive(host, argv, relay) {
      if (relay) return interactiveLogin(host, argv, undefined, undefined, loginLog, relay)
      return (
        (await exitOf(
          Bun.spawn(terminalArgv(host, argv), {
            cwd: homedir(),
            stdin: 'inherit',
            stdout: 'inherit',
            stderr: 'inherit',
          }),
        )) ?? -1
      ) // -1: exit event lost
    },
    screen: hostScreen,
    terminal: (o) => hostTerm(o, async () => byName(o.host).call('host.terms', {})),
    // No terminal (its own session: /dev/tty opens nothing) and stdin closed: stdout and stderr go to onData.
    async hidden(host, argv, onData) {
      const p = Bun.spawn(terminalArgv(host, argv, false), {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        detached: true,
      })
      const read = async (s: ReadableStream<Uint8Array>) => {
        const dec = new TextDecoder()
        for await (const c of s) onData(dec.decode(c, { stream: true }))
      }
      const reads = Promise.all([read(p.stdout), read(p.stderr)])
      const code = await exitOf(p)
      await Promise.race([reads, Bun.sleep(500)]) // flush output; a background child may hold the pipes open
      return code ?? -1 // -1: exit event lost
    },
    // trackers.json changed (serve's trackers.set): connected hosts follow at once, the others on connect.
    async trackersChanged() {
      tickets?.clear()
      await Promise.all(hosts.map((h) => h.trackersChanged()))
    },
    // dock.json changed (serve's dock.set, the TUI's watch): connected hosts follow at once, the others on connect.
    async dockChanged() {
      const errors = await Promise.all(hosts.map((h) => h.dockChanged()))
      return hosts.flatMap((h, i) => (errors[i] ? [{ host: h.state.name, error: errors[i] }] : []))
    },
    async addHost(name) {
      const had = hosts.find((x) => x.state.name === name)
      if (had) return had.retryNow()
      hosts.push(host(name))
      emit({ type: 'hosts' })
    },
    async restartHost(name) {
      byName(name).restart()
    },
    async removeHost(name) {
      const i = hosts.findIndex((x) => x.state.name === name)
      if (i < 0) return
      hosts.splice(i, 1)[0]!.stop()
      emit({ type: 'hosts' })
    },
  }
}
