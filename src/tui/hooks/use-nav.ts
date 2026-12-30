import { type ScrollBoxRenderable } from '@opentui/core'
import { useState, useRef } from 'react'

import { withChecks, tabbed } from '../../client/chat/children.ts'
import { reopen } from '../../client/last.ts'
import { key, type Key, selectedRow, chatMark, select } from '../../client/store.ts'
import { hasChanges } from '../../client/task-folder.ts'
import { type Pop } from '../items/pop.ts'
import { type View, type Mode } from '../keys.ts'
import { type Focus, type Tab, parentOf, place, rowOf, ctxOf, chatsIn, shownRow } from '../nav.ts'
import { reveal, wsRows } from '../panel/ws.tsx'

// Focus, the popup chain and the selection: the workspaces row, its chat tabs and what the main view shows.
export function useNav() {
  // Refs mirror focus and pop at once, so keys arriving in one burst (before a render) see the latest.
  const [focus, setFocusState] = useState<Focus>('composer')
  const focusRef = useRef(focus)
  const setFocus = (f: Focus) => setFocusState((focusRef.current = f))
  // What the main view follows: the focused panel or the chat view, or the last one before the main view or the composer.
  const [side, setSide] = useState<View>('chats')
  // The main view's tab, kept while the workspaces list has focus.
  const [mainTab, setMainTab] = useState<Tab>('chats')
  // The main view showing a list's row: that list's verbs act there too (keys.ts matches).
  const alsoOf = (f: Focus) => (f === 'main' && side !== 'chats' ? side : undefined)
  const [pop, setPopState] = useState<Pop | null>(null)
  const popRef = useRef(pop)
  // A popup opened while a menu's row runs (the menu closed to its up then) or a choice's pick runs (the choice still
  // open) remembers that menu or choice as its up. One opened after a load takes its up when the load starts (later).
  const opener = useRef<Pop | null>(null)
  const setPop = (p: Pop | null | ((m: Pop | null) => Pop | null)) => {
    const o = opener.current,
      prev = popRef.current,
      base = o && prev === (parentOf(o) ?? null) ? o : prev,
      x = typeof p === 'function' ? p(base) : p
    const nest = !!x && !!o && !x.up && x !== o && (!prev || ((prev === o || prev === o.up) && typeof p !== 'function')) // not an edit of the one open
    setPopState((popRef.current = nest ? { ...x!, up: o! } : x))
  }
  // Call before a load. up: the menu or choice that started it, else the popup open then; open: the load's popup
  // (its up set by the caller), dropped if another popup opened since.
  const later = () => {
    const was = popRef.current
    return { up: opener.current ?? was ?? undefined, open: (p: Pop) => void (popRef.current === was && setPop(p)) }
  }
  const [filter, setFilter] = useState<{ side: 'ws'; q: string; typing: boolean } | null>(null)
  const mainRef = useRef<ScrollBoxRenderable>(null)
  const docRef = useRef<ScrollBoxRenderable>(null) // a choose popup's doc
  const [wsPick, setWsPickState] = useState<string | null>(null)
  const wsPickRef = useRef(wsPick)
  // a workspace with no row (the chats layout) picks the row that shows it (nav.ts shownRow)
  const setWsPick = (id: string | null) => setWsPickState((wsPickRef.current = id && shownRow(id)))
  // The key router (route in keys.ts): the double esc and the double ^c live in mode.
  const mode = useRef<Mode>({ escAt: 0, quitAt: 0 })

  // Selection: the workspaces row (picked, else the selected chat's workspace, else the first row) scopes the
  // chat tabs, in creation order (stable: a tab never moves), a reviewer's (review or factory) right after the chat it checks.
  const q = filter?.q.toLowerCase() ?? ''
  // The picked workspace, else (no row picked) the selected chat's, shows its row (panel/ws.tsx reveal, wsRows' pick).
  const showPicked = () => {
    const pick = wsPickRef.current,
      sel = !pick && selectedRow()
    const id = pick ?? (sel && rowOf(sel.host.name, sel.session))
    if (!id) return
    reveal(id)
    return id
  }
  const wsList = wsRows(q, showPicked())
  const chatsOf = (k: string | undefined) => {
    const p = place(k)
    if (p?.s) return [{ s: p.s, k: key(p.h.name, p.s.id), h: p.h }] // a chat's row: that chat alone, no tabs
    return p
      ? withChecks(
          p.h.sessions
            .filter((s) => (p.w ? s.workspace.id === p.w.id : s.workspace.projectId === p.p.id))
            .sort((a, b) => a.createdAt - b.createdAt),
          (s) => s,
        )
          .filter((s) => tabbed(s, key(p.h.name, s.id) === selectedRow()?.key)) // a checker: only while open
          .map((s) => ({ s, k: key(p.h.name, s.id), h: p.h }))
      : []
  }
  const chatKeys = (k: string | undefined): Key[] => chatsOf(k).map((x) => x.k)
  // From live state (the store, wsPickRef): a key handler compares it with this render's (see stale).
  const selection = () => {
    const ids = wsRows(q, showPicked()).flatMap((x) => (x.id ? [x.id] : []))
    const sel = selectedRow(),
      pick = wsPickRef.current
    const selWs = sel && rowOf(sel.host.name, sel.session)
    // a bot's conversation has no row: its own folder scopes it, till a row is picked
    const own = sel?.session.talk && (!pick || pick === selWs) ? selWs : undefined
    const wsCur = own ?? (pick && ids.includes(pick) ? pick : selWs && ids.includes(selWs) ? selWs : ids[0])
    return { ids, sel, wsCur, cur: sel && chatKeys(wsCur).includes(sel.key) ? sel : undefined }
  }
  const { ids: wsIds, sel, wsCur } = selection()
  const at = place(wsCur)
  const chats = chatKeys(wsCur)
  const cur = sel && chats.includes(sel.key) ? sel : undefined
  // Outside git there are no changes: a changes tab left from a git project shows the chats.
  const tab: Tab = !(at && hasChanges(at.p, at.w)) && mainTab === 'changes' ? 'chats' : mainTab
  // What ← → and M-1…9 step through: the row's chats; in the chats layout the project's, in panel order.
  const steps = at?.p.layout === 'chats' ? chatsIn(at.h, at.p).map((r) => r.key) : chats
  // The workspaces panel shows the workspace's tab (a chat, or its details on w when it has none), a project row its
  // trust page.
  const view: View =
    focus === 'composer'
      ? 'chats'
      : focus === 'main'
        ? side
        : focus !== 'ws'
          ? focus
          : at?.w && tab !== 'chats'
            ? tab
            : at?.w && chats.length
              ? 'chats'
              : 'ws'
  // The chat open last in each workspaces row, reopened on coming back to it (this run only).
  const lastChat = useRef(new Map<string, Key>())

  function focusOn(f: Focus) {
    if (f === 'changes' && !(at && hasChanges(at.p, at.w))) return
    if (f === 'ws' && cur?.session.talk) pickWs(wsIds[0]) // the list's verbs act on a row, never on the bot's folder
    mode.current.escAt = 0
    setFocus(f)
    if (f !== 'main' && f !== 'composer') setSide(f)
    if (f === 'composer') setSide('chats')
    if (f === 'composer' || f === 'changes' || f === 'scripts') setMainTab(f === 'composer' ? 'chats' : f)
  }
  // Chats in the scope of a workspaces row; picking a row reopens its chat (keys.ts reopen).
  function pickWs(to: string | undefined) {
    if (!to) return
    const id = shownRow(to)
    setWsPick(id)
    const xs = chatsOf(id)
    const k = reopen(
      xs.map((x) => x.k),
      lastChat.current.get(id),
      (k) => {
        const x = xs.find((y) => y.k === k)!
        return chatMark(x.h.name, x.s)
      },
    )
    if (k) select(k)
  }
  function pickChat(k: Key | undefined) {
    if (!k) return
    select(k)
    const x = selectedRow()
    if (x) setWsPick(rowOf(x.host.name, x.session))
  }
  // A chat tab (the tab bar, ← → with nothing typed, alt+1-9 from anywhere): that chat in the chat view, its composer
  // focused unless the workspaces panel has focus.
  function tabTo(k: Key | undefined) {
    if (!k) return
    pickChat(k)
    setMainTab('chats')
    if (focusRef.current !== 'composer' && focusRef.current !== 'ws') focusOn('composer')
  }
  const tabStep = (d: number) => {
    if (focusRef.current === 'ws' && !at?.w) return false // a project row's chats are its workspaces'
    const i =
        focusRef.current === 'changes' || focusRef.current === 'scripts' ? -1 : steps.indexOf(selectedRow()?.key ?? ''),
      n = steps.length
    tabTo(steps[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n])
  }
  // Tab: between the two zones, the workspaces list and the main view's tab (a chat's composer, the changes' or
  // scripts' list). No chat open: the changes, outside git the scripts.
  const cycle = () => {
    const f = focusRef.current
    if (f !== 'ws' && !(f === 'main' && side === 'ws')) return focusOn('ws')
    const to: Focus | undefined =
      at?.w && tab !== 'chats' ? tab : cur ? 'composer' : at?.w ? (at.p.git ? 'changes' : 'scripts') : undefined
    return to ? focusOn(to) : false
  }
  const ctx = ctxOf(focus),
    also = alsoOf(focus)

  return {
    focus,
    focusRef,
    setFocus,
    side,
    alsoOf,
    pop,
    popRef,
    opener,
    setPop,
    later,
    filter,
    setFilter,
    mainRef,
    docRef,
    wsPickRef,
    setWsPick,
    mode,
    wsList,
    selection,
    wsIds,
    wsCur,
    at,
    chats,
    steps,
    cur,
    view,
    lastChat,
    focusOn,
    pickWs,
    pickChat,
    tabTo,
    tabStep,
    cycle,
    ctx,
    also,
  }
}
export type Nav = ReturnType<typeof useNav>
