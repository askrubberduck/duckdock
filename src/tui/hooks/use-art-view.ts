import { useEffect, useRef, useState } from 'react'

import { comment, openThreads, readThreads, threadsOn, useThreads, watchFile } from '../../client/artifacts.ts'
import { notify, run } from '../../client/notices.ts'
import { artQuote } from '../../client/quotes.ts'
import { key as chatKey } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Artifact, type FileContent, isPage } from '../../protocol.ts'
import { artCommentItems, artsItems } from '../items/arts.ts'
import { type Composer } from './use-composer.ts'
import { type Links } from './use-links.ts'
import { type Nav } from './use-nav.ts'

type ArtViewModel = Pick<Nav, 'at' | 'cur' | 'focusOn' | 'pickChat' | 'setFocus' | 'setPop' | 'view'>
  & Pick<Composer, 'quoteIn'>
  & Pick<Links, 'openLink'> & {
    call: Client['call']
    client: Client
    arts?: Artifact[]
    on: boolean // the Labs' artifacts
    screen: boolean // the Labs' screen: its pages have threads too
  }
// An artifact in the workspace view (artifacts.html, TUI): o lists the workspace's, enter reads one (workspace.read)
// into the main view, esc goes back to the workspace's info. Another workspace or view closes it.
export function useArtView(m: ArtViewModel) {
  const { arts, at, call, client, cur, focusOn, on, openLink, pickChat, quoteIn, screen, setFocus, setPop, view } = m
  const [open, setOpen] = useState<{ key: string; file: FileContent } | null>(null)
  const key = at?.w && view === 'ws' ? `${at.h.name}/${at.w.id}` : ''
  const keyRef = useRef(key)
  keyRef.current = key
  useEffect(() => setOpen((o) => (o?.key === key ? o : null)), [key]) // left: back to the info next time
  const art = open && open.key === key ? open.file : null
  // the open one's threads (artifacts.html step 5), read while it shows; the screen's pages with threads are a list too
  const all = useThreads(client, art || (screen && key) ? at?.h.name : undefined, at?.w ?? undefined)?.v ?? undefined
  const pages = screen
    ? [...new Set(all?.flatMap((x) => (isPage(x.path) ? [x.path] : [])))].map((path) => ({
        path,
        open: openThreads(all, path),
      }))
    : []
  const shown = art ? threadsOn(all, art.path) : []
  // read again as the agent changes it (watchFile); a failed read keeps the shown one (a rewrite by rename)
  const shownPath = art?.path
  useEffect(() => {
    if (!shownPath || isPage(shownPath) || !at?.w) return
    const host = at.h.name,
      id = at.w.id,
      k = key
    let n = 0 // the newest read wins: an older one can land last on a slow link
    return watchFile(client, host, id, shownPath, () => {
      const mine = ++n
      void call(host, 'workspace.read', { id, path: shownPath }).then(
        (file) =>
          mine === n
          && keyRef.current === k
          && setOpen((o) => (o?.key === k && o.file.path === file.path ? { key: k, file } : o)),
        () => {},
      )
    })
  }, [key, shownPath])
  // A file of the open workspace in the main view: the workspace view first (a chat's tag opens it from the chat).
  const show = (path: string) => {
    if (!at?.w) return
    const host = at.h.name,
      w = at.w,
      k = `${host}/${w.id}`
    focusOn('ws')
    setFocus('main')
    void run(
      // the human moved on while it read: art shows it only on k, and leaving k drops it
      call(host, 'workspace.read', { id: w.id, path }).then((file) => setOpen({ key: k, file })),
    )
  }
  const openArts = () => {
    if (!(on || screen) || !at?.w) return false // the Labs' artifacts and screen off, or not on a workspace
    if (on && !arts) return void notify(t('common.loading'))
    if (!arts?.length && !pages.length) return void notify(t('panel.noArtifacts'))
    setPop({
      k: 'menu',
      kind: 'arts',
      q: '',
      idx: 0,
      title: t('panel.tab.artifacts'),
      rows: artsItems(
        { arts: arts ?? [], pages },
        {
          show: (a) => show(a.path),
          // no file: its threads alone
          page: (path) => (
            focusOn('ws'),
            setFocus('main'),
            setOpen({ key, file: { path, size: 0, binary: false, truncated: false, text: '' } })
          ),
          note: notify,
          link: (url) => openLink(url, 'host', at.h.name),
        },
      ),
    })
  }
  const closeArt = () => !!art && (setOpen(null), true)
  // q on the open one (artifacts.html step 4): its chat's composer, the path quoted as a reply; the chat that published
  // it, else this workspace's open chat.
  // q (artifacts.html steps 4, 5): a menu of a comment into the chat, a new thread on the file, each open thread's
  // reply and Resolve; the text in a prompt. The chat: the one that published it, else this workspace's open chat.
  const commentArt = () => {
    if (!art || !at?.w) return false
    const host = at.h.name,
      w = at.w,
      path = art.path
    const a = arts?.find((x) => x.path === path)
    const to = a?.session ?? (cur?.host.name === host && cur.session.workspace.id === w.id ? cur.session.id : undefined)
    if (!to || !at.h.sessions.some((s) => s.id === to)) return void notify(t('tui.artNoChat'))
    // the prompt's save: refused, the prompt stays with its text (pop-keys shows the error)
    // done: the menu closes (its rows are stale), back on the file
    const said = (p: Promise<unknown>) => p.then(() => (setPop(null), setFocus('main'), readThreads(call, host, w.id)))
    setPop({
      k: 'menu',
      kind: 'arts',
      q: '',
      idx: 0,
      title: path,
      rows: artCommentItems(
        { threads: shown },
        {
          // a device's app has no address that opens
          ...(isPage(path) && !path.startsWith('app:') && { page: () => openLink(path, 'host', host) }),
          ...(a?.url && { original: () => openLink(a.url!, 'host', host) }),
          chat: () => (pickChat(chatKey(host, to)), quoteIn(artQuote(path), 'reply', chatKey(host, to))),
          write: (title, send) => setPop({ k: 'rename', text: title, q: '', save: send }),
          open: (text) => said(comment(call, host, { id: w.id, path, session: to, text })),
          note: (thread, text) => said(comment(call, host, { id: w.id, path, thread, text })),
          resolve: (thread) => run(said(call(host, 'artifact.resolve', { thread }))),
        },
      ),
    })
  }
  return { art, threads: shown, show, openArts, closeArt, commentArt }
}
export type ArtView = ReturnType<typeof useArtView>
