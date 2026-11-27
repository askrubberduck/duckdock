import { type KeyEvent } from '@opentui/core'
import { useEffect, useRef, useState } from 'react'

import {
  feedScopes,
  merged,
  humanIn,
  scopeOf,
  youOpen,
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
  type FeedScope,
} from '../../client/board.ts'
import { readBoardMarks, readLabs, writeBoardMarks } from '../../client/prefs.ts'
import { notifyAct, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { useFeedAll } from '../../client/use-feed-all.ts'
import { t } from '../../i18n/index.ts'
import { liveIn, type Channel, type FactoryItem, type Post, type ProjectId } from '../../protocol.ts'
import {
  ALL,
  allRow,
  allViewsOf,
  boardOf,
  filterOf,
  projectFg,
  sessionsOf,
  shownKey,
  stepView,
  threadDoc,
  viewsOf,
  type BoardPop,
} from '../items/board.ts'
import { type Item } from '../items/pop.ts'
import { oneLine } from '../keys.ts'
import { findProject, run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type BoardModel = Pick<Nav, 'pop' | 'popRef' | 'setPop'> & { call: Client['call']; client: Client }

// The project board popup (B): its posts, live while it is open (seen then too), its keys; a post tagging the human
// while it is closed says so on the status line, its action opening the board. Its list's All projects row shows every
// project's posts (DD-239): each its project's, a post to the one picked (ctrl+p), a reply to its post's.
export function useBoard(m: BoardModel) {
  const { call, client, pop, popRef, setPop } = m
  const open = boardOf(pop),
    one = open?.all ? undefined : open,
    host = one?.host,
    project = one?.project,
    at = one && `${host}/${project}`
  const scopes = open?.all ? feedScopes(state.hosts, { host: open.host, project: open.project }) : null
  const every = useFeedAll(client, scopes, { term: termPost, fail: (e) => void run(Promise.reject(e)) })
  // A post's host and project: all projects', the copy it was read from; else the board's.
  const homeOf = (b: BoardPop, p: Post | undefined): { host: string; project: ProjectId } | undefined =>
    b.all ? p && every.home.get(p.id) : b
  // All projects': where a post goes, the one picked (to: the open one's on entry, ctrl+p's after); none while its
  // hosts are down, so the draft waits.
  const targetOf = (b: BoardPop): FeedScope | undefined => scopes?.find((s) => s.key === b.to)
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
        if (!toastable(p, !!fresh) || b?.all || (b?.host === h && b.project === p.project)) return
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
  const view = ([p, ...replies]: Post[]) => {
    const ss = sessionsOf((open && homeOf(open, p)?.host) ?? '')
    setPop((m) => ({
      k: 'choose',
      title: who(p!.author, ss),
      text: new Date(p!.ts).toLocaleString(),
      doc: threadDoc([p!, ...replies], ss),
      opts: {},
      at: Date.now(),
      hint: `↑↓ ${t('factory.scroll')}  esc`,
      ...(m && { up: m }),
    }))
  }
  // every post loaded (a reply's post stays found when a project row filters it out), and those shown
  const held = open?.all ? every.posts : posts
  const shown = open?.all ? every.posts.filter((p) => !open.only || every.where.get(p.id)?.key === open.only) : posts
  const youIn = (key?: string) =>
    every.posts.filter((p) => (!key || every.where.get(p.id)?.key === key) && youOpen(p, every.posts)).length
  const views = scopes
    ? allViewsOf(scopes, youIn)
    : [allRow(feedScopes(state.hosts).reduce((n, s) => n + s.you, 0)), ...viewsOf(side)]
  // all projects': a post's project, its colour and its host's chats (items/board.ts boardItems)
  const where = scopes
    ? (p: Post) =>
        ((s, c) => s && c && { name: s.name, fg: projectFg(s), sessions: sessionsOf(c.host) })(
          every.where.get(p.id),
          every.home.get(p.id),
        )
    : undefined
  // where the prompt posts: the reply's post's project, else the one picked
  const target = open?.all && (open.reply ? every.where.get(open.reply) : targetOf(open))
  const posting = useRef(false) // a board.say under way: a second enter waits for it
  const answering = useRef<string | null>(null) // the post an option's pick is on its way to
  const edit = (f: (b: BoardPop) => Partial<BoardPop>) =>
    setPop((m) => ((b) => (b && m === b ? { ...b, ...f(b) } : m))(boardOf(m)))
  // The board's own keys; false: the menu's (↑↓, esc). tab: the list of views has the keys (↑↓ walks it, m mutes its
  // label, f switches All's factory, enter goes back to the feed; the feed's keys wait) or the feed. r, h, m and 1–9
  // (the post's option, once) act only while nothing is typed: else they type.
  function boardKey(b: BoardPop, id: string, k: KeyEvent, it: Item | undefined): boolean {
    const p = shown.find((x) => x.id === it?.id),
      home = homeOf(b, p),
      empty = !b.q,
      c = k.sequence,
      bf = filterOf(b)
    const view = (to: typeof bf, only?: string) =>
      edit(() => ({
        bf: to.k === 'all' && to.bots !== false ? undefined : to,
        only,
        sel: undefined,
        idx: 0,
        untag: undefined,
      }))
    // a row of the list: All projects' turns the board into theirs, a project's filters them to it
    const pick = (v: (typeof views)[number]) =>
      v.key === ALL
        ? edit(() => {
            const ss = feedScopes(state.hosts, { host: b.host, project: b.project })
            return {
              all: true,
              to: (scopeOf(ss, b.host, b.project) ?? ss[0])?.key,
              bf: undefined,
              only: undefined,
              sel: undefined,
              idx: 0,
              untag: undefined,
            }
          })
        : (view(v.f, v.only), v.only && edit(() => ({ to: v.only })))
    const typed = c.length === 1 && c >= ' ' && !k.ctrl && !k.meta
    const ro = ((ch) => bf.k === 'channel' && (!ch || !!ch.closed || humanIn(ch) !== 'in'))(
      bf.k === 'channel' ? channels.find((x) => x.id === bf.id) : undefined,
    )
    if (id === 'tab') edit((x) => ({ bl: x.bl ? undefined : true }))
    else if (b.all && k.ctrl && k.name === 'p' && !b.reply) {
      const ss = scopes ?? [],
        i = ss.indexOf(targetOf(b)!)
      if (ss.length) edit(() => ({ to: ss[(i + 1) % ss.length]!.key }))
    } else if (b.bl && (id === 'up' || id === 'down')) pick(stepView(views, shownKey(b), id === 'up' ? -1 : 1))
    else if (b.bl && id === 'return') edit(() => ({ bl: undefined }))
    else if (b.bl && empty && c === 'm' && bf.k === 'ticket') {
      const on = !mk.muted.includes(bf.key)
      save({ ...mk, muted: on ? [...mk.muted, bf.key] : mk.muted.filter((x) => x !== bf.key) })
    } else if (b.bl && empty && c === 'f' && bf.k === 'all')
      view(bf.bots === false ? { k: 'all' } : { k: 'all', bots: false }, b.only)
    else if (b.bl && id !== 'escape') {
      if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
      else if (typed && !(empty && (c === 'm' || c === 'f'))) edit((x) => ({ q: x.q + c }))
    } else if (ro && (typed || id === 'return' || id === 'backspace')) {
      // read only: e joins a call, c closes; the prompt is gone, so nothing types
      const ch = channels.find((x) => x.id === (bf as { id: string }).id)
      if (ch && !ch.closed && (c === 'c' || (c === 'e' && humanIn(ch) === 'called')))
        void run(call(b.host, c === 'e' ? 'channel.join' : 'channel.close', { project: b.project, channel: ch.id }))
    } else if (empty && /^[1-9]$/.test(c) && p?.options?.[+c - 1]) {
      if (pickedOf(p, shown) !== undefined || answering.current === p.id || !home) return true
      answering.current = p.id
      const label = p.options[+c - 1]!.label
      void run(
        call(home.host, 'board.say', {
          project: home.project,
          text: label,
          parent: p.id,
          ...(p.channel && { channel: p.channel }),
        }),
      ).finally(() => (answering.current = null))
    } else if (id === 'escape' && b.reply) edit(() => ({ reply: undefined }))
    else if (id === 'return') {
      const text = b.q.trim(),
        to = b.reply
          ? homeOf(
              b,
              held.find((x) => x.id === b.reply),
            )
          : b.all
            ? targetOf(b)
            : b
      if (!text || posting.current || !to) return true
      posting.current = true
      void run(
        call(to.host, 'board.say', {
          project: to.project,
          text: b.reply || b.untag ? text : withTag(text, viewTag(bf)),
          ...(b.reply && { parent: b.reply }),
          ...((ch) => ch && { channel: ch })(
            b.reply ? held.find((x) => x.id === b.reply)?.channel : bf.k === 'channel' ? bf.id : undefined,
          ),
        })
          .then(() => edit(() => ({ q: '', reply: undefined, sel: undefined })))
          .finally(() => (posting.current = false)),
      )
    } else if (id === 'right') it?.view?.()
    else if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
    else if (empty && c === 'x' && viewTag(bf) && !b.untag && !b.reply) edit(() => ({ untag: true })) // the view's tag off the prompt
    else if (empty && c === 'r' && p) edit(() => ({ reply: p.id }))
    else if (empty && c === 'h' && p && home) void run(call(home.host, 'board.hide', { id: p.id, hidden: !p.hidden }))
    else if (empty && c === 'm' && p?.author.kind === 'chat' && home) {
      const session = p.author.id
      void run(
        call(home.host, 'board.mute', { session, muted: !sessionsOf(home.host).find((s) => s.id === session)?.muted }),
      )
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
  return {
    posts: shown,
    items,
    views,
    where,
    target: target || undefined,
    channels,
    muted: mk.muted,
    openBoard,
    view,
    boardKey,
    boardPaste,
  }
}
export type Board = ReturnType<typeof useBoard>
