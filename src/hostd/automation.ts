// This host's automations: its own clock starts the scheduled ones from the last list it was sent, so it needs no
// client and no hub. A run is a row of the journal first (queued), then its check and its action.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  type Automation,
  type AutomationEvent,
  type AutomationExec,
  type AutomationHere,
  type AutomationRun,
  HostError,
  midTurn,
  type Params,
  type Project,
  type ProjectId,
  type Result,
  RUN_SLOTS,
  type RunSkip,
  type Schedule,
  type Session,
  type SessionId,
  type WorkspaceId,
  settled,
  shelved,
} from '../protocol.ts'
import { lastDue, nextDue, standsStill } from './automation-policy.ts'
import { createAutomationStore, type RunPatch } from './automation-store.ts'
import type { Db } from './db.ts'
import { limits } from './limits.ts'
import { errorHead } from './redact.ts'
import { namedRun, runSteps } from './scripts.ts'
import { expandHome } from './sessions-projects.ts'
import type { Check, Sessions } from './sessions.ts'
import type { Broadcast, Settings } from './settings.ts'

const NOTE = 4000 // characters of a run's note
const NO_WORK = 75 // a check's exit code (EX_TEMPFAIL)

// A failed command's end: what broke stays, whatever its output's length.
const broke = (f: { name: string; how: string }, tail: string): RunPatch => {
  const head = `${f.name}: ${f.how}\n`
  return { state: 'error', note: head + tail.slice(-Math.max(1, NOTE - head.length)) }
}
type InChat = AutomationRun & { session: SessionId }
const inChat = (r: AutomationRun): r is InChat => !!r.session
// Thrown on a run's way: it ends as skipped, not as failed.
class Skip extends Error {
  why: RunSkip
  constructor(why: RunSkip) {
    super(why)
    this.why = why
  }
}

export function createAutomations(o: {
  home: string
  db: Db
  settings: Settings
  sessions: Sessions
  checkModel: Check
  broadcast: Broadcast
  fileTicket: (project: ProjectId, title: string, body: string) => Promise<string> // its key
  enqueue: (project: ProjectId, key: string) => Promise<unknown> // the factory line, by the human's go
  held: boolean // host.shutdown's hold: what waited to start does not, and no missed time comes
}) {
  const { home, db, settings, sessions, broadcast } = o
  const store = createAutomationStore(db.raw)
  const starting = new Set<number>(), // the runs whose check or action this process is at
    ending = new Set<number>(), // and those it closes
    chats = new Map<number, InChat>() // the running ones that end with a chat's turn, by id
  let stopped = false // hostd winds down: its database closes, and the next start reads what was under way
  const changed = () => broadcast('automations', {})

  store.cut(Date.now())
  if (o.held) store.passAll(Date.now())
  for (const r of store.active())
    if (inChat(r)) chats.set(r.id, r)
    else if (o.held) store.set(r.id, { state: 'skipped', skip: 'hold', ended: Date.now() })

  const specOf = (id: Automation['id']) => store.all().find((k) => k.spec.id === id)?.spec
  const schedules = (a: Automation) => a.sources.filter((s) => s.kind === 'schedule')
  const times = (a: Automation, f: (s: Schedule) => number | null) => schedules(a).flatMap((s) => f(s) ?? [])

  // e's runs of a, one a place: all queued, or none.
  function fire(a: Automation, e: AutomationEvent) {
    const active = store.active().filter((r) => r.automation === a.id && r.source === 'schedule'),
      now = Date.now()
    for (const place of a.places) {
      const same = JSON.stringify(place)
      if (e.source !== 'manual' && standsStill(store.ran(a.id, place))) continue
      const overlap = e.source === 'schedule' && active.some((r) => JSON.stringify(r.place) === same)
      store.add(a.id, e, place, overlap ? { state: 'skipped', skip: 'overlap', ended: now } : { state: 'queued' })
    }
  }

  // A run at work: one that starts, a command, or a chat whose agent works. A chat that waits for the human or for its
  // agent's limit holds no slot, else two of them would stop every automation of the host. Nor does a chat of the
  // human's that a message went to.
  const busy = () =>
    starting.size + [...chats.values()].filter((r) => r.workspace && db.get(r.session)?.status === 'working').length
  function pump() {
    if (stopped) return
    const queued = store.active().filter((r) => r.state === 'queued')
    if (!queued.length) return
    if (!settings.automationsOn()) {
      for (const r of queued) store.set(r.id, { state: 'skipped', skip: 'off', ended: Date.now() })
      return changed()
    }
    for (const r of queued) {
      if (busy() >= RUN_SLOTS) return
      void start(r)
    }
  }

  async function start(r: AutomationRun) {
    starting.add(r.id)
    store.set(r.id, { state: 'starting', started: Date.now() })
    changed()
    let end: RunPatch | null
    try {
      end = await run(r)
    } catch (e) {
      end =
        e instanceof Skip
          ? { state: 'skipped', skip: e.why }
          : { state: 'error', note: errorHead(e, (x) => settings.redact(x)) }
    }
    if (stopped) return
    if (end) store.set(r.id, { ...end, ended: Date.now() })
    starting.delete(r.id)
    changed()
    pump()
  }

  // null: a chat runs, and the run ends with its turn.
  async function run(r: AutomationRun): Promise<RunPatch | null> {
    const a = specOf(r.automation)
    if (!a) throw new Skip('gone')
    if (!a.on && r.source !== 'manual') throw new Skip('off')
    let at: Promise<Project> | undefined // a message needs none: no folder is made for it
    const project = () => (at ??= projectAt(a, r))
    if (a.check) {
      const { tail, failed } = await exec(a.check, await project(), r, limits.automationCheckMs)
      if (failed?.code === NO_WORK) throw new Skip('nothing')
      if (failed) return broke(failed, tail)
      if (stopped) return null // the next start reads it as unknown
    }
    const { action } = a
    switch (action.kind) {
      case 'chat': {
        const s = await chat(a, action, await project())
        return follow(r, { session: s.id, workspace: s.workspace.id })
      }
      case 'send': {
        const { session, text } = action,
          s = db.get(session)
        if (!s) throw new Skip('place')
        if (s.kind !== 'chat') throw new Error('an automation writes only to a chat of yours')
        if (!sessions.free(session)) throw new Skip('waits')
        await sessions.send({ session, text, rid: ridOf(r) }, { queue: true, calm: true, unasked: true })
        return follow(r, { session })
      }
      case 'ticket': {
        const { id } = await project(),
          ticket = await o.fileTicket(id, action.title, action.body)
        store.set(r.id, { ticket }) // it is there, whatever the line says
        await o.enqueue(id, ticket)
        return { state: 'ok' }
      }
      case 'run': {
        const p = await project()
        store.set(r.id, { state: 'running' })
        const { tail, failed } = await exec(action.exec, p, r, limits.automationRunMs)
        return failed ? broke(failed, tail) : { state: 'ok', note: tail }
      }
    }
  }

  // The run goes on as long as the chat's turn.
  function follow(r: AutomationRun, x: { session: SessionId; workspace?: WorkspaceId }) {
    if (stopped) return null
    store.set(r.id, { state: 'running', ...x })
    const running: InChat = { ...r, state: 'running', ...x }
    chats.set(r.id, running)
    queueMicrotask(() => void settle(running)) // its turn may have ended before the row had it
    return null
  }
  const ridOf = (r: AutomationRun) => `automation:${r.id}`

  async function projectAt(a: Automation, { place }: AutomationRun) {
    switch (place.kind) {
      case 'repo': {
        const [p] = await sessions.projectMatch({ origin: place.origin })
        if (!p) throw new Skip('place')
        return p
      }
      case 'folder':
        if (!existsSync(expandHome(place.path))) throw new Skip('place')
        return sessions.projectAdd({ path: place.path })
      case 'own': {
        const dir = join(home, 'auto', a.id) // the id is a uuid: no path in it
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        return sessions.projectAdd({ path: dir })
      }
    }
  }

  // The event goes as a file, never into the command's text.
  async function exec(x: AutomationExec, p: Project, r: AutomationRun, ms: number) {
    const file = join(home, 'tmp', `event-${r.id}.json`)
    writeFileSync(file, JSON.stringify({ source: r.source, key: r.key, at: r.at }), { mode: 0o600 })
    try {
      const { shell, steps } =
        'scripts' in x
          ? namedRun(settings, p.id, x.scripts)
          : { shell: settings.shell(p.id), steps: [{ name: 'command', command: x.command, secrets: true }] }
      return await runSteps(settings, p.id, shell, steps, p.path, ms, ms, { DUCKDOCK_EVENT: file })
    } finally {
      rmSync(file, { force: true })
    }
  }

  // A git project's chat gets a worktree of its own; another's goes to the project's folder.
  async function chat(
    a: Automation,
    { kind: _, ...opts }: Extract<Automation['action'], { kind: 'chat' }>,
    p: Project,
  ) {
    const w = p.git
      ? await sessions.workspaceCreate({ project: p.id, mode: 'worktree', label: a.name })
      : await sessions.folderWs(p.id)
    try {
      return await sessions.create({ ...opts, workspace: w.id }, o.checkModel, { title: a.name })
    } catch (e) {
      if (p.git) await sessions.workspaceRemove({ id: w.id, undoImport: true, force: true }).catch(() => {}) // the first error is the one to tell
      throw e
    }
  }

  // Ends a chat's run once its turn did (what the human's own chat has in the background is not the run's), or once the human put the chat away. Its worktree is archived if the work
  // left nothing in it and the human nothing in the chat; a failed one stays in sight.
  async function settle(r: InChat) {
    const id = r.session,
      s = db.get(id)
    if (!chats.has(r.id) || stopped || ending.has(r.id)) return
    const away = !s || shelved(s)
    if (!away && (!settled(s.status) || (r.workspace && sessions.bgOf(id)) || db.sessionOpts(id).limit)) return
    const end = db.lastEvent(id, 'turn_end')?.seq ?? 0,
      error = db.lastEvent(id, 'error'),
      said = db.lastEvent(id, 'user')?.seq ?? 0
    if (!away && (Math.max(end, error?.seq ?? 0) <= said || db.queued(id).some((q) => q.rid === ridOf(r)))) return
    ending.add(r.id)
    const failed = !away && (s.status === 'error' || (error?.seq ?? 0) > end || sessions.turnFailed(id, end)),
      note = failed ? error?.message : db.lastEvent(id, 'assistant_text')?.text
    if (!away && !failed && s.workspace.mode === 'worktree' && s.workspace.id === r.workspace)
      await tidy(s).catch((e: Error) => console.error(`duckdock hostd: automation: ${e.message}`)) // it stays
    if (stopped) return
    store.set(r.id, { state: failed ? 'error' : 'ok', note: note?.slice(0, NOTE), ended: Date.now() })
    chats.delete(r.id)
    ending.delete(r.id)
    changed()
    pump()
  }
  async function tidy({ id: session, workspace: { id } }: Session) {
    const st = await sessions.workspaceStatus({ id })
    const alone = db.inWorkspace(id).length === 1 && sessions.untouched(session) // read last: the archive clears a queue
    if (alone && st.dirty === 0 && st.ahead === 0) await sessions.workspaceArchive({ id }) // refused while the human's work runs in it
  }

  return {
    tick() {
      const now = Date.now()
      if (!settings.automationsOn()) return (store.passAll(now), pump())
      for (const { spec: a, since } of store.all()) {
        const due = Math.max(...(a.on ? times(a, (s) => lastDue(s, since, now)) : []))
        if (due === -Infinity) continue
        store.transaction(() => {
          store.passed(a.id, now)
          fire(a, { source: 'schedule', key: `schedule:${due}`, at: due })
        })
        changed()
      }
      for (const r of chats.values()) void settle(r)
      pump()
    },
    // A session's row as it goes out. A chat that waits or ends frees a slot.
    onSession(s: Session) {
      if (midTurn(s.status)) return
      for (const r of chats.values()) if (r.session === s.id) void settle(r)
    },
    // ponytail: a command under way goes on without hostd, as a factory check does; its run reads unknown after.
    stop: () => void (stopped = true),
    // The host left duckdock, or its database came from another machine's archive.
    forget() {
      for (const { spec } of store.all()) store.remove(spec.id)
    },
    handlers: {
      // A new schedule, or one turned on again, starts from now: no time before it was missed.
      'automation.sync': ({ automations }: Params<'automation.sync'>) => {
        const was = new Map(store.all().map((k) => [k.spec.id, k])),
          now = Date.now()
        if (JSON.stringify(automations) === JSON.stringify([...was.values()].map((k) => k.spec))) return {}
        store.transaction(() => {
          for (const spec of automations) {
            const k = was.get(spec.id)
            was.delete(spec.id)
            const same = !!k?.spec.on && JSON.stringify(schedules(k.spec)) === JSON.stringify(schedules(spec))
            store.put({ spec, since: k && same ? k.since : now })
          }
          for (const id of was.keys()) store.remove(id)
        })
        changed()
        return {}
      },
      'automation.next': (p: Params<'automation.next'>): Result<'automation.next'> => {
        const times: number[] = []
        for (let at = nextDue(p, Date.now()); at !== null && times.length < 3; at = nextDue(p, at)) times.push(at)
        return { times }
      },
      'automation.runs': (p: Params<'automation.runs'>): Result<'automation.runs'> => {
        const now = Date.now(),
          on = settings.automationsOn()
        return {
          automations: store
            .all()
            .filter(({ spec }) => p.id === undefined || spec.id === p.id)
            .map(({ spec: a }): AutomationHere => {
              const next = Math.min(...(on && a.on ? times(a, (s) => nextDue(s, now)) : []))
              return {
                id: a.id,
                ...(next < Infinity && { next }),
                stopped: a.places.filter((x) => standsStill(store.ran(a.id, x))),
              }
            }),
          runs: store.journal(p.id, p.before, p.limit),
        }
      },
      'automation.run': ({ id, rid = randomUUID() }: Params<'automation.run'>) => {
        const a = specOf(id)
        if (!a) throw new HostError('absent', `no automation ${id} on this host`)
        if (!settings.automationsOn()) throw new HostError('refused', 'automations are off in the Labs')
        const now = Date.now()
        fire(a, { source: 'manual', key: `manual:${rid}`, at: now })
        changed()
        queueMicrotask(pump) // after once.ts's transaction
        return {}
      },
    },
  }
}
