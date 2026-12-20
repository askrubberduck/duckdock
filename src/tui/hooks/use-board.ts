import { type KeyEvent } from '@opentui/core'
import { useEffect, useMemo, useRef } from 'react'

import {
  feedScopes,
  humanIn,
  scopeOf,
  mutedPost,
  pageKey,
  youOpen,
  pickedOf,
  sideOf,
  termChannel,
  termPost,
  viewTag,
  waitingOf,
  who,
  withTag,
  type BoardFilter,
  type FeedScope,
  channelAct,
  saveMarks,
  sayOnBoard,
  onTagged,
  useBoardMarks,
  useBoardOpen,
  useBoardPage,
} from '../../client/board.ts'
import { fmtTime } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { fileMarks } from '../../client/prefs.ts'
import { state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { useFeedAll } from '../../client/use-feed-all.ts'
import { t } from '../../i18n/index.ts'
import { liveIn, type Post, type PostId, type ProjectId } from '../../protocol.ts'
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
  mutedRows,
  viewsOf,
  type BoardPop,
} from '../items/board.ts'
import { type Item } from '../items/pop.ts'
import { oneLine } from '../keys.ts'
import { findProject } from '../nav.ts'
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
  const every = useFeedAll(client, scopes, { term: termPost })
  // A post's host and project: all projects', the copy it was read from; else the board's.
  const homeOf = (b: BoardPop, p: Post | undefined): { host: string; project: ProjectId } | undefined =>
    b.all ? p && every.home.get(p.id) : b
  // All projects': where a post goes, the one picked (to: the open one's on entry, ctrl+p's after); none while its
  // hosts are down, so the draft waits.
  const targetOf = (b: BoardPop): FeedScope | undefined => scopes?.find((s) => s.key === b.to)
  // the project's page in the board domain (client/board.ts), as the terminal shows it; its last one shows at once
  const page = useBoardPage(host, project)
  const posts = useMemo(() => (page?.posts ?? []).map(termPost), [page?.posts])
  const channels = useMemo(() => (page?.channels ?? []).map(termChannel), [page?.channels])
  const f = open ? filterOf(open) : { k: 'all' as const }
  const { items, read } = useBoardOpen(client, host, project)
  // the marks: the view read up to its newest post after the board's seen
  const { marks: mk } = useBoardMarks(fileMarks, at, { posts, loaded: !!page?.loaded, f })
  const waitAt = useRef(0)
  const side = sideOf(
    posts,
    host && project ? sessionsOf(host).filter((s) => liveIn(s, project)) : [], // out of the feed ones dim
    mk,
    channels,
  )
  useEffect(
    () =>
      onTagged(client, {
        store: fileMarks,
        shown: (h, project) => ((b) => !!b?.all || (b?.host === h && b.project === project))(boardOf(popRef.current)),
        open: (h, project, at, bf) => openBoard(h, project, at, bf),
        term: termPost,
      }),
    [],
  )
  // a board; at: a post selected as its rows load, in the view bf that shows it (useMenus: its thread when no row does)
  const openBoard = (host: string, project: ProjectId, at?: PostId, bf?: BoardFilter) =>
    setPop({
      k: 'menu',
      kind: 'board',
      q: '',
      idx: 0,
      host,
      project,
      ...(at && { sel: at, home: true as const }),
      ...(bf && bf.k !== 'all' && { bf }),
    })
  // →: the whole post, with its replies when it heads its thread, over the board.
  const view = ([p, ...replies]: Post[]) => {
    const ss = sessionsOf((open && homeOf(open, p)?.host) ?? '')
    setPop((m) => ({
      k: 'choose',
      title: who(p!.author, ss),
      text: fmtTime(p!.ts),
      doc: threadDoc([p!, ...replies], ss),
      opts: {},
      at: Date.now(),
      hint: `↑↓ ${t('factory.scroll')}  esc`,
      ...(m && { up: m }),
    }))
  }
  // every post loaded (a reply's post stays found when a project row filters it out), and those shown
  const held = open?.all ? every.posts : posts
  const mutedOf = (s?: FeedScope) => (s ? fileMarks.load(pageKey(s.host, s.project)).muted : mk.muted)
  const shown = open?.all
    ? every.posts.filter((p) => {
        const s = every.where.get(p.id)
        return (!open.only || s?.key === open.only) && !mutedPost(p, mutedOf(s))
      })
    : posts
  const youIn = (key?: string) =>
    every.posts.filter(
      (p) =>
        (!key || every.where.get(p.id)?.key === key)
        && youOpen(p, every.posts)
        && !mutedPost(p, mutedOf(every.where.get(p.id))),
    ).length
  const views = scopes
    ? [
        ...allViewsOf(scopes, youIn),
        ...scopes.flatMap((s) =>
          !open?.only || open.only === s.key ? mutedRows(pageKey(s.host, s.project), mutedOf(s), projectFg(s)) : [],
        ),
      ]
    : [
        allRow(side.you),
        ...viewsOf(side, (host && project && findProject(host, project)?.name) || project || ''),
        ...(host && project ? mutedRows(pageKey(host, project), side.muted) : []),
      ]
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
  // The board's own keys; false: the menu's (↑↓, esc). tab: the list of views has the keys (↑↓ walks it, u on a muted
  // label unmutes it, enter goes back to the feed; the feed's keys wait) or the feed. r, h, m and 1–9 (the post's
  // option, once) act only while nothing is typed: else they type.
  function boardKey(b: BoardPop, id: string, k: KeyEvent, it: Item | undefined): boolean {
    const p = shown.find((x) => x.id === it?.id),
      home = homeOf(b, p),
      empty = !b.q,
      c = k.sequence,
      bf = filterOf(b)
    const view = (to: typeof bf, only?: string) =>
      edit(() => ({
        bf: to.k === 'all' ? undefined : to,
        only,
        ml: undefined,
        sel: undefined,
        idx: 0,
        untag: undefined,
      }))
    // a row of the list: All projects' turns the board into theirs, a project's filters them to it
    const pick = (v: (typeof views)[number]) =>
      v.mute
        ? edit(() => ({ ml: v.key }))
        : v.key === ALL
          ? edit(() => {
              const ss = feedScopes(state.hosts, { host: b.host, project: b.project })
              return {
                all: true,
                to: (scopeOf(ss, b.host, b.project) ?? ss[0])?.key,
                bf: undefined,
                only: undefined,
                ml: undefined,
                sel: undefined,
                idx: 0,
                untag: undefined,
              }
            })
          : (view(v.f, v.only), v.only && edit(() => ({ to: v.only })))
    const mute = b.ml && views.find((v) => v.key === b.ml)?.mute // the muted label's row the list stands on
    const typed = c.length === 1 && c >= ' ' && !k.ctrl && !k.meta
    const ro = ((ch) => bf.k === 'channel' && (!ch || !!ch.closed || humanIn(ch) !== 'in'))(
      bf.k === 'channel' ? channels.find((x) => x.id === bf.id) : undefined,
    )
    if (id === 'tab') edit((x) => ({ bl: x.bl ? undefined : true, ml: undefined }))
    else if (b.all && k.ctrl && k.name === 'p' && !b.reply) {
      const ss = scopes ?? [],
        i = ss.indexOf(targetOf(b)!)
      if (ss.length) edit(() => ({ to: ss[(i + 1) % ss.length]!.key }))
    } else if (b.bl && (id === 'up' || id === 'down')) pick(stepView(views, shownKey(b), id === 'up' ? -1 : 1))
    else if (b.bl && c === 'u' && mute) {
      saveMarks(fileMarks, mute.at, (m) => ({ ...m, muted: m.muted.filter((x) => x !== mute.label) }))
      edit(() => ({ ml: undefined }))
    } else if (b.bl && id === 'return') edit(() => ({ bl: undefined, ml: undefined }))
    else if (b.bl && id !== 'escape') {
      if (id === 'backspace') edit((x) => ({ q: x.q.slice(0, -1) }))
      else if (typed) edit((x) => ({ q: x.q + c }))
    } else if (empty && c === 'w') {
      const waits = b.all
        ? every.posts.filter(
            (p) =>
              (!b.only || every.where.get(p.id)?.key === b.only)
              && youOpen(p, every.posts)
              && !mutedPost(p, mutedOf(every.where.get(p.id))),
          )
        : waitingOf(posts, mk.muted)
      if (!waits.length) return true
      const p = waits[waitAt.current % waits.length]!
      waitAt.current += 1
      const next: BoardFilter = p.channel ? { k: 'channel', id: p.channel } : { k: 'all' }
      edit(() => ({
        bf: next.k === 'all' ? undefined : next,
        sel: p.id,
        home: true as const,
        bl: undefined,
        idx: 0,
      }))
    } else if (ro && (typed || id === 'return' || id === 'backspace')) {
      // read only: e joins a call, c closes; the prompt is gone, so nothing types
      const ch = channels.find((x) => x.id === (bf as { id: string }).id)
      if (ch && !ch.closed && (c === 'c' || (c === 'e' && humanIn(ch) === 'called')))
        void run(
          channelAct(call, b.host, c === 'e' ? 'channel.join' : 'channel.close', {
            project: b.project,
            channel: ch.id,
          }),
        )
    } else if (empty && /^[1-9]$/.test(c) && p?.options?.[+c - 1]) {
      if (pickedOf(p, shown) !== undefined || answering.current === p.id || !home) return true
      answering.current = p.id
      const label = p.options[+c - 1]!.label
      void run(
        sayOnBoard(call, home.host, {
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
        sayOnBoard(call, to.host, {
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
    read: open?.all ? every.loaded : read,
    view,
    boardKey,
    boardPaste,
  }
}
export type Board = ReturnType<typeof useBoard>
