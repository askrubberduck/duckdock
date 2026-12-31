// A chat's start: session.create (a plan's hand-off, a fork's chat), session.import and its ids and handles.
import { AGENT_TRAITS, boxCheck, boxDefault, boxSet, traitsOf } from '../../agents.ts'
import { defaultNamed } from '../../lib/ducks.ts'
import type { checkImages } from '../../node/images.ts'
import { checkSessionOpts } from '../../node/settings-layers.ts'
import {
  HostError,
  agentOffText,
  implementPlan,
  planOf,
  planOn,
  type Adapter,
  type AgentEvent,
  type AgentId,
  type Params,
  type Session,
  type SessionId,
  type WorkspaceId,
  titleOf,
  sandboxOf,
} from '../../protocol.ts'
import { MAX_SEND } from '../../schema/params/params.ts'
import { type ChatMemory, newSessionId } from '../db.ts'
import type { createAsks } from './asks.ts'
import type { checkFiles } from './attachments.ts'
import type { createHandles } from './handles.ts'
import type { Live } from './live.ts'
import type { Check, Ctx, Deps, Via } from './sessions.ts'
import { ordinaryTitleMessage, type createSessionTitles } from './titles.ts'

// What creating a chat needs of createTurns' own closure: its live chats, events, titles, handles and its calls.
type Port = Pick<ReturnType<typeof createHandles>, 'handleIn' | 'fromHub' | 'heldIn' | 'syncHandle'>
  & Pick<ReturnType<typeof createSessionTitles>, 'firstTitle'> & {
    lives: Map<SessionId, Live>
    live: (id: SessionId) => Live
    append: (id: SessionId, e: AgentEvent) => unknown
    liveSession: (id: SessionId) => Session
    syncTodos: (id: SessionId) => boolean
    adapterFor: (s: Session) => Promise<Adapter>
    attachmentsOf: (
      p: Pick<Params<'session.send'>, 'images' | 'files'>,
    ) => [ReturnType<typeof checkImages>, ReturnType<typeof checkFiles>]
    turns: {
      send(p: Params<'session.send'>, via?: Via): Promise<{}>
      remove(p: Params<'session.remove'>): Promise<{}>
      restore(p: Params<'session.restore'>): Session
      pending(id: SessionId): ReturnType<ReturnType<typeof createAsks>['api']['pending']>
    }
  }

export function createStarts(cx: Deps, mods: () => Ctx, t: Port) {
  const { db, settings, helpers, must, redact, broadcast } = cx
  const { lives, live, append, liveSession, syncTodos, adapterFor, attachmentsOf, firstTitle, turns } = t
  const { handleIn, fromHub, heldIn, syncHandle } = t
  // A plan's hand-off (session.create handed) only while the source's plan waits: a retry, or one whose approve was lost,
  // runs no plan twice. A decided plan's (again) runs again by the human's choice, never while it still waits: its
  // answer could run it too.
  const planCheck = (id: SessionId, { plan, again }: { plan: string; again?: true }) => {
    const s = liveSession(id)
    if (turns.pending(id).some((a) => planOf(a) === plan) === !!again)
      // as the client was given it
      throw new HostError(
        'stale',
        again
          ? `chat ${s.title} still waits for this plan's answer`
          : `chat ${s.title} has no plan waiting to hand off`,
      )
    return s
  }
  function newId() {
    let id: SessionId
    do id = newSessionId()
    // a removed chat's id stays its own: the links to it name it
    while (
      db.has(id)
      || db.isGone(id)
      || lives.has(id)
      || db.list().some((s) => s.handle === id || s.aliases?.includes(id))
    )
    live(id) // reserve while create awaits git
    return id
  }

  async function insert(
    id: SessionId,
    agent: AgentId,
    permission: Session['permission'],
    workspace: WorkspaceId,
    title: string,
    agentSessionId: string | null,
    opts?: object,
  ) {
    let w = db.workspace(workspace)!
    const got = await fromHub(w.projectId, { chat: id, ws: w.name, key: handleIn(w.projectId, w.name), aliases: [] })
    w = mods().liveWs(workspace) // still there after the hub's answer
    // the hub's, unless this host took it meanwhile (a concurrent start, a post's name): then a local one, sent after
    const handle = got && !heldIn(w.projectId).has(got) ? got : handleIn(w.projectId, w.name)
    db.insert(
      { id, agent, agentSessionId, status: 'idle', permission, title, createdAt: Date.now(), handle },
      workspace,
      opts,
    )
    if (got && got !== handle) void syncHandle(id)
    const s = must(id)
    broadcast('session', s)
    if (!s.parent) mods().boardChat(s, 'hatch')
    return s
  }

  const api = {
    // check: as configure's. link: a plan's hand-off's and fork's; factory: the line's, kept in the chat's own row (its
    // tracker writes are refused, trackers/trackers.ts), so it goes with the chat and its id reused later is a new chat.
    async create(
      p: Params<'session.create'>,
      check: Check = () => {},
      link?: {
        handoffFrom?: SessionId
        title?: string
        factory?: boolean
        factoryKey?: string
        reviewer?: boolean
        automation?: boolean
        memory?: ChatMemory
        startedBy?: SessionId
        reviewOf?: SessionId
        itemReviewOf?: SessionId
        parent?: SessionId
        readOnly?: boolean
        aside?: boolean
        history?: boolean
        as?: string
        alone?: boolean
        talk?: boolean
        call?: { chat: SessionId; id: string }
      },
    ) {
      if (!settings.agentOn(p.agent)) throw new HostError('refused', agentOffText(p.agent))
      const w = mods().liveWs(p.workspace)
      // its talk costs nothing till someone writes there, and is in no project
      const helper = !p.helper
        ? undefined
        : link?.talk
          ? (helpers.get(p.helper) ?? 'helper')
          : helpers.free(p.helper, w.projectId)
      if (helper === 'bots') throw new HostError('refused', 'the helpers are off: turn them on in Labs')
      if (helper === 'helper') throw new HostError('absent', 'this helper does not work here')
      if (helper === 'spent') throw new HostError('refused', 'this helper has spent its limit of the day')
      // a plan's hand-off; its chat on another host (title) is not here to check or link
      const { handed } = p,
        src = p.from && handed && handed.title === undefined ? planCheck(p.from, handed) : undefined // checked before the chat is made
      const box =
        p.box ?? (link ? undefined : ((src && sandboxOf(db.sessionOpts(src.id).box).box) ?? boxDefault(!!cx.pool())))
      boxCheck(p.agent, box)
      const { plan, ...opts } = checkSessionOpts(p)
      if (plan && !traitsOf(p.agent).plan) throw new Error(`${p.agent} has no plan mode`)
      if (plan ?? (traitsOf(p.agent).plan === true && planOn(settings.effective(w.projectId).plan)))
        Object.assign(opts, { plan: true })
      const { model, effort, fast, options } = settings.spawn(p.agent, w.projectId, opts) // fail now, naming a missing secret, rather than on first send
      await check(p.agent, w.projectId, model, effort, fast, options)
      mods().liveWs(p.workspace) // still there after a check that listed the agent's models
      if (src && handed) planCheck(src.id, handed) // the source too
      const [pics, docs] = attachmentsOf(p)
      const comment = handed && p.prompt?.trim(),
        text = handed ? [implementPlan(handed.plan), comment].filter(Boolean).join('\n\n') : (p.prompt ?? '')
      if (handed && text.length > MAX_SEND)
        throw new Error(`message too long (${text.length} characters, at most ${MAX_SEND})`)
      if ((pics.length || docs.length) && text.startsWith('/'))
        throw new Error('a slash command takes no images or files') // as send would, after the chat was made
      const id = newId()
      const permission = p.permission ?? helper?.permission ?? settings.defaultPermission(p.agent, w.projectId)
      await insert(id, p.agent, permission, w.id, link?.title ?? w.name, null, {
        ...opts,
        ...(!link && settings.keepWarm(p.agent) && { keepWarm: true }),
        ...((src || link?.handoffFrom) && { handoffFrom: src?.id ?? link?.handoffFrom }),
        ...(link?.factoryKey && { factoryKey: link.factoryKey }),
        ...(link?.factory && { factory: true }),
        ...(link?.reviewer && { reviewer: true }),
        ...(link?.automation && { automation: true }),
        ...(helper && { helper: helper.id, memory: { owner: { kind: 'helper', id: helper.id } } }),
        ...(link?.memory && { memory: link.memory }),
        ...(link?.startedBy && { startedBy: link.startedBy }),
        ...(link?.reviewOf && { reviewOf: link.reviewOf }),
        ...(link?.itemReviewOf && { itemReviewOf: link.itemReviewOf }),
        ...(link?.parent && { parent: link.parent }),
        ...(link?.readOnly && { readOnly: true }),
        ...(link?.aside && { aside: true }),
        ...(link?.history && { history: true }),
        ...(link?.as && { as: link.as }),
        ...(link?.alone && { alone: true }),
        ...(link?.talk && { talk: true }),
        ...(link?.call && { call: link.call }),
        ...(boxSet(box) && { box }),
      }) // send titles it
      mods().boxPicked(box)
      if (link?.alone || link?.talk) db.setFeedOff(id, true)
      // A fork's or handoff's chat comes titled, so send's retitle skips it: it labels the workspace as retitle would,
      // unless its source was untitled (still named as its workspace).
      const from = link?.handoffFrom ? db.get(link.handoffFrom) : undefined
      if (link?.title && from && from.title !== from.workspace.name && !w.label && defaultNamed(w))
        (db.setLabel(w.id, link.title), mods().wsChanged(w.id))
      // the bytes read above, inline: a blob is read once
      const images = pics.map((x) => ({
        mime: x.mime,
        data: x.buf.toString('base64'),
        ...(x.name && { name: x.name }),
        ...(x.n && { n: x.n }),
      }))
      const files = docs.map((x) => ({ name: x.name, data: x.buf.toString('base64'), ...(x.n && { n: x.n }) }))
      if (text || images.length || files.length)
        try {
          await turns.send(
            { session: id, text, ...(images.length && { images }), ...(files.length && { files }) },
            handed
              ? {
                  handed: {
                    planFrom: p.from,
                    ...(handed.title && { planTitle: handed.title }),
                    ...(comment && { planComment: comment }),
                  },
                }
              : {},
          )
        } catch (e) {
          if (handed) await turns.remove({ session: id }).catch(() => {}) // e is the one to tell; the plan still waits: a second try makes the one chat
          throw e
        }
      if (src && db.has(src.id) && !handed?.again) append(src.id, { type: 'handoff', to: id, agent: p.agent }) // a decided plan's source goes on
      return must(id)
    },
    async import(p: Params<'session.import'>) {
      // An archived chat's transcript (workspace.history lists it): that chat comes back, its events with it.
      const archived = db
        .list()
        .find((s) => s.archivedAt && s.agent === p.agent && s.agentSessionId === p.agentSessionId)
      if (archived) return turns.restore({ session: archived.id })
      const { agentSession } = await import('../../adapters/import.ts')
      const o = settings.listEnv(p.agent) // the host layers: there is no project yet
      const found = await agentSession(p.agent, p.agentSessionId, o).catch((e: Error) => {
        throw new Error(redact(e.message, o.secrets))
      })
      if (!found) throw new Error(`${p.agent} session ${p.agentSessionId} not found`)
      const history = found.events
      const canAutoTitle = AGENT_TRAITS[p.agent].autoTitle
      const into = p.workspace === undefined ? null : mods().liveWs(p.workspace)
      const proj = into ? mods().mustProject(into.projectId) : await mods().addProject(found.cwd)
      const w = mods().liveWs((into ?? (await mods().folderWs(proj.id))).id)
      const id = newId()
      const s = await insert(
        id,
        p.agent,
        p.permission ?? settings.defaultPermission(p.agent, proj.id),
        w.id,
        canAutoTitle ? w.name : `${p.agent} ${p.agentSessionId.slice(0, 8)}`,
        p.agentSessionId,
      )
      // Stored as the agent's live output is (append redacts and caps), with the secrets it will start with; a
      // failing lookup fails adapterFor below, as for any chat, and the stored secrets still apply.
      try {
        live(id).secrets = settings.spawn(p.agent, proj.id, {}).secrets
      } catch {}
      if (history instanceof Error)
        append(id, {
          type: 'error',
          message: `could not read the ${p.agent} session's history: ${redact(history.message, o.secrets)}`,
        })
      else for (const e of history) append(id, e)
      if (syncTodos(id)) broadcast('session', must(id))
      // The agent's own name for it; else titled as a send would title it, from its first message.
      const secrets = live(id).secrets
      const named = found.title && titleOf(redact(found.title, secrets))
      const first = !named && !(history instanceof Error) && history.find(ordinaryTitleMessage)
      if (first && canAutoTitle) firstTitle(id, first.text, secrets, false)
      else {
        const title = named || (first && titleOf(redact(first.text, secrets)))
        if (title) {
          db.setTitle(id, title)
          broadcast('session', must(id))
        }
      }
      await adapterFor(s)
      return must(id)
    },
  }
  return { api, newId }
}
