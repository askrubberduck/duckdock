import { writeSync } from 'node:fs'

import { type KeyEvent, type PasteEvent } from '@opentui/core'
import { type useRenderer, useKeyboard, usePaste } from '@opentui/react'
import { useRef, useState, useEffect } from 'react'

import { tagBeside } from '../../client/chat/tags.ts'
import { notify, run } from '../../client/notices.ts'
import { canInterrupt, release, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Acts } from '../acts/acts.ts'
import { type ChatActs } from '../acts/chat.ts'
import { type NavActs } from '../acts/nav.ts'
import { laneAnswer } from '../items/lane-answer.ts'
import { type Pop } from '../items/pop.ts'
import { route, dispatch, KEYS, keyId } from '../keys.ts'
import { ctxOf, isShell } from '../nav.ts'
import { wsRows } from '../panel/ws.tsx'
import { type Paste } from '../paste.ts'
import { type PopKeys } from '../pop-keys.ts'
import { type Away } from './use-away.ts'
import { type Chat } from './use-chat.ts'
import { type Composer } from './use-composer.ts'
import { type Nav } from './use-nav.ts'
import { type Prompts } from './use-prompts.ts'
import type { QuoteSel } from './use-quote-sel.ts'
import { type Running } from './use-running.ts'
import { type Scripts } from './use-scripts.ts'
import { type Slash } from './use-slash.ts'
import { type TermPane } from './use-term-pane.ts'

// Keys and pastes: the popups', the prompts' and the bindings' (keys.ts route), queued while a burst goes stale.
// tui.test only: F12 stalls the key queue (queue), blocks the JS loop for 10 s (loop) or for 5 s while suspended with the tty raw, as a pager has it (away).
const STALL = process.env.DUCKDOCK_TEST_STALL
type KeysModel = Pick<
  Nav,
  | 'alsoOf'
  | 'cur'
  | 'filter'
  | 'focus'
  | 'focusOn'
  | 'focusRef'
  | 'mode'
  | 'pickWs'
  | 'pop'
  | 'popRef'
  | 'selection'
  | 'setFilter'
  | 'setPop'
  | 'wsCur'
>
  & Pick<Prompts, 'asking' | 'promptKey' | 'qRef' | 'questing' | 'questionKey' | 'setQ'>
  & Pick<Paste, 'onPaste' | 'pasteClip'>
  & Pick<
    Composer,
    | 'asideTo'
    | 'atts'
    | 'compose'
    | 'drafts'
    | 'histKey'
    | 'inputRef'
    | 'liveTags'
    | 'quoteIn'
    | 'setAsideTo'
    | 'setAtts'
    | 'setBang'
  > & { quoteSel: QuoteSel } & Pick<Acts, 'ACT'>
  & Pick<Slash, 'slashKey'>
  & Pick<ChatActs, 'queueBack'>
  & Pick<Chat, 'lane' | 'laneBump' | 'pending' | 'quest'>
  & Pick<NavActs, 'exit' | 'move'>
  & Pick<PopKeys, 'popKey'>
  & Pick<Running, 'openRun' | 'runLines'>
  & Pick<Away, 'suspended'>
  & Pick<Scripts, 'setScriptIdx'> & {
    call: Client['call']
    pane: Pick<TermPane, 'key' | 'paste' | 'stale'>
    mainW: number
    r: ReturnType<typeof useRenderer>
  }
export function useKeys(m: KeysModel) {
  const {
    ACT,
    alsoOf,
    asking,
    atts,
    call,
    compose,
    cur,
    drafts,
    exit,
    filter,
    focus,
    focusOn,
    focusRef,
    histKey,
    inputRef,
    liveTags,
    lane,
    laneBump,
    mainW,
    mode,
    move,
    onPaste,
    openRun,
    pasteClip,
    pending,
    pickWs,
    pop,
    popKey,
    popRef,
    promptKey,
    qRef,
    queueBack,
    quest,
    questing,
    questionKey,
    quoteIn,
    quoteSel,
    r,
    runLines,
    selection,
    setAtts,
    setBang,
    setFilter,
    setPop,
    setQ,
    setScriptIdx,
    slashKey,
    suspended,
    wsCur,
  } = m
  const printable = (k: KeyEvent) =>
    !k.ctrl && !k.meta && k.sequence.length === 1 && k.sequence >= ' ' && k.sequence !== '\x7f' ? k.sequence : ''

  function handle(id: string, k: KeyEvent): boolean {
    const c = printable(k),
      focus = focusRef.current,
      held = !!k.repeated || k.eventType === 'repeat'
    if (id !== 'escape') mode.current.escAt = 0 // esc esc: two in a row, nothing between
    // A chat opening at a search hit, its pages still loading: esc stops it there (DD-145 §8.4).
    const tg = state.target
    if (id === 'escape' && !popRef.current && tg && !tg.ready) return (release(tg.k), true)
    // "Other…" is modal: its field takes every key (no verb, no draft) but esc (back to the options), ^v and quitting.
    if (questing && qRef.current.other && !popRef.current) {
      if (id === 'escape') return (setQ({ other: false, typed: '', at: Date.now() }), true)
      if (id === 'ctrl+v') return (pasteClip(), true)
      if (id !== 'ctrl+c' && id !== 'ctrl+q') return false
    }
    if (!popRef.current && !filter?.typing) {
      // The prompt's keys only while its composer has focus (live: tab may have left it earlier in this burst).
      if (asking && focus === 'composer' && promptKey(id, c, held)) return true
      if (questing && focus === 'composer' && questionKey(id, c, held)) return true
      // ? on an empty composer: the keys (as in Claude Code); a list's ? is its binding's.
      if (
        c === '?'
        && focus === 'composer'
        && !questing
        && !inputRef.current?.plainText
        && !(cur && drafts.current.get(cur.key))
      )
        return (ACT.help!(), true)
    }
    // esc and tab in the composer are its slash popup's first (close, complete).
    if ((id === 'escape' || id === 'tab') && focus === 'composer' && !popRef.current && slashKey(id)) return true
    // esc drops an aside's follow-up (its card's f): the composer sends to the chat again
    if (id === 'escape' && focus === 'composer' && !popRef.current && m.asideTo) return (m.setAsideTo(null), true)
    // tab in an empty composer takes the agent's suggested next message (Session.suggestion), as in Claude Code
    const ta = inputRef.current,
      hint = cur?.session.suggestion
    if (id === 'tab' && focus === 'composer' && !popRef.current && hint && ta && !ta.plainText && !asking && !questing)
      return (ta.setText(hint), ta.gotoBufferEnd(), true)
    if (
      id === 'ctrl+a'
      && !popRef.current
      && laneAnswer({ cur, lane, mainW, now: Date.now() }, { setPop, call, run, focusOn, laneBump })
    )
      return true
    // A selection in the transcript: ^l adds it to the composer, ^r replies to it; esc lets it go.
    if (quoteSel.sel && !popRef.current && (id === 'ctrl+l' || id === 'ctrl+r' || id === 'escape')) {
      if (id !== 'escape') quoteIn(quoteSel.sel, id === 'ctrl+l' ? 'add' : 'reply')
      quoteSel.drop()
      m.r.clearSelection()
      return true
    }
    const pics = !!cur && atts.length > 0
    const r =
      id === 'ctrl+c' || id === 'ctrl+q' || (!popRef.current && !filter?.typing)
        ? route(mode.current, {
            focus: focus === 'composer' ? 'composer' : ctxOf(focus),
            id,
            ch: c,
            text: !popRef.current && !!inputRef.current && (!!inputRef.current.plainText || pics),
            working: !!cur && canInterrupt(cur.key, cur.session),
            now: Date.now(),
            also: alsoOf(focus),
          })
        : null
    if (r === 'quit') return (exit(), true)
    if (r === 'quitArm') return (notify(t('tui.quitAgain')), true)
    if (r === 'clearArm') return (notify(t('tui.escAgain')), true)
    if (r === 'clear') {
      inputRef.current?.setText('')
      if (pics) setAtts(cur!.key, [])
      return true
    }
    if (popRef.current) return popKey(id, k, c)
    if (filter?.typing) {
      if (id === 'escape') setFilter(null)
      else if (id === 'return') setFilter({ ...filter, typing: false })
      else if (id === 'down' || id === 'up') move(id === 'up' ? -1 : 1)
      else return false
      return true
    }
    if (r === 'paste') return (pasteClip(), true)
    if (r === 'interrupt') return (ACT.interrupt!(), true)
    if (r === 'compose') return (pending || (quest && !qRef.current.other) ? focusOn('composer') : compose(c), true) // its prompt: typing is not an answer
    if (r === 'input') {
      const ta = inputRef.current,
        o = ta?.cursorOffset ?? 0
      // ⌫ in an empty composer leaves shell mode
      if (id === 'backspace' && cur && ta && !ta.plainText && isShell(drafts.current.get(cur.key)))
        return (drafts.current.set(cur.key, ''), setBang(false), true)
      // ⌫ right after a tag, or Delete right before it, takes it whole: its attachment or chip goes too (onText)
      const back = id === 'backspace',
        tags = (back || id === 'delete') && cur && ta && !ta.hasSelection() ? liveTags(cur.key) : []
      if (tags.length) {
        const w = Math.max(...tags.map((s) => s.length)),
          near = back ? ta!.getTextRange(Math.max(0, o - w), o) : ta!.getTextRange(o, o + w),
          s = tagBeside(near, back ? near.length : 0, tags, back)
        if (s) {
          for (let i = 0; i < s.length; i++) back ? ta!.deleteCharBackward() : ta!.deleteChar()
          return true
        }
      }
      if (slashKey(id)) return true
      if (id === 'down' && !ta?.plainText) {
        if (runLines.length) return (openRun(), true)
        if ((cur?.session.queue?.length ?? 0) > 0) return (ACT.queue!(), true)
      }
      // not in shell mode: the message would become the command
      const empty = !!cur && !ta?.plainText && !isShell(drafts.current.get(cur.key))
      if (id === 'up' && queueBack({ held, empty })) return true
      return (id === 'up' || id === 'down') && histKey(id === 'up')
    }
    const ctx = ctxOf(focusRef.current),
      before = popRef.current
    const done = dispatch(KEYS, ctx, id, (b) => ACT[b.id]?.(id) as boolean, alsoOf(focusRef.current))
    // A choice a letter opened remembers it: cancelled by a letter, the two were typing (see letter).
    const p = popRef.current as Pop | null // ACT may have opened one
    if (c && p !== before && p?.k === 'choose') setPop({ ...p, by: c })
    return done || !!c
  }
  // Keys and pastes run against this render's state (cur, at, the palette's rows, ACT's closures). One that arrives
  // after an earlier one in its burst changed the chat, workspace, focus or popup waits for the next render and runs
  // then, against the new state, as do those after it (in order); so a burst never acts on the chat it left.
  const stuck = useRef(false) // DUCKDOCK_TEST_STALL=queue
  const stale = () => {
    const x = selection()
    return (
      stuck.current
      || m.pane.stale()
      || x.cur?.key !== cur?.key
      || x.wsCur !== wsCur
      || focusRef.current !== focus
      || popRef.current !== pop
    )
  }
  const queue = useRef<({ k: KeyEvent } | { paste: PasteEvent })[]>([])
  const [, rerender] = useState(0)
  const deferred = (e: { k: KeyEvent } | { paste: PasteEvent }) => {
    if (!queue.current.length && !stale()) return false
    queue.current.push(e)
    rerender((n) => n + 1)
    return true
  }
  // A replayed key or paste nobody took goes where OpenTUI would have sent it: the focused input.
  const replay = (e: { k: KeyEvent } | { paste: PasteEvent }) => {
    const f = r.currentFocusedRenderable
    // a terminal that an earlier one of them opened: its own from there
    const taken = 'k' in e ? m.pane.key(keyId(e.k), e.k) : m.pane.paste(e.paste)
    if (taken) return
    if (taken === false) return void ('k' in e ? f?.handleKeyPress?.(e.k) : f?.handlePaste?.(e.paste))
    if ('k' in e) return void (handle(keyId(e.k), e.k) || f?.handleKeyPress?.(e.k))
    if (!onPaste(e.paste)) f?.handlePaste?.(e.paste)
  }
  useEffect(() => {
    // The first right after a render (as fresh as it gets), then on while nothing went stale again.
    for (let first = true; !stuck.current && queue.current.length && (first || !stale()); first = false)
      replay(queue.current.shift()!)
  })
  useKeyboard((k) => {
    const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    // loop: the title says when the block began (a write that can't wait for the loop), for the test to time from.
    if (STALL && k.name === 'f12')
      return void (STALL === 'loop'
        ? (writeSync(1, '\x1b]2;stalled\x07'), block(10_000))
        : STALL === 'away'
          ? run(suspended(async () => (Bun.spawnSync(['sh', '-c', 'stty raw < /dev/tty']), block(5000))))
          : (stuck.current = true))
    const id = keyId(k)
    const taken = m.pane.key(id, k) // a terminal shows: its keys
    if (taken !== undefined) return void (taken && k.preventDefault())
    // ^c past the queue: a stuck one must not keep the TUI from quitting.
    if ((id !== 'ctrl+c' && deferred({ k })) || handle(id, k)) k.preventDefault()
  })
  // A click on a row selects it as ↑/↓ would, then presses its key (enter; tab for a slash command) once that
  // selection has rendered, so the key sees it.
  const [clicked, setClicked] = useState<{ id: string } | null>(null)
  useEffect(() => {
    if (clicked) (setClicked(null), handle(clicked.id, { sequence: '' } as KeyEvent))
  }, [clicked])
  const press = (id: string) => setClicked({ id })
  const pickRow = (id: string) => {
    if (popRef.current) return // behind a popup: the popup owns the keys
    focusOn('ws')
    pickWs(id)
    press('return')
  }
  const pickScript = (id: string) => void (popRef.current || (focusOn('scripts'), setScriptIdx(Number(id))))
  // Bracketed paste while no input has focus opens the composer with it; a focused input takes its own.
  usePaste((e) => void ((m.pane.paste(e) ?? (deferred({ paste: e }) || onPaste(e))) && e.preventDefault()))

  function onFilter(v: string) {
    if (!filter?.typing) return
    setFilter({ ...filter, q: v })
    const ids = wsRows(v.toLowerCase()).flatMap((x) => (x.id ? [x.id] : []))
    pickWs(ids.find((id) => /^[wc]:/.test(id)) ?? ids[0]) // a workspace or chat, not its project's row
  }

  return { press, pickRow, pickScript, onFilter }
}
export type Keys = ReturnType<typeof useKeys>
