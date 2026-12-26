// What an automation's run does in its place: the check, then a chat, a message, a ticket or a command.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Automation, AutomationExec, AutomationRun, Project, ProjectId, RunSkip } from '../protocol.ts'
import { ridOf, type RunChat } from './automation-chats.ts'
import { type AutomationStore, NOTE, type RunPatch } from './automation-store.ts'
import type { Db } from './db.ts'
import { limits } from './limits.ts'
import { namedRun, runSteps } from './scripts.ts'
import { expandHome } from './sessions-projects.ts'
import type { Check, Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'

const NO_WORK = 75 // a check's exit code (EX_TEMPFAIL)

// A failed command's end: what broke stays, whatever its output's length.
const broke = (f: { name: string; how: string }, tail: string): RunPatch => {
  const head = `${f.name}: ${f.how}\n`
  return { state: 'error', note: head + tail.slice(-Math.max(1, NOTE - head.length)) }
}
// Thrown on a run's way: it ends as skipped, not as failed.
export class Skip extends Error {
  why: RunSkip
  constructor(why: RunSkip) {
    super(why)
    this.why = why
  }
}

export type ActionDeps = {
  home: string
  db: Db
  settings: Settings
  sessions: Sessions
  checkModel: Check
  fileTicket: (project: ProjectId, title: string, body: string) => Promise<string> // its key
  enqueue: (project: ProjectId, key: string) => Promise<unknown> // the factory line, by the human's go
}
// The act returned: how the run ended, or the chat whose turn ends it; null: hostd winds down.
export function createActions(o: ActionDeps & { store: AutomationStore; stopped: () => boolean }) {
  const { home, db, settings, sessions, store } = o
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

  return async function act(a: Automation, r: AutomationRun): Promise<RunPatch | { chat: RunChat } | null> {
    let at: Promise<Project> | undefined // a message needs none: no folder is made for it
    const project = () => (at ??= projectAt(a, r))
    if (a.check) {
      const { tail, failed } = await exec(a.check, await project(), r, limits.automationCheckMs)
      if (failed?.code === NO_WORK) throw new Skip('nothing')
      if (failed) return broke(failed, tail)
      if (o.stopped()) return null // the next start reads it as unknown
    }
    const { action } = a
    switch (action.kind) {
      case 'chat': {
        const s = await chat(a, action, await project())
        return { chat: { session: s.id, workspace: s.workspace.id } }
      }
      case 'send': {
        const { session, text } = action,
          s = db.get(session)
        if (!s) throw new Skip('place')
        if (s.kind !== 'chat') throw new Error('an automation writes only to a chat of yours')
        if (!sessions.free(session)) throw new Skip('waits')
        await sessions.send({ session, text, rid: ridOf(r) }, { queue: true, calm: true, unasked: true })
        return { chat: { session } }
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
}
