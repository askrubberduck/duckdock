import { type KeyEvent } from '@opentui/core'
import { useEffect, useRef, useState } from 'react'

import { merged, onPost, termPost, toastable, who, withPost } from '../../client/board.ts'
import { readLabs } from '../../client/prefs.ts'
import { notifyAct } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Post, ProjectId } from '../../protocol.ts'
import { boardOf, filterOf, nextFilter, sessionsOf, threadDoc, type BoardPop } from '../items/board.ts'
import { type Item } from '../items/pop.ts'
import { findProject, run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type BoardModel = Pick<Nav, 'pop' | 'popRef' | 'setPop'> & { call: Client['call']; client: Client }

// The project board popup (B): its posts, live while it is open (seen then too), its keys; a post tagging the human
// while it is closed says so on the status line, its action opening the board.
export function useBoard(m: BoardModel) {
  const { call, client, pop, popRef, setPop } = m
  const open = boardOf(pop),
    host = open?.host,
    project = open?.project,
    at = open && `${host}/${project}`
  const [page, setPage] = useState<{ at: string; posts: Post[] }>()
  const posts = page && page.at === at ? page.posts : []
  useEffect(() => {
    if (!host || !project) return
    const mine = (x?: { at: string; posts: Post[] }) => (x && x.at === at ? x.posts : [])
    const seen = () => void run(call(host, 'board.seen', { project }))
    void run(
      call(host, 'board.list', { project }).then((ps) =>
        setPage((x) => ({ at: at!, posts: merged(ps.map(termPost), mine(x)) })),
      ),
    )
    seen()
    return onPost(client, host, project, (p, fresh) => {
      setPage((x) => ({ at: at!, posts: withPost(mine(x), termPost(p)) }))
      if (toastable(p, fresh)) seen()
    })
  }, [at])
  useEffect(
    () =>
      client.on((u) => {
        if (u.type !== 'post' || !readLabs().includes('board')) return
        const { type: _, host: h, new: fresh, ...raw } = u
        const p = termPost(raw),
          b = boardOf(popRef.current)
        if (!toastable(p, !!fresh) || (b?.host === h && b.project === p.project)) return
        const name = findProject(h, p.project)?.name ?? p.project
        notifyAct(
          t('board.toast', { who: who(p.author, sessionsOf(h)), project: name, text: p.text.split('\n')[0]! }),
          'info',
          t('board.open'),
          () => openBoard(h, p.project),
        )
      }),
    [],
  )
  const openBoard = (host: string, project: ProjectId) =>
    setPop({ k: 'menu', kind: 'board', q: '', idx: 0, host, project })
  // →: the whole post, with its replies when it heads its thread, over the board.
  const view = ([p, ...replies]: Post[]) =>
    setPop((m) => ({
      k: 'choose',
      title: who(p!.author, sessionsOf(host ?? '')),
      text: new Date(p!.ts).toLocaleString(),
      doc: threadDoc([p!, ...replies], sessionsOf(host ?? '')),
      opts: {},
      at: Date.now(),
      hint: `↑↓ ${t('factory.scroll')}  esc`,
      ...(m && { up: m }),
    }))
  const posting = useRef(false) // a board.say under way: a second enter waits for it
  const edit = (f: (b: BoardPop) => Partial<BoardPop>) =>
    setPop((m) => ((b) => (b && m === b ? { ...b, ...f(b) } : m))(boardOf(m)))
  // The board's own keys; false: the menu's (↑↓, esc). r, h and m act only while nothing is typed: else they type.
  function boardKey(b: BoardPop, id: string, k: KeyEvent, it: Item | undefined): boolean {
    const p = posts.find((x) => x.id === it?.id),
      empty = !b.q,
      c = k.sequence
    if (id === 'escape' && b.reply) edit(() => ({ reply: undefined }))
    else if (id === 'return') {
      const text = b.q.trim()
      if (!text || posting.current) return true
      posting.current = true
      void run(
        call(b.host, 'board.say', { project: b.project, text, ...(b.reply && { parent: b.reply }) })
          .then(() => edit(() => ({ q: '', reply: undefined, sel: undefined })))
          .finally(() => (posting.current = false)),
      )
    } else if (id === 'tab')
      edit((x) => ({ bf: ((f) => (f === 'all' ? undefined : f))(nextFilter(filterOf(x))), sel: undefined }))
    else if (id === 'right') it?.view?.()
    else if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
    else if (empty && c === 'r' && p) edit(() => ({ reply: p.id }))
    else if (empty && c === 'h' && p) void run(call(b.host, 'board.hide', { id: p.id, hidden: !p.hidden }))
    else if (empty && c === 'm' && p?.author.kind === 'chat') {
      const session = p.author.id
      void run(call(b.host, 'board.mute', { session, muted: !sessionsOf(b.host).find((s) => s.id === session)?.muted }))
    } else if (c.length === 1 && c >= ' ' && !k.ctrl && !k.meta) edit((x) => ({ q: x.q + c }))
    else return false
    return true
  }
  // A paste while the board is the top popup: onto its prompt, its lines as one (enter posts). false: not the board's.
  const boardPaste = (text: string) => {
    const b = boardOf(popRef.current)
    if (!b || popRef.current !== b) return false
    edit((x) => ({ q: x.q + text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\x00-\x1f\x7f]/g, '') }))
    return true
  }
  return { posts, openBoard, view, boardKey, boardPaste }
}
export type Board = ReturnType<typeof useBoard>
