import { useState, useRef, useEffect } from 'react'

import {
  type ChangedFile,
  diffParams,
  changedFiles,
  watchEdits,
  fileOrder,
  turnPicks,
  liveTurn,
} from '../../client/changes.ts'
import { diffBases, defaultPick } from '../../client/prs.ts'
import { state, loadPrs, notify } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type DiffCommit, type WorkspaceStatus } from '../../protocol.ts'
import { LOAD_DELAY, run } from '../nav.ts'
import { wsStack } from '../panel.tsx'
import { type Away } from './use-away.ts'
import { type Nav } from './use-nav.ts'

type ChangesModel = Pick<Nav, 'at' | 'cur' | 'mainRef' | 'mode' | 'view'>
  & Pick<Away, 'away'> & { call: Client['call']; client: Client }
// The changes tab: the workspace's status, its diff against a base, a commit or a turn, and the picked file.
export function useChanges(m: ChangesModel) {
  const { at, away, call, client, cur, mainRef, mode, view } = m
  const w = at?.w
  const [diffPick, setDiffPick] = useState('') // the changes' pick, client/changes.ts diffParams (a base: b, below)
  const [commits, setCommits] = useState<DiffCommit[]>([]) // the last diff's, for [ ]
  // The changes' picked file, by path (a refresh may list new files before it); none: the first shown. A ref too: keys
  // in one burst see the file the one before picked.
  const [filePath, setFilePathState] = useState<string>()
  const filePathRef = useRef<string>(undefined)
  const setFilePath = (p: string | undefined) => setFilePathState((filePathRef.current = p))
  const [diff, setDiff] = useState<{ for: string; files: ChangedFile[] } | null>(null)
  const [diffTick, setDiffTick] = useState(0) // the diff on screen asked again (watchEdits, back from the editor)
  const [asTree, setAsTree] = useState(false) // the changes' files as a folder tree (t), else flat
  const [folded, setFolded] = useState<{ for: string; paths: Set<string> }>({ for: '', paths: new Set() })
  // workspace.status (ahead/behind, dirty, chat costs) of the selected workspace, for the changes title (also
  // collapsed) and the workspace view; again with each diff load.
  const statusKey = w ? `${at.h.name}/${w.id}` : ''
  const [wsStatus, setWsStatus] = useState<{ for: string; st: WorkspaceStatus } | null>(null)
  useEffect(() => {
    if (!statusKey || !at || !w) return
    let live = true
    const timer = setTimeout(
      () =>
        call(at.h.name, 'workspace.status', { id: w.id }).then(
          (st) => live && setWsStatus({ for: statusKey, st }),
          () => {},
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [statusKey, diff])
  const st = wsStatus?.for === statusKey ? wsStatus.st : null
  // f P U: workspace.git fetch, pull, push on the selected workspace; gitBusy: the one running, for the workspace view.
  const [gitBusy, setGitBusy] = useState<{ for: string; op: 'fetch' | 'pull' | 'push' } | null>(null)
  // Changes: the workspace's branch diff against a base (b steps through the app's diffBases; one no longer offered
  // falls back to the workspace's own), or what is not committed, one commit, or the selected chat's turn N ([ ]).
  const bases = w ? (({ pr, stack }) => diffBases(pr, stack))(wsStack(at.h, w, st)) : []
  const defPick = w ? defaultPick(wsStack(at.h, w, st).pr) : '' // a merged PR's own changes, else the branch
  const [base, setBase] = useState<string>()
  useEffect(() => setBase(undefined), [statusKey])
  const diffBase = bases.some((b) => b.value === base) ? base : undefined
  const vs =
    diffPick === '' && diffBase !== undefined
      ? ` · ${t('diff.vs')}${bases.find((b) => b.value === diffBase)!.label}`
      : ''
  // Loaded while the changes tab shows (then its tab shows the file count), not on every workspace picked.
  // None for an archived workspace: archive drops the worktree, so nothing to diff.
  const diffKey =
    w && !w.archivedAt
      ? `${at.h.name}/${w.id}/${diffPick.startsWith('t:') ? (cur ? `${cur.session.id}#${diffPick}` : '') : diffPick}/${diffBase ?? ''}`
      : ''
  useEffect(() => setFilePath(undefined), [diffKey])
  const diffShown = view === 'changes'
  useEffect(() => {
    if (!diffKey || !diffShown || !at || !w) return
    let live = true
    // Debounced: arrowing through rows loads only the one it stops on.
    const timer = setTimeout(
      () =>
        run(
          call(at.h.name, 'workspace.diff', {
            id: w.id,
            ...(diffPick ? diffParams(diffPick, cur?.session.id) : diffBase !== undefined && { base: diffBase }),
          }).then(({ patch, stat, commits }) => {
            if (live) (setDiff({ for: diffKey, files: changedFiles(patch, stat) }), setCommits(commits))
          }),
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [diffKey, diffTick, diffShown])
  useEffect(
    () => (diffKey && at && w ? watchEdits(client, at.h.name, w.id, () => setDiffTick((n) => n + 1)) : undefined),
    [diffKey],
  )
  useEffect(() => void (setDiffPick((p) => (p.startsWith('t:') ? defPick : p)), (mode.current.escAt = 0)), [cur?.key])
  useEffect(() => void setDiffPick(defPick), [statusKey, defPick])
  useEffect(() => setCommits([]), [statusKey])
  const files = diff?.for === diffKey ? diff.files : null
  const order = files ? fileOrder(files, asTree) : []
  const picked = files?.findIndex((f) => f.path === filePath) ?? -1
  const fileIdx = picked >= 0 ? picked : (order[0] ?? 0)
  const file = files?.[fileIdx]
  // The diff follows the file picked in the list: its header to the top.
  useEffect(() => {
    if (view !== 'changes') return
    const timer = setTimeout(() => {
      const b = mainRef.current,
        c = b?.content.getChildren().find((x) => x.id === `cf-${file?.path}`)
      if (b && c) b.scrollTo(c.y - b.content.y)
    })
    return () => clearTimeout(timer)
  }, [file?.path, view, !diff])
  const fold = folded.for === diffKey ? folded.paths : new Set<string>()
  const toggleFold = (path: string) =>
    setFolded((x) => {
      const paths = new Set(x.for === diffKey ? x.paths : [])
      if (!paths.delete(path)) paths.add(path)
      return { for: diffKey, paths }
    })
  // PRs of every git project on a connected host, for the badges: now, every 60 s (not while away), and on picking a workspace.
  const gitProjects = state.hosts.flatMap((h) =>
    h.connected ? h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const) : [],
  )
  useEffect(() => {
    if (away) return
    const load = () => gitProjects.forEach(([h, p]) => void loadPrs(client, h, p))
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [gitProjects.join(), away])
  useEffect(() => void (w && at.p.git && at.h.connected && loadPrs(client, at.h.name, at.p.id)), [statusKey])
  function turnStep(d: number) {
    if (!w) return false
    // Cycle: a merged PR's own changes, branch, uncommitted, the branch's commits (newest first), the chat's turns
    // (client/changes.ts turnPicks).
    const last = cur && state.events.get(cur.key)?.findLast((e) => e.type === 'turn_end')
    const opts = [
      ...(defPick ? [defPick] : []),
      '',
      'u',
      ...commits.map((c) => `c:${c.sha}`),
      ...turnPicks(last?.type === 'turn_end' ? last.turn : 0, liveTurn(cur?.session)).map((n) => `t:${n}`),
    ]
    setDiffPick(opts[(opts.indexOf(diffPick) + d + opts.length) % opts.length]!)
  }
  // The open chat's running turn (liveTurn): picked, false without one.
  const turnLive = () => {
    const n = liveTurn(cur?.session)
    return n !== undefined && (setDiffPick(`t:${n}`), true)
  }
  function baseStep() {
    if (!bases.length) return void notify(t('tui.noBases'))
    setDiffPick('')
    setBase(bases[(bases.findIndex((b) => b.value === diffBase) + 1) % bases.length]!.value)
  }

  return {
    diffPick,
    commits,
    filePathRef,
    setFilePath,
    setDiffTick,
    asTree,
    setAsTree,
    statusKey,
    setWsStatus,
    st,
    gitBusy,
    setGitBusy,
    vs,
    diffKey,
    files,
    order,
    fileIdx,
    file,
    fold,
    toggleFold,
    turnStep,
    turnLive,
    baseStep,
  }
}
export type Changes = ReturnType<typeof useChanges>
