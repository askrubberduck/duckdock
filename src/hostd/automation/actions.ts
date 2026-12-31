// What an automation's run does in its place: the check, then a chat, a message, a ticket or a command.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { quote } from '../../lib/shell-words.ts'
import { head } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import { EX_TEMPFAIL } from '../../node/proc.ts'
import {
  type Automation,
  type AutomationExec,
  type AutomationRun,
  itemRef,
  type MachineId,
  type Project,
  type ProjectId,
  type RunSkip,
  settled,
  askingPermission,
} from '../../protocol.ts'
import type { BoxChoice } from '../../schema/settings.ts'
import type { BotChats, Woken } from '../bots/chats.ts'
import type { createHelpers } from '../bots/helpers.ts'
import type { Db } from '../db.ts'
import { namedRun, runSteps, stepsBy } from '../scripts.ts'
import type { InBox } from '../sessions/box.ts'
import { eventFramed } from '../sessions/frame.ts'
import { expandHome } from '../sessions/projects.ts'
import type { Check, Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'
import { ridOf, type RunChat } from './chats.ts'
import { type Forge, forgeOf } from './forge.ts'
import { type AutomationStore, NOTE, type RunPatch } from './store.ts'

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

// Where the action's commands run. me: an automation of several hosts may name one of them, which runs them itself.
export function boxOf(x: Automation['action'], me: MachineId): BoxChoice {
  if (x.kind !== 'chat' && x.kind !== 'run') return {}
  return {
    ...(x.host && x.host.machine !== me && { host: x.host }),
    ...(x.sandbox && { sandbox: true }),
    ...(x.pool && { pool: true }),
  }
}
export type ActionDeps = {
  home: string
  db: Db
  settings: Settings
  sessions: Sessions
  checkModel: Check
  machine: () => MachineId // this host's
  fileTicket: (project: ProjectId, title: string, body: string) => Promise<string> // its key
  helpers: Pick<ReturnType<typeof createHelpers>, 'free' | 'spent'>
  bots: Pick<BotChats, 'talk'>
  enqueue: (project: ProjectId, key: string) => Promise<unknown> // the factory line, by the human's go
}
// The act returned: how the run ended, or the chat whose turn ends it; null: hostd winds down.
export function createActions(o: ActionDeps & { store: AutomationStore; forge: Forge; stopped: () => boolean }) {
  const { home, db, settings, sessions, store, forge } = o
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

  const stepsOf = (x: AutomationExec, p: Project) =>
    'scripts' in x
      ? namedRun(settings, p.id, x.scripts)
      : { shell: settings.shell(p.id), steps: [{ name: 'command', command: x.command, secrets: true }] }
  const eventOf = ({ source, key, at, text, item }: AutomationRun) => JSON.stringify({ source, key, at, text, item })
  // The words that go to an agent, with what happened under them. Not under a slash command: it would take that as its
  // arguments, which a command may run.
  const withEvent = (text: string, a: Automation, r: AutomationRun) => {
    const [s] = a.sources
    return r.text && s && s.kind !== 'schedule' && !text.trimStart().startsWith('/')
      ? `${text}\n\n${eventFramed(s.event, r.text, r.source === 'manual')}`
      : text
  }

  type Exec = (x: AutomationExec, p: Project, r: AutomationRun, ms: number) => ReturnType<typeof runSteps>
  // The event goes as a file, never into the command's text.
  const onHost: Exec = async (x, p, r, ms) => {
    const file = join(home, 'tmp', `event-${r.id}.json`)
    writeFileSync(file, eventOf(r), { mode: 0o600 })
    try {
      const { shell, steps } = stepsOf(x, p)
      return await runSteps(settings, p.id, shell, steps, p.path, ms, ms, { DUCKDOCK_EVENT: file })
    } finally {
      rmSync(file, { force: true })
    }
  }
  // The same in a container: the project's env and secrets stay here. A shell there writes the event's file.
  const EVENT = '/tmp/duckdock-event.json'
  const inBox =
    (box: InBox): Exec =>
    (x, p, r, ms) =>
      stepsBy(stepsOf(x, p).steps, p.path, ms, ms, settings.redact, async (s, cwd, left) => {
        const at = `cd ./${quote(relative(p.path, cwd))}`
        const { code, output } = await box(
          `printf %s "$EVENT_JSON" >"$DUCKDOCK_EVENT"; unset EVENT_JSON; ${at} && exec sh -c ${quote(s.command)}`,
          left,
          { DUCKDOCK_EVENT: EVENT, EVENT_JSON: eventOf(r) },
        )
        return { code, out: output }
      })

  // The commits that a chat makes from here on are its run's (automation/forge.ts).
  const begins = async (r: AutomationRun, dir: string) => store.set(r.id, { began: await head(dir) })

  // More commits of a PR go to the chat that has it already, while there is one.
  async function goOn(prompt: string, r: AutomationRun, pr?: Awaited<ReturnType<Forge['head']>>): Promise<End> {
    const was = store.before(r),
      s = was && db.get(was.session)
    if (!s || s.archivedAt || !store.ownsWorkspace(s.workspace)) return null
    const { id, dir } = s.workspace
    if (s.workspace.archivedAt) await sessions.workspaceRestore({ id })
    if (!sessions.free(s.id)) throw new Skip('waits')
    if (pr && settled(s.status)) await sessions.workspaceToPr(id, pr, was.began)
    await begins(r, dir)
    // the event has words of others: a bot's task takes them as it began (sessions.bear), whatever it was given since
    if (s.helper && s.permission === 'bypass')
      await sessions.configure({ session: s.id, permission: askingPermission(s.permission) }, o.checkModel)
    await sessions.send({ session: s.id, text: prompt, rid: ridOf(r) }, { queue: true, calm: true, unasked: true })
    return { chat: { session: s.id, workspace: id } }
  }

  // A git project's chat gets a worktree of its own, one for a member's PR at the PR's head; another's goes to the
  // project's folder. The settings' plan mode is for the chats that the human starts: here only the automation's own
  // word counts.
  async function chat(
    a: Automation,
    {
      kind: _,
      reply: __,
      host: _h,
      sandbox: _s,
      pool: _p,
      helper: by,
      ...own
    }: Extract<Automation['action'], { kind: 'chat' }>,
    p: Project,
    r: AutomationRun,
  ): Promise<End> {
    const helper = by ? o.helpers.free(by, p.id) : undefined
    if (typeof helper === 'string') throw new Skip(helper)
    const { prompt: task, plan, ...opts } = own
    const box = boxOf(a.action, o.machine())
    await sessions.boxReach(box)
    const event = forgeOf(a)?.event,
      pr = r.item?.pr && event !== 'pr-merged' ? await forge.head(p, r.item.id, r.item.pr, r.id) : undefined,
      prompt = withEvent(task, a, r)
    const on = r.item && event === 'pr-pushed' ? await goOn(prompt, r, pr) : null
    if (on) return on
    const fresh = { project: p.id, mode: 'worktree', label: a.name } as const
    const w = !p.git
      ? await sessions.folderWs(p.id)
      : pr
        ? await sessions.workspaceOfPr(fresh, pr)
        : await sessions.workspaceCreate(fresh)
    store.set(r.id, { workspace: w.id }) // now: its setup may fail before the chat is made (ownsWorkspace)
    try {
      if (p.git) await begins(r, w.dir)
      const title = r.item ? `${a.name} · ${itemRef(r.item)}` : a.name
      // what an issue or a PR says is someone else's: it leaves no note behind
      const read = event && { read: true as const }
      const s = helper
        ? await sessions.bear(
            { ...{ talk: await o.bots.talk(helper.id), workspace: w.id, helper, title, text: prompt, box }, ...read },
            o.checkModel,
          )
        : await sessions.create({ ...opts, box, prompt, plan: !!plan, workspace: w.id }, o.checkModel, {
            ...{ title, automation: true },
            ...(a.memory && { memory: { owner: { kind: 'automation', id: a.id }, ...read } }),
          })
      return { chat: { session: s.id, workspace: w.id } }
    } catch (e) {
      if (p.git) await sessions.workspaceRemove({ id: w.id, undoImport: true, force: true }).catch(() => {}) // the first error is the one to tell
      store.set(r.id, { workspace: null }) // last: the removal runs its teardown
      throw e
    }
  }

  type End = RunPatch | { chat: RunChat } | null
  async function work(a: Automation, r: AutomationRun, project: () => Promise<Project>, exec: Exec): Promise<End> {
    if (a.check) {
      const { tail, failed } = await exec(a.check, await project(), r, limits.automationCheckMs)
      if (failed?.code === EX_TEMPFAIL) throw new Skip('nothing')
      if (failed) return broke(failed, tail)
      if (o.stopped()) return null // the next start reads it as unknown
    }
    const { action } = a
    switch (action.kind) {
      case 'chat':
        return chat(a, action, await project(), r)
      case 'send': {
        const { session, text } = action,
          s = db.get(session),
          { bot } = a as Woken
        if (bot && o.helpers.spent(bot)) throw new Skip('spent')
        if (!s) throw new Skip('place')
        if (s.kind !== 'chat') throw new Error('an automation writes only to a chat of yours')
        if (!sessions.free(session)) throw new Skip('waits')
        await begins(r, s.workspace.dir)
        // what an issue or a PR says is someone else's: from here on the chat changes no memory
        const opts = db.sessionOpts(session)
        if (forgeOf(a) && opts.memory) db.setSessionOpts(session, { ...opts, memory: { ...opts.memory, read: true } })
        await sessions.send(
          { session, text: withEvent(text, a, r), rid: ridOf(r) },
          { queue: true, calm: true, unasked: true },
        )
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

  return async function act(a: Automation, r: AutomationRun): Promise<End> {
    const c = boxOf(a.action, o.machine())
    if (a.action.kind === 'run' && (c.host || c.sandbox)) {
      const p = await projectAt(a, r)
      return sessions.boxOnce(p, c, (box) => work(a, r, async () => p, inBox(box))) // the check goes there too
    }
    let at: Promise<Project> | undefined // a message needs none: no folder is made for it
    return work(a, r, () => (at ??= projectAt(a, r)), onHost)
  }
}
