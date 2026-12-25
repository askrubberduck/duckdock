/** @jsxImportSource react */
// Move a worktree workspace, a task, a folder's chat or a whole project to another connected host.
import { useEffect, useState } from 'react'

import { moveRow, type Moving, movingName } from '../client/move-project.ts'
import { readHost } from '../client/scope.ts'
import { cloneDir } from '../client/sidebar.ts'
import { state, msg, tilde } from '../client/store.ts'
import { moveTargets, taskTrees } from '../client/task-folder.ts'
import { t, tn } from '../i18n/index.ts'
import { type Project, type ProjectId, secretNames, type Session, type Workspace } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { FolderPick } from './folders.tsx'
import { LogView } from './term.tsx'
import { Seg, Select } from './ui/menu.tsx'
import { Confirm, Dialog, DialogX } from './ui/ui.tsx'

// Move what to another connected host (serve runs move.ts). The project there: one with the same origin, a clone, or a
// folder added as a project (a task's: a folder with its repositories); a workspace's branch that diverged there can be
// overwritten or renamed. moved: a workspace or a chat landed. done: all of it did; its warnings: what it lacks there
// (secrets, chat env left behind), for the toast.
export function MoveModal({
  client,
  host,
  what,
  to: init,
  close,
  moved,
  done,
}: {
  client: WsClient
  host: string
  what: Moving
  to: string
  close: () => void
  moved: (host: string, from: Workspace | Session, to: Workspace | Session) => void
  done: (host: string, last: Workspace | Session | undefined, warnings: string[]) => void
}) {
  const w = what.k === 'ws' ? what.w : undefined,
    task = w?.mode === 'task' ? w : undefined,
    src = state.hosts.find((x) => x.name === host)
  const projectId = what.k === 'project' ? what.p.id : (what.k === 'ws' ? what.w : what.s.workspace).projectId,
    p = src?.projects.find((x) => x.id === projectId)
  const n = w ? (src?.sessions.filter((s) => s.workspace.id === w.id && !s.archivedAt).length ?? 0) : 0
  const others = state.hosts.filter((x) => x.connected && x.name !== host).map((x) => x.name)
  const [to, setTo] = useState(init)
  const [info, setInfo] = useState<{
    to: string
    origin: string | null
    matches: Project[]
    repos: string // a task's
    missing: string[]
  } | null>(null)
  const [how, setHow] = useState<'match' | 'clone' | 'add'>('match')
  const [pick, setPick] = useState<ProjectId | ''>('')
  const [url, setUrl] = useState('')
  const [path, setPath] = useState('')
  const [chats, setChats] = useState(true)
  const [browse, setBrowse] = useState(false)
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState(false)
  const [log, setLog] = useState('')
  const [err, setErr] = useState('')
  const [left, setLeft] = useState<string[]>([]) // a project's, not moved
  const [diverged, setDiverged] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setInfo(null)
    setDiverged(null)
    // The source project's approved origin: what it clones and matches, never an agent's set-url.
    const approved = p?.approvedOrigin
    const projects = [projectId, ...(src && task ? taskTrees(src, task).map((x) => x.w.projectId) : [])]
    void Promise.all([
      Promise.resolve(approved ?? null),
      Promise.all(
        projects.map((project) =>
          readHost(client.call, host, 'settings', { project }).then(
            (v) => secretNames(v.effective),
            (): string[] => [],
          ),
        ),
      ).then((l) => [...new Set(l.flat())]),
      readHost(client.call, to, 'secrets').then(
        (l) => l.map((x) => x.name),
        (): string[] => [],
      ),
    ]).then(async ([origin, names, have]) => {
      const dest = state.hosts.find((x) => x.name === to),
        none = { projects: [], repos: '' }
      const { projects: matches, repos } =
        src && p && dest ? await moveTargets(client.call, src, p, dest, task).catch(() => none) : none
      if (!live) return
      setInfo({ to, origin, matches, repos, missing: names.filter((n) => !have.includes(n)) })
      setHow(task || matches.length ? 'match' : origin ? 'clone' : 'add')
      setPick(matches.length === 1 ? matches[0]!.id : '')
      setUrl(origin ?? '')
      setPath(
        p && !p.git
          ? tilde(host, p.path)
          : cloneDir(
              origin
                ?.replace(/\.git$/, '')
                .split(/[/:]/)
                .pop() || movingName(what),
            ),
      )
    })
    return () => void (live = false)
  }, [to])
  const cur = info?.to === to ? info : null
  async function go(onDiverged?: 'overwrite' | 'rename') {
    setBusy(true)
    setLog('')
    setErr('')
    setLeft([])
    if (!onDiverged) setDiverged(null) // a refused overwrite still offers rename
    try {
      let project = pick
      const dest = path.replace(/(.)\/$/, '$1') // picked folders end in /
      if (how !== 'match') {
        // Kept as a match: a retry after a diverged branch must not clone again.
        const p =
          how === 'clone'
            ? await client.call(to, 'project.clone', { url, path: dest })
            : await client.call(to, 'project.add', { path: dest })
        setInfo((x) => x && { ...x, matches: [...x.matches.filter((m) => m.id !== p.id), p] })
        setHow('match')
        setPick((project = p.id))
      }
      if (!project) throw new Error('no project picked') // ready requires one: never thrown
      let last: Workspace | Session | undefined
      const r = await moveRow(
        client,
        state.hosts.find((x) => x.name === host)!, // as it is now: a second run moves what the first left
        what,
        to,
        project,
        (from, there) => moved(to, from, (last = there)),
        setLog,
        { chats, ...(onDiverged && { onDiverged }) },
      )
      if ('diverged' in r) setDiverged(r.diverged)
      else if ('left' in r && r.left.length) setLeft(r.left)
      else
        return done(to, last, [
          ...(r.missingSecrets.length
            ? [t('move.secretsShort', { host: to, names: r.missingSecrets.join(', ') })]
            : []),
          ...(r.envDropped.length ? [t('move.envDropped', { names: r.envDropped.join(', ') })] : []),
        ])
    } catch (e) {
      setErr(msg(e))
    }
    setBusy(false)
  }
  const ready = !!cur && (how === 'match' ? !!pick : how === 'clone' ? !!url && !!path : !!path)
  return (
    <Dialog
      aria-busy={busy}
      dirty={typed}
      onInput={() => setTyped(true)}
      onClose={close}
      style={{ width: 'min(560px, 92vw)' }}
    >
      <div className="dialog-head">
        <h2 className="title">{t('move.title', { name: movingName(what) })}</h2>
        <DialogX />
      </div>
      <span className="xs muted">
        {t(task ? 'move.noteTask' : w ? 'move.note' : what.k === 'chat' ? 'move.noteChat' : 'move.noteProject', {
          host,
        })}
      </span>
      {n > 1 && <span className="xs muted">{tn('move.withChats', n)}</span>}
      <div className="setting-row compact">
        <span className="xs muted">{t('move.host')}</span>
        <Select
          value={to}
          onChange={setTo}
          label={t('move.host')}
          options={others.map((h) => ({ value: h, label: h }))}
        />
      </div>
      {!cur ? (
        <div className="muted">{t('common.loading')}</div>
      ) : (
        <>
          <div className="setting-row compact">
            <span className="xs muted">{t('move.project')}</span>
            <div className="vstack">
              {!task && (
                <Seg
                  value={how}
                  onChange={setHow}
                  options={[
                    {
                      value: 'match',
                      label: t(p && !p.git ? 'move.how.path' : 'move.how.match'),
                      disabled: !cur.matches.length,
                    },
                    ...(cur.origin ? [{ value: 'clone' as const, label: t('move.how.clone') }] : []),
                    { value: 'add', label: t('move.how.add') },
                  ]}
                />
              )}
              {!cur.matches.length && (
                <span className="xs muted">
                  {task
                    ? t('move.noFolder', { host: to, repos: cur.repos })
                    : cur.origin
                      ? t('move.noMatch', { host: to, origin: cur.origin })
                      : t('move.noOrigin', { host: to })}
                </span>
              )}
              {how === 'match' && (
                <span className="hrow flex-wrap">
                  {cur.matches.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`chip${p.id === pick ? ' on' : ''}`}
                      onClick={() => setPick(p.id)}
                      title={p.path}
                    >
                      {p.name} <span className="muted">{tilde(to, p.path)}</span>
                    </button>
                  ))}
                </span>
              )}
            </div>
          </div>
          {how === 'clone' && (
            <label className="setting-row compact">
              <span className="xs muted">{t('move.url')}</span>
              <input
                className="input mono"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          )}
          {how !== 'match' && (
            <div className="setting-row compact">
              <span className="xs muted">{t('move.path', { host: to })}</span>
              <div className="vstack">
                <div className="hrow gap-2">
                  {!browse && (
                    <input
                      className="input mono grow"
                      value={path}
                      onChange={(e) => setPath(e.target.value)}
                      placeholder="~/code/repo"
                      aria-label={t('move.path', { host: to })}
                    />
                  )}
                  <button
                    className="btn"
                    type="button"
                    aria-expanded={browse}
                    onClick={() => setBrowse(!browse)}
                  >
                    {t(browse ? 'move.browseHide' : 'move.browse')}
                  </button>
                </div>
                {browse && (
                  <FolderPick
                    call={client.call}
                    host={to}
                    q={path}
                    set={setPath}
                  />
                )}
              </div>
            </div>
          )}
          {w && (
            <div className="setting-row compact">
              <span className="xs muted">{t('history.title')}</span>
              <label className="check xs">
                <input
                  className="cb"
                  type="checkbox"
                  checked={chats}
                  onChange={(e) => setChats(e.target.checked)}
                />
                {t('move.chats')}
              </label>
            </div>
          )}
          {cur.missing.length > 0 && (
            <div className="banner warn">{t('move.secrets', { host: to, names: cur.missing.join(', ') })}</div>
          )}
        </>
      )}
      {diverged && (
        <div className="banner warn stack">
          {t('move.diverged', { branch: diverged, host: to })}
          <div className="dialog-foot">
            <button
              className="btn sm"
              type="button"
              disabled={busy}
              onClick={() => go('rename')}
            >
              {t('move.rename', { branch: diverged })}
            </button>
            <Confirm
              label={t('move.overwrite')}
              danger
              act={() => go('overwrite')}
            />
          </div>
        </div>
      )}
      {left.length > 0 && (
        <div className="banner warn stack">
          {t('move.left', { host })}
          {left.map((x, i) => (
            <span key={i}>{x}</span>
          ))}
        </div>
      )}
      {log && <LogView text={log} />}
      {err && <div className="banner err">{err}</div>}
      <div className="dialog-foot">
        <button
          className="btn sm"
          type="button"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn solid sm"
          disabled={busy || !ready || !!diverged}
          onClick={() => go()}
        >
          {busy ? '…' : t('move.go')}
        </button>
      </div>
    </Dialog>
  )
}
