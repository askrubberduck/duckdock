import { type KeyEvent } from '@opentui/core'
import { useEffect, useRef, useState } from 'react'

import {
  merged,
  humanIn,
  mutedPost,
  onChannel,
  withChannel,
  NO_MARKS,
  pickedOf,
  onPost,
  readAll,
  sideOf,
  termChannel,
  termPost,
  toastable,
  viewKey,
  viewTag,
  who,
  withPost,
  withTag,
  type BoardMarks,
} from '../../client/board.ts'
import { readBoardMarks, readLabs, writeBoardMarks } from '../../client/prefs.ts'
import { notifyAct } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { liveIn, type Channel, type FactoryItem, type Post, type ProjectId } from '../../protocol.ts'
import { boardOf, filterOf, sessionsOf, stepView, threadDoc, type BoardPop } from '../items/board.ts'
import { type Item } from '../items/pop.ts'
import { oneLine } from '../keys.ts'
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
  const [fac, setFac] = useState<{ at: string; items: FactoryItem[] }>()
  const items = fac && fac.at === at ? fac.items : []
  const [marks, setMarks] = useState<{ at: string; m: BoardMarks }>()
  useEffect(() => void (at && setMarks({ at, m: readBoardMarks(at) })), [at])
  const mk = (at && marks?.at === at && marks.m) || NO_MARKS
  const save = (x: BoardMarks) => {
    if (!at || x === mk) return
    setMarks({ at, m: x })
    writeBoardMarks(at, x)
  }
  const [chs, setChs] = useState<{ at: string; cs: Channel[] }>()
  const channels = chs && chs.at === at ? chs.cs : []
  const f = open ? filterOf(open) : { k: 'all' as const }
  const side = sideOf(
    posts,
    items,
    host && project ? sessionsOf(host).filter((s) => liveIn(s, project)) : [], // out of the feed ones dim
    mk,
    channels,
  )
  useEffect(() => {
    if (!host || !project) return
    void call(host, 'channel.list', { project }).then(
      (cs) => setChs({ at: at!, cs: cs.map(termChannel) }),
      () => {},
    )
    return onChannel(client, host, project, (c) =>
      setChs((x) => ({ at: at!, cs: withChannel(x && x.at === at ? x.cs : [], termChannel(c)) })),
    )
  }, [at])
  useEffect(
    () => void (page?.at === at && marks?.at === at && save(readAll(posts, f, mk))),
    [page, marks?.at, viewKey(f)],
  )
  useEffect(() => {
    if (!host || !project) return
    const read = () =>
      void call(host, 'factory.list', { project }).then(
        (r) => setFac({ at: at!, items: r.items }),
        () => {},
      )
    read()
    return client.on((u) => void (u.type === 'factory' && u.host === host && u.project === project && read()))
  }, [at])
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
        if (mutedPost(p, readBoardMarks(`${h}/${p.project}`).muted)) return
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
  const answering = useRef<string | null>(null) // the post an option's pick is on its way to
  const edit = (f: (b: BoardPop) => Partial<BoardPop>) =>
    setPop((m) => ((b) => (b && m === b ? { ...b, ...f(b) } : m))(boardOf(m)))
  // The board's own keys; false: the menu's (↑↓, esc). tab: the list of views has the keys (↑↓ walks it, m mutes its
  // label, f switches All's factory, enter goes back to the feed; the feed's keys wait) or the feed. r, h, m and 1–9
  // (the post's option, once) act only while nothing is typed: else they type.
  function boardKey(b: BoardPop, id: string, k: KeyEvent, it: Item | undefined): boolean {
    const p = posts.find((x) => x.id === it?.id),
      empty = !b.q,
      c = k.sequence,
      bf = filterOf(b)
    const view = (to: typeof bf) =>
      edit(() => ({
        bf: to.k === 'all' && to.bots !== false ? undefined : to,
        sel: undefined,
        idx: 0,
        untag: undefined,
      }))
    const typed = c.length === 1 && c >= ' ' && !k.ctrl && !k.meta
    const ro = ((ch) => bf.k === 'channel' && (!ch || !!ch.closed || humanIn(ch) !== 'in'))(
      bf.k === 'channel' ? channels.find((x) => x.id === bf.id) : undefined,
    )
    if (id === 'tab') edit((x) => ({ bl: x.bl ? undefined : true }))
    else if (b.bl && (id === 'up' || id === 'down')) view(stepView(side, bf, id === 'up' ? -1 : 1))
    else if (b.bl && id === 'return') edit(() => ({ bl: undefined }))
    else if (b.bl && empty && c === 'm' && bf.k === 'ticket') {
      const on = !mk.muted.includes(bf.key)
      save({ ...mk, muted: on ? [...mk.muted, bf.key] : mk.muted.filter((x) => x !== bf.key) })
    } else if (b.bl && empty && c === 'f' && bf.k === 'all')
      view(bf.bots === false ? { k: 'all' } : { k: 'all', bots: false })
    else if (b.bl && id !== 'escape') {
      if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
      else if (typed && !(empty && (c === 'm' || c === 'f'))) edit((x) => ({ q: x.q + c }))
    } else if (ro && (typed || id === 'return' || id === 'backspace')) {
      // read only: e joins a call, c closes; the prompt is gone, so nothing types
      const ch = channels.find((x) => x.id === (bf as { id: string }).id)
      if (ch && !ch.closed && (c === 'c' || (c === 'e' && humanIn(ch) === 'called')))
        void run(call(b.host, c === 'e' ? 'channel.join' : 'channel.close', { project: b.project, channel: ch.id }))
    } else if (empty && /^[1-9]$/.test(c) && p?.options?.[+c - 1]) {
      if (pickedOf(p, posts) !== undefined || answering.current === p.id) return true
      answering.current = p.id
      const label = p.options[+c - 1]!.label
      void run(
        call(b.host, 'board.say', {
          project: b.project,
          text: label,
          parent: p.id,
          ...(p.channel && { channel: p.channel }),
        }),
      ).finally(() => (answering.current = null))
    } else if (id === 'escape' && b.reply) edit(() => ({ reply: undefined }))
    else if (id === 'return') {
      const text = b.q.trim()
      if (!text || posting.current) return true
      posting.current = true
      void run(
        call(b.host, 'board.say', {
          project: b.project,
          text: b.reply || b.untag ? text : withTag(text, viewTag(bf)),
          ...(b.reply && { parent: b.reply }),
          ...((ch) => ch && { channel: ch })(
            b.reply ? posts.find((x) => x.id === b.reply)?.channel : bf.k === 'channel' ? bf.id : undefined,
          ),
        })
          .then(() => edit(() => ({ q: '', reply: undefined, sel: undefined })))
          .finally(() => (posting.current = false)),
      )
    } else if (id === 'right') it?.view?.()
    else if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
    else if (empty && c === 'x' && viewTag(bf) && !b.untag && !b.reply) edit(() => ({ untag: true })) // the view's tag off the prompt
    else if (empty && c === 'r' && p) edit(() => ({ reply: p.id }))
    else if (empty && c === 'h' && p) void run(call(b.host, 'board.hide', { id: p.id, hidden: !p.hidden }))
    else if (empty && c === 'm' && p?.author.kind === 'chat') {
      const session = p.author.id
      void run(call(b.host, 'board.mute', { session, muted: !sessionsOf(b.host).find((s) => s.id === session)?.muted }))
    } else if (typed) edit((x) => ({ q: x.q + c }))
    else return false
    return true
  }
  // A paste while the board is the top popup: onto its prompt, its lines as one (enter posts). false: not the board's.
  const boardPaste = (text: string) => {
    const b = boardOf(popRef.current)
    if (!b || popRef.current !== b) return false
    edit((x) => ({ q: x.q + oneLine(text) }))
    return true
  }
  return { posts, items, side, channels, muted: mk.muted, openBoard, view, boardKey, boardPaste }
}
export type Board = ReturnType<typeof useBoard>
