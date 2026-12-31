// A chat's life: created, forked, rewound, imported, renamed, archived, released and removed.

import {
  agentSwitchCheck,
  boxCheck,
  boxDefault,
  boxSet,
  keepWarmCheck,
  keepWarmDefault,
  permissionCheck,
  planning,
  planPicks,
  traitsOf,
} from '../../agents.ts'
import { renamed } from '../../lib/ducks.ts'
import { nativeCmd } from '../../native-cmd.ts'
import {
  canSubchat,
  defaultPermissionOf,
  planOn,
  cleanName,
  implementPlan,
  MAX_MESSAGE,
  HostError,
  agentOffText,
  agentOn,
  midTurn,
  planOf,
  shelved,
  handoffTitle,
  waiting,
} from '../../protocol.ts'
import type { AgentId, ProjectId, Session } from '../../protocol.ts'
import { writerAt } from '../../protocol/handoff.ts'
import { asSessionId } from '../../protocol/ids.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import { rid, session } from './seed.ts'
import type { Board } from './sessions-board.ts'
import { type Core, type Later, liveChat, notReleased } from './sessions-core.ts'
import type { Limits } from './sessions-limits.ts'
import type { Queue } from './sessions-queue.ts'
import type { Send } from './sessions-send.ts'
import type { Turns } from './sessions-turns.ts'
import { notArchived, ofTask } from './workspaces-core.ts'

export function createLifecycle(
  cx: Deps,
  mods: () => Ctx,
  { wb }: Seed,
  c: Core,
  b: Board,
  q: Queue,
  l: Limits,
  t: Turns,
  s: Send,
  later: Later,
) {
  const { hosts, H, ws, emit } = cx
  const { log, reviews, runAsks, find, row, retitle, subchatsOf, heldIn, handleOf } = c
  const { boardChat } = b
  const { clearQueue } = q
  const { clearLimit } = l
  const { modelNow } = t
  const { send } = s
  const { push } = later
  // As hostd's notInTui: the chat or a subchat of it, open in its agent's own TUI.
  const notInTui = (host: string, s: Session, to: 'archive' | 'remove') => {
    const open = (x: Session): boolean =>
      cx.natives.some((y) => y.host === host && y.session === x.id) || subchatsOf(host, x.id).some(open)
    if (open(s))
      throw new HostError('busy', `chat ${s.title} is open in the agent's terminal; pass force to ${to} anyway`)
  }
  // As hostd's: the chat's TUI and its subchats' end, those archived before it too; they are idle then.
  const endTui = (host: string, s: Session) => {
    cx.endNatives(host, [s.id])
    if (s.status === 'released') push(host, s.id, { type: 'status', status: 'idle' })
    for (const c of subchatsOf(host, s.id)) endTui(host, c)
  }
  // An import without a workspace goes to the demo's own, whose project the host can lack.
  const permOf = (host: string, agent: AgentId, project: ProjectId) =>
    defaultPermissionOf(
      mods().dockOf(host),
      mods().hostOf(host),
      agent,
      H(host).projects.find((x) => x.id === project)?.trustMode === 'unsafe',
    )
  const gone: Session[] = [] // removed chats: workspace.history offers them back
  const api = {
    'session.create': (host, p) => {
      if (!agentOn(mods().hostOf(host), p.agent)) throw new HostError('refused', agentOffText(p.agent))
      boxCheck(p.agent, p.box)
      const id = asSessionId(rid())
      const w = ws(host, p.workspace)
      notArchived(w)
      ofTask(w)
      const helper = p.helper && mods().helperAt(host, p.helper, w.projectId)
      // hostd's: the schema's pair and bounds; a plan's hand-off only while the source's plan waits, a decided one's
      // (again) linked unchecked, one from another host (title) neither checked nor linked
      const { handed } = p
      if (!p.from !== !handed) throw new Error('from and handed go together')
      if (handed && (!handed.plan.trim() || (handed.title !== undefined && !handed.title.trim())))
        throw new Error('handed.plan and handed.title must not be empty')
      const src = p.from && handed?.title === undefined ? find(host, p.from).s : undefined
      const asked = src && log.get(src.id)?.find((e) => e.seq === src.planSeq)
      if (src && (planOf(asked?.type === 'approval_request' ? asked : undefined) === handed?.plan) === !!handed?.again)
        throw new HostError(
          'stale',
          handed?.again
            ? `chat ${src.title} still waits for this plan's answer`
            : `chat ${src.title} has no plan waiting to hand off`,
        )
      const comment = handed && p.prompt?.trim(),
        text = handed ? [implementPlan(handed.plan), comment].filter(Boolean).join('\n\n') : (p.prompt ?? '')
      const s = session(id, p.agent, 'idle', w.name, w)
      s.agentSessionId = null
      s.handle = handleOf(host, w)
      if (p.model) s.model = p.model
      if (p.effort) s.effort = p.effort
      if (p.fast) s.fast = true
      const box = p.box ?? boxDefault(cx.call(host, 'box.pool', {}).on)
      if (boxSet(box)) s.box = box
      if (
        p.plan
        ?? (traitsOf(p.agent).plan === true
          && planOn(cx.call(host, 'settings.get', { project: w.projectId }).effective.plan))
      )
        s.plan = true
      if (helper) s.helper = helper.id
      s.permission = p.permission ?? helper?.permission ?? permOf(host, p.agent, w.projectId)
      if (src) s.handoffFrom = src.id
      // hostd's: the agent's setting, for a chat the human starts (a fork's, a review's or a copy's has none)
      if (keepWarmDefault(p.agent, mods().hostOf(host))) s.keepWarm = true
      H(host).sessions.push(s)
      emit(row(host, s))
      boardChat(host, s, 'hatch')
      if (text || p.images?.length || p.files?.length)
        try {
          send(
            host,
            {
              session: id,
              text,
              ...(p.images?.length && { images: p.images }),
              ...(p.files?.length && { files: p.files }),
            },
            handed && {
              planFrom: p.from,
              ...(handed.title && { planTitle: handed.title }),
              ...(comment && { planComment: comment }),
            },
          )
        } catch (e) {
          if (handed) cx.call(host, 'session.remove', { session: id }) // no chat of a failed hand-off stays, as hostd
          throw e
        }
      if (src && !handed?.again) push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      return s
    },
    // Files are not modeled: a new workspace is workspace.create's.
    'session.rewind': (host, p) => {
      const { s } = find(host, p.session)
      notReleased(s)
      if (midTurn(s.status)) throw new Error(`session ${s.id} is working; finish or interrupt the turn first`)
      if (p.seq >= s.lastSeq || !log.get(s.id)?.some((e) => e.seq === p.seq))
        throw new Error(`seq must be an event of session ${s.id} before its last`)
      s.agentSessionId = null
      delete s.context
      clearQueue(host, s)
      push(host, s.id, { type: 'rewound', to: p.seq })
      return s
    },
    'session.fork': (host, p) => {
      const { s: src } = find(host, p.session)
      if (!log.get(src.id)?.some((e) => e.seq === p.seq)) throw new Error(`seq must be an event of session ${src.id}`)
      if (p.sub && p.newWorkspace) throw new Error("a subchat stays in its parent's workspace")
      if (p.sub && !canSubchat(src)) throw new Error('a factory chat or a subchat has no subchats')
      if (p.ask && !p.sub) throw new Error('ask needs sub') // hostd's schema, before anything is made
      const w = p.newWorkspace
        ? cx.call(host, 'workspace.create', { project: src.workspace.projectId, mode: 'worktree' })
        : src.workspace
      const s = cx.call(host, 'session.create', {
        workspace: w.id,
        agent: src.agent,
        permission: src.permission,
        model: src.model,
        effort: src.effort,
        fast: src.fast,
        box: (!p.sub || src.box?.sandbox) && src.box ? src.box : {},
        ...(cx.call(host, 'helper.list', {}).helpers.some((x) => x.id === src.helper) && { helper: src.helper }),
        ...(p.sub && { plan: false }),
      })
      if (p.sub) Object.assign(s, { parent: src.id, readOnly: true, ...(p.ask && { aside: true }) })
      else s.title = src.title.endsWith(' · fork') ? src.title : `${src.title} · fork`
      s.handoffFrom = src.id
      delete s.keepWarm // hostd's fork: none
      log.set(
        s.id,
        log
          .get(src.id)!
          .filter((e) => e.seq <= p.seq)
          .map((e) => ({ ...e, session: s.id })),
      )
      s.lastSeq = p.seq
      const by = writerAt(log.get(src.id)!, p.seq, { agent: src.agent, model: modelNow(host, src.id) })
      push(host, s.id, { type: 'forked', from: src.id, at: p.seq, ...by })
      if (!p.sub) push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      if (p.ask)
        try {
          cx.call(host, 'session.send', { session: s.id, text: p.ask })
        } catch (e) {
          cx.call(host, 'session.remove', { session: s.id }) // no empty aside stays, as hostd
          throw e
        }
      return s
    },
    'workspace.history': (host, p) => {
      const w = ws(host, p.id)
      // a removed chat's, and an archived one's (session.import restores it), as hostd
      const archived = hosts.find((h) => h.name === host)!.sessions.filter((s) => s.archivedAt)
      return [...gone, ...archived]
        .filter((s) => s.workspace.id === w.id && s.agent === p.agent && s.agentSessionId)
        .map((s) => ({
          agent: p.agent,
          agentSessionId: s.agentSessionId!,
          title: s.title,
          at: s.createdAt,
          kind: s.kind,
        }))
    },
    'session.import': (host, p) => {
      const archived = hosts
        .find((h) => h.name === host)!
        .sessions.find((x) => x.archivedAt && x.agent === p.agent && x.agentSessionId === p.agentSessionId)
      if (archived) return (delete archived.archivedAt, delete archived.movedTo, emit(row(host, archived)), archived)
      if (p.workspace) ofTask(ws(host, p.workspace))
      const was = gone.findIndex((x) => x.agentSessionId === p.agentSessionId)
      const s = session(
        rid(),
        p.agent,
        'idle',
        was >= 0 ? gone[was]!.title : `imported ${p.agentSessionId.slice(0, 8)}`,
        p.workspace ? ws(host, p.workspace) : wb,
      )
      if (was >= 0) gone.splice(was, 1)
      s.handle = handleOf(host, s.workspace)
      s.agentSessionId = p.agentSessionId
      s.permission = p.permission ?? permOf(host, p.agent, s.workspace.projectId)
      hosts.find((h) => h.name === host)!.sessions.push(s)
      emit(row(host, s))
      boardChat(host, s, 'hatch')
      setTimeout(
        () => push(host, s.id, { type: 'assistant_text', text: '(imported transcript tail) Done refactoring.' }),
        100,
      )
      return s
    },
    'session.configure': (host, p) => {
      const { s } = find(host, p.session)
      if (s.talk) throw new HostError('refused', "this chat's model and rights are the helper's: helper.put")
      if (p.aside === false) {
        if (Object.keys(p).some((k) => k !== 'session' && k !== 'aside')) throw new Error('aside changes alone')
        delete s.aside
        emit(row(host, s))
        return s
      }
      if (p.keepWarm !== undefined) {
        keepWarmCheck(s.agent, p)
        if (p.keepWarm) s.keepWarm = true
        else delete s.keepWarm
        emit(row(host, s))
        return s
      }
      if (p.box !== undefined) {
        if (Object.keys(p).some((k) => k !== 'session' && k !== 'box')) throw new Error('box changes alone')
        boxCheck(s.agent, p.box)
        if (boxSet(p.box)) s.box = p.box
        else delete s.box
        emit(row(host, s))
        return s
      }
      if (p.permission && !p.agent) permissionCheck(s)
      if (p.agent) agentSwitchCheck({ ...s, resuming: s.limit?.resuming }, p)
      const was = { agent: s.agent, model: modelNow(host, s.id) },
        choice = s.model
      if (p.agent && p.agent !== s.agent) {
        if (!agentOn(mods().hostOf(host), p.agent)) throw new HostError('refused', agentOffText(p.agent))
        boxCheck(p.agent, s.box)
        const plans = s.agentOpen
          ? traitsOf(p.agent).plan === true
            && planOn(cx.call(host, 'settings.get', { project: s.workspace.projectId }).effective.plan) && {
              plan: true,
            }
          : planning(s) && planPicks(p.agent)
        for (const k of ['model', 'effort', 'fast', 'options', 'plan'] as const) delete s[k]
        Object.assign(s, plans)
        if (!traitsOf(p.agent).keepWarm) delete s.keepWarm
        // a started chat keeps its title and its permission, never a wider one
        if (s.agentOpen) {
          s.title = handoffTitle(s, p.agent)
          s.permission = p.permission ?? permOf(host, p.agent, s.workspace.projectId)
        }
        s.agent = p.agent
        s.status = 'idle'
        delete s.context
        clearLimit(s)
        if (!traitsOf(s.agent).remote) delete s.remote // hostd ends the mirror too
      } else if (p.permission) s.permission = p.permission
      for (const k of ['model', 'effort'] as const) {
        if (p[k] === null) delete s[k]
        else if (p[k] !== undefined) s[k] = p[k]
      }
      if (p.fast) s.fast = true
      else if (p.fast !== undefined) delete s.fast
      if (p.plan) s.plan = true
      else if (p.plan !== undefined) delete s.plan
      if (p.readOnly) {
        if (!s.parent) throw new Error('only a subchat is made read-only')
        s.readOnly = true
      } else if (p.readOnly === false) delete s.readOnly
      if (p.options) {
        const o = { ...s.options }
        for (const [k, v] of Object.entries(p.options)) v === null ? delete o[k] : (o[k] = v)
        if (Object.keys(o).length) s.options = o
        else delete s.options
      }
      const moved = s.agent !== was.agent || (s.model !== choice && s.model !== was.model)
      if (moved && !s.agentOpen && log.get(s.id)?.some((e) => e.type === 'user'))
        push(host, s.id, {
          type: 'model_switch',
          from: was,
          to: { agent: s.agent, ...(s.model && { model: s.model }) },
        })
      emit(row(host, s))
      return s
    },
    'session.return': (host, p) => {
      const { s } = find(host, p.session)
      const parent = s.parent && hosts.find((h) => h.name === host)!.sessions.find((x) => x.id === s.parent)
      if (!parent || shelved(parent)) throw new Error(`chat ${s.title} is no subchat`)
      const e = log.get(s.id)?.find((x) => x.seq === p.seq)
      if (e?.type !== 'assistant_text') throw new Error(`no answer ${p.seq} in session ${s.id}`)
      if (e.text.length > MAX_MESSAGE)
        throw new Error(`answer too long (${e.text.length} characters, at most ${MAX_MESSAGE})`)
      const id = crypto.randomUUID()
      const workspace = s.workspace.label ?? s.workspace.name
      push(host, parent.id, {
        type: 'message',
        id,
        from: s.id,
        fromTitle: s.title,
        workspace,
        text: e.text,
        returned: true,
      })
      push(host, s.id, { type: 'message_sent', id, to: parent.id, toTitle: parent.title, text: e.text })
      return {}
    },
    'session.deliver': (host, p) => {
      // the relayed text is logged, no agent runs
      find(host, p.session)
      const m = waiting(log.get(p.session) ?? []).find((e) => p.id === undefined || e.id === p.id)
      if (!m)
        throw new Error(
          p.id === undefined ? `no message waiting in session ${p.session}` : `no pending message ${p.id}`,
        )
      if (p.deliver)
        push(host, p.session, {
          type: 'user',
          text: m.text,
          relay: m.id,
          origin: {
            kind: 'chat',
            from: m.from,
            title: m.fromTitle,
            workspace: m.workspace,
            ...(m.returned && { returned: true as const }),
            body: m.text,
          },
        })
      const r = { type: 'message_resolved', id: m.id, delivered: p.deliver } as const
      push(host, p.session, r)
      if (log.has(m.from)) push(host, m.from, r) // the sender's message_sent follows it, as hostd's
      return {}
    },
    'session.list': (host) => hosts.find((h) => h.name === host)!.sessions,
    'session.rename': (host, p) => {
      const { s } = find(host, p.session)
      if (p.handle !== undefined && p.handle !== s.handle) {
        Object.assign(s, renamed(s, heldIn(host, s.workspace.projectId, s.id), p.handle))
      }
      if (p.title !== undefined) retitle(host, s, cleanName(p.title, 'title'))
      else emit(row(host, s))
      return s
    },
    'session.release': (host, p) => {
      const { s } = find(host, p.session)
      liveChat(s)
      notArchived(s.workspace)
      push(host, p.session, { type: 'status', status: 'released' })
      const id = s.agentSessionId
      return { agentSessionId: id, dir: s.workspace.dir, ...(id && { cmd: nativeCmd(s.agent, id) }) }
    },
    'session.reclaim': (host, p) => {
      const { s } = find(host, p.session)
      liveChat(s)
      cx.endNatives(host, [p.session]) // as hostd: its own TUI ends
      push(host, p.session, { type: 'status', status: 'idle' })
      return {}
    },
    'session.archive': (host, p) => {
      const { s } = find(host, p.session)
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived already`)
      if (!p.force) notInTui(host, s, 'archive')
      if (mods().onLine(s.id)) throw new Error(`chat ${s.title} works for a factory item; resolve the item first`)
      mods().halt(s.id)
      clearQueue(host, s) // before the idle below: it drains nothing
      if (midTurn(s.status)) {
        push(host, s.id, { type: 'error', message: 'stopped: chat archived' })
        push(host, s.id, { type: 'status', status: 'idle' })
      }
      s.archivedAt = Date.now()
      boardChat(host, s, 'gone')
      emit(row(host, s))
      for (const c of subchatsOf(host, s.id))
        if (!c.archivedAt) cx.call(host, 'session.archive', { session: c.id, force: true })
      endTui(host, s)
      return s
    },
    'session.restore': (host, p) => {
      const { s } = find(host, p.session)
      if (!s.archivedAt) throw new Error(`chat ${s.title} is not archived`)
      notArchived(s.workspace)
      const was = s.archivedAt
      delete s.archivedAt
      delete s.movedTo
      emit(row(host, s))
      for (const c of subchatsOf(host, s.id))
        if (c.archivedAt && c.archivedAt >= was && !c.workspace.archivedAt)
          cx.call(host, 'session.restore', { session: c.id }) // as hostd
      return s
    },
    'session.remove': (host, p) => {
      const { h, s } = find(host, p.session)
      if (!p.force) notInTui(host, s, 'remove')
      for (const c of subchatsOf(host, p.session)) cx.call(host, 'session.remove', { session: c.id, force: true }) // as hostd
      cx.endNatives(host, [s.id])
      gone.push(s) // workspace.history lists it again
      if (!s.archivedAt) boardChat(host, s, 'gone')
      h.sessions = h.sessions.filter((s) => s.id !== p.session)
      h.gone = { ...h.gone, [s.id]: { title: s.title, agent: s.agent } }
      log.delete(p.session)
      clearQueue(host, s)
      reviews.delete(p.session)
      for (const k of runAsks) if (k.startsWith(`${p.session}/`)) runAsks.delete(k)
      emit({ type: 'hosts', host, change: { removed: p.session } })
      return {}
    },
  } satisfies Partial<Handlers>
  return { api }
}
