/** @jsxImportSource react */
// Add project: one dialog, a tab a source. Folder picks (or makes) a folder on the host; Clone clones GitHub's owner/repo
// or any git URL into the root folder, or opens the project when the repo is there already. The tab is remembered.
import { useEffect, useRef, useState } from 'react'

import { addToHost, groups, repoDir } from '../client/sidebar.ts'
import { ago, msg, notifyError, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { dirName, ghShorthand, isKind, originKey, type Project, type Result } from '../protocol.ts'
import { isMod, keyChar, MAC, MOD } from './keys.ts'
import { FolderPick, parent, tilde, useFolders, type Client } from './modals.tsx'
import { ok } from './notices.ts'
import { prefs, setPrefs } from './prefs.ts'
import { PickList, Seg, type PickItem } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

export type AddMode = 'folder' | 'clone' | 'new'
const MODES: AddMode[] = ['folder', 'clone', 'new']
const NEW_DIR = '\0new' // the "+ New folder" row's id: no folder is named so

// A clone source that is a URL (scheme://… or the scp form user@host:path), not a filter of the gh list.
const isUrl = (s: string) => /^[a-z][\w+.-]*:\/\/|^[\w.-]+@[^\s:]+:/i.test(s)
const join = (root: string, name: string) => `${root.replace(/\/+$/, '')}/${name}`

// The host gh's owners and owner's repos (gh.repos); owners stay from the host's last answer while another owner loads.
function useGhRepos(call: Client['call'], host: string | null, owner: string | undefined) {
  const key = `${host}\0${owner ?? ''}`
  const [r, setR] = useState<{ host: string; key: string; v?: Result<'gh.repos'>; e?: unknown } | null>(null)
  useEffect(() => {
    if (!host) return
    let live = true
    call(host, 'gh.repos', owner ? { owner } : {}).then(
      (v) => live && setR({ host, key, v }),
      (e) => live && setR({ host, key, e }),
    )
    return () => void (live = false)
  }, [key])
  const cur = r?.host === host ? r : null
  return { owners: cur?.v?.owners ?? [], repos: r?.key === key ? r.v?.repos : undefined, err: cur?.e }
}

// The projects of every connected host with origin's repo (project.match), once origin stops changing.
function useMatch(call: Client['call'], origin: string | null) {
  const [m, setM] = useState<{ origin: string; hits: { host: string; p: Project }[] } | null>(null)
  useEffect(() => {
    if (!origin) return
    let live = true
    const timer = setTimeout(
      () =>
        void Promise.all(
          state.hosts
            .filter((h) => h.connected)
            .map((h) =>
              call(h.name, 'project.match', { origin }).then(
                (ps) => ps.map((p) => ({ host: h.name, p })),
                () => [],
              ),
            ),
        ).then((hs) => live && setM({ origin, hits: hs.flat() })),
      250,
    )
    return () => (clearTimeout(timer), void (live = false))
  }, [origin])
  return m?.origin === origin ? m.hits : []
}

export function AddProject({
  call,
  host,
  q,
  mode,
  set,
  add,
  open,
  close,
}: {
  call: Client['call']
  host: string
  q: string // the Folder tab's path
  mode: AddMode
  set: (host: string, q: string, mode: AddMode) => void
  add: (host: string, path: string) => Promise<void>
  open: (host: string, p: Project) => Promise<void>
  close: () => void
}) {
  const { valid, dir, tail, cur, items, empty, up } = useFolders(call, host, q)
  const [busy, setBusy] = useState(false)
  const [naming, setNaming] = useState<string | null>(null) // the new folder's name, while it is typed
  const [rootBy, setRoot] = useState<Record<string, string>>({})
  const [browse, setBrowse] = useState(false)
  const [src, setSrc] = useState('')
  const [named, setNamed] = useState<string | null>(null) // the project folder as typed; null: repoDir of the source
  const [ownerBy, setOwner] = useState<Record<string, string>>({})
  const [err, setErr] = useState<unknown>(null)
  const alive = useRef(true)
  useEffect(() => () => void (alive.current = false), [])

  const recent = prefs().recentDirs[host]?.[0]
  const root = rootBy[host] ?? (recent ? `${tilde(host, recent)}/` : '~/code/')
  const source = src.trim()
  const short = ghShorthand(source)
  const url = isUrl(source)
  const gh = useGhRepos(call, mode === 'clone' ? host : null, ownerBy[host])
  const hits = useMatch(call, mode === 'clone' && (short || url) ? (short ?? source) : null)
  const here = hits.find((x) => x.host === host)
  const there = here ? undefined : hits[0]
  const name = named ?? repoDir(source)
  const dest = join(root, name)

  const pick = (m: AddMode) => (setPrefs({ addMode: m }), setErr(null), setBrowse(false), set(host, q, m))
  const go = (path: string) => {
    if (busy) return
    setBusy(true)
    add(host, path).catch((e) => (notifyError(e), setBusy(false)))
  }
  // Busy till done; closed meanwhile, the result is a toast.
  const run = (p: Promise<Project>) => {
    setBusy(true)
    setErr(null)
    p.then(
      (x) =>
        void (alive.current
          ? open(host, x).catch((e) => (notifyError(e), setBusy(false)))
          : ok(t('side.cloned', { name: x.name, host }))),
      (e) => (alive.current ? (setErr(e), setBusy(false)) : notifyError(e)),
    )
  }
  const clone = () => {
    const g =
      there && groups(state.hosts).find((x) => x.on.some((o) => o.h.name === there.host && o.p.id === there.p.id))
    run((g && addToHost(call, g, host, dest)) || call(host, 'project.clone', { url: source, path: dest }))
  }
  const mkdir = (n: string) =>
    void call(host, 'fs.mkdir', { path: `${dir.replace(/\/?$/, '/')}${n}` }).then(
      () => (setNaming(null), set(host, `${dir.replace(/\/?$/, '/')}${n}/`, 'folder')),
      (e) => notifyError(e),
    )

  const keepFocus = (e: React.MouseEvent) => e.preventDefault() // chips leave the caret in the path input
  const hostChips = (
    <div className="chips">
      {state.hosts.map((x) => (
        <button
          key={x.name}
          className={`chip${x.name === host ? ' on' : ''}`}
          disabled={!x.connected || busy}
          onMouseDown={keepFocus}
          onClick={() => (setErr(null), set(x.name, '~/', mode))}
        >
          {x.name}
          {x.connected ? '' : ` · ${t('common.disconnected')}`}
        </button>
      ))}
    </div>
  )
  const rootField = (
    <>
      <div className="frow">
        {t('add.root')}
        <span className="add-root">
          <input
            className="mono"
            value={root}
            aria-label={t('add.root')}
            onChange={(e) => setRoot({ ...rootBy, [host]: e.target.value })}
          />
          <button
            type="button"
            className="small"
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
    const rows = [
      ...(valid && !tail ? [{ id: NEW_DIR, label: t('add.newFolder'), glyph: '+', kbd: `${MOD}N`, git: false }] : []),
      ...items,
    ]
    return (
      <>
        <div className="chips small">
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
            <div className={`add-new${taken ? ' bad' : ''}`}>
              {'+ '}
              <input
                autoFocus
                className="mono"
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
              <span className="dim small">{t('add.newFolderKeys')}</span>
            </div>
            <p className={`add-preview${taken ? ' bad' : ''}`}>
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
        {cur?.r?.truncated && <div className="dim small">{t('pick.truncated')}</div>}
        <div className="actions">
          <button
            className={home ? '' : 'primary'}
            disabled={busy || !valid || naming !== null}
            onClick={() => go(target)}
          >
            {busy ? '…' : t('pick.add', { path: target })}
          </button>
          <span className="dim small">{git === undefined ? '' : git ? t('pick.gitNote') : t('pick.folderNote')}</span>
        </div>
        <div className="dim small">{t('pick.keys')}</div>
      </>
    )
  }

  const cloneTab = () => {
    const known = new Map(groups(state.hosts).map((g) => [g.key, g]))
    const repos: PickItem[] = url
      ? [
          {
            id: source,
            label: t('add.cloneUrl'),
            glyph: '↓',
            keywords: source,
            sub: source,
          },
        ]
      : (gh.repos ?? []).map((r) => {
          const g = known.get(`o:${originKey(ghShorthand(r.name) ?? r.name)}`), // the sidebar's groups: by originKey
            on = g?.on.find((x) => x.h.name === host) ?? g?.on[0]
          return {
            id: r.name,
            label: r.name,
            sub: [r.description, ago(Date.now() - Date.parse(r.updatedAt))].filter(Boolean).join(' · '),
            hint: r.private ? t('add.private') : undefined,
            badge: on && (on.h.name === host ? t('add.here') : t('add.onHost', { host: on.h.name })),
          }
        })
    const ghErr = gh.err && isKind(gh.err, 'gh')
    const cmd = there
      ? `git clone ${there.p.approvedOrigin}`
      : short
        ? `gh repo clone ${source}`
        : `git clone ${source}`
    const ready = !!source && dirName(name) && !busy
    return (
      <>
        {gh.owners.length > 0 && (
          <div className="chips small">
            {gh.owners.map((o) => (
              <button
                key={o}
                className={`chip${o === (ownerBy[host] ?? gh.owners[0]) ? ' on' : ''}`}
                onMouseDown={keepFocus}
                onClick={() => setOwner({ ...ownerBy, [host]: o })}
              >
                {o}
              </button>
            ))}
          </div>
        )}
        <PickList
          key="clone"
          items={repos}
          q={src}
          setQ={(v) => (setSrc(v), setErr(null))}
          filter={url ? '' : src}
          placeholder={t('add.source')}
          empty={gh.err ? t('add.noList') : gh.repos ? t('pick.empty') : t('common.loading')}
          onPick={(x) => (setSrc(x.id), setNamed(null))}
          onKey={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.preventDefault()}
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
        <label>
          {t('add.dir')}{' '}
          <input
            className="mono"
            value={name}
            aria-invalid={!!source && !dirName(name)}
            onChange={(e) => setNamed(e.target.value)}
          />
        </label>
        {source && <p className="add-preview">{`${cmd} → ${host}:${dest}`}</p>}
        <div className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={close}
          >
            {t('common.cancel')}
          </button>
          <span className="grow" />
          {here && (
            <button
              type="button"
              disabled={!ready}
              onClick={clone}
            >
              {t('add.cloneAgain')}
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={here ? busy : !ready}
            onClick={() => (here ? run(Promise.resolve(here.p)) : clone())}
          >
            {busy ? t('add.cloning') : here ? t('add.open') : t('add.clone')}
          </button>
        </div>
      </>
    )
  }

  return (
    <Dialog
      className={`picker add ${mode}`}
      onClose={busy ? undefined : close}
      onKeyDown={(e) => {
        if (!isMod(e, MAC, false) || e.altKey || e.shiftKey) return
        const k = keyChar(e),
          m = MODES[Number(k) - 1]
        if (m && m !== 'new' && !busy) (e.preventDefault(), pick(m))
        else if (k === 'n' && mode === 'folder' && valid && naming === null) (e.preventDefault(), setNaming(tail))
      }}
    >
      <h3>{t('modal.addProject')}</h3>
      {hostChips}
      <div className="add-mode">
        <Seg
          value={mode}
          onChange={pick}
          options={MODES.map((m, i) => ({
            value: m,
            label: t(`add.mode.${m}`),
            title: `${MOD}${i + 1}`,
            disabled: busy || m === 'new', // the New tab comes with its form (DD-208)
          }))}
        />
      </div>
      {mode === 'clone' ? cloneTab() : folderTab()}
    </Dialog>
  )
}
