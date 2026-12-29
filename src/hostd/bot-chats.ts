// A bot's one conversation with the human (its talk): a chat in a folder of the bot's own, whose subchats are the bot's
// tasks in projects. Here: how a talk and a task start, what the bot's agent may ask for, and a call of a bot in a chat.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { asAutomationId } from '../ids.ts'
import { wakes } from '../params-helper-schema.ts'
import {
  type AutomationId,
  type AutomationPlace,
  type Automation,
  fitHelper,
  type Helper,
  type HelperId,
  HostError,
  callsBots,
  MAX_TASKS,
  midTurn,
  type Params,
  type ProjectId,
  type Result,
  type Session,
  type SessionId,
  settled,
  shelved,
  type Wake,
  keepPick,
  worksIn,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { tidy } from './automation-chats.ts'
import type { Db } from './db.ts'
import type { createHelpers } from './helpers.ts'
import type { Check, Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'

// An automation that hostd makes of a bot's time or event: it is on no list of the human's.
export type Woken = Automation & { bot?: HelperId }

type Row = ReturnType<Db['projects']>[number]
const DAY = 86_400_000
export function createBotChats(o: {
  db: Db
  home: string
  settings: Settings
  sessions: Sessions
  helpers: ReturnType<typeof createHelpers>
  checkModel: Check
  changed: () => void // a bot, its talk or its card
}) {
  const { db, sessions, helpers } = o
  const must = (id: HelperId) => {
    if (!helpers.on()) throw new HostError('refused', 'the bots are off: turn them on in Labs')
    const x = helpers.get(id)
    if (!x) throw new HostError('absent', `no bot ${id} on this host`)
    return x
  }
  const projects = () => db.projects().filter((p) => !o.settings.isAuto(p))
  const talkOf = (id: HelperId) => db.list().find((s) => s.talk && s.helper === id && !shelved(s))
  const projectsOf = (x: Helper) => projects().filter((p) => worksIn(x, p.id))
  const named = (name: string, among: readonly Row[]) => {
    const p = among.find((y) => y.name.toLowerCase() === name.trim().toLowerCase())
    if (!p)
      throw new HostError('absent', `no project ${name}. There are: ${among.map((y) => y.name).join(', ') || 'none'}`)
    return p
  }

  // One at a time for each bot: two windows that open it at once get one talk.
  const making = new Map<HelperId, Promise<Session>>()
  function talk(id: HelperId, anew = false): Promise<Session> {
    const run = async () => {
      const x = must(id),
        was = talkOf(id)
      if (was && !anew) return was
      if (was) await sessions.archive({ session: was.id }) // its tasks too
      const dir = join(o.home, 'auto', id) // the id is a uuid: no path in it
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const p = await sessions.projectAdd({ path: dir }),
        w = await sessions.folderWs(p.id)
      const { agent, model, effort, fast, permission } = x
      const s = await sessions.create(
        { workspace: w.id, agent, model, effort, fast, permission, plan: false, helper: id },
        o.checkModel,
        { title: x.name, talk: true },
      )
      o.changed()
      return s
    }
    const last = making.get(id),
      next = last ? last.then(run, run) : run()
    making.set(id, next)
    void next.catch(() => {}).finally(() => making.get(id) === next && making.delete(id))
    return next
  }
  // A changed bot's conversation goes on with its new model and rights at once, as a chat's pick does, and with its new
  // words or another agent when its turn ends.
  function fit(id: HelperId) {
    const s = talkOf(id),
      x = helpers.get(id)
    if (!s || !x || (!settled(s.status) && s.agent !== x.agent)) return
    const { agent, model = null, effort = null, fast = null, permission } = x,
      moved =
        s.agent !== agent
        || (s.model ?? null) !== model
        || (s.effort ?? null) !== effort
        || (s.fast ?? null) !== (fast || null)
        || s.permission !== permission
    const still = settled(s.status)
    if (still) unfit.delete(id)
    if (s.title !== x.name) void sessions.rename({ session: s.id, title: x.name }).catch(() => {})
    void (async () => {
      if (moved) {
        await sessions.configure(
          { session: s.id, model, effort, fast, ...(s.agent === agent ? { permission } : { agent }) },
          o.checkModel,
        )
        // a change of the agent goes without the rights, and keeps the old ones
        if (db.get(s.id)?.permission !== permission) await sessions.configure({ session: s.id, permission })
      }
      if (still) await sessions.refresh(s.id)
    })().catch((e: Error) => console.error(`duckdock hostd: bot ${x.name}: ${e.message}`))
  }
  const unfit = new Set<HelperId>()
  const moved = (id: HelperId) => (unfit.add(id), fit(id), o.changed())

  const tasksOf = (s: SessionId) => db.subchats(s).filter((c) => !shelved(c))
  const room = (t: Session) => {
    if (tasksOf(t.id).filter((c) => midTurn(c.status)).length >= MAX_TASKS)
      throw new HostError('refused', `${MAX_TASKS} tasks of this bot work already: wait for one to end`)
  }
  // A project's place for a task: a worktree of its own, or the folder of a project without git.
  async function placeIn(p: Row, label: string) {
    return p.git
      ? await sessions.workspaceCreate({ project: p.id, mode: 'worktree', label })
      : await sessions.folderWs(p.id)
  }

  // The chat whose agent calls, which must be a bot's.
  const caller = (token: string) => {
    const s = db.get(sessions.chatCaller(token))
    if (!s?.helper) throw new HostError('refused', "only a bot's chat has this tool")
    return { s, x: must(s.helper) }
  }
  function askedWakes(asked: NonNullable<Params<'helper.agent_ask'>['wakes']>, among: readonly Row[]): Wake[] {
    const made = asked.map(({ text, cron, tz, event, project, author = 'team', branch, label }): Wake => {
      const base = { id: asAutomationId(crypto.randomUUID()), text }
      if (cron)
        return { ...base, on: { kind: 'schedule', cron, tz: tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone } }
      if (event?.startsWith('chat-') || event?.startsWith('script-') || event?.startsWith('factory-'))
        return { ...base, on: { kind: 'duckdock', event: event as Extract<Wake['on'], { kind: 'duckdock' }>['event'] } }
      if (!project) throw new HostError('refused', `${event} needs the name of a project`)
      return {
        ...{ ...base, project: named(project, among).id },
        on: {
          kind: 'forge',
          event: event as Extract<Wake['on'], { kind: 'forge' }>['event'],
          author,
          ...(branch && { branch }),
          ...(label && { label }),
        },
      }
    })
    return parse(wakes, made, 'wakes') // a time that never comes would stop every automation of the host
  }

  // The worktree of a task that left nothing in it goes a day after its end. A called bot reads in the human's own.
  async function tidyTasks() {
    for (const s of db.list())
      if (
        s.helper
        && s.parent
        && s.status === 'idle'
        && s.workspace.mode === 'worktree'
        && !s.workspace.archivedAt
        && (s.activeAt ?? s.createdAt) < Date.now() - DAY
        && !db.sessionOpts(s.id).call
      )
        await tidy(o, s).catch(() => {}) // the next sweep takes it
  }

  const handlers = {
    'helper.list'(): Result<'helper.list'> {
      const list = helpers.handlers['helper.list'](),
        talks = new Map(db.list().flatMap((s) => (s.talk && s.helper && !shelved(s) ? [[s.helper, s.id]] : [])))
      const state = Object.fromEntries(
        Object.entries(list.state ?? {}).map(([id, x]) => {
          const at = talks.get(id as HelperId)
          return [id, { ...x, ...(at && { talk: at }) }]
        }),
      )
      return { ...list, state, bots: {} }
    },
    'helper.put'(p: Params<'helper.put'>): Result<'helper.put'> {
      const { id } = p.helper,
        old = helpers.get(id),
        r = helpers.handlers['helper.put'](p),
        at = helpers.state(id)
      if (at.ask) helpers.setState(id, { ...at, ask: { ...at.ask, helper: keepPick(at.ask.helper, old, p.helper) } })
      moved(id)
      return r
    },
    'helper.remove'(p: Params<'helper.remove'>): Result<'helper.remove'> {
      helpers.handlers['helper.remove'](p)
      const s = talkOf(p.id)
      if (s)
        for (const x of [s, ...tasksOf(s.id)])
          if (midTurn(x.status)) void sessions.interrupt({ session: x.id }).catch(() => {})
      o.changed()
      return {}
    },
    async 'helper.new'({ helper, ready }: Params<'helper.new'>): Promise<Result<'helper.new'>> {
      if (!helpers.on()) must(helper.id)
      if (helpers.has(helper.id)) throw new HostError('refused', 'this bot is here already')
      helpers.setState(helper.id, {
        ...{ draft: true, wakes: [] },
        ...(ready && { ask: { at: Date.now(), helper, wakes: [] } }),
      })
      helpers.handlers['helper.put']({ helper })
      return talk(helper.id).catch((e: Error) => {
        helpers.handlers['helper.remove']({ id: helper.id }) // nobody saw it
        throw e
      })
    },
    'helper.talk': ({ id, anew }: Params<'helper.talk'>): Promise<Result<'helper.talk'>> => talk(id, anew),
    async 'helper.decide'({ id, at, helper }: Params<'helper.decide'>): Promise<Result<'helper.decide'>> {
      must(id)
      const { ask, ...was } = helpers.state(id)
      if (!ask || ask.at !== at) throw new HostError('stale', 'the bot asks for something else now')
      if (!helper) helpers.setState(id, was)
      else {
        if (helper.id !== id) throw new HostError('refused', 'another bot')
        helpers.handlers['helper.put']({ helper }) // first: it may refuse the name
        const { draft: _, ...live } = was
        helpers.setState(id, { ...live, wakes: ask.wakes })
      }
      moved(id)
      return {}
    },
    'helper.quiet'({ id, quiet }: Params<'helper.quiet'>): Result<'helper.quiet'> {
      must(id)
      const { quiet: _, ...x } = helpers.state(id)
      helpers.setState(id, { ...x, ...(quiet && { quiet: true as const }) })
      o.changed()
      return {}
    },
    async 'helper.call'({ id, session, text }: Params<'helper.call'>): Promise<Result<'helper.call'>> {
      const x = must(id),
        at = db.get(session)
      if (!at || shelved(at)) throw new HostError('absent', `no session ${session}`)
      if (!callsBots(at)) throw new HostError('refused', 'a bot is called in a chat of yours')
      const may = helpers.free(id, at.workspace.projectId)
      if (may === 'spent') throw new HostError('refused', `${x.name} has spent its limit of the day`)
      if (typeof may === 'string') throw new HostError('refused', `${x.name} does not work in this project`)
      const t = await talk(id)
      room(t)
      return sessions.botCall({ talk: t, at, helper: x, text }, o.checkModel)
    },
    'helper.agent_ask'({ token, wakes, ...p }: Params<'helper.agent_ask'>): Result<'helper.agent_ask'> {
      const { s, x } = caller(token)
      if (!s.talk) throw new HostError('refused', 'a bot asks for a change in its own conversation')
      const all = projects(),
        state = helpers.state(x.id)
      const { projects: were, ...rest } = x,
        where = p.projects ? p.projects.map((n) => named(n, all).id) : were
      const helper: Helper = {
        ...rest,
        ...(p.name && { name: p.name }),
        ...(p.task && { prompt: p.task }),
        // none by its word: every project; none left of those it had: still nowhere
        ...(where && (where.length || !p.projects) && { projects: [...new Set(where)] }),
        ...(p.permission && { permission: p.permission }),
        ...(p.maxUsd && { maxUsd: p.maxUsd }),
      }
      fitHelper(helper, helpers.all(), (y: ProjectId) => !!db.project(y))
      const ask = {
        ...{ at: Date.now(), helper },
        wakes: wakes
          ? askedWakes(
              wakes,
              all.filter((y) => worksIn(helper, y.id)),
            )
          : state.wakes,
      }
      helpers.setState(x.id, { ...state, ask })
      o.changed()
      return {}
    },
    async 'helper.agent_task'({
      token,
      where,
      title,
      prompt,
    }: Params<'helper.agent_task'>): Promise<Result<'helper.agent_task'>> {
      const { s, x } = caller(token)
      // else a stranger's words would go on in a task that writes to the bot's memory
      if (db.sessionOpts(s.id).memory?.read)
        throw new HostError('refused', 'an event of GitHub or GitLab started this chat: it starts no task')
      const p = named(where, projectsOf(x))
      const refused = () => {
        const may = helpers.free(x.id, p.id)
        if (may === 'spent') throw new HostError('refused', 'you have spent your limit of the day')
        if (typeof may === 'string') throw new HostError('refused', 'the human has not started you yet')
      }
      refused()
      const t = s.talk ? s : await talk(x.id)
      room(t)
      const w = await placeIn(p, title)
      try {
        refused() // the worktree's setup took a while
        return await sessions.bear({ talk: t, workspace: w.id, helper: x, title, text: prompt }, o.checkModel)
      } catch (e) {
        if (p.git) await sessions.workspaceRemove({ id: w.id, undoImport: true, force: true }).catch(() => {})
        throw e
      }
    },
  }

  return {
    talk,
    talkOf,
    tasksOf,
    handlers,
    // The conversation of a removed bot goes away with a day's delay: the human may bring the bot back.
    sweep() {
      for (const s of db.list())
        if (
          s.talk
          && !shelved(s)
          && !(s.helper && helpers.has(s.helper))
          && (s.activeAt ?? s.createdAt) < Date.now() - DAY
        )
          void sessions.archive({ session: s.id }).catch(() => {}) // the next sweep takes it
      void tidyTasks()
    },
    onSession(s: Session) {
      if (s.talk && s.helper && unfit.has(s.helper) && settled(s.status)) fit(s.helper)
    },
    // A bot's times and events, as the automations that run them. A forge's words are not the human's: they go to a task
    // that changes no memory, never into the talk. The rest goes into the talk.
    woken(): Woken[] {
      return helpers.all().flatMap((x) => {
        const { draft, wakes } = helpers.state(x.id)
        if (draft) return []
        const own: AutomationPlace[] = [{ kind: 'own' }],
          t = wakes.length ? talkOf(x.id) : undefined
        if (wakes.length && !t) void talk(x.id).catch(() => {}) // the human put it away: the next look finds a new one
        return wakes.flatMap(({ id, text, on, project }): Woken[] => {
          const base = { id: id as AutomationId, name: x.name, on: true, sources: [on], bot: x.id },
            hosts = { kind: 'all' as const }
          if (on.kind === 'forge') {
            const p = project && db.project(project),
              origin = p && worksIn(x, p.id) && o.settings.approvedOrigin(p)
            if (!origin) return []
            // the agent and the rights are the bot's own (automation-actions.ts)
            return [
              {
                ...{ ...base, hosts, places: [{ kind: 'repo', origin }] },
                action: { kind: 'chat', prompt: text, agent: 'claude', permission: x.permission, helper: x.id },
              },
            ]
          }
          if (!t) return []
          const places: AutomationPlace[] =
            on.kind === 'schedule' ? own : projectsOf(x).map((p) => ({ kind: 'folder', path: p.path }))
          return [{ ...base, hosts, places, action: { kind: 'send', session: t.id, text } }]
        })
      })
    },
  }
}
export type BotChats = ReturnType<typeof createBotChats>
