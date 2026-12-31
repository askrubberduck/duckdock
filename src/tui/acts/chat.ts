import { homedir } from 'node:os'

import { traitsOf } from '../../agents.ts'
import { boxesOn } from '../../client/box/box.ts'
import { readBack, takenBack, takeQueued } from '../../client/chat/attach.ts'
import { archiveFinished, type ChildRow } from '../../client/chat/child-list.ts'
import { asidesOf, parentOf, reviewedOf } from '../../client/chat/children.ts'
import { handoffOf } from '../../client/chat/handoff.ts'
import { chatFile, exportChat } from '../../client/chat/markdown.ts'
import { withReply } from '../../client/chat/quotes.ts'
import { pagerCmd } from '../../client/chat/steps.ts'
import { retryOf, retrySend } from '../../client/chat/turns.ts'
import { notify, run } from '../../client/notices.ts'
import { hideSubs } from '../../client/scope.ts'
import {
  subagentBrief,
  lastAssistantText,
  returnable,
  hasOlder,
  canInterrupt,
  canResume,
  pendingApproval,
  unreadAfter,
  state,
  key,
  msg,
} from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { canSubchat, midTurn, type BgTask, type QueueAction, type Session, liveEvents } from '../../protocol.ts'
import { editText } from '../editor.ts'
import { type HandoffDeps, handoffPick } from '../handoff-pick.ts'
import { type Away } from '../hooks/use-away.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type Chat } from '../hooks/use-chat.ts'
import { type Composer } from '../hooks/use-composer.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Running } from '../hooks/use-running.ts'
import { type TermPane } from '../hooks/use-term-pane.ts'
import { copyAt, hostPick } from '../host-pick.ts'
import { forced, sure, type Item, type TurnsHow } from '../items/pop.ts'
import { subsItems, subsOn } from '../items/subs.ts'
import { neighbour } from '../keys.ts'
import { type synced } from '../synced.ts'

type ChatActsModel = Pick<Nav, 'chats' | 'cur' | 'focusOn' | 'focusRef' | 'pickChat' | 'setPop'>
  & Pick<Chat, 'setOpen' | 'unsent'>
  & Pick<Changes, 'turnLive'>
  & Pick<Away, 'suspended'>
  & Pick<Running, 'openRun'>
  & Pick<Prompts, 'approveAt' | 'next'>
  & HandoffDeps
  & Pick<Composer, 'compose' | 'drafts' | 'inputRef' | 'onText' | 'putBack' | 'setAsideTo' | 'setDraft'> & {
    call: Client['call']
    client: Client
    pane: Pick<TermPane, 'native' | 'open'>
    copyOut: (s: string) => void
    shared: ReturnType<typeof synced>
    archiveChat: (host: string, s: Session) => void
  }
// The open chat's bindings: its model, fork and rewind, review, messages waiting, tasks, its native session and
// shell, interrupt, remove; the approvals waiting anywhere.
export function chatActs(m: ChatActsModel) {
  const {
    approveAt,
    archiveChat,
    call,
    chats,
    client,
    compose,
    copyOut,
    cur,
    focusOn,
    focusRef,
    inputRef,
    onText,
    openRun,
    next,
    pane,
    pickChat,
    setOpen,
    setAsideTo,
    setDraft,
    setPop,
    shared,
    suspended,
    turnLive,
    unsent,
  } = m
  // Fork or reset: a picker of the open chat's finished turns (what is not rewound away), newest first. Only a reset
  // waits for the turn's end.
  const turnsPick = (how: TurnsHow) =>
    !cur
      ? false
      : midTurn(cur.session.status) && how === 'reset'
        ? notify(`✕ ${t('handoff.busy')}`)
        : setPop({ k: 'menu', kind: 'turns', q: '', idx: 0, how })
  // A row per turn_end: its number and its user message's first line; acting at its seq as the app's ⋯ does. Reset
  // skips the latest: nothing after it to rewind.
  // workspace.review of the open chat (a reviewer's: the chat it reviews), at a turn; the card comes as its event.
  const review = (turn?: number) =>
    !!cur
    && (run(
      call(cur.host.name, 'workspace.review', {
        id: cur.session.workspace.id,
        session: reviewedOf(cur.session),
        ...(turn !== undefined && { turn }),
      }).then(() => notify(t('review.running'))),
    ),
    true)
  // A decided plan handed off again: the place, then the new-chat form with it.
  const planTo = (plan: string) => cur && handoffPick(m, cur, handoffOf(cur.host.name, cur.session, plan))
  // The open chat up to seq copied to another host (host-pick.ts).
  const copyTo = (seq: number) => {
    if (!cur) return
    const from = cur.host.name,
      s = cur.session
    const p = hostPick(
      from,
      s,
      (to, project) => run(copyAt(call, notify, from, s, seq, to, project).then((x) => pickChat(key(to, x.id)))),
      'fork.hostTo',
    )
    if (typeof p === 'string') notify(`✕ ${p}`)
    else setPop(p)
  }
  // hostd takes the chat's oldest waiting message: it may be older than the loaded events.
  const resolveMsg = (deliver: boolean) => {
    if (!cur || (!unsent.length && !hasOlder(cur.key))) return notify(`✕ ${t('msg.noneWaiting')}`)
    void run(call(cur.host.name, 'session.deliver', { session: cur.session.id, deliver }))
  }
  // A subchat's newest answer of its own (after its fork) to its parent, as a card that waits for Deliver.
  const subReturn = () => {
    if (!cur?.session.parent) return false
    const e = returnable(state.events.get(cur.key) ?? [])
    if (!e) return notify(`✕ ${t('sub.noAnswer')}`)
    void run(
      call(cur.host.name, 'session.return', { session: cur.session.id, seq: e.seq }).then(() =>
        notify(t('sub.returned')),
      ),
    )
  }
  // Writes are the human's to allow, once: the subchat shares its parent's files. Read-only again at once.
  const setReadOnly = (readOnly: boolean) =>
    cur ? call(cur.host.name, 'session.configure', { session: cur.session.id, readOnly }) : Promise.resolve({})
  const subWrite = () => {
    if (!cur?.session.parent || !cur.session.readOnly) return false
    const parent = cur.host.sessions.find((s) => s.id === cur.session.parent)
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('sub.writeAsk', { title: parent?.title.trim() || cur.session.parent }),
      opts: { y: () => setReadOnly(false) },
    })
  }
  // /subs over the open chat's children, its rows from the host as it is now; again after a hide or Archive finished
  // (its rows are built once), at the same row, while /subs is still open.
  const subsRows = (): Item[] => {
    const now = cur && { ...cur, host: state.hosts.find((h) => h.name === cur.host.name) ?? cur.host }
    return subsItems(
      { cur: now },
      {
        pickChat,
        cont: subFromAgent,
        steps: (call) => setPop({ k: 'menu', kind: 'subSteps', q: '', idx: 0, title: t('sub.nativeTitle'), call }),
        archive: (s) => archiveChat(cur!.host.name, s),
        stop: (x) =>
          setPop({
            k: 'choose',
            text: t('tasks.stopAsk', { name: x.description }),
            opts: { y: () => call(cur!.host.name, 'session.stopTask', { session: cur!.session.id, task: x.id }) },
            at: Date.now(),
          }),
        hide: (id) => (hideSubs(cur!.key, [id]), resubs()),
        archiveDone: (rows) => void archiveDone(rows).then(resubs),
      },
    )
  }
  const resubs = () => setPop((p) => (p?.k === 'menu' && p.kind === 'subs' ? { ...p, rows: subsRows() } : p))
  const openSubs = (): unknown =>
    subsOn(cur) && setPop({ k: 'menu', kind: 'subs', q: '', idx: 0, title: t('sub.list'), rows: subsRows() })
  // Archive finished (A in /subs, client archiveFinished): no question, it takes only finished ones.
  const archiveDone = async (rows: ChildRow[]) => {
    if (!cur) return
    const { n, error } = await archiveFinished(call, cur.host.name, cur.key, rows)
    if (error) notify(`✕ ${msg(error)}`)
    if (n) notify(tn('sub.archivedN', n))
  }
  // A subchat of the whole chat that continues a subagent: its task and report quoted in its draft.
  const subFromAgent = (a: BgTask) => {
    if (!cur) return
    const host = cur.host.name,
      evs = state.events.get(cur.key) ?? [],
      seq = liveEvents(evs).at(-1)?.seq
    if (seq === undefined) return notify(`✕ ${t('sub.notLoaded')}`)
    void run(
      call(host, 'session.fork', { session: cur.session.id, seq, sub: true }).then((n) => {
        setDraft(key(host, n.id), withReply(subagentBrief(evs, a), ''))
        pickChat(key(host, n.id))
      }),
    )
  }
  // A bare /btw: the keys of the open chat's newest aside (its card under the chat). f: its follow-up from the composer;
  // r: its answer to the chat (as a subchat's Return), then a plain subchat; k: kept as one; d: removed; o: opened.
  const btw = () => {
    const s = cur && asidesOf(cur.host, cur.session.id).at(-1)
    if (!cur || !s) return notify(`✕ ${t('tui.d.btw')}`)
    const host = cur.host.name,
      session = s.id,
      keep = () => call(host, 'session.configure', { session, aside: false })
    setPop({
      k: 'choose',
      at: Date.now(),
      text: `⑂ ${s.title.trim() || s.id}`,
      hint: t('tui.btwKeys'),
      opts: {
        f: () => (setAsideTo(key(host, session)), focusOn('composer')),
        ...(s.reply && { r: () => call(host, 'session.return', { session, seq: s.reply!.seq }).then(keep) }),
        k: keep,
        d: () => sure(setPop, t('btw.dismissAsk'), () => call(host, 'session.remove', { session })),
        o: () => pickChat(key(host, session)),
      },
    })
  }
  // /export: the chat as Markdown, to a path on this machine; an existing file is written over only on a yes.
  const exportMd = () => {
    if (!cur) return false
    const { host, session } = cur
    setPop({
      k: 'rename',
      text: t('export.path'),
      q: `~/Downloads/${chatFile(session.title, Date.now())}`,
      save: async (p) => {
        const path = p.trim().replace(/^~(?=\/|$)/, homedir())
        const write = () =>
          exportChat(host, session)
            .then(({ md }) => Bun.write(path, md))
            .then(
              () => notify(t('export.saved', { path })),
              (e) => notify(`✕ ${t('export.failed', { why: msg(e) })}`),
            )
        // the read runs after the popup closes: a second Enter starts no second export
        if (await Bun.file(path).exists())
          setPop({
            k: 'choose',
            at: Date.now(),
            text: t('export.overwrite', { path }),
            opts: { y: () => void write() },
          })
        else void write()
      },
    })
  }
  const resumeLimit = () => {
    const l = cur?.session.limit
    if (!cur || !l || !canResume(cur.host, cur.session)) return false
    void run(call(cur.host.name, 'session.resumeLimit', { session: cur.session.id, seq: l.seq }))
    return true
  }
  const usageLimit = () => {
    const l = cur?.session.limit
    if (!cur || !l) return false
    const { host, session, key: k } = cur
    const event = state.events.get(k)?.find((e) => e.seq === l.seq)
    const rows: Item[] = [
      ...(canResume(host, session) ? [{ left: t('usageLimit.resume'), right: '', run: resumeLimit }] : []),
      ...(host.connected && (l.scheduled || l.canSchedule)
        ? [
            {
              left: t(l.scheduled ? 'usageLimit.cancel' : 'usageLimit.schedule'),
              right: '',
              run: () =>
                run(call(host.name, 'session.scheduleLimit', { session: session.id, seq: l.seq, on: !l.scheduled })),
            },
          ]
        : []),
      ...(event?.type === 'usage_limit'
        ? [
            {
              left: t('usageLimit.details'),
              right: '',
              run: () =>
                setPop({ k: 'choose', title: t('usageLimit.details'), text: event.message, opts: {}, at: Date.now() }),
            },
          ]
        : []),
    ]
    return setPop({ k: 'menu', kind: 'usageLimit', q: '', idx: 0, title: t('usageLimit.title'), rows })
  }
  const openQueue = () => (cur ? setPop({ k: 'menu', kind: 'queue', q: '', idx: 0 }) : false)
  const queueAct = (id: string, action: QueueAction) => {
    if (!cur) return
    const k = cur.key,
      host = cur.host.name,
      session = cur.session.id
    const go = () =>
      run(
        call(host, 'session.queue', { session, id, action }).then(async (r) => {
          if (action !== 'edit' || r.text === undefined) return
          setPop((p) => (p?.k === 'menu' && p.kind === 'queue' ? null : p))
          const b = takenBack({ ...r, text: r.text })
          const lost = m.putBack(k, b, (got) => readBack(call, host, session, b.refs, got))
          focusOn('composer')
          if (await lost) notify(tn('queue.droppedAtts', await lost))
        }),
      )
    // its delete/clear asks first, over the queue's list: the list shows the queue as it is now
    if (action !== 'delete' && action !== 'clear') return go()
    setPop((p) => ({
      k: 'choose',
      text: t(action === 'clear' ? 'queue.clearAsk' : 'queue.deleteAsk'),
      at: Date.now(),
      opts: { y: () => (setPop((q) => q?.up ?? null), go()) },
      ...(p && { up: p }),
    }))
  }
  const queueBack = (press: { held: boolean; empty: boolean }) =>
    !!cur && takeQueued(cur, press, (id) => queueAct(id, 'edit'))
  const lostHere = cur ? shared.lost.filter((x) => x.key === cur.key) : []
  // An event's part not shown (session.dump) in the host's pager, the TUI suspended.
  const dump = (seq: number) => {
    if (!cur) return
    const host = cur.host.name
    void run(
      call(host, 'session.dump', { session: cur.session.id, seq }).then(({ path }) =>
        suspended(() => client.interactive(host, pagerCmd(path))),
      ),
    )
  }
  // ^g: the open chat's draft in $VISUAL on this machine, the TUI suspended; what it saved is the draft.
  const editDraft = async () => {
    if (!cur) return
    const k = cur.key
    onText() // keys typed in this burst are not in the draft yet
    const out = await suspended(() =>
      editText(m.drafts.current.get(k) ?? '', (argv) => client.interactive('local', argv)),
    )
    if (typeof out === 'string') setDraft(k, out)
    else notify(`✕ ${t('tui.editor.failed', { code: out.code })}`)
  }
  const ACT: Record<string, (id?: string) => unknown> = {
    lostCopy: () => {
      const s = lostHere[0] && shared.lostText(lostHere[0].id)
      return s ? copyOut(s) : false
    },
    lostDismiss: () => (lostHere[0] ? shared.dismiss(lostHere[0].id) : false),
    turnDiff: () => turnLive() && focusOn('changes'),
    model: () => (cur ? setPop({ k: 'menu', kind: 'models', q: '', idx: 0 }) : false),
    planMode: () => {
      if (!cur || cur.session.talk || !traitsOf(cur.session.agent).plan) return false
      void run(call(cur.host.name, 'session.configure', { session: cur.session.id, plan: !cur.session.plan }))
    },
    retry: () => {
      if (!cur) return false
      const failed = cur.session.status === 'error' ? retryOf(state.events.get(cur.key) ?? []) : undefined
      if (!failed) return notify(t('tui.retry.none'))
      void run(retrySend(call, cur.host.name, failed))
    },
    copyLast: () => {
      if (!cur) return false
      const text = lastAssistantText(state.events.get(cur.key) ?? [])
      if (!text) return notify(t('tui.copy.none'))
      copyOut(text)
    },
    run: () =>
      cur && boxesOn(cur.session) ? setPop({ k: 'menu', kind: 'box', q: '', idx: 0, title: t('box.chip') }) : false,
    forkTab: () => turnsPick('chat'),
    forkWs: () => turnsPick('workspace'),
    forkHost: () => turnsPick('host'),
    rewind: () => turnsPick('reset'),
    handoffPlan: () => turnsPick('handoff'),
    sub: () => (cur && canSubchat(cur.session) ? turnsPick('sub') : false),
    subs: openSubs,
    subReturn,
    subWrite,
    btw,
    subRead: () => (cur?.session.parent && !cur.session.readOnly ? void run(setReadOnly(true)) : false),
    subParent: () => {
      const p = cur && parentOf(cur.session)
      return p ? pickChat(key(cur.host.name, p)) : false
    },
    review: () => review(),
    reviewTurn: () => turnsPick('review'),
    findings: () => (cur ? setPop({ k: 'menu', kind: 'findings', q: '', idx: 0 }) : false),
    deliver: () => resolveMsg(true),
    discard: () => resolveMsg(false),
    usage: () => (cur ? setPop({ k: 'menu', kind: 'usage', q: '', idx: 0 }) : false),
    todos: () => (cur ? setPop({ k: 'menu', kind: 'todos', q: '', idx: 0 }) : false),
    queue: openQueue,
    tasks: () => (cur ? openRun() : false),
    usageLimit,
    expand: () => (cur ? setOpen((o) => !o) : false),
    exportMd,
    editDraft: () => (cur ? void run(editDraft()) : false),
    remote: () =>
      cur && void run(call(cur.host.name, 'session.remote', { session: cur.session.id, on: !cur.session.remote })),
    keepWarm: () =>
      cur
      && void run(
        call(cur.host.name, 'session.configure', { session: cur.session.id, keepWarm: !cur.session.keepWarm }),
      ),
    removeChat: () => {
      if (!cur) return false
      const { host, session: s } = cur,
        next = neighbour(chats, cur.key)
      // The neighbour tab opens at once; a refused remove leaves the chat's tab where it was.
      setPop({
        k: 'choose',
        text: t('confirm.removeChat', { id: s.id, title: s.title }),
        opts: {
          y: () =>
            forced(
              setPop,
              (force) => (
                next && pickChat(next),
                call(host.name, 'session.remove', { session: s.id, ...(force && { force }) })
              ),
              t('confirm.removeChatTerm', { title: s.title }),
            ),
        },
        at: Date.now(),
      })
    },
    interrupt: () =>
      cur && canInterrupt(cur.key, cur.session)
        ? void run(call(cur.host.name, 'session.interrupt', { session: cur.session.id }))
        : false,
    native: () => void run(pane.native()),
    shell: () => pane.open('last'),
    shellNext: () => pane.open('next'),
    shellNew: () => pane.open('new'),
    // M-!: the next chat waiting. None: shell mode in an empty composer.
    approvals: () => {
      const k = next() // an approval is answered on the notice line; a question or a reply owed, in its chat
      const p = k && pendingApproval(k)
      if (k) return p ? approveAt({ key: k, p }) : (pickChat(k), focusOn('composer'))
      // M-! in an empty composer too: shell mode
      return focusRef.current === 'composer' && !inputRef.current?.plainText ? compose('!') : notify(t('tui.ap.none'))
    },
    nextUnread: () => {
      const r = unreadAfter(state.selected, state.selected)[0]
      if (r) return (pickChat(r.key), focusOn('composer'))
      notify(t('tui.unread.none'))
    },
  }
  return {
    review,
    copyTo,
    planTo,
    lostHere,
    dump,
    usageLimit,
    resumeLimit,
    openQueue,
    openSubs,
    queueAct,
    queueBack,
    ACT,
  }
}
export type ChatActs = ReturnType<typeof chatActs>
