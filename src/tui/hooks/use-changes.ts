import { useState, useRef, useEffect, useMemo } from 'react'

import { changedFiles, watchEdits, fileOrder, diffPicks, liveTurn, pickOnChatSwitch } from '../../client/changes.ts'
import { notify } from '../../client/notices.ts'
import { askedPick, diffBases, defaultPick } from '../../client/prs/prs.ts'
import { state, loadPrs } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { useDiff, useGitPoll, useWsStatus } from '../../client/use-ws-git.ts'
import { t } from '../../i18n/index.ts'
import { LOAD_DELAY } from '../nav.ts'
import { wsStack } from '../panel/info.tsx'
import { type Nav } from './use-nav.ts'

type ChangesModel = Pick<Nav, 'at' | 'cur' | 'mainRef' | 'mode' | 'view'> & { call: Client['call']; client: Client }
// The changes tab: the workspace's status, its diff against a base, a commit or a turn, and the picked file.
export function useChanges(m: ChangesModel) {
  const { at, call, client, cur, mainRef, mode, view } = m
  const w = at?.w
  const [diffPick, setDiffPick] = useState('') // the changes' pick, client/changes.ts diffParams (a base: b, below)
  // The changes' picked file, by path (a refresh may list new files before it); none: the first shown. A ref too: keys
  // in one burst see the file the one before picked.
  const [filePath, setFilePathState] = useState<string>()
  const filePathRef = useRef<string>(undefined)
  const setFilePath = (p: string | undefined) => setFilePathState((filePathRef.current = p))
  const [diffTick, setDiffTick] = useState(0) // the diff and the status asked again (watchEdits, the editor, the poll)
  const [asTree, setAsTree] = useState(false) // the changes' files as a folder tree (t), else flat
  const [folded, setFolded] = useState<{ for: string; paths: Set<string> }>({ for: '', paths: new Set() })
  // workspace.status (ahead/behind, dirty, chat costs) of the selected workspace, for the changes title (also
  // collapsed) and the workspace view; again with each diff asked (client/use-ws-git.ts).
  const statusKey = w ? `${at.h.name}/${w.id}` : ''
  const { st, err: stErr } = useWsStatus(call, at?.h.name, w?.id, { delay: LOAD_DELAY, again: [diffPick, diffTick] })
  // Each minute the status and the diff asked again; no quiet fetch, unlike the app: the human has not chosen it here.
  useGitPoll(call, at && w && { host: at.h.name, ws: w.id, up: at.h.connected }, st, () => setDiffTick((n) => n + 1), {
    fetch: false,
  })
  // Changes: the workspace's branch diff against a base (b steps through the app's diffBases, as a b: pick; one no
  // longer offered falls back to the default pick), or what is not committed, one commit, or the selected chat's turn
  // N ([ ]).
  const around = w ? wsStack(at.h, w, st) : undefined
  const bases = diffBases(around?.pr, around?.stack ?? null)
  const askPick = askedPick(diffPick, around?.pr, around?.stack ?? null, st)
  const task = w?.mode === 'task',
    end = cur && state.events.get(cur.key)?.findLast((e) => e.type === 'turn_end'),
    ended = end?.type === 'turn_end' ? end.turn : 0
  // a merged PR's own changes, else the branch; a task's: its chat's last turn
  const defPick = task ? (ended ? `t:${ended}` : '') : w ? defaultPick(around?.pr) : ''
  const pickOf = (b: (typeof bases)[number]) => (b.value === undefined ? '' : `b:${b.value}`)
  const vs = diffPick.startsWith('b:')
    ? ` · ${t('diff.vs')}${bases.find((b) => pickOf(b) === diffPick)?.label ?? diffPick.slice(2)}`
    : ''
  // Loaded while the changes tab shows (then its tab shows the file count), not on every workspace picked.
  // None for an archived workspace: archive drops the worktree, so nothing to diff.
  const diffKey =
    w && !w.archivedAt
      ? `${at.h.name}/${w.id}/${diffPick.startsWith('t:') ? (cur ? `${cur.session.id}#${diffPick}` : '') : diffPick}`
      : ''
  useEffect(() => setFilePath(undefined), [diffKey])
  // Debounced: arrowing through rows loads only the one it stops on.
  const [res, , listed] = useDiff(
    client,
    at?.h.name ?? '',
    w?.id ?? '',
    st?.branch ?? w?.branch ?? null,
    cur?.session.id,
    askPick,
    String(diffTick),
    undefined,
    !!diffKey && view === 'changes',
    LOAD_DELAY,
  )
  const commits = listed ?? [] // the last diff's, for [ ]
  useEffect(
    () => (diffKey && at && w ? watchEdits(client, at.h.name, w.id, () => setDiffTick((n) => n + 1)) : undefined),
    [diffKey],
  )
  useEffect(() => void (setDiffPick((p) => pickOnChatSwitch(p, defPick)), (mode.current.escAt = 0)), [cur?.key])
  useEffect(() => void setDiffPick(defPick), [statusKey, defPick])
  useEffect(() => setDiffPick((p) => (p.startsWith('b:') ? defPick : p)), [bases.map((b) => b.value).join('\0')])
  const files = useMemo(() => (res ? changedFiles(res.patch, res.stat) : null), [res])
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
  }, [file?.path, view, !res])
  const fold = folded.for === diffKey ? folded.paths : new Set<string>()
  const toggleFold = (path: string) =>
    setFolded((x) => {
      const paths = new Set(x.for === diffKey ? x.paths : [])
      if (!paths.delete(path)) paths.add(path)
      return { for: diffKey, paths }
    })
  // The PRs of the workspace picked, at once (the poll is client/use-lists-poll.ts, in app.tsx).
  useEffect(() => void (w && at.p.git && at.h.connected && loadPrs(client, at.h.name, at.p.id)), [statusKey])
  function turnStep(d: number) {
    if (!w) return false
    // Cycle through client/changes.ts diffPicks; a base is b's, so the branch is one stop.
    const opts = diffPicks({
      def: defPick,
      branch: [diffPick.startsWith('b:') ? diffPick : ''],
      commits,
      lastEnded: ended,
      running: liveTurn(cur?.session),
      pick: diffPick,
      task,
    })
    if (!opts.length) return false // a task before its chat's first turn
    setDiffPick(opts[(opts.indexOf(diffPick) + d + opts.length) % opts.length]!)
  }
  // The open chat's running turn (liveTurn): picked, false without one.
  const turnLive = () => {
    const n = liveTurn(cur?.session)
    return n !== undefined && (setDiffPick(`t:${n}`), true)
  }
  function baseStep() {
    if (!bases.length) return void notify(t('tui.noBases'))
    setDiffPick(pickOf(bases[(bases.findIndex((b) => pickOf(b) === diffPick) + 1) % bases.length]!))
  }

  return {
    diffPick,
    commits,
    filePathRef,
    setFilePath,
    setDiffTick,
    asTree,
    setAsTree,
    stErr,
    st,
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
