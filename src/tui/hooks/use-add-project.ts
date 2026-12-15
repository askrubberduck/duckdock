import { useState, useEffect } from 'react'

import { notify } from '../../client/notices.ts'
import { forgeRepos, repoMade, repoOn } from '../../client/prs.ts'
import { addToHost, groups, matchOn, repoDir } from '../../client/sidebar.ts'
import { msg, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { dirName, FORGES, ghShorthand, isKind, type Project, REPO_FORGES, type Result } from '../../protocol.ts'
import { ADD_MODES, type Pop } from '../items/pop.ts'
import { oneLine, pathParts } from '../keys.ts'
import { connectedHosts, run, wsId } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type AddProjectModel = Pick<Nav, 'focusOn' | 'pop' | 'popRef' | 'setPop' | 'setWsPick'> & { call: Client['call'] }
type Menu = Extract<Pop, { k: 'menu' }>
const modeOf = (m: Menu) => m.mode ?? 'folder'
// name in dir, one / between (a dir typed as ~ has none).
export const inDir = (dir: string, name: string) => `${dir.replace(/\/*$/, '/')}${name}`
// The menu's folder clone and new make theirs in, with its trailing /.
export const rootOf = (m: Menu) => inDir(m.root ?? '~/', '')
// Add project: the folder tab's directory listing, the gh repos the clone and new tabs show, and what each tab makes.
// The add menu's forge for repos: its own, else the first that has them.
export const forgeOf = (m: Menu) => m.forge ?? REPO_FORGES[0] ?? 'github'
export function useAddProject(m: AddProjectModel) {
  const { call, focusOn, pop, popRef, setPop, setWsPick } = m
  const add = pop?.k === 'menu' && pop.kind === 'add' ? pop : null
  // The folder tab: fs.list of the typed path's directory on the popup's host.
  const dirsKey = add && modeOf(add) === 'folder' ? `${add.host}\0${pathParts(add.q).dir}` : ''
  const [dirs, setDirs] = useState<{ for: string; r?: Result<'fs.list'>; err?: string } | null>(null)
  useEffect(() => {
    if (!dirsKey) return
    const [host, dir] = dirsKey.split('\0') as [string, string]
    let live = true
    call(host, 'fs.list', { path: dir }).then(
      (r) => live && setDirs({ for: dirsKey, r }),
      (e) => live && setDirs({ for: dirsKey, err: msg(e) }),
    )
    return () => void (live = false)
  }, [dirsKey])
  // The clone and new tabs: a forge's owners and the owner's repos on the host; gh: the forge's CLI is missing or
  // logged out (kind gh or forge).
  const keyOf = (m: Menu) => `${m.host}\0${forgeOf(m)}\0${m.owner ?? ''}`
  const reposKey = add && modeOf(add) !== 'folder' ? keyOf(add) : ''
  const [repos, setRepos] = useState<{ for: string; r?: Result<'forge.repos'>; err?: string; gh?: true } | null>(null)
  useEffect(() => {
    if (!reposKey || !add) return
    const host = add.host!,
      forge = forgeOf(add),
      owner = add.owner
    let live = true
    forgeRepos(call, host, forge, owner).then(
      (r) => live && setRepos({ for: reposKey, r }),
      (e) =>
        live
        && setRepos({
          for: reposKey,
          err: msg(e),
          ...((isKind(e, 'gh') || isKind(e, 'forge')) && { gh: true as const }),
        }),
    )
    return () => void (live = false)
  }, [reposKey])
  // The loaded listing of the menu's directory, if any.
  const listed = (m: Menu) =>
    modeOf(m) === 'folder' && dirs?.for === `${m.host}\0${pathParts(m.q).dir}` ? dirs.r : undefined
  const reposOf = (m: Menu) => (repos?.for === keyOf(m) ? repos : null)
  const openProject = (host: string, p: Project) => (setWsPick(`p:${host}/${p.id}`), focusOn('ws'))
  function addProject(m: Menu) {
    const { dir, tail } = pathParts(m.q)
    const host = m.host!
    const path = (tail ? m.q : dir).replace(/(.)\/$/, '$1')
    setPop(null)
    void run(call(host, 'project.add', { path }).then((p) => openProject(host, p)))
  }
  // shift+tab: the next tab, its input cleared; the folder tab's directory is the others' root, and back.
  function cycle(m: Menu) {
    const from = modeOf(m),
      mode = ADD_MODES[(ADD_MODES.indexOf(from) + 1) % ADD_MODES.length]!
    const root = from === 'folder' ? pathParts(m.q).dir || '~/' : rootOf(m)
    setPop({ ...m, mode, root, q: mode === 'folder' ? root : '', idx: 0, sel: undefined })
  }
  // ctrl+o: the owner after the listed one; after the last, the next forge with repos (REPO_FORGES), its login.
  function nextOwner(m: Menu) {
    const owners = reposOf(m)?.r?.owners ?? [],
      i = owners.indexOf(m.owner ?? owners[0]!)
    if (i + 1 < owners.length) return setPop({ ...m, owner: owners[i + 1], idx: 0, sel: undefined })
    const f = REPO_FORGES[(REPO_FORGES.indexOf(forgeOf(m)) + 1) % REPO_FORGES.length]!
    if (f !== forgeOf(m) || owners.length > 1) setPop({ ...m, forge: f, owner: undefined, idx: 0, sel: undefined })
  }
  // The folder tab's "+ new folder": its name, then fs.mkdir in the listed directory, which then lists it.
  function newFolder(m: Menu) {
    const { dir } = pathParts(m.q)
    setPop({
      k: 'rename',
      text: t('tui.add.newFolder', { dir }),
      q: '',
      up: m,
      save: async (v) => {
        const name = v.trim()
        if (!dirName(name)) throw new Error(t('tui.add.badName'))
        await call(m.host!, 'fs.mkdir', { path: inDir(dir, name) })
        setPop({ ...m, q: inDir(inDir(dir, name), ''), idx: 0, sel: undefined })
      },
    })
  }
  // The clone tab's pick: a repo already added here opens; else the folder to clone into, root/repoDir by default. On
  // another host it clones that one's approved origin (addToHost), else src.
  const pick = (m: Menu, src: string) => void run(pickSrc(m, src))
  async function pickSrc(m: Menu, src: string) {
    const host = m.host!,
      origin = ghShorthand(src) ?? src
    const found = await matchOn(call, connectedHosts(), origin)
    if (popRef.current !== m) return // the menu moved on (a key, a host, a tab, esc) while it matched
    const here = found.find((x) => x.host === host)
    if (here) return (setPop(null), openProject(host, here.p))
    const other = found[0],
      g = other && groups(state.hosts).find((x) => x.on.some((o) => o.h.name === other.host && o.p.id === other.p.id))
    setPop({
      k: 'rename',
      text: other ? t('tui.add.cloneFrom', { src, host: other.host }) : t('tui.add.cloneInto', { src }),
      q: inDir(rootOf(m), repoDir(src)),
      up: m,
      save: async (path) => {
        setPop(null)
        notify(t('tui.add.cloning', { src, path }))
        const p = (g && addToHost(call, g, host, path)) || call(host, 'project.clone', { url: src, path })
        void run(p.then((p) => openProject(host, p)))
      },
    })
  }
  // The new tab's root: typed in its own input.
  function editRoot(m: Menu) {
    setPop({
      k: 'rename',
      text: t('tui.add.root'),
      q: rootOf(m),
      up: m,
      save: async (v) => setPop({ ...m, root: inDir(v.trim(), ''), idx: 0, sel: undefined }),
    })
  }
  // The new tab's create: the project (and its repo on the forge), its first workspace, opened. A failed forge step
  // keeps the project: its notice says why.
  function create(m: Menu, owner?: string) {
    const host = m.host!,
      name = m.q.trim()
    setPop(null)
    void run(
      (async () => {
        const r = await call(host, 'project.create', {
          name,
          parent: rootOf(m),
          ...(owner && repoOn(forgeOf(m), owner)),
        })
        const made = repoMade(r)
        if (made && 'error' in made)
          notify(t('tui.add.githubFailed', { error: made.error, forge: FORGES[forgeOf(m)].name }), 'error')
        const w = await call(host, 'workspace.create', { project: r.project.id, mode: 'folder' })
        setWsPick(wsId(host, w.id))
        focusOn('ws')
      })(),
    )
  }

  // A paste into the clone tab's source or the new tab's name: one line, as the board's prompt takes it.
  const addPaste = (text: string) => {
    const p = popRef.current
    if (p?.k !== 'menu' || p.kind !== 'add') return false
    setPop({ ...p, q: p.q + oneLine(text), idx: 0, sel: undefined })
    return true
  }

  return { dirs, listed, reposOf, addProject, addPaste, cycle, nextOwner, newFolder, pick, editRoot, create }
}
export type AddProject = ReturnType<typeof useAddProject>
