/** @jsxImportSource react */
// Add project: one dialog, a tab a source. Folder picks (or makes) a folder on the host; Clone clones GitHub's owner/repo
// or any git URL into the root folder, or opens the project when the repo is there already; from another host it clones
// several of that host's projects, one at a time. New makes a git project (and, if asked, its private GitHub repo), then
// its first workspace, and opens it. The tab is remembered.
import { useEffect, useRef, useState } from 'react'

import { notify } from '../client/notices.ts'
import { forgeRepos, repoMade, repoOn } from '../client/prs.ts'
import { addToHost, groups, matchOn, repoDir, type Group } from '../client/sidebar.ts'
import { msg, state, tilde } from '../client/store.ts'
import { parent } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  dirName,
  type ForgeKind,
  FORGES,
  ghShorthand,
  isKind,
  type Project,
  REPO_FORGES,
  type Result,
  type Workspace,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { FolderPick, useFolders } from './folders.tsx'
import { ALL, folderRows, fromRows, NEW_DIR, sourceRows, type FromRow } from './items/add-project.ts'
import { isMod, keyChar, MAC, MOD } from './keys.ts'
import { usePhone } from './phone.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { ListStatus } from './ui/list.tsx'
import { PickList, Seg } from './ui/menu.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

export type AddMode = 'folder' | 'clone' | 'new'
const MODES: AddMode[] = ['folder', 'clone', 'new']

// A clone source that is a URL (scheme://… or the scp form user@host:path), not a filter of the gh list.
const isUrl = (s: string) => /^[a-z][\w+.-]*:\/\/|^[\w.-]+@[^\s:]+:/i.test(s)
const join = (root: string, name: string) => `${root.replace(/\/+$/, '')}/${name}`
// A project of the batch clone from another host: waits, runs, then ok or err (err: its error's text).
type Job = { id: string; name: string; g: Group; path: string; st: 'wait' | 'run' | 'ok' | 'err'; err?: string }

// A forge's owners and owner's repos on the host (forge.repos); owners stay from the host's last answer while another
// owner loads.
function useForgeRepos(call: WsClient['call'], host: string | null, forge: ForgeKind, owner: string | undefined) {
  const key = `${host}\0${forge}\0${owner ?? ''}`
  const [r, setR] = useState<{ host: string; key: string; v?: Result<'forge.repos'>; e?: unknown } | null>(null)
  useEffect(() => {
    if (!host) return
    let live = true
    forgeRepos(call, host, forge, owner).then(
      (v) => live && setR({ host, key, v }),
      (e) => live && setR({ host, key, e }),
    )
    return () => void (live = false)
  }, [key])
  const cur = r?.host === host && r.key.startsWith(`${host}\0${forge}\0`) ? r : null
  return { owners: cur?.v?.owners ?? [], repos: r?.key === key ? r.v?.repos : undefined, err: cur?.e }
}

// The projects of every connected host with origin's repo (project.match), once origin stops changing; null while
// that answer is out: no match is known yet.
function useMatch(call: WsClient['call'], origin: string | null) {
  const [m, setM] = useState<{ origin: string; hits: { host: string; p: Project }[] } | null>(null)
  useEffect(() => {
    if (!origin) return
    let live = true
    const timer = setTimeout(
      () =>
        void matchOn(
          call,
          state.hosts.filter((h) => h.connected).map((h) => h.name),
          origin,
        ).then((hits) => live && setM({ origin, hits })),
      250,
    )
    return () => (clearTimeout(timer), void (live = false))
  }, [origin])
  return !origin ? [] : m?.origin === origin ? m.hits : null
}

export function AddProject({
  call,
  host,
  q,
  mode,
  set,
  add,
  open,
  openWs,
  close,
}: {
  call: WsClient['call']
  host: string
  q: string // the Folder tab's path
  mode: AddMode
  set: (host: string, q: string, mode: AddMode) => void
  add: (host: string, path: string) => Promise<void>
  open: (host: string, p: Project) => Promise<void>
  openWs: (host: string, id: Workspace['id']) => void
  close: () => void
}) {
  const { valid, dir, tail, cur, items, empty, up } = useFolders(call, host, q)
  const phone = usePhone()
  const [busy, setBusy] = useState(false)
  const [naming, setNaming] = useState<string | null>(null) // the new folder's name, while it is typed
  const [rootBy, setRoot] = useState<Record<string, string>>({})
  const [browse, setBrowse] = useState(false)
  const [src, setSrc] = useState('')
  const [named, setNamed] = useState<string | null>(null) // the project folder as typed; null: repoDir of the source
  const [ownerBy, setOwner] = useState<Record<string, string>>({}) // by host and forge
  const [forgeBy, setForge] = useState<Record<string, ForgeKind>>({}) // the repos' forge, by host
  const [err, setErr] = useState<unknown>(null)
  const [fromBy, setFrom] = useState<Record<string, string>>({}) // the Clone tab's other host, by the dialog's host
  const [picked, setPicked] = useState<string[]>([]) // its projects checked, by group key
  const [fq, setFq] = useState('') // their filter
  const [batch, setBatch] = useState<{ from: string; root: string; jobs: Job[] } | null>(null)
  const [newName, setNewName] = useState('')
  const [withRepo, setWithRepo] = useState(false)
  const [newOwner, setNewOwner] = useState<string | null>(null)
  const alive = useRef(true)
  const cloning = useRef(false)
  useEffect(() => () => void (alive.current = false), [])
  const at = useRef({ host, mode }) // where the dialog is now: a late answer for another host or tab is dropped
  at.current = { host, mode }

  const recent = prefs().recentDirs[host]?.[0]
  const root = rootBy[host] ?? (recent ? `${tilde(host, recent)}/` : '~/code/')
  const source = src.trim()
  const short = ghShorthand(source)
  const url = isUrl(source)
  const forge = forgeBy[host] ?? REPO_FORGES[0] ?? 'github',
    forgeName = FORGES[forge].name,
    ownerKey = `${host}\0${forge}`
  const gh = useForgeRepos(call, mode === 'folder' ? null : host, forge, ownerBy[ownerKey])
  const from = state.hosts.find((x) => x.connected && x.name === fromBy[host])?.name // gone when that host drops
  const hits = useMatch(call, mode === 'clone' && (short || url) ? (short ?? source) : null)
  const here = hits?.find((x) => x.host === host)
  const there = here ? undefined : hits?.[0]
  const name = named ?? repoDir(source)
  const dest = join(root, name)

  const pick = (m: AddMode) => (setPrefs({ addMode: m }), setErr(null), setBrowse(false), set(host, q, m))
  const go = (path: string) => {
    if (busy) return
    setBusy(true)
    add(host, path).catch((e) => (notify(e), setBusy(false)))
  }
  // Busy till done; closed meanwhile, the result is a toast.
  const run = (p: Promise<Project>) => {
    setBusy(true)
    setErr(null)
    p.then(
      (x) =>
        void (alive.current
          ? open(host, x).catch((e) => (notify(e), setBusy(false)))
          : notify(t('side.cloned', { name: x.name, host }), 'ok')),
      (e) => (alive.current ? (setErr(e), setBusy(false)) : notify(e)),
    )
  }
  const clone = () => {
    const g =
      there && groups(state.hosts).find((x) => x.on.some((o) => o.h.name === there.host && o.p.id === there.p.id))
    run((g && addToHost(call, g, host, dest)) || call(host, 'project.clone', { url: source, path: dest }))
  }
  const mkdir = (n: string) => {
    const path = `${dir.replace(/\/?$/, '/')}${n}`
    void call(host, 'fs.mkdir', { path }).then(
      () =>
        alive.current
        && at.current.host === host
        && at.current.mode === 'folder'
        && (setNaming(null), set(host, `${path}/`, 'folder')),
      (e) => notify(e),
    )
  }

  // One at a time; a failure does not stop the rest. Collapsed (the dialog closed), each result is a toast.
  // One batch a dialog: the ref catches a second call in the same tick (a double click), before the batch renders.
  const cloneMany = async (rows: { id: string; name: string; g: Group; dir: string }[], src: string) => {
    if (cloning.current) return
    cloning.current = true
    const jobs: Job[] = rows.map((x) => ({ ...x, path: join(root, x.dir), st: 'wait' }))
    const upd = (i: number, j: Partial<Job>) =>
      setBatch((b) => b && { ...b, jobs: b.jobs.map((x, k) => (k === i ? { ...x, ...j } : x)) })
    setBatch({ from: src, root, jobs })
    for (const [i, j] of jobs.entries()) {
      upd(i, { st: 'run' })
      await addToHost(call, j.g, host, j.path)?.then(
        () => (upd(i, { st: 'ok' }), alive.current || notify(t('side.cloned', { name: j.name, host }), 'ok')),
        (e) => (
          upd(i, { st: 'err', err: msg(e) }),
          alive.current || notify(t('add.failed', { name: j.name, error: msg(e) }), 'error')
        ),
      )
    }
  }
  // Collapsed mid-batch, the failures seen so far become toasts, as the ones still to come will.
  const collapse = () => {
    const jobs = batch?.jobs ?? []
    if (jobs.some((j) => j.st === 'wait' || j.st === 'run'))
      for (const j of jobs) if (j.err) notify(t('add.failed', { name: j.name, error: j.err }), 'error')
    close()
  }
  // project.create, then its first workspace, which opens. A forge's failure leaves the project local: a toast says so.
  // Closed meanwhile, or moved to another host or tab, the dialog opens nothing: a toast tells the result.
  const create = (owner: string | undefined) => {
    setBusy(true)
    setErr(null)
    const name = newName.trim()
    const stale = () => !alive.current || at.current.host !== host || at.current.mode !== 'new'
    call(host, 'project.create', { name, parent: root, ...(owner && repoOn(forge, owner)) }).then(
      async (r) => {
        const p = r.project,
          g = repoMade(r)
        if (g && 'error' in g) notify(t('add.repoFailed', { error: g.error, forge: forgeName }), 'error')
        const w = await call(host, 'workspace.create', { project: p.id, mode: 'worktree' }).catch(
          (e) => (notify(e), null),
        )
        if (stale()) notify(t('add.created', { name, host }), 'ok')
        else if (w) openWs(host, w.id)
        else await open(host, p) // the project's empty state offers a workspace
      },
      (e) => (stale() ? notify(e) : (setErr(e), setBusy(false))),
    )
  }

  const keepFocus = (e: React.MouseEvent) => e.preventDefault() // chips leave the caret in the path input
  const hostChips = (
    <div className="vstack gap-1">
      <span className="xs muted">{t('add.host')}</span>
      <div className="chips">
        {state.hosts.map((x) => (
          <button
            key={x.name}
            className={`chip${x.name === host ? ' on' : ''}`}
            disabled={!x.connected || busy}
            onMouseDown={keepFocus}
            onClick={() => (setErr(null), setPicked([]), set(x.name, '~/', mode))}
          >
            {x.name}
            {x.connected ? '' : ` · ${t('common.disconnected')}`}
          </button>
        ))}
      </div>
    </div>
  )
  const rootField = (
    <>
      <div className="vstack gap-1">
        <label className="xs muted">{t('add.root')}</label>
        <span className="hrow gap-2">
          <input
            className="input mono grow"
            value={root}
            aria-label={t('add.root')}
            onChange={(e) => setRoot({ ...rootBy, [host]: e.target.value })}
          />
          <button
            className="btn"
            type="button"

            aria-expanded={browse}
            onClick={() => setBrowse(!browse)}
          >
            {t(browse ? 'move.browseHide' : 'add.browse')}
          </button>
        </span>
      </div>
      {browse && (
        <FolderPick
          call={call}
          host={host}
          q={root}
          set={(v) => setRoot({ ...rootBy, [host]: v })}
        />
      )}
    </>
  )

  const folderTab = () => {
    const target = (tail ? q : dir).replace(/(.)\/$/, '$1')
    const git = tail ? cur?.r?.dirs.find((d) => d.name === tail)?.git : cur?.r?.git
    const home = target === '~' || target === cur?.r?.home // the whole home folder: offered, not the obvious click
    const h = state.hosts.find((x) => x.name === host)
    const shortcuts = [
      ...new Set(
        ['~/', ...(prefs().recentDirs[host] ?? []), ...(h?.projects.map((p) => parent(p.path)) ?? [])].map((p) =>
          p === '~/' ? p : `${tilde(host, p).replace(/\/$/, '')}/`,
        ),
      ),
    ].slice(0, 8)
    const taken = naming !== null && !!cur?.r?.dirs.some((d) => d.name === naming)
    const nameOk = naming !== null && dirName(naming) && !taken
    const rows = folderRows({ valid, tail, dirs: items })
    return (
      <>
        <div className="chips">
          {shortcuts.map((s) => (
            <button
              key={s}
              className="chip"
              onMouseDown={keepFocus}
              onClick={() => set(host, s, mode)}
            >
              {s}
            </button>
          ))}
        </div>
        {naming !== null ? (
          <div className="pick">
            <div className="hrow gap-2">
              {'+ '}
              <input
                autoFocus
                className="input mono grow"
                value={naming}
                spellCheck={false}
                aria-label={t('add.newFolder')}
                aria-invalid={!nameOk}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setNaming(null))
                  else if (e.key === 'Enter' && !(e.metaKey || e.ctrlKey)) (e.preventDefault(), nameOk && mkdir(naming))
                }}
              />
              {!phone && <span className="muted">{t('add.newFolderKeys')}</span>}
            </div>
            <p className={`add-preview xs mono ${taken ? 'err' : 'muted'}`}>
              {taken
                ? t('add.taken', { path: `${dir}${naming}` })
                : t('add.creates', { path: `${dir.replace(/\/?$/, '/')}${naming}` })}
            </p>
          </div>
        ) : (
          <PickList
            key="folder"
            items={rows}
            q={q}
            setQ={(v) => set(host, v, mode)}
            filter={tail}
            placeholder="~/code/repo"
            empty={empty}
            onPick={(x) =>
              x.id === NEW_DIR ? setNaming('') : x.git ? go(dir + x.id) : set(host, `${dir}${x.id}/`, mode)
            }
            onKey={(e, sel) => {
              const atEnd = e.currentTarget.selectionStart === q.length
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !sel)) (e.preventDefault(), valid && go(target))
              else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && atEnd && sel)) {
                e.preventDefault()
                if (sel && sel.id !== NEW_DIR) set(host, `${dir}${sel.id}/`, mode)
              } else if (e.key === 'Backspace' && !tail && atEnd && valid)
                (e.preventDefault(), up && set(host, up, mode))
            }}
          />
        )}
        {cur?.r?.truncated && <div className="muted">{t('pick.truncated')}</div>}
        <div className="dialog-foot items-center">
          <span className="xs muted grow">
            {git === undefined ? '' : git ? t('pick.gitNote') : t('pick.folderNote')}
          </span>
          <button
            className={home ? 'btn' : 'btn solid'}
            disabled={busy || !valid || naming !== null}
            onClick={() => go(target)}
          >
            {busy ? '…' : t('pick.add', { path: target })}
          </button>
        </div>
        {!phone && <span className="xs muted">{t('pick.keys')}</span>}
      </>
    )
  }

  const cloneTab = () => {
    const repos = sourceRows({ host, source, url, repos: gh.repos ?? [], all: groups(state.hosts), now: Date.now() })
    const ghErr = gh.err && (isKind(gh.err, 'gh') || isKind(gh.err, 'forge'))
    const cmd = there
      ? `git clone ${there.p.approvedOrigin}`
      : short
        ? `gh repo clone ${source}`
        : `git clone ${source}`
    // Clone or Open waits for the match of this source: before it, an added repo would be cloned again.
    const ready = !!source && dirName(name) && !busy && hits !== null
    const primary = () => (here ? !busy && run(Promise.resolve(here.p)) : ready && clone())
    const others = state.hosts.filter((x) => x.connected && x.name !== host)
    const chips = (gh.owners.length > 0 || others.length > 0 || REPO_FORGES.length > 1) && (
      <div className="chips">
        {REPO_FORGES.length > 1
          && REPO_FORGES.map((k) => (
            <button
              key={k}
              className={`chip${!from && k === forge ? ' on' : ''}`}
              onMouseDown={keepFocus}
              onClick={() => (setForge({ ...forgeBy, [host]: k }), setFrom({ ...fromBy, [host]: '' }))}
            >
              {FORGES[k].name}
            </button>
          ))}
        {REPO_FORGES.length > 1 && gh.owners.length > 0 && <span className="muted">·</span>}
        {gh.owners.map((o) => (
          <button
            key={o}
            className={`chip${!from && o === (ownerBy[ownerKey] ?? gh.owners[0]) ? ' on' : ''}`}
            onMouseDown={keepFocus}
            onClick={() => (setOwner({ ...ownerBy, [ownerKey]: o }), setFrom({ ...fromBy, [host]: '' }))}
          >
            {o}
          </button>
        ))}
        {gh.owners.length > 0 && others.length > 0 && <span className="muted">·</span>}
        {others.map((x) => (
          <button
            key={x.name}
            className={`chip${from === x.name ? ' on' : ''}`}
            onMouseDown={keepFocus}
            onClick={() => (setFrom({ ...fromBy, [host]: x.name }), setPicked([]), setFq(''), setErr(null))}
          >
            {t('add.fromHost', { host: x.name })}
          </button>
        ))}
      </div>
    )
    if (from) return fromList(from, chips)
    return (
      <>
        {chips}
        <PickList
          key="clone"
          items={repos}
          q={src}
          setQ={(v) => (setSrc(v), setErr(null))}
          filter={url ? '' : src}
          placeholder={t('add.source')}
          empty={gh.err ? t('add.noList') : gh.repos ? t('pick.empty') : t('common.loading')}
          onPick={(x) => (setSrc(x.id), setNamed(null))}
          onKey={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), primary())}
        />
        {gh.err !== undefined && (
          <div className={`banner ${ghErr ? 'warn' : 'err'}`}>
            {ghErr ? t('add.ghBanner', { error: msg(gh.err), host }) : msg(gh.err)}
          </div>
        )}
        {here && <div className="banner">{t('add.hereBanner', { path: tilde(host, here.p.path) })}</div>}
        {there && (
          <div className="banner">
            {t('add.thereBanner', { host: there.host, path: tilde(there.host, there.p.path) })}
          </div>
        )}
        {err !== null && <div className="banner err">{msg(err)}</div>}
        {rootField}
        <div className="vstack gap-1">
          <label className="xs muted">{t('add.dir')}</label>
          <input
            className="input mono"
            aria-label={t('add.dir')}
            value={name}
            aria-invalid={!!source && !dirName(name)}
            onChange={(e) => setNamed(e.target.value)}
          />
        </div>
        {source && <p className="add-preview xs mono muted">{`${cmd} → ${host}:${dest}`}</p>}
        <div className="dialog-foot">
          <button
            className="btn ghost"
            type="button"
            disabled={busy}
            onClick={close}
          >
            {t('common.cancel')}
          </button>
          <span className="grow" />
          {here && (
            <button
              className="btn"
              type="button"
              disabled={!ready}
              onClick={clone}
            >
              {t('add.cloneAgain')}
            </button>
          )}
          <button
            type="button"
            className="btn solid"
            disabled={here ? busy : !ready}
            onClick={primary}
          >
            {busy ? t('add.cloning') : here ? t('add.open') : t('add.clone')}
          </button>
        </div>
      </>
    )
  }

  // Another host's projects, checked to clone into the root folder; those here already are off.
  const fromList = (from: string, chips: React.ReactNode) => {
    const rows = fromRows({ host, from, all: groups(state.hosts), picked })
    const sel = rows.flatMap((x) => (x.checked && x.clone ? [{ id: x.id, name: x.label, ...x.clone }] : []))
    const go = () => sel.length && void cloneMany(sel, from)
    const toggle = (x: FromRow) =>
      setPicked(
        x.id === ALL
          ? x.checked
            ? []
            : (x.ids ?? [])
          : x.checked
            ? picked.filter((k) => k !== x.id)
            : [...picked, x.id],
      )
    return (
      <>
        {chips}
        <PickList
          key="from"
          items={rows.map((x) => ({
            ...x,
            glyph: (
              <input
                className="cb"
                type="checkbox"
                tabIndex={-1}
                readOnly
                checked={x.checked}
                disabled={x.disabled}
              />
            ),
          }))}
          q={fq}
          setQ={setFq}
          placeholder={t('add.fromFilter', { host: from })}
          empty={t('add.fromNone', { host: from })}
          onPick={toggle}
          onKey={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
        />
        {rootField}
        {sel.length > 0 && <p className="add-preview xs mono muted">{sel.map((x) => join(root, x.dir)).join(', ')}</p>}
        <div className="dialog-foot">
          <button
            className="btn ghost"
            type="button"
            onClick={close}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn solid"
            disabled={!sel.length}
            onClick={go}
          >
            {t('add.cloneN', { n: sel.length })}
          </button>
        </div>
      </>
    )
  }

  // The batch's progress: each row's state is a mark and a word (the lists' rule), its error in the row's tooltip and
  // a banner. Collapse closes the dialog; the clones go on.
  const batchView = ({ from, root: at, jobs }: NonNullable<typeof batch>) => {
    const done = jobs.filter((j) => j.st === 'ok' || j.st === 'err').length
    return (
      <>
        <div className="muted">{t('add.batchHead', { host: from, root: at, done, n: jobs.length })}</div>
        <div className="pick-list">
          {jobs.map((j) => (
            <div
              key={j.id}
              className="row"
              title={j.err}
            >
              <span className="name trunc">
                {j.name}
                <span className="sub trunc">{j.path}</span>
              </span>
              <span className="ml-auto">
                {j.st === 'run' ? (
                  <span className="ls-st accent">
                    <span className="spin" /> {t('add.st.run')}
                  </span>
                ) : (
                  <ListStatus
                    role={j.st === 'ok' ? 'ok' : j.st === 'err' ? 'err' : 'muted'}
                    hollow={j.st === 'wait'}
                    word={t(`add.st.${j.st}`)}
                  />
                )}
              </span>
            </div>
          ))}
        </div>
        {jobs.map(
          (j) =>
            j.err && (
              <div
                key={j.id}
                className="banner err"
              >
                {t('add.failed', { name: j.name, error: j.err })}
              </div>
            ),
        )}
        <div className="dialog-foot">
          <span className="grow" />
          <button
            className="btn"
            type="button"
            disabled={done === jobs.length}
            onClick={collapse}
          >
            {t('add.collapse')}
          </button>
          <button
            type="button"
            className="btn solid"
            disabled={done < jobs.length}
            onClick={close}
          >
            {t('add.done')}
          </button>
        </div>
      </>
    )
  }

  const newTab = () => {
    const name = newName.trim()
    const ghErr = gh.err !== undefined
    const on = withRepo && !ghErr
    const owner = on ? (newOwner && gh.owners.includes(newOwner) ? newOwner : gh.owners[0]) : undefined
    const path = join(root, name)
    const ready = dirName(name) && !busy && (!on || !!owner) // the box on: its owner first
    const go = () => ready && create(owner)
    return (
      <>
        <div className="vstack gap-1">
          <label className="xs muted">{t('add.name')}</label>
          <input
            autoFocus
            aria-label={t('add.name')}
            className="input mono"
            value={newName}
            spellCheck={false}
            disabled={busy}
            aria-invalid={!!name && !dirName(name)}
            onChange={(e) => (setNewName(e.target.value), setErr(null))}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), go())}
          />
        </div>
        {rootField}
        <div className="hrow gap-2 flex-wrap">
          <label className="check">
            <input
              className="cb"
              type="checkbox"
              checked={on}
              disabled={ghErr || busy}
              onChange={(e) => setWithRepo(e.target.checked)}
            />
            {t('add.github', { forge: forgeName })}
          </label>
          {REPO_FORGES.length > 1 && (
            <Seg
              value={forge}
              onChange={(k) => setForge({ ...forgeBy, [host]: k })}
              label={t('add.forge')}
              options={REPO_FORGES.map((k) => ({ value: k, label: FORGES[k].name }))}
            />
          )}
          {owner && (
            <Seg
              value={owner}
              onChange={setNewOwner}
              label={t('add.owner')}
              options={gh.owners.map((o) => ({ value: o, label: o }))}
            />
          )}
          {on && !owner && <span className="muted">{t('common.loading')}</span>}
        </div>
        {ghErr && (
          <div className={`banner ${isKind(gh.err, 'gh') || isKind(gh.err, 'forge') ? 'warn' : 'err'}`}>
            {t('add.ghLater', { error: msg(gh.err), host })}
          </div>
        )}
        {err !== null && <div className="banner err">{msg(err)}</div>}
        {dirName(name) && (
          <ol className="add-steps xs muted">
            <li>{t('add.step.dir', { path })}</li>
            <li>{t('add.step.git')}</li>
            {owner && <li>{t('add.step.repo', { repo: `${owner}/${name}` })}</li>}
            <li>{t('add.step.ws')}</li>
          </ol>
        )}
        <div className="dialog-foot">
          <button
            className="btn ghost"
            type="button"
            disabled={busy}
            onClick={close}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn solid"
            disabled={!ready}
            onClick={go}
          >
            {busy ? t('add.creating') : t('add.create')}
          </button>
        </div>
      </>
    )
  }

  return (
    <Dialog
      className={`add-project ${mode}`}
      onClose={busy ? undefined : collapse}
      onKeyDown={(e) => {
        if (batch || !isMod(e, MAC, false) || e.altKey || e.shiftKey) return
        const k = keyChar(e),
          m = MODES[Number(k) - 1]
        if (m && !busy) (e.preventDefault(), pick(m))
        else if (k === 'n' && mode === 'folder' && valid && naming === null) (e.preventDefault(), setNaming(tail))
      }}
    >
      <div className="dialog-head">
        <h2 className="title">{t('modal.addProject')}</h2>
        <IconButton
          icon="x"
          label={t('settings.close')}
          disabled={busy}
          onClick={collapse}
        />
      </div>
      {batch ? (
        batchView(batch)
      ) : (
        <>
          <Seg
            value={mode}
            onChange={pick}
            options={MODES.map((m, i) => ({
              value: m,
              label: t(`add.mode.${m}`),
              title: `${MOD}${i + 1}`,
              disabled: busy,
            }))}
          />
          {hostChips}
          {mode === 'clone' ? cloneTab() : mode === 'new' ? newTab() : folderTab()}
        </>
      )}
    </Dialog>
  )
}
