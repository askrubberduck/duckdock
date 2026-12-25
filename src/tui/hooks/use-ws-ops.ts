import { useRef, useState } from 'react'

import { runningSubs } from '../../client/children.ts'
import { type GitOp } from '../../client/git-ops-domain.ts'
import { gitRefusal, restartText } from '../../client/look.ts'
import { moveRow, movingName, movingOf } from '../../client/move-project.ts'
import { moveChat, moveWorkspace } from '../../client/move.ts'
import { notify, run } from '../../client/notices.ts'
import { layerRebase, switchPr } from '../../client/prs.ts'
import { gitBusyOf, keepWsStatus, readHost, runGit } from '../../client/scope.ts'
import { offLab } from '../../client/slash.ts'
import { syncKey, syncList, syncOn, syncSaid, syncStack, syncSteps } from '../../client/stack-sync.ts'
import { removeProjectText, removeWsText, msg, wsLabel, state, key, tilde } from '../../client/store.ts'
import { moveTargets } from '../../client/task-folder.ts'
import { type Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { isKind, type Result, type Session, type Workspace } from '../../protocol.ts'
import { forced } from '../items/pop.ts'
import { SLASH } from '../keys.ts'
import { wsId } from '../nav.ts'
import { wsStack } from '../panel-info.tsx'
import { type synced } from '../synced.ts'
import { type Changes } from './use-changes.ts'
import { type Nav } from './use-nav.ts'

// The workspace's verbs: remove, archive, restore, move, git, the PR stack, its checks; and / commands.
type Shared = ReturnType<typeof synced>
type WsOpsModel = Pick<Nav, 'at' | 'focusRef' | 'pickChat' | 'pickWs' | 'setPop' | 'setWsPick' | 'view'>
  & Pick<Changes, 'setDiffTick' | 'st' | 'stErr'> & {
    call: Client['call']
    shared: Shared
    late: { act: () => Record<string, (id?: string) => unknown> }
  }
export function useWsOps(m: WsOpsModel) {
  const { at, call, focusRef, pickChat, pickWs, setDiffTick, setPop, setWsPick, shared, st, stErr, view } = m
  const { act } = m.late
  const w = at?.w
  // The workspaces panel, or the main view showing its row; or a / command, which acts on the open chat's workspace.
  const viaSlash = useRef(false)
  // false: the command does nothing here, and the notice says so.
  function slashRun(name: string) {
    viaSlash.current = true
    try {
      if (!offLab(name) && act()[SLASH[name]!]!() !== false) return true
    } finally {
      viaSlash.current = false
    }
    notify(`✕ ${t('tui.slashRefused', { name })}`)
    return false
  }
  const onWs = () => viaSlash.current || focusRef.current === 'ws' || (focusRef.current === 'main' && view === 'ws')
  // A worktree asks archive (a) or remove (r) first; remove then wants its y.
  function removeWs() {
    if (!at || !onWs()) return false
    if (at.s) return at.s.archivedAt ? removeChat(at.h.name, at.s) : archiveChat(at.h.name, at.s)
    if (!w) {
      const p = at.p,
        host = at.h.name,
        n = at.h.workspaces.filter((x) => x.projectId === p.id).length
      const text = removeProjectText(p.name, n)
      return setPop({
        k: 'choose',
        text,
        opts: { y: () => call(host, 'project.remove', { id: p.id, force: true }).then(() => setWsPick(null)) },
        at: Date.now(),
      })
    }
    const n = at.h.sessions.filter((s) => s.workspace.id === w.id).length
    const text = removeWsText(w, n)
    const host = at.h.name
    const remove = () =>
      setPop({
        k: 'choose',
        text,
        at: Date.now(),
        opts: {
          y: () =>
            orForce(
              (force) =>
                call(host, 'workspace.remove', { id: w.id, ...(force && { force }) }).then(() => setWsPick(null)),
              t('tui.removeBusy', { name: wsLabel(w) }),
            ),
        },
      })
    if (w.mode === 'folder' || w.archivedAt) return remove()
    setPop({
      k: 'choose',
      text: t('tui.archiveOrRemove', { name: wsLabel(w) }),
      hint: t('tui.archiveKeys'),
      at: Date.now(),
      opts: { a: () => archive(host, w), r: remove },
    })
  }
  const orForce = (go: (force: boolean) => Promise<unknown>, ask: string) => forced(setPop, go, ask)
  const archive = (host: string, w: Workspace) =>
    run(
      orForce(
        (force) =>
          call(host, 'workspace.archive', { id: w.id, ...(force && { force }) }).then(() =>
            notify(t('toast.archived', { name: wsLabel(w) })),
          ),
        t('confirm.archiveBusy', { name: wsLabel(w) }),
      ),
    )
  // d on a chat's row (the chats layout): archives the chat after a y, its agent stopped, as the app's chat row menu; a
  // chat in a live worktree also offers archiving that workspace (a).
  function archiveChat(host: string, s: Session) {
    const y = () =>
      orForce(
        (force) =>
          call(host, 'session.archive', { session: s.id, ...(force && { force }) }).then(
            () => (setWsPick(null), notify(t('toast.archived', { name: s.title }))),
          ),
        t('confirm.archiveChatTerm', { title: s.title }),
      )
    const h = state.hosts.find((x) => x.name === host),
      n = h ? runningSubs(h, s.id).length : 0
    const text = [t('tui.archiveChat', { title: s.title }), n && tn('sub.archiveAsk', n)].filter(Boolean).join(' ')
    if (!w || w.mode === 'folder' || w.archivedAt) return setPop({ k: 'choose', text, opts: { y }, at: Date.now() })
    setPop({
      k: 'choose',
      text,
      hint: t('tui.archiveChatKeys', { name: wsLabel(w) }),
      opts: { y, a: () => archive(host, w) },
      at: Date.now(),
    })
  }
  // d on an archived chat's row: removes it for good after a y.
  function removeChat(host: string, s: Session) {
    const y = () =>
      orForce(
        (force) => call(host, 'session.remove', { session: s.id, ...(force && { force }) }).then(() => setWsPick(null)),
        t('confirm.removeChatTerm', { title: s.title }),
      )
    setPop({ k: 'choose', text: t('confirm.removeChat', { id: s.id, title: s.title }), opts: { y }, at: Date.now() })
  }
  // r on an archived worktree or task: workspace.restore after a y, then it opens, as the app's Restore; a refusal (branch gone) is the notice.
  // On an archived chat's row: session.restore after a y, then it opens.
  function restoreWs() {
    const s = at?.s
    if (at && s?.archivedAt && onWs()) {
      const host = at.h.name
      return setPop({
        k: 'choose',
        at: Date.now(),
        text: t('tui.restoreChat', { title: s.title }),
        opts: {
          y: () =>
            call(host, 'session.restore', { session: s.id }).then(() => {
              notify(t('toast.restored', { name: s.title }))
              pickChat(key(host, s.id))
            }),
        },
      })
    }
    if (!at || !w || !onWs() || !w.archivedAt || w.mode === 'folder') return false
    const host = at.h.name,
      ws = w
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.restoreWs', { name: wsLabel(ws), branch: ws.branch ?? '?' }),
      opts: {
        y: () =>
          call(host, 'workspace.restore', { id: ws.id }).then(() => {
            notify(t('toast.restored', { name: wsLabel(ws) }))
            pickWs(wsId(host, ws.id))
          }),
      },
    })
  }
  // R: restart the selected row's host, as the app's restart link: an outdated one, or this build put there again.
  function restartHostd() {
    const h = at?.h
    if (!h?.connected) return false
    const text = restartText(h) + (h.outdated === 'client' ? '' : t('tui.restartHostdApp'))
    setPop({ k: 'choose', at: Date.now(), text, opts: { y: () => call(h.name, 'host.shutdown', { force: true }) } })
  }
  // m (/move): the row's workspace, folder chat or project (movingOf) to another connected host (move.ts in this
  // process), picked by number. Only into the one project there that moveTargets gives; diverged branches and the rest
  // are the app's.
  function moveWs() {
    const what = at && onWs() ? movingOf(at) : null
    if (!at || !what) return false
    const { h: from, p } = at,
      host = from.name,
      name = movingName(what),
      task = what.k === 'ws' && what.w.mode === 'task' ? what.w : undefined
    const others = state.hosts.filter((h) => h.connected && h.name !== host).slice(0, 9)
    if (!others.length) return void notify(t('tui.moveNoHost'))
    const go = (to: string) =>
      run(
        (async () => {
          const { projects: ps, repos } = await moveTargets(
            call,
            from,
            p,
            state.hosts.find((h) => h.name === to)!,
            task,
          )
          if (ps.length !== 1)
            return notify(
              `✕ ${task ? t('tui.moveNoFolder', { repos, host: to }) : t('tui.moveNoProject', { origin: p.approvedOrigin ?? tilde(host, p.path), host: to })}`,
            )
          const r = await moveRow(
            {
              moveWorkspace: (...a) => moveWorkspace(call, ...a),
              moveChat: (...a) => moveChat(call, ...a),
            },
            state.hosts.find((h) => h.name === host)!,
            what,
            to,
            ps[0]!.id,
            (a, b) => shared.rekey(key(host, a.id), key(to, b.id)), // a workspace's pin or group in the app
            (l) => void notify(l),
          )
          if ('left' in r && r.left.length) return notify(`✕ ${t('move.left', { host })} ${r.left.join(' · ')}`)
          notify(
            'diverged' in r
              ? `✕ ${t('move.diverged', { branch: r.diverged, host: to })}`
              : [
                  t('move.done', { name, host: to }),
                  ...(r.envDropped.length ? [t('move.envDropped', { names: r.envDropped.join(', ') })] : []),
                ].join(' · '),
          )
        })(),
      )
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.moveTo', { name, hosts: others.map((h, i) => `${i + 1} ${h.name}`).join('  ') }),
      hint: t('tui.moveKeys'),
      opts: Object.fromEntries(others.map((h, i) => [String(i + 1), () => go(h.name)])),
    })
  }
  // retarget: the PR (by number) that moves onto onto once a stack rebase ends clean (client/prs.ts layerRebase). Not
  // after Continue: it may end a rebase that duckdock did not start and so did not push; Rebase again retargets.
  function gitOp(op: GitOp, o: { onto?: string; from?: string; retarget?: number } = {}) {
    if (!at || !w || !onWs() || w.archivedAt || !st?.branch || !st.origin) return false
    const host = at.h.name,
      ws = w
    const no = gitRefusal(op, st, gitBusyOf(host, ws.id), !!stErr)
    if (no) return void notify(`✕ ${no}`)
    const go = (force: boolean) =>
      run(
        runGit(call, host, ws.id, op, force, op === 'stackRebase' ? { onto: o.onto, from: o.from } : {}).then(
          async (st) => {
            keepWsStatus(host, ws.id, st)
            setDiffTick((n) => n + 1)
            if (op === 'stackRebase' && !st.op && o.onto && o.retarget)
              await call(host, 'pr.edit', { project: ws.projectId, number: o.retarget, base: o.onto })
          },
          (e: Error) => {
            // A busy workspace refuses a pull without force: y retries with it, on this workspace.
            if (!isKind(e, 'busy') || force) throw e
            setPop({
              k: 'choose',
              text: t('git.busyAsk', { why: e.message, op: op.startsWith('stack') ? 'rebase' : op }),
              opts: { y: () => go(true) },
              at: Date.now(),
            })
          },
        ),
      )
    void go(false)
  }
  // S: this workspace's own stack layer onto the layer below (client/prs.ts layerRebase); during a rebase, continue it.
  function stackRebase() {
    if (!at || !w || !onWs()) return false
    if (st?.op === 'rebase') return gitOp('stackContinue')
    const { pr, stack } = wsStack(at.h, w, st)
    if (!pr || !stack) return void notify(t('tui.notStacked'))
    if (syncOn(syncKey(at.h.name, stack))) return void notify(t('pr.syncBusy')) // the sync moves this layer
    const { onto, from, due, retarget } = layerRebase(stack, pr)
    if (!due) return void notify(t('pr.stackUpToDate'))
    return gitOp('stackRebase', { onto, ...(from && { from }), ...(retarget && { retarget: pr.number }) })
  }
  // The palette's stack sync (client/stack-sync.ts): asked first, then the cascade; a toast tells how it ended.
  function stackSync() {
    if (!at || !w || !onWs()) return false
    const { pr, stack } = wsStack(at.h, w, st)
    if (!pr || !stack) return void notify(t('tui.notStacked'))
    const { steps, missing } = syncSteps(stack, w.projectId, at.h.workspaces, w.id)
    if (missing) return void notify(`✕ ${t('pr.syncNoWs', { n: missing.number })}`)
    if (!steps.length) return void notify(t('pr.syncNone'))
    const host = at.h.name,
      project = w.projectId
    setPop({
      k: 'choose',
      text: t('pr.syncAsk', { list: syncList(steps, w.id) }),
      at: Date.now(),
      opts: {
        y: () =>
          void run(
            syncStack(call, host, project, syncKey(host, stack), steps).then((r) => {
              const { text, level } = syncSaid(r)
              notify(text, level)
              setDiffTick((n) => n + 1)
            }),
          ),
      },
    })
  }
  // [ ]: the PR below or above in the stack, checked out here (client/prs.ts switchPr).
  function stackStep(d: number) {
    if (!at || !w || !onWs()) return false
    const { pr, stack } = wsStack(at.h, w, st)
    if (pr?.state === 'merged') return void notify(t('pr.mergedRow', { n: pr.number }))
    if (!pr || !stack) return void notify(t('tui.notStacked'))
    const steps = stack.filter((p) => p === pr || p.state === 'open') // a merged layer has no branch to check out
    const to = steps[steps.indexOf(pr) + d]
    if (!to) return void notify(t('tui.stackEnd'))
    const host = at.h.name,
      ws = w,
      refresh = () => run(readHost(call, host, 'wsStatus', { ws: ws.id }))
    void run(
      switchPr(
        {
          call,
          notify,
          pickWs: (id) => pickWs(wsId(host, id)),
          ask: (c) =>
            setPop({
              k: 'choose',
              at: Date.now(),
              text: c.text,
              ...(c.alt && { hint: t('tui.prSwitchKeys', { label: c.label, alt: c.alt.label }) }),
              opts: { y: c.act, ...(c.alt && { w: c.alt.act }) },
            }),
          newWs: (project, pr) => call(host, 'workspace.create', { project, mode: 'worktree', pr }),
          refresh: () => void refresh(),
        },
        at.h,
        ws,
        to,
      ),
    )
  }
  // c: the PR's checks (pr.view), in a menu.
  const [prView, setPrView] = useState<{ for: string; n: number; v?: Result<'pr.view'>; err?: string } | null>(null)
  function openChecks() {
    if (!at || !w || !onWs()) return false
    const { pr } = wsStack(at.h, w, st)
    if (!pr) return void notify(t('pr.none', { branch: st?.branch ?? w.branch ?? '' }))
    const f = `${at.h.name}/${w.projectId}#${pr.number}`
    const got = (x: { v?: Result<'pr.view'>; err?: string }) => setPrView((p) => (p?.for === f ? { ...p, ...x } : p))
    setPrView({ for: f, n: pr.number })
    setPop({ k: 'menu', kind: 'checks', q: '', idx: 0 })
    call(at.h.name, 'pr.view', { project: w.projectId, number: pr.number }).then(
      (v) => got({ v }),
      (e) => got({ err: msg(e) }),
    )
  }

  return {
    slashRun,
    removeWs,
    restoreWs,
    restartHostd,
    moveWs,
    gitOp,
    stackStep,
    stackRebase,
    stackSync,
    prView,
    openChecks,
    archiveChat,
  }
}
export type WsOps = ReturnType<typeof useWsOps>
