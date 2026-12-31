// App's chat acts: the model and effort, approvals and plans, sending and the sent history, forks, archive, remove,
// Remote.
import type { Dispatch, SetStateAction, RefObject } from 'react'

import { traitsOf } from '../../agents.ts'
import { agentWaits, otherAgent } from '../../client/agents/models.ts'
import { botCalled, callBot } from '../../client/bots/helpers.ts'
import { type BoxPick, withBox } from '../../client/box/box.ts'
import { readBack, takenBack, takeQueued, uploaded } from '../../client/chat/attach.ts'
import { archiveFinished, type ChildRow } from '../../client/chat/child-list.ts'
import { runningSubs } from '../../client/chat/children.ts'
import {
  fromChat,
  type Handoff,
  handoffOf,
  handoffWs,
  startHandoff,
  type HandoffAt,
} from '../../client/chat/handoff.ts'
import { exportChat } from '../../client/chat/markdown.ts'
import { atEnd, withReply } from '../../client/chat/quotes.ts'
import { routeSend } from '../../client/chat/send-route.ts'
import { answerParams, answerPlan, type Answer, type PlanAct } from '../../client/chat/tools.ts'
import { recall, sentTexts } from '../../client/chat/transcript.ts'
import { unlessBusy } from '../../client/force.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { copiedLine, copyHosts } from '../../client/look.ts'
import type { Placed } from '../../client/new-ws.ts'
import { notify, run } from '../../client/notices.ts'
import { configure as configureChat, pickModel } from '../../client/pick.ts'
import { peekModels, unhideSubs } from '../../client/scope.ts'
import {
  btwOf,
  key,
  placeWs,
  lastLive as lastLiveOf,
  msg,
  rows,
  type Key,
  unreadAfter,
  waitingAfter,
  state,
  compactOf,
  canInterrupt,
  ESC_AGAIN,
} from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  type PermissionMode,
  type ProjectId,
  type QueueAction,
  type Session,
  canSubchat,
  midTurn,
  queueHolds,
  type SessionId,
  type WorkspaceId,
} from '../../protocol.ts'
import { fastOf, nextEffort, type Slot } from '../agents/models.tsx'
import type { Row, WsClient } from '../app-types.ts'
import { sendable } from '../chat/attach.tsx'
import type { ForkAt } from '../chat/chat.tsx'
import type { TextBox } from '../chat/chip-text.tsx'
import type { PlanPick } from '../chat/perm-plan.tsx'
import type { ChatState } from '../hooks/use-chat.ts'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { imeKey } from '../keys.ts'
import { undoable } from '../notices.ts'
import type { SetDialog } from '../overlay.ts'
import { setPrefs } from '../prefs.ts'
import { loadout } from '../shared-prefs.ts'
import type { WorkspaceActs } from './workspace.ts'

// What chatActs reads from App.
export type ChatDeps = Pick<WorkspaceState, 'wsRow' | 'cur' | 'project'>
  & Pick<
    ChatState,
    | 'composing'
    | 'at'
    | 'why'
    | 'pickSel'
    | 'pending'
    | 'setText'
    | 'att'
    | 'quotes'
    | 'bang'
    | 'missing'
    | 'offline'
    | 'hostDown'
    | 'sendTip'
    | 'draftFor'
    | 'setDraft'
    | 'draftNow'
    | 'isSending'
    | 'setSending'
    | 'setPendingSend'
    | 'pulseSend'
    | 'handoff'
  > & {
    form: Pick<ChatState, 'setHandoff' | 'att'> // the new-chat form's, a subchat's plan's too
    createWs: WorkspaceActs['createWs']
    pickWs: WorkspaceActs['pickWs']
    setCompose: Dispatch<SetStateAction<boolean>>
    call: WsClient['call']
    copyChat: WsClient['copyChat']
    setDialog: SetDialog
    pickChat: WorkspaceActs['pickChat']
    setSel: Dispatch<SetStateAction<Slot | null>>
    text: string // draftFor's, read as an act runs
    thePlan: string | undefined
    remoteBusy: Set<string>
    setRemoteBusy: Dispatch<SetStateAction<Set<string>>>
    hist: RefObject<{ k?: Key; i: number; draft: string; shown: string }>
    input: RefObject<TextBox | null>
    perm: '' | PermissionMode
    box: BoxPick | null // a new chat's; null: its host's default, which hostd gives it
    plan: PlanPick
    place: Placed // the New workspace screen's (no workspace row)
    setPlace: Dispatch<SetStateAction<Placed>>
  }

let firstEsc: { k: Key; at: number } | null = null // the composer's first Esc of two (stopKey)
export function chatActs(deps: ChatDeps) {
  const configure = (r: Row, m: Slot) =>
    run(
      configureChat(deps.call, r.host.name, r.session, {
        model: m.model || null,
        effort: m.effort || null,
        fast: m.fast || null,
      }),
    )
  // A model picked for a running chat; the new chat of one that keeps its agent (pickModel) is opened.
  const switchModel = (r: Row, s: Slot) =>
    void run(
      pickModel(deps.call, r.host, r.session, s, state.events.get(r.key)).then(
        (n) => n && deps.pickChat(r.host.name, n),
      ),
    )
  // ^⌘1…8: a loadout slot this host can run.
  function pickSlot(i: number) {
    const s = loadout()[i]
    if (!s || deps.why(s)) return
    if (deps.composing) return deps.setSel(s)
    const r = deps.cur
    if (!r || (s.agent !== r.session.agent && agentWaits(otherAgent(r.session)))) return // the menu says why
    switchModel(r, s)
  }
  function cycleEffort() {
    const r = deps.composing ? null : deps.cur
    const m = r ? chatSel(r) : deps.pickSel
    const host = r?.host.name ?? deps.wsRow?.host.name
    if (!host) return
    const list = peekModels(host, m.agent, deps.project?.id)?.models
    const info = list?.find((x) => (m.model ? x.id === m.model : x.isDefault))
    if (!info?.efforts.length) return
    const next = { ...m, effort: nextEffort(info.efforts, m.effort ?? '') || undefined }
    if (r) void configure(r, next)
    else deps.setSel(next)
  }
  // A chat of cur's host by id (a handoff's other end); a removed one by its last name, no open.
  const chatLink = (id: string) => {
    const { cur } = deps
    const r = cur && rows().find((x) => x.key === key(cur.host.name, id))
    return r
      ? {
          title: r.session.title || id,
          agent: r.session.agent,
          status: r.session.status,
          open: () => deps.pickChat(r.host.name, r.session),
        }
      : { title: id, ...(cur && chatNamed(cur.host, id)) }
  }
  const approve = (d: Answer, id = deps.pending?.id) =>
    deps.cur
    && id
    && deps.cur.host.connected
    && run(deps.call(deps.cur.host.name, 'session.approve', { session: deps.cur.session.id, id, ...answerParams(d) }))
  // The a key: the strip's one "Always" (chat/chat-composer.tsx AlwaysButton), its menu naming what each choice grants.
  const askAlways = (a: { id: string }) => {
    const el = document.querySelector<HTMLElement>(`[data-always="${CSS.escape(a.id)}"]`)
    ;(el instanceof HTMLButtonElement ? el : el?.querySelector('button'))?.click()
  }
  const planAct = (a: PlanAct) => {
    if (
      !deps.cur
      || !deps.pending
      || deps.thePlan === undefined
      || !deps.cur.host.connected
      || deps.isSending(deps.draftFor)
    )
      return
    const r = deps.cur,
      shot = deps.quotes.save(),
      unquote = () => deps.quotes.clear(undefined, shot),
      clear = deps.att.clear
    let same = true // its chips as sent: a chip edited meanwhile keeps the draft
    sent(
      answerPlan(
        deps.call,
        r.host.name,
        r.session,
        deps.pending.id,
        a,
        deps.quotes.out(deps.text).trim(),
        a === 'deny' ? sendable(deps.att.atts) : {},
      ).then(() => ((same = !shot || !!deps.quotes.kept?.(shot)), unquote(), a === 'deny' && clear())),
      () => same,
    )
  }
  // A plan's Hand off: the new-chat form at that place with the plan (h) in it; nothing starts till the form is sent.
  // moved: once the form is there (its key).
  const handTo = async (r: Row, h: Handoff, at: HandoffAt, moved?: (k: Key) => void) => {
    const { host, w, made } = await handoffWs(r.host.name, r.session, at, (host, p) =>
      deps.createWs(host, { id: p.project }, { mode: p.mode }),
    )
    const k: Key = `new:${key(host, w.id)}`
    deps.form.setHandoff(k, h)
    moved?.(k)
    if (!made) deps.pickWs(host, w.id)
    deps.setCompose(true) // pickWs shows the workspace's chat
  }
  // A waiting plan's: the plan waits till the form is sent. The comment typed here (its chips as text, its files) goes
  // to the form's draft, unless one is typed there or this one changed meanwhile.
  const handPlan = (at: HandoffAt) => {
    const { cur: r, pending, thePlan, draftFor: from, text: was } = deps
    if (!r || !pending || thePlan === undefined || !r.host.connected || deps.isSending(from)) return
    const said = deps.quotes.out(was).trim(),
      atts = deps.att.atts,
      shot = deps.quotes.save()
    const moved = (k: Key) => {
      if (said && deps.draftNow(from) === was && (!shot || deps.quotes.kept?.(shot, from)) && !deps.draftNow(k)) {
        deps.form.att.restore(atts, k) // before its draft, as a failed send's
        deps.setDraft(k, said)
        deps.setDraft(from, '')
        deps.att.clear(from)
        deps.quotes.clear(from, shot)
      }
    }
    deps.setSending(from, true)
    void run(handTo(r, handoffOf(r.host.name, r.session, thePlan, pending), at, moved)).finally(() =>
      deps.setSending(from, false),
    )
  }
  function remove(r = deps.cur) {
    if (!r) return
    const { host, session: s } = r
    deps.setDialog({
      k: 'confirm',
      text: t('confirm.removeChat', { id: s.id, title: s.title }),
      act: () =>
        unlessInTerm(
          (force) => deps.call(host.name, 'session.remove', { session: s.id, ...(force && { force }) }),
          t('confirm.removeChatTerm', { title: s.title }),
          t('confirm.removeWsForce'),
        ),
    })
  }
  const unlessInTerm = (go: (force: boolean) => Promise<unknown>, text: string, label: string) =>
    unlessBusy(go, (act) => deps.setDialog({ k: 'confirm', text, label, act }))
  // At once, its agent stopped; Undo in its toast restores it. With subchats at work it asks first: they stop too.
  const archiveChat = (h: HostState, s: Session) => {
    const n = runningSubs(h, s.id).length
    if (!n) return archiveNow(h, s)
    deps.setDialog({
      k: 'confirm',
      text: tn('sub.archiveAsk', n),
      label: t('sub.archiveAll'),
      act: () => archiveNow(h, s),
    })
  }
  const archiveNow = (h: HostState, s: Session) =>
    run(
      unlessInTerm(
        (force) =>
          deps
            .call(h.name, 'session.archive', { session: s.id, ...(force && { force }) })
            .then(() => undoable(t('toast.archived', { name: s.title }), () => restoreChat(h, s))),
        t('confirm.archiveChatTerm', { title: s.title }),
        t('confirm.archiveForce'),
      ),
    )
  // Archive finished (the children list, client archiveFinished): one toast's Undo restores the chats and shows the
  // subagents again; a failed archive's error shows, the ones before it archived.
  const archiveDone = (h: HostState, k: Key, rows: ChildRow[], step: (n: number) => void) =>
    archiveFinished(deps.call, h.name, k, rows, step).then(({ done, hid, n, error }) => {
      if (error) notify(error)
      if (n)
        undoable(tn('sub.archivedN', n), () => {
          unhideSubs(k, hid)
          void run(Promise.all(done.map((s) => deps.call(h.name, 'session.restore', { session: s.id }))))
        })
    })
  const restoreChat = (h: HostState, s: Session) =>
    run(
      deps
        .call(h.name, 'session.restore', { session: s.id })
        .then((now) => (notify(t('toast.restored', { name: s.title }), 'ok'), deps.pickChat(h.name, now))),
    )
  function remote(r: Row) {
    if (deps.remoteBusy.has(r.key)) return // one switch at a time: hostd refuses a second while the first runs
    deps.setRemoteBusy((s) => new Set(s).add(r.key))
    void run(deps.call(r.host.name, 'session.remote', { session: r.session.id, on: !r.session.remote })).finally(() =>
      deps.setRemoteBusy((s) => (s.delete(r.key), new Set(s))),
    )
  }
  // The agent's own TUI in the chat's place (panes/native-pane.tsx) while hostd keeps the chat released; back takes the
  // chat back, and hostd ends that TUI.
  const native = (r = deps.cur) =>
    void (
      r
      && run(
        deps.call(r.host.name, r.session.status === 'released' ? 'session.reclaim' : 'session.release', {
          session: r.session.id,
        }),
      )
    )
  const keepWarm = (r: Row) =>
    void run(deps.call(r.host.name, 'session.configure', { session: r.session.id, keepWarm: !r.session.keepWarm }))
  // r up to seq copied to another host's project; progress as a move's, in toasts: the copy as it lands.
  const copyAt = (r: Row, seq: number, to: string, project: ProjectId) =>
    deps
      .copyChat(r.host.name, to, { workspace: r.session.workspace.id, session: r.session.id, seq, project }, (l) =>
        notify(l),
      )
      .then((x) => (notify(copiedLine(to, x), 'ok'), x.session))
  const forkAt = (r: Row): ForkAt => ({
    to: (at, seq) =>
      at === 'sub'
        ? subAt(r, seq)
        : typeof at === 'object'
          ? void run(copyAt(r, seq, at.host, at.project).then((s) => deps.pickChat(at.host, s)))
          : void run(
              deps
                .call(r.host.name, 'session.fork', {
                  session: r.session.id,
                  seq,
                  ...(at === 'workspace' && { newWorkspace: true }),
                })
                .then((s) => deps.pickChat(r.host.name, s)),
            ),
    at: (how, seq) =>
      how === 'review'
        ? review(r.host.name, r.session.workspace.id, r.session.id, seq)
        : deps.setDialog({
            k: 'confirm',
            text: t('fork.resetConfirm'),
            label: t('fork.resetBtn'),
            act: () => deps.call(r.host.name, 'session.rewind', { session: r.session.id, seq }),
          }),
    canSub: canSubchat(r.session),
    ...(r.session.parent && {
      back: (seq: number) => void run(deps.call(r.host.name, 'session.return', { session: r.session.id, seq })),
    }),
    hosts: () => copyHosts(state.hosts, r.host.name, r.session.workspace),
    // a decided plan: its source is left as it was (handed.again); one at a time, as a waiting plan's
    planTo: (plan, at) => {
      if (!r.host.connected || deps.isSending(r.key)) return
      deps.setSending(r.key, true)
      void run(handTo(r, handoffOf(r.host.name, r.session, plan), at)).finally(() => deps.setSending(r.key, false))
    },
  })
  // The chat's newest live event; events not loaded yet are read first.
  const lastLive = (r: Row) => lastLiveOf(deps.call, r.host.name, r.session.id, r.key)
  // "Continue with…": a fork of the whole chat (at its newest live event) in a new tab; its composer picks the agent
  // before the first message.
  const continueWith = (r: Row) => void run(lastLive(r).then((seq) => seq !== undefined && forkAt(r).to('chat', seq)))
  // A subchat of r at seq (none: the whole chat), opened in r's panel (App opens a picked subchat there); quote: a
  // selection, quoted in its draft.
  function subAt(r: Row, seq?: number, quote?: string) {
    const host = r.host.name
    void run(
      (seq === undefined ? lastLive(r) : Promise.resolve(seq)).then(
        (at) =>
          void (
            at !== undefined
            && deps.call(host, 'session.fork', { session: r.session.id, seq: at, sub: true }).then((s) => {
              if (quote) deps.setDraft(key(host, s.id), withReply(quote, ''))
              deps.pickChat(host, s)
            })
          ),
      ),
    )
  }
  // /btw q: an aside of r (Session.aside) at its newest live event, sent q in the same call; nothing opens, its card
  // shows under r's transcript. The draft (k) clears, and comes back if the fork fails.
  function btw(r: Row, k: Key, q: string) {
    const was = deps.text
    deps.setDraft(k, '')
    const back = () => void (deps.draftNow(k) || deps.setDraft(k, was))
    deps.setSending(k, true) // one send at a time: a second Enter waits for the fork
    void run(
      lastLive(r)
        .then((seq) =>
          seq === undefined
            ? back()
            : deps.call(r.host.name, 'session.fork', { session: r.session.id, seq, sub: true, ask: q }),
        )
        .catch((e) => (back(), Promise.reject(e))),
    ).finally(() => deps.setSending(k, false))
  }
  // ↑/↓ on the first/last line recall this chat's sent messages, back to the draft; an edit makes the recalled
  // text the draft.
  function histKey(e: React.KeyboardEvent<TextBox>) {
    if (
      !deps.cur
      || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
      || e.altKey
      || e.metaKey
      || e.ctrlKey
      || e.shiftKey
      || imeKey(e.nativeEvent)
    )
      return
    const ta = e.currentTarget,
      up = e.key === 'ArrowUp'
    const h =
      deps.hist.current.k === deps.cur.key
        ? deps.hist.current
        : (deps.hist.current = { k: deps.cur.key, i: -1, draft: '', shown: '' })
    if (h.i >= 0 && ta.value !== h.shown) h.i = -1
    const press = { held: e.repeat, empty: h.i < 0 && !ta.value }
    if (up && takeQueued(deps.cur, press, (id) => queueAct(id, 'edit'))) return e.preventDefault()
    const sent = sentTexts(state.events.get(deps.cur.key) ?? [])
    const i = recall(
      sent.length,
      h.i,
      up,
      ta.value.slice(0, ta.selectionStart).split('\n').length - 1,
      ta.value.split('\n').length,
    )
    if (i === null) return
    e.preventDefault()
    if (h.i < 0) h.draft = ta.value
    h.i = i
    deps.setText((h.shown = i < 0 ? h.draft : sent[i]!))
  }
  function send() {
    const empty = !deps.text.trim() && !deps.att.atts.length,
      // the New workspace screen sent empty: the workspace alone, no agent needed
      alone = empty && deps.composing && !deps.wsRow && !deps.handoff
    if (
      !deps.composing
        ? !deps.wsRow // an open chat's guards: routeSend
        : deps.isSending(deps.draftFor)
          || !(deps.wsRow || deps.at)
          || (deps.missing && !deps.bang && !alone)
          || deps.offline
          || deps.hostDown
          // no text: a plan handed off, or the workspace alone
          || (empty && !alone && !deps.handoff)
    )
      return
    const k = deps.draftFor
    const optimistic = (
      chatKey: Key | undefined,
      host: string,
      outText: string,
      runRpc: (up: Awaited<ReturnType<typeof uploaded>>) => Promise<unknown>,
      queued?: { rid: string },
    ) => {
      const wasText = deps.text,
        savedAtts = deps.att.atts,
        savedQuotes = deps.quotes.save(),
        atts = sendable(savedAtts),
        hasFiles = atts.images.length > 0 || atts.files.length > 0,
        seqNow = () => (chatKey ? (state.events.get(chatKey)?.at(-1)?.seq ?? 0) : 0)
      deps.setSending(k, true)
      deps.pulseSend(k)
      deps.setDraft(k, '')
      deps.att.clear(k)
      deps.quotes.clear(k)
      deps.setPendingSend(k, {
        text: outText,
        atts: savedAtts,
        baseSeq: seqNow(),
        progress: hasFiles ? { done: 0, total: 1 } : null,
        ...(queued && { queued: true as const, rid: queued.rid }),
      })
      // in the chain from its start: a throw in uploaded() too ends in the finally that clears sending
      void run(
        Promise.resolve()
          .then(() =>
            uploaded(deps.call, host, atts, (done, total) =>
              deps.setPendingSend(k, (was) => (was ? { ...was, progress: { done, total } } : null)),
            ),
          )
          .then((up) => {
            if (hasFiles) {
              const baseSeq = seqNow()
              deps.setPendingSend(k, (was) => (was ? { ...was, baseSeq, progress: null } : null))
            }
            return runRpc(up)
          })
          .catch((e) => {
            if (!deps.draftNow(k)) {
              // Restore attachments and quotes before setDraft while readDraft(k) is still empty so stale tags in `all`
              // never block restoration or attach the wrong file to restored tags.
              deps.att.restore(savedAtts, k)
              if (savedQuotes) deps.quotes.restore(savedQuotes, k)
              deps.setDraft(k, wasText)
            }
            throw e
          }),
      ).finally(() => (deps.setPendingSend(k, null), deps.setSending(k, false)))
    }
    if (deps.composing && deps.at) {
      const host = deps.at.host.name,
        project = deps.at.project.id
      // the workspace's, else the New workspace screen's place, made as the chat starts
      const place = deps.wsRow ? { k: 'workspace' as const, id: deps.wsRow.ws.id } : deps.place.at
      if (alone) {
        deps.setSending(k, true)
        // a new one as the old dialog: its "PR has a workspace" notice and its row flashed
        void run(
          place.k === 'create'
            ? deps.createWs(host, { id: project }, place.params)
            : placeWs(deps.call, host, project, place).then((id) => deps.pickWs(host, id)),
        ).finally(() => deps.setSending(k, false))
        return
      }
      const m = deps.pickSel
      const prompt = deps.quotes.out(deps.text),
        h = deps.handoff,
        draft = deps.text,
        atts = deps.att.atts,
        chips = deps.quotes.save()
      const fast = fastOf(host, m, project),
        pick = deps.box
      const params = {
        agent: m.agent,
        ...(deps.perm && { permission: deps.perm }),
        ...(m.model && { model: m.model }),
        ...(m.effort && { effort: m.effort }),
        ...(fast && { fast: true }),
        prompt,
      }
      const shown = prompt.trim() || !h ? prompt : `${t('ap.planTitle')} ${fromChat(h.title)}`
      optimistic(undefined, host, shown, async (up) => {
        const workspace = await placeWs(deps.call, host, project, place)
        // made: a retry after a failed start reuses it
        if (place.k !== 'workspace')
          deps.setPlace((now) => (now === deps.place ? { ...now, at: { k: 'workspace', id: workspace } } : now))
        const { s, edited, warn } = await withBox(deps.call, host, pick ?? {}, async (box) => {
          const chat = { workspace, ...params, ...(pick && { box }) }
          return h
            ? startHandoff(deps.call, h, host, { ...chat, ...up }, [JSON.stringify(chat), ...atts])
            : {
                edited: false,
                warn: undefined,
                s: await deps.call(host, 'session.create', {
                  ...chat,
                  ...(deps.plan && traitsOf(m.agent).plan && { plan: deps.plan === 'on' }),
                  ...up,
                }),
              }
        })
        setPrefs({ bypassNoted: true })
        if (h) deps.form.setHandoff(k, null, h.rid)
        if (edited) {
          const to = key(host, s.id)
          deps.att.restore(atts, to) // before its draft, as a failed send's
          if (chips) deps.quotes.restore(chips, to)
          deps.setDraft(to, (was) => [was, draft].filter(Boolean).join('\n\n'))
          notify(t('ap.handoffEdited'), 'error')
        }
        deps.pickChat(host, s)
        if (warn) notify(warn, 'error')
      })
      return
    }
    const r = deps.cur
    if (!r) return
    const bot = botCalled(deps.text, r)
    const route = routeSend(deps.text, {
      shell: deps.bang,
      more: deps.att.atts.length > 0,
      sending: deps.isSending(deps.draftFor),
      down: deps.offline || deps.hostDown,
      missing: deps.missing,
      plan: deps.thePlan !== undefined,
      subchat: canSubchat(r.session),
      call: !!bot,
    })
    const host = r.host.name,
      session = r.session.id
    if (route === 'btw') {
      const q = btwOf(deps.quotes.out(deps.text)) // its chips' text with it
      if (q) btw(r, r.key, q)
    }
    // A plan waiting: the text is a comment on it (a deny with it), planning goes on; only Approve approves.
    else if (route === 'deny') planAct('deny')
    else if (route === 'call') {
      if (deps.att.atts.length) notify(t('helper.callText'), 'error')
      else sent(callBot(deps.call, host, session, bot!, deps.quotes.out(deps.text)))
    } else if (route === 'compact') {
      const words = compactOf(deps.text),
        note = words && deps.quotes.out(words)
      sent(deps.call(host, 'session.compact', { session, ...(note && { note }) }))
    } else if (route === 'shell')
      sent(deps.call(host, 'session.shell', { session, command: deps.text.slice(1).trim() }))
    else if (route === 'send') {
      const text = deps.quotes.out(deps.text),
        rid = crypto.randomUUID(),
        { status, queue } = r.session
      optimistic(
        r.key,
        host,
        text,
        (up) => deps.call(host, 'session.send', { rid, session, text, ...up }),
        queueHolds({ status, queued: queue?.length ?? 0 }) ? { rid } : undefined,
      )
    }
  }
  // A delete asks first: hostd drops the message's files with it, so no undo can queue it again as it was.
  const queueAct = (id: string, action: QueueAction) => {
    const r = deps.cur
    if (!r) return
    const k = r.key
    if (action === 'delete' || action === 'clear')
      return deps.setDialog({
        k: 'confirm',
        text: t(action === 'clear' ? 'queue.clearAsk' : 'queue.deleteAsk'),
        act: () => run(deps.call(r.host.name, 'session.queue', { session: r.session.id, id, action })),
      })
    return run(
      deps.call(r.host.name, 'session.queue', { session: r.session.id, id, action }).then(async (res) => {
        if (action !== 'edit' || res.text === undefined) return
        const added = res.text
        const b = takenBack({ ...res, text: added })
        deps.input.current?.focus()
        const write = (s: string) => deps.setDraft(k, (was) => atEnd(was, s))
        if (!b.refs.length) return write(added)
        const lost = await deps.att.putBack(k, b, write, (got) =>
          readBack(deps.call, r.host.name, r.session.id, b.refs, got),
        )
        if (lost) notify(tn('queue.droppedAtts', lost))
      }),
    )
  }
  // The text (and images) go once hostd took them; refused, they stay. One send at a time; text typed meanwhile stays.
  // still: the draft may clear (its text unchanged is not enough when its chips changed)
  function sent(p: Promise<unknown>, still = () => true) {
    const was = deps.text,
      k = deps.draftFor // that chat's, even if another is open by the time it resolves
    deps.setSending(k, true)
    deps.pulseSend(k)
    void run(p.then(() => deps.setDraft(k, (x) => (x === was && still() ? '' : x)))).finally(() =>
      deps.setSending(k, false),
    )
  }
  // A running chat's model as a slot; configure changes it from the next turn.
  const chatSel = (r: Row): Slot => ({
    agent: r.session.agent,
    model: r.session.model ?? '',
    ...(r.session.effort && { effort: r.session.effort }),
    ...(r.session.fast && { fast: true }),
  })
  const busy = (r: Row) => midTurn(r.session.status)
  // from: the open bot's conversation; else the selected chat.
  function nextWaiting(from = state.selected) {
    const r = waitingAfter(from, from)[0]
    if (r) deps.pickChat(r.host.name, r.session)
  }
  function nextUnread(from = state.selected) {
    const r = unreadAfter(from, from)[0]
    if (r) deps.pickChat(r.host.name, r.session)
  }
  const interrupt = (r = deps.cur) => r && run(deps.call(r.host.name, 'session.interrupt', { session: r.session.id }))
  // Esc in the composer, twice within ESC_AGAIN with no key between, interrupts as Stop does: one Esc alone is too easy
  // to press. It sees each key of the composer. true: taken.
  function stopKey(e: React.KeyboardEvent<TextBox>) {
    const r = deps.cur
    if (e.key === 'Escape' && e.repeat) return true // held: one press
    const first = firstEsc
    firstEsc = null
    if (e.key !== 'Escape' || imeKey(e.nativeEvent) || !r || !canInterrupt(r.key, r.session)) return false
    const now = Date.now()
    if (first?.k === r.key && now - first.at < ESC_AGAIN) return (void interrupt(r), true)
    firstEsc = { k: r.key, at: now }
    notify(t('chat.escAgain'))
    return true
  }
  // A turn's ⋯: a fork opens in its chat (in its new workspace), a reset asks first.
  // workspace.review of a chat (or the workspace's latest), at a turn; its card comes as the chat's event.
  const review = (h: string, ws: WorkspaceId, session?: SessionId, turn?: number) =>
    void run(
      deps.call(h, 'workspace.review', { id: ws, ...(session && { session }), ...(turn !== undefined && { turn }) }),
    )
  // The chat as a Markdown download, every event read (client/chat/markdown.ts).
  const exportMd = (r: Row) =>
    void exportChat(r.host, r.session).then(
      ({ name, md }) => {
        const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
        const a = document.createElement('a')
        a.href = url
        a.download = name
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 10_000)
      },
      (e) => notify(t('export.failed', { why: msg(e) }), 'error'),
    )
  return {
    exportMd,
    switchModel,
    continueWith,
    subAt,
    pickSlot,
    cycleEffort,
    chatLink,
    approve,
    askAlways,
    planAct,
    handPlan,
    remove,
    archiveChat,
    archiveDone,
    restoreChat,
    remote,
    native,
    keepWarm,
    forkAt,
    histKey,
    send,
    queueAct,
    chatSel,
    busy,
    nextWaiting,
    nextUnread,
    interrupt,
    stopKey,
    review,
  }
}
export type ChatActs = ReturnType<typeof chatActs>
