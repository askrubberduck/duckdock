import { useRef, useState } from 'react'

import { restartText } from '../../client/look.ts'
import { moveWorkspace } from '../../client/move.ts'
import { holderOf } from '../../client/prs.ts'
import { removeProjectText, removeWsText, msg, wsLabel, notify, runningSubs, state, key } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { isKind, type Result, type Session, type Workspace } from '../../protocol.ts'
import { SLASH } from '../keys.ts'
import { run, wsId } from '../nav.ts'
import { wsStack } from '../panel.tsx'
import { type synced } from '../synced.ts'
import { type Changes } from './use-changes.ts'
import { type Nav } from './use-nav.ts'
import { type Slash } from './use-slash.ts'

// The workspace's verbs: remove, archive, restore, move, git, the PR stack, its checks; and / commands.
type Shared = ReturnType<typeof synced>
type WsOpsModel = Pick<Slash, 'offLab'>
  & Pick<Nav, 'at' | 'focusRef' | 'pickWs' | 'setPop' | 'setWsPick' | 'view'>
  & Pick<Changes, 'gitBusy' | 'setDiffTick' | 'setGitBusy' | 'setWsStatus' | 'st'> & {
    call: Client['call']
    shared: Shared
    late: { act: () => Record<string, (id?: string) => unknown> }
  }
export function useWsOps(m: WsOpsModel) {
  const {
    at,
    call,
    focusRef,
    gitBusy,
    offLab,
    pickWs,
    setDiffTick,
    setGitBusy,
    setPop,
    setWsPick,
    setWsStatus,
    shared,
    st,
    view,
  } = m
  const { act } = m.late
  const w = at?.w
  // The workspaces panel, or the main view showing its row; or a / command, which acts on the open chat's workspace.
  const viaSlash = useRef(false)
  function slashRun(name: string) {
    if (offLab(SLASH[name]!)) return
    viaSlash.current = true
    try {
      act()[SLASH[name]!]!()
    } finally {
      viaSlash.current = false
    }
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
    if (w.mode !== 'worktree' || w.archivedAt) return remove()
    setPop({
      k: 'choose',
      text: t('tui.archiveOrRemove', { name: wsLabel(w) }),
      hint: t('tui.archiveKeys'),
      at: Date.now(),
      opts: { a: () => archive(host, w), r: remove },
    })
  }
  // A busy workspace (an agent mid-turn, a task or shell) is refused without force: a second confirm says what force
  // does, then retries with it.
  const orForce = (go: (force: boolean) => Promise<unknown>, ask: string) =>
    go(false).catch((e) => {
      if (!isKind(e, 'busy')) throw e
      setPop({ k: 'choose', text: ask, opts: { y: () => go(true) }, at: Date.now() })
    })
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
      call(host, 'session.archive', { session: s.id }).then(
        () => (setWsPick(null), notify(t('toast.archived', { name: s.title }))),
      )
    const h = state.hosts.find((x) => x.name === host),
      n = h ? runningSubs(h, s.id).length : 0
    const text = [t('tui.archiveChat', { title: s.title }), n && tn('sub.archiveAsk', n)].filter(Boolean).join(' ')
    if (w?.mode !== 'worktree' || w.archivedAt) return setPop({ k: 'choose', text, opts: { y }, at: Date.now() })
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
    const y = () => call(host, 'session.remove', { session: s.id }).then(() => setWsPick(null))
    setPop({ k: 'choose', text: t('confirm.removeChat', { id: s.id, title: s.title }), opts: { y }, at: Date.now() })
  }
  // r on an archived worktree: workspace.restore after a y, as the app's Restore; a refusal (branch gone) is the notice.
  // On an archived chat's row: session.restore after a y.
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
            call(host, 'session.restore', { session: s.id }).then(() => notify(t('toast.restored', { name: s.title }))),
        },
      })
    }
    if (!at || !w || !onWs() || !w.archivedAt || w.mode !== 'worktree') return false
    const host = at.h.name,
      ws = w
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.restoreWs', { name: wsLabel(ws), branch: ws.branch ?? '?' }),
      opts: {
        y: () =>
          call(host, 'workspace.restore', { id: ws.id }).then(() => notify(t('toast.restored', { name: wsLabel(ws) }))),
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
  // m (/move): the worktree to another connected host (move.ts in this process), picked by number. Only into the one project
  // there with the same origin; diverged branches and the rest are the app's.
  function moveWs() {
    if (!at || !w || !onWs() || w.mode !== 'worktree' || w.archivedAt) return false
    const host = at.h.name,
      ws = w,
      origin = at.p.approvedOrigin // the source project's approved one, never an agent's set-url
    const others = state.hosts.filter((h) => h.connected && h.name !== host).slice(0, 9)
    if (!others.length) return void notify(t('tui.moveNoHost'))
    const go = (to: string) =>
      run(
        (async () => {
          const ps = origin ? await call(to, 'project.match', { origin }) : []
          if (ps.length !== 1) return notify(`✕ ${t('tui.moveNoProject', { origin: origin ?? '?', host: to })}`)
          const r = await moveWorkspace(call, host, to, { workspace: ws.id, project: ps[0]!.id }, (l) => notify(l))
          if (!('diverged' in r)) shared.rekey(key(host, ws.id), key(to, r.workspace.id)) // its pin or group in the app
          notify(
            'diverged' in r
              ? `✕ ${t('move.diverged', { branch: r.diverged, host: to })}`
              : [
                  t('move.done', { name: wsLabel(ws), host: to }),
                  ...(r.envDropped.length ? [t('move.envDropped', { names: r.envDropped.join(', ') })] : []),
                ].join(' · '),
          )
        })(),
      )
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.moveTo', { name: wsLabel(ws), hosts: others.map((h, i) => `${i + 1} ${h.name}`).join('  ') }),
      hint: t('tui.moveKeys'),
      opts: Object.fromEntries(others.map((h, i) => [String(i + 1), () => go(h.name)])),
    })
  }
  function gitOp(op: 'fetch' | 'pull' | 'push', force = false) {
    if (!at || !w || !onWs() || w.archivedAt) return false
    if (gitBusy)
      return void notify(
        t(`git.${gitBusy.op === 'fetch' ? 'fetching' : gitBusy.op === 'pull' ? 'pulling' : 'pushing'}`),
      )
    if (op === 'push' && st?.sync?.ahead && st.sync.behind) return void notify(`✕ ${t('git.pullFirst')}`)
    const host = at.h.name,
      ws = w,
      k = `${host}/${ws.id}`
    setGitBusy({ for: k, op })
    void run(
      call(host, 'workspace.git', { id: ws.id, op, ...(force && { force }) })
        .then(
          (st) => (setWsStatus({ for: k, st }), setDiffTick((n) => n + 1)),
          (e: Error) => {
            // A busy workspace refuses a pull without force: y retries with it.
            if (!isKind(e, 'busy') || force) throw e
            setPop({
              k: 'choose',
              text: t('git.busyAsk', { why: e.message, op }),
              opts: { y: () => void gitOp(op, true) },
              at: Date.now(),
            })
          },
        )
        .finally(() => setGitBusy(null)),
    )
  }
  // [ ]: the PR below or above in the stack, checked out here after a y (force, with a checkpoint, when dirty).
  // One that another workspace has opens that workspace instead; one that this one has too: nothing.
  function stackStep(d: number) {
    if (!at || !w || !onWs()) return false
    const { pr, stack } = wsStack(at.h, w, st)
    if (pr?.state === 'merged') return void notify(t('pr.mergedRow', { n: pr.number }))
    if (!pr || !stack) return void notify(t('tui.notStacked'))
    const to = stack[stack.indexOf(pr) + d]
    if (!to) return void notify(t('tui.stackEnd'))
    const host = at.h.name,
      ws = w
    const holder = holderOf(to, ws.projectId, at.h.workspaces, ws.id)
    // the status shown is behind the workspace's branch (an agent switched it): read again, so the next step goes on
    if (holder?.id === ws.id) {
      notify(`#${to.number} · ${t('pr.here')}`)
      return void run(
        call(host, 'workspace.status', { id: ws.id }).then((s) => setWsStatus({ for: `${host}/${ws.id}`, st: s })),
      )
    }
    if (holder) return pickWs(wsId(host, holder.id))
    void run(
      call(host, 'workspace.status', { id: ws.id }).then((s) =>
        setPop({
          k: 'choose',
          at: Date.now(),
          text:
            t('tui.switchPr', { n: to.number, branch: to.crossRepo ? `pr/${to.number}` : to.head, name: wsLabel(ws) })
            + (s.dirty ? t('tui.switchDirty') : ''),
          opts: {
            y: () =>
              call(host, 'workspace.switch', { id: ws.id, pr: to.number, ...(s.dirty && { force: true }) }).then(
                (r) => {
                  if (r.existing) return pickWs(wsId(host, r.id))
                  return call(host, 'workspace.status', { id: ws.id }).then((st) =>
                    setWsStatus({ for: `${host}/${ws.id}`, st }),
                  )
                },
              ),
          },
        }),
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

  return { slashRun, removeWs, restoreWs, restartHostd, moveWs, gitOp, stackStep, prView, openChecks }
}
export type WsOps = ReturnType<typeof useWsOps>
