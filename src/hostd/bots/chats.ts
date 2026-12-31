// A bot's one conversation with the human (its talk): a chat in a folder of the bot's own, whose subchats are the bot's
// tasks in projects. Here: how a talk and a task start, what the bot's agent may ask for, and a call of a bot in a chat.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { Duration } from '../../lib/time.ts'
import {
  atGate,
  type AutomationId,
  type Automation,
  fitHelper,
  type Helper,
  type HelperId,
  type HelperRules,
  HostError,
  callsBots,
  MAX_TASKS,
  midTurn,
  type Params,
  type Place,
  type ProjectId,
  type Result,
  type Session,
  type SessionId,
  takesWip,
  askingPermission,
  settled,
  shelved,
  hasJob,
  type Wake,
  keepPick,
  LOOK_MINUTES,
  worksIn,
  sandboxOf,
} from '../../protocol.ts'
import { asAutomationId } from '../../protocol/ids.ts'
import { wakes } from '../../schema/params/helper.ts'
import { parse } from '../../schema/settings.ts'
import { tidy } from '../automation/chats.ts'
import { nextTimes } from '../automation/policy.ts'
import type { Db } from '../db.ts'
import type { BotTask } from '../factory/gate.ts'
import type { BotRetry } from '../factory/human.ts'
import type { Check, Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'
import type { createHelpers } from './helpers.ts'
import type { createJournal } from './journal.ts'

// An automation that hostd makes of a bot's time or event: it is on no list of the human's.
export type Woken = Automation & { bot?: HelperId }

type Row = ReturnType<Db['projects']>[number]
type Journal = ReturnType<typeof createJournal>
const TIMES = 100 // of a cron expression that a bot gives, checked for how close they are
export function createBotChats(o: {
  db: Db
  home: string
  settings: Settings
  sessions: Sessions
  helpers: ReturnType<typeof createHelpers>
  checkModel: Check
  changed: () => void // a bot, its talk or its card
  did: Journal['did']
  once: Journal['once']
  // The factory: whether a project has one, a bot's task for it, and what this bot has on it that has not ended.
  line: {
    has: (id: ProjectId) => boolean
    put: (t: BotTask) => { key: string; at: Place }
    of: (id: HelperId) => { key: string; at: Place }[]
    retry: (p: BotRetry) => Promise<{ key: string; at: Place }>
  }
}) {
  const { db, sessions, helpers } = o
  const must = (id: HelperId) => {
    if (!helpers.on()) throw new HostError('refused', 'the helpers are off: turn them on in Labs')
    const x = helpers.get(id)
    if (!x) throw new HostError('absent', `no helper ${id} on this host`)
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
      const { agent, model, effort, fast } = x,
        permission = askingPermission(x.permission)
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
    const { agent, model = null, effort = null, fast = null } = x,
      permission = askingPermission(x.permission),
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
      throw new HostError('refused', `${MAX_TASKS} tasks of this helper work already: wait for one to end`)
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
    if (!s?.helper) throw new HostError('refused', "only a helper's chat has this tool")
    return { s, x: must(s.helper) }
  }
  // The bot of the chat s starts work in p now, with the rights that it has there; else refused.
  function starts(s: Session, x: Helper, p: Row) {
    // else a stranger's words would go on in a task that writes to the bot's memory
    if (db.sessionOpts(s.id).memory?.read)
      throw new HostError('refused', 'an event of GitHub or GitLab started this chat: it starts no task')
    const may = helpers.free(x.id, p.id)
    if (may === 'spent' || helpers.stopped(x.id, db.lastEvent(s.id, 'user')))
      throw new HostError('refused', 'you have spent your limit of the day')
    if (typeof may === 'string')
      throw new HostError('refused', 'you have no job yet: tell the human one with bot_change, and wait for their yes')
    return may
  }
  function askedWakes(asked: NonNullable<Params<'helper.agent_ask'>['wakes']>, among: readonly Row[]): Wake[] {
    const made = asked.map(({ text, cron, tz, event, project, author = 'team', branch, label }): Wake => {
      const base = { id: asAutomationId(crypto.randomUUID()), text }
      if (cron)
        return { ...base, on: { kind: 'schedule', cron, tz: tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone } }
      if (!project) throw new HostError('refused', `${event} needs the name of a project`)
      return {
        ...{ ...base, project: named(project, among).id },
        on: {
          kind: 'forge',
          event: event!,
          author,
          ...(branch && { branch }),
          ...(label && { label }),
        },
      }
    })
    const all = parse(wakes, made, 'wakes') // a time that never comes would stop every automation of the host
    for (const { on } of all) {
      const times = on.kind === 'schedule' ? nextTimes(on, Date.now(), TIMES) : []
      if (times.some((t, i) => i && t - times[i - 1]! < LOOK_MINUTES.least * Duration.Minute))
        throw new HostError('refused', `an exact time comes at most each ${LOOK_MINUTES.least} minutes`)
    }
    return all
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
        && (s.activeAt ?? s.createdAt) < Date.now() - Duration.Day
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
          if (midTurn(x.status) || db.alarm(x.id)) void sessions.interrupt({ session: x.id }).catch(() => {})
      o.changed()
      return {}
    },
    async 'helper.new'({ helper }: Params<'helper.new'>): Promise<Result<'helper.new'>> {
      if (!helpers.on()) must(helper.id)
      if (helpers.has(helper.id)) throw new HostError('refused', 'this helper is here already')
      helpers.handlers['helper.put']({ helper })
      return talk(helper.id).catch((e: Error) => {
        helpers.handlers['helper.remove']({ id: helper.id }) // nobody saw it
        throw e
      })
    },
    'helper.talk': ({ id, anew }: Params<'helper.talk'>): Promise<Result<'helper.talk'>> => talk(id, anew),
    async 'helper.decide'({ id, at, helper, rules }: Params<'helper.decide'>): Promise<Result<'helper.decide'>> {
      must(id)
      const { ask, ...was } = helpers.state(id)
      if (!ask || ask.at !== at) throw new HostError('stale', 'the helper asks for something else now')
      if (!helper) helpers.setState(id, was)
      else {
        if (helper.id !== id) throw new HostError('refused', 'another helper')
        // A yes to merges is to that right alone: the human may have changed the bot since the card came.
        if (!ask.merged) helpers.handlers['helper.put']({ helper }) // first: it may refuse the name
        // one that had no job looks at once then (bots/look.ts), and begins
        const { may: asked, asks, ...own } = ask.rules ?? {},
          may = ask.merged ? [...new Set([...(was.may ?? []), 'merge-small' as const])] : asked
        helpers.setState(id, {
          ...{ ...was, ...own },
          // before 0.18.0 a client's card did not show these two: what it did not show is not given
          ...(may && rules && { may }),
          ...(asks && (rules || !was.asks?.some((y) => !asks.includes(y))) && { asks }),
        })
      }
      if (helper) moved(id)
      else o.changed()
      return {}
    },
    'helper.set'({ id, off, quiet, every }: Params<'helper.set'>): Result<'helper.set'> {
      must(id)
      const { off: wasOff, quiet: wasQuiet, ...x } = helpers.state(id)
      helpers.setState(id, {
        ...{ ...x, every: every ?? x.every },
        ...((off ?? wasOff) && { off: true as const }),
        ...((quiet ?? wasQuiet) && { quiet: true as const }),
      })
      moved(id) // its words name both
      return {}
    },
    async 'helper.call'({ id, session, text }: Params<'helper.call'>): Promise<Result<'helper.call'>> {
      const x = must(id),
        at = db.get(session)
      if (!at || shelved(at)) throw new HostError('absent', `no session ${session}`)
      if (!callsBots(at)) throw new HostError('refused', 'a helper is called in a chat of yours')
      const may = helpers.free(id, at.workspace.projectId)
      if (may === 'spent') throw new HostError('refused', `${x.name} has spent its limit of the day`)
      if (typeof may === 'string') throw new HostError('refused', `${x.name} does not work in this project`)
      const t = await talk(id)
      room(t)
      return sessions.botCall({ talk: t, at, helper: may, text }, o.checkModel)
    },
    // How it works by itself is its own to set, and so is what it leaves to the human. More than that waits for them,
    // and so does all that a new bot makes of their words: it begins on their yes.
    'helper.agent_ask'({
      token,
      wakes,
      every,
      on,
      may,
      asks,
      needs,
      ...p
    }: Params<'helper.agent_ask'>): Result<'helper.agent_ask'> {
      const { s, x } = caller(token)
      if (!s.talk) throw new HostError('refused', 'a helper asks for a change in its own conversation')
      const all = projects(),
        { ask, ...was } = helpers.state(x.id),
        first = !hasJob(x)
      // hostd asked for it, after eight merges: a card of the bot's own would lose it
      const free = () => {
        if (ask?.merged)
          throw new HostError('refused', 'the human first answers the card about your merges: ask for this later')
      }
      if (needs) {
        free()
        if ([wakes, every, on, may, asks, ...Object.values(p)].some((y) => y !== undefined))
          throw new HostError('refused', 'give needs alone')
        if (first) throw new HostError('refused', 'tell the human your job first, with name and task')
        helpers.setState(x.id, { ...was, ask: { at: Date.now(), helper: x, needs } })
        o.changed()
        return { asks: true }
      }
      const from = (first && ask?.helper) || x // a correction goes on from what the card says
      const picked = p.projects && new Set(p.projects.map((n) => named(n, all).id)),
        same = picked && from.projects?.length === picked.size && from.projects.every((y) => picked.has(y))
      const asked = p.permission && askingPermission(p.permission)
      const helper: Helper = {
        ...from, // first: the order of its keys is what tells a change below
        ...(p.name && { name: p.name.trim() }),
        ...(p.task && { prompt: p.task.trim() }),
        // none by its word: every project
        ...(picked && !same && { projects: picked.size ? [...picked] : undefined }),
        // bypass is auto to a bot: such a change asks for nothing
        ...(asked && asked !== askingPermission(from.permission) && { permission: asked }),
        ...(p.maxUsd && { maxUsd: p.maxUsd }),
      }
      fitHelper(helper, helpers.all(), (y: ProjectId) => !!db.project(y))
      const own: Partial<HelperRules> = {
        ...(every && { every }),
        ...(on && { on: [...new Set(on)] }),
        ...(wakes && {
          wakes: askedWakes(
            wakes,
            all.filter((y) => worksIn(first ? helper : x, y.id)),
          ),
        }),
      }
      if (first) {
        if (!hasJob(helper)) throw new HostError('refused', 'give your job: task')
        const rules = { ...ask?.rules, ...own, ...(may && { may }), ...(asks && { asks }) }
        helpers.setState(x.id, { ...was, ask: { at: Date.now(), helper, rules, first } })
        o.changed()
        return { asks: true }
      }
      // less for itself holds at once, more is the human's to give
      const more = {
        ...(may?.some((y) => !was.may?.includes(y)) && { may }),
        ...(was.asks?.some((y) => asks && !asks.includes(y)) && { asks }),
      }
      const wants = JSON.stringify(helper) !== JSON.stringify(x) || !!more.may || !!more.asks
      if (wants) free()
      helpers.setState(x.id, {
        ...{ ...was, ...own, ...(may && !more.may && { may }), ...(asks && !more.asks && { asks }) },
        ...(wants
          ? { ask: { at: Date.now(), helper, ...((more.may || more.asks) && { rules: more }) } }
          : ask && { ask }),
      })
      if (every || on || wakes || may || asks) moved(x.id)
      else o.changed()
      return { asks: wants }
    },
    async 'helper.agent_task'({
      token,
      where,
      title,
      prompt,
    }: Params<'helper.agent_task'>): Promise<Result<'helper.agent_task'>> {
      const { s, x } = caller(token)
      const p = named(where, projectsOf(x))
      starts(s, x, p)
      const t = s.talk ? s : await talk(x.id)
      room(t)
      const w = await placeIn(p, title)
      try {
        const helper = starts(s, x, p) // the worktree's setup took a while
        const task = await sessions.bear(
          { talk: t, workspace: w.id, helper, title, text: prompt, ...sandboxOf(s.box) },
          o.checkModel,
        )
        o.did(x.id, 'task', task, '')
        return task
      } catch (e) {
        if (p.git) await sessions.workspaceRemove({ id: w.id, undoImport: true, force: true }).catch(() => {})
        throw e
      }
    },
    // hostd holds what goes without the human itself: a big task waits at the gate, and one works at a time, so that the
    // bot's limit of the day stops the next one.
    'helper.agent_build'({ token, where, ...task }: Params<'helper.agent_build'>): Result<'helper.agent_build'> {
      const { s, x } = caller(token),
        p = named(where, projectsOf(x)),
        { off, may } = helpers.state(x.id)
      starts(s, x, p)
      if (off || !may?.includes('build'))
        throw new HostError('refused', 'the human has not given you the factory: start a task with bot_task')
      if (!o.line.has(p.id) || o.settings.unsafe(p.id))
        throw new HostError('refused', `${p.name} has no factory: start a task with bot_task`)
      const on = o.line.of(x.id),
        busy = on.find((i) => i.at === 'queued' || takesWip(i.at))
      if (busy) throw new HostError('refused', `your task ${busy.key} is at work on the factory: wait for it to end`)
      if (on.filter((i) => atGate(i.at)).length >= MAX_TASKS)
        throw new HostError('refused', `${MAX_TASKS} tasks of yours wait for the human already`)
      const made = o.line.put({ ...task, bot: x.id, name: x.name, project: p.id })
      o.did(x.id, 'build', { title: `${made.key} ${task.title}` }, '')
      return made
    },
    // A stopped task of the factory back to work, by the same right as a task of the bot's own. hostd counts: once a
    // run, for all the bots together. The next stop is the human's.
    async 'helper.agent_retry'({
      token,
      where,
      key,
    }: Params<'helper.agent_retry'>): Promise<Result<'helper.agent_retry'>> {
      const { s, x } = caller(token),
        p = named(where, projectsOf(x)),
        { off, may } = helpers.state(x.id)
      starts(s, x, p)
      if (off || !may?.includes('build')) throw new HostError('refused', 'the human has not given you the factory')
      if (!o.line.has(p.id) || o.settings.unsafe(p.id)) throw new HostError('refused', `${p.name} has no factory`)
      const back = await o.line.retry({
        project: p.id,
        key,
        name: x.name,
        once: (run) => o.once(p.id, key.toUpperCase(), run),
      })
      o.did(x.id, 'retry', { title: back.key }, '')
      return back
    },
  }

  return {
    talk,
    talkOf,
    tasksOf,
    projectsOf,
    caller,
    handlers,
    // A messenger was linked or removed: each bot's conversation goes on with words that say so.
    reached() {
      for (const x of helpers.all()) moved(x.id)
    },
    // before 0.18.0: a conversation kept its bot's bypass. One restored from the archive does too.
    held() {
      for (const x of helpers.all()) if (talkOf(x.id)?.permission === 'bypass') fit(x.id)
    },
    // before 0.18.1: a task kept its bot's bypass. At hostd's start alone: later the human may give one more.
    async heldTasks() {
      for (const s of db.list())
        if (s.helper && s.parent && !s.talk && s.permission === 'bypass')
          await sessions
            .configure({ session: s.id, permission: askingPermission('bypass') }, o.checkModel)
            .catch((e: Error) => console.error(`duckdock hostd: bot task ${s.id} stays in bypass: ${e.message}`))
    },
    // The conversation of a removed bot goes away with a day's delay: the human may bring the bot back.
    sweep() {
      this.held()
      for (const s of db.list())
        if (
          s.talk
          && !shelved(s)
          && !(s.helper && helpers.has(s.helper))
          && (s.activeAt ?? s.createdAt) < Date.now() - Duration.Day
        )
          void sessions.archive({ session: s.id }).catch(() => {}) // the next sweep takes it
      void tidyTasks()
    },
    onSession(s: Session) {
      if (s.talk && s.helper && unfit.has(s.helper) && settled(s.status)) fit(s.helper)
    },
    // A bot's exact times and events, as the automations that run them. A forge's words are not the human's: they go to a task
    // that changes no memory, never into the talk. The rest goes into the talk.
    woken(): Woken[] {
      return helpers.all().flatMap((x) => {
        const { off, wakes } = helpers.state(x.id)
        if (!hasJob(x)) return []
        const on = !off && !helpers.broke(x) // it rests: the runs stay, so that a PR finds its chat again
        const t = wakes.length ? talkOf(x.id) : undefined
        if (on && wakes.length && !t) void talk(x.id).catch(() => {}) // the human put it away: the next look finds a new one
        return wakes.flatMap(({ id, text, on: when, project }): Woken[] => {
          const base = { id: id as AutomationId, name: x.name, on, sources: [when], bot: x.id },
            hosts = { kind: 'all' as const }
          if (when.kind === 'forge') {
            const p = project && db.project(project),
              origin = p && worksIn(x, p.id) && o.settings.approvedOrigin(p)
            if (!origin) return []
            // the agent and the rights are the bot's own (automation/actions.ts)
            return [
              {
                ...{ ...base, hosts, places: [{ kind: 'repo', origin }] },
                action: { kind: 'chat', prompt: text, agent: 'claude', permission: x.permission, helper: x.id },
              },
            ]
          }
          if (!t) return []
          return [{ ...base, hosts, places: [{ kind: 'own' }], action: { kind: 'send', session: t.id, text } }]
        })
      })
    },
  }
}
export type BotChats = ReturnType<typeof createBotChats>
