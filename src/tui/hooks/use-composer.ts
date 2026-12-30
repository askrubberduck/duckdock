import { type TextareaRenderable } from '@opentui/core'
import { useRef, useState, useEffect } from 'react'

import { agentGap } from '../../client/agents/models.ts'
import { botCalled, callBot } from '../../client/bots/helpers.ts'
import { boxesOn } from '../../client/box/box.ts'
import { uploaded } from '../../client/chat/attach.ts'
import type { takenBack } from '../../client/chat/attach.ts'
import { isAsideOf, reviewedOf } from '../../client/chat/children.ts'
import { fileAtt, type LocalAtt } from '../../client/chat/clip-files.ts'
import { type ChipBody, chipTag, liveChips, nextChip, type Quotes, quotesOut } from '../../client/chat/quotes.ts'
import { blank, held, routeSend } from '../../client/chat/send-route.ts'
import { slashAt } from '../../client/chat/slash.ts'
import { freeN, kept, tag } from '../../client/chat/tags.ts'
import { answerPlan, planOf } from '../../client/chat/tools.ts'
import { recall, sentTexts } from '../../client/chat/transcript.ts'
import { attOf, type Att } from '../../client/domains/composer.ts'
import { doAct } from '../../client/factory/act.ts'
import { agentName } from '../../client/look.ts'
import { notify, run } from '../../client/notices.ts'
import {
  composerOf,
  isSending,
  peekStatus,
  putComposer,
  setPendingSend,
  setSending,
  sweepComposers,
  useComposerSlot,
} from '../../client/scope.ts'
import {
  type Key,
  btwOf,
  lastLive,
  rows,
  sessionOf,
  selectedRow,
  state,
  asksHuman,
  pendingApproval,
  compactOf,
} from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, queueHolds, type SlashCommand } from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { filePaths } from '../clip.ts'
import { SLASH } from '../keys.ts'
import { isShell, unbang, COMPOSER_MAX, textRows } from '../nav.ts'
import { type synced } from '../synced.ts'
import { type Nav } from './use-nav.ts'

// The composer: each chat's draft and images, the slash query's state, history recall and sending.
type Shared = ReturnType<typeof synced>
type ComposerModel = Pick<Nav, 'cur' | 'focus' | 'focusOn' | 'pop'> & {
  covered: boolean // by the terminal pane: the composer is not mounted
  call: Client['call']
  savedDrafts: Shared['drafts']
  shared: Shared
  late: { reslash: () => void; slashRun: (name: string) => boolean }
}
const NO_ATTS: Att[] = []
// An image with no name keeps none: its chip shows its type, and hostd names it.
const attIn = (a: LocalAtt, n: number) => attOf(a.mime ? { ...a, name: a.name ?? '' } : a, n)
export function useComposer(m: ComposerModel) {
  const { call, cur, focus, focusOn, pop, savedDrafts, shared } = m
  const { reslash, slashRun } = m.late
  // Composer drafts, per chat, live outside React state: typing must not re-render the transcript.
  const drafts = useRef(savedDrafts)
  const askedAt = useRef(new Map<Key, string>()) // the line's question each draft was begun for, its wait's id
  const inputRef = useRef<TextareaRenderable>(null)
  const formRef = useRef<TextareaRenderable>(null) // the new-chat form's first message
  const [formRows, setFormRows] = useState(1)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' }) // see histKey
  // Images and files waiting to go with each chat's next message (client/domains/composer.ts), each named by its placeholder
  // in the draft (client/chat/tags.ts); numbered per chat for the session.
  const attsOf = (k: Key) => composerOf(k).atts ?? []
  const setAtts = (k: Key, xs: Att[]) => putComposer(k, (s) => ({ ...s, atts: xs.length ? xs : undefined }))
  const picN = useRef(new Map<Key, number>())
  // The placeholder goes at the cursor, or at the end of a draft not in the composer (a paste that landed late).
  const attach = (k: Key, img: LocalAtt) => {
    if (isShell(drafts.current.get(k))) return notify(t('attach.shell'))
    const ta = selectedRow()?.key === k ? inputRef.current : null
    const text = ta?.plainText ?? drafts.current.get(k) ?? ''
    const n = freeN((picN.current.get(k) ?? 0) + 1, text)
    picN.current.set(k, n)
    const p = attIn(img, n)
    setAtts(k, [...attsOf(k), p])
    if (ta) ta.insertText(tag(p))
    else drafts.current.set(k, text + tag(p))
  }
  // Quotes from the transcript (use-quote-sel.ts), per chat: each added one a [Quote #n] tag in the draft, one reply
  // over it; they go out as markdown (client/chat/quotes.ts).
  const [quotes, setQuotesState] = useState(new Map<Key, Quotes>())
  const quotesRef = useRef(quotes)
  const setQuotes = (k: Key, q: Quotes) => setQuotesState((quotesRef.current = new Map(quotesRef.current).set(k, q)))
  // to: another chat's reply (an artifact's comment, use-art-view.ts); its composer is not the one on screen yet.
  function quoteIn(s: string, how: 'add' | 'reply', to?: Key) {
    const k = to ?? cur?.key
    if (!k) return
    focusOn('composer')
    if (how === 'reply') return setQuotes(k, { ...(quotesRef.current.get(k) ?? { chips: [] }), reply: s })
    chipIn(k, { kind: 'quote', text: s })
  }
  // body as a chip of k's draft: its tag at the cursor, or at the end of a draft not in the composer.
  function chipIn(k: Key, body: ChipBody) {
    const q = quotesRef.current.get(k) ?? { chips: [] },
      ta = inputRef.current
    const c = { ...body, n: nextChip(body.kind, q.chips, ta?.plainText ?? drafts.current.get(k) ?? '') }
    setQuotes(k, { ...q, chips: [...q.chips, c] })
    if (ta) ta.insertText(`${chipTag(c)} `)
    else drafts.current.set(k, `${drafts.current.get(k) ?? ''}${chipTag(c)} `)
  }
  // The tags of k's attachments and chips: ⌫ and Delete take one whole, ✕ removes one.
  const liveTags = (k: Key) => [...attsOf(k).map(tag), ...(quotesRef.current.get(k)?.chips ?? []).map(chipTag)]
  // The composer's tag s gone (its ✕), the cursor kept where it stood in the text.
  function dropTag(s: string) {
    const ta = inputRef.current,
      v = ta?.plainText ?? '',
      i = v.indexOf(s)
    if (!ta || i < 0) return
    const o = ta.cursorOffset
    ta.replaceText(v.slice(0, i) + v.slice(i + s.length))
    ta.cursorOffset = o > i ? Math.max(i, o - s.length) : o
  }
  // A long paste (bigPaste) as its tag at the cursor; it goes out as a fenced block (client/chat/quotes.ts).
  function pasteIn(s: string) {
    if (!cur) return
    const ta = inputRef.current
    if (isShell(ta?.plainText ?? drafts.current.get(cur.key))) return void ta?.insertText(s) // a shell command: text, sent as is
    chipIn(cur.key, { kind: 'paste', text: s.replace(/\r\n?/g, '\n') })
  }
  // Rows the composer's text takes (it grows with it, up to COMPOSER_MAX).
  const [inRows, setInRows] = useState(1)
  // Only the slash query is state: plain typing re-renders nothing, "/…" typing the popup.
  const [slashQ, setSlashQ] = useState<string | null>(null)
  const [slashMid, setSlashMid] = useState(false) // the "/" word is not the whole text: no duckdock builtins
  const setSlash = (x: ReturnType<typeof slashAt>) => (setSlashQ(x?.q ?? null), setSlashMid(!!x && !x.whole))
  const [bang, setBang] = useState(false) // mirrors isShell(the draft), for the render
  // An aside's follow-up (its card's f): the next send goes to it, not to the open chat; esc or another chat drops it.
  const [asideTo, setAsideTo] = useState<Key | null>(null)
  const plan = !!cur?.session.plan && !bang // plan mode tints the composer; a ! line goes to the shell
  // A clean draft changed elsewhere, open in the composer: shown (onText then finds the draft unchanged, no op). cur, not
  // the selection: until the next render the mounted textarea is still this render's chat's.
  shared.hides = (k) => hist.current.k === k && hist.current.i >= 0
  shared.onDraft = (k, text) => {
    const ta = inputRef.current
    if (!ta || cur?.key !== k) return
    if (hist.current.k === k && hist.current.i >= 0) return void (hist.current.draft = text) // back from recall to it
    ta.setText(unbang(text))
    ta.gotoBufferEnd()
    setBang(isShell(text)) // only a "!" changed: setText of the same text fires no change
    setSlash(isShell(text) ? null : slashAt(text, text.length))
  }
  // A chat that is gone takes its attachments, chips and question along; the drafts are the shared store's. One that lives
  // keeps every attachment: its draft lags the textarea, so a tag just put in is not in it yet (onText drops the rest).
  useEffect(() => {
    const live = new Set(rows().map((r) => r.key))
    sweepComposers((k) => (live.has(k) ? attsOf(k).map(tag).join('') : ''))
    for (const k of askedAt.current.keys()) if (!live.has(k)) askedAt.current.delete(k)
    if ([...quotesRef.current.keys()].some((k) => !live.has(k)))
      setQuotesState((quotesRef.current = new Map([...quotesRef.current].filter(([k]) => live.has(k)))))
  }, [state.hosts])
  // Another chat: the composer takes that chat's draft and its height.
  useEffect(() => {
    const d = (cur && drafts.current.get(cur.key)) ?? ''
    setInRows(Math.min(COMPOSER_MAX, d.split('\n').length))
    setSlash(isShell(d) ? null : slashAt(d, d.length))
    setBang(isShell(d))
    setSlashShut(null)
    setAsideTo(null)
    hist.current = { i: -1, draft: '', shown: '' }
  }, [cur?.key])
  // The composer mounts (another view, another chat, the first) with its draft and the cursor at 0: it goes after the text.
  const composing = !pop && !m.covered && focus === 'composer'
  useEffect(() => void (composing && inputRef.current?.gotoBufferEnd()), [composing, cur?.key])
  const [cmds, setCmds] = useState<SlashCommand[]>([])
  const [slashErr, setSlashErr] = useState('') // why the agent's list is missing
  const [slashIdx, setSlashIdx] = useState(0)
  const [slashShut, setSlashShut] = useState<string | null>(null) // the query esc closed it at
  // Typed or pasted while no input had focus: into the composer of the selected chat. Focused at once, so the
  // rest of a burst (before the next render) lands in it.
  function compose(s: string) {
    if (!cur) return void notify(t('tui.noChatToType'))
    const text = (drafts.current.get(cur.key) ?? '') + s
    drafts.current.set(cur.key, text)
    if (inputRef.current)
      (inputRef.current.setText(unbang(text)), inputRef.current.gotoBufferEnd(), inputRef.current.focus())
    setBang(isShell(text)) // setText of the same text fires no change
    focusOn('composer')
  }
  // k's draft replaced by text (the editor's, acts-chat editDraft): shown if k is open, a recall there given up.
  function setDraft(k: Key, text: string) {
    drafts.current.set(k, text)
    if (hist.current.k === k) hist.current.i = -1
    const ta = selectedRow()?.key === k ? inputRef.current : null
    if (!ta) return
    ta.setText(unbang(text))
    ta.gotoBufferEnd()
    setBang(isShell(text)) // setText of the same text fires no change
    setSlash(isShell(text) ? null : slashAt(text, text.length))
  }
  // A queued message taken back (client/chat/attach.ts takenBack): its text at once at k's draft's end, its tags numbered
  // anew; each file joins as read gives it. read's answer: how many did not come.
  function putBack(
    k: Key,
    b: ReturnType<typeof takenBack>,
    read: (got: (i: number, a: LocalAtt) => void) => Promise<number>,
  ) {
    const was = drafts.current.get(k) ?? ''
    let n = picN.current.get(k) ?? 0
    const ns = b.refs.map(() => (n = freeN(n + 1, was)))
    picN.current.set(k, n)
    const s = b.text(ns)
    setDraft(k, was.trim() ? `${was.trimEnd()}\n\n${s}` : s)
    return read((i, a) => setAtts(k, [...attsOf(k), attIn(a, ns[i]!)]))
  }
  // Text the composer would take whole that is only file paths (dragged files) attaches them instead. true: it did.
  // None readable (too big): said, and the text stays text. first: runs before the first attach (submit's clear).
  function attachPath(s: string, first?: () => void) {
    const ps = cur && !isShell(drafts.current.get(cur.key)) && filePaths(s) // in a shell command a path is text
    if (!ps) return false
    const read = ps.flatMap((p) => {
      try {
        return [fileAtt(p)]
      } catch (e) {
        return (notify(e), [])
      }
    })
    if (!read.length) return false
    first?.()
    for (const x of read) attach(cur.key, x) // past the caps: refused with a notice
    return true
  }
  // ↑/↓ recall this chat's sent messages (or shell commands in ! mode); an edit makes the recalled text the draft.
  function histKey(up: boolean) {
    const ta = inputRef.current
    if (!ta || !cur) return false
    const shell = isShell(drafts.current.get(cur.key))
    const h = hist.current.k === cur.key ? hist.current : (hist.current = { k: cur.key, i: -1, draft: '', shown: '' })
    const evs = state.events.get(cur.key) ?? []
    const sent = shell
      ? evs.flatMap((e) => (e.type === 'shell' && e.command.trim() ? [e.command] : []))
      : sentTexts(evs)
    const i = recall(sent.length, h.i, up, ta.logicalCursor.row, ta.lineCount)
    if (i === null) return false
    if (h.i < 0) h.draft = ta.plainText
    h.i = i
    h.shown = i < 0 ? h.draft : sent[i]!
    ta.setText(h.shown)
    ta.gotoBufferEnd()
    return true
  }
  function onText() {
    const ta = inputRef.current
    if (!ta || !cur) return
    // a recalled message is not the draft: switching chats mid-recall keeps the draft
    const h = hist.current,
      recalling = h.k === cur.key && h.i >= 0 && ta.plainText === h.shown
    if (h.i >= 0 && !recalling) h.i = -1
    const shell = isShell(drafts.current.get(cur.key))
    // a leading "!" turns shell mode on and goes from the text (this runs again for the setText)
    if (!recalling && !shell && isShell(ta.plainText))
      return void (drafts.current.set(cur.key, ta.plainText), ta.setText(unbang(ta.plainText)), ta.gotoBufferEnd())
    const d = recalling ? h.draft : (shell ? '!' : '') + ta.plainText,
      xs = attsOf(cur.key)
    drafts.current.set(cur.key, d)
    if (!d.trim()) askedAt.current.delete(cur.key)
    else if (asksHuman(cur.session) && !askedAt.current.has(cur.key))
      askedAt.current.set(cur.key, cur.session.asking!.id)
    if (kept(d, xs).length < xs.length) setAtts(cur.key, kept(d, xs)) // a placeholder edited away drops its image
    const q = quotesRef.current.get(cur.key), // and a chip's tag its chip
      live = q ? liveChips(d, q.chips) : []
    if (q && live.length < q.chips.length) setQuotes(cur.key, { ...q, chips: live })
    reslash()
    setBang(isShell(d))
    setInRows(textRows(ta))
  }
  // The open chat's send in flight and its bubble (client/domains/composer.ts).
  const slot = useComposerSlot(cur?.key)
  // One send of a chat's draft at a time, of any kind (routeSend refuses a second).
  const trackSend = <T>(k: Key, p: Promise<T>): Promise<T> => {
    setSending(k, true)
    return p.finally(() => setSending(k, false))
  }
  function submit() {
    if (!cur) return
    if (hist.current.i >= 0 && inputRef.current)
      ((hist.current.i = -1), drafts.current.set(cur.key, inputRef.current.plainText)) // sending a recalled one
    else onText() // OpenTUI reports an edit on a microtask: keys typed in this enter's burst are not in the draft yet
    const value = drafts.current.get(cur.key) ?? ''
    const k = cur.key,
      imgs = kept(value, attsOf(k))
    const quoted = quotesRef.current.get(k),
      more = imgs.length > 0 || !!quoted?.reply
    if (blank(value, more)) return
    // A plan waiting: the text is a comment on it (a deny with it), planning goes on; only y approves.
    const ask = pendingApproval(k),
      plan = planOf(ask)
    const st = peekStatus(cur.host.name),
      shell = isShell(value),
      down = !cur.host.connected,
      missing = agentGap(cur.session.agent, cur.host.name, st, cur.session.agent) === 'notInstalled' // unknown: installed
    const bot = botCalled(value, cur)
    const guard = { shell, sending: isSending(k), down, missing }
    const route = routeSend(value, {
      ...guard,
      more,
      plan: !!ask && plan !== undefined,
      subchat: canSubchat(cur.session),
      call: !!bot,
    })
    // Refused up front, with why, as the app's Send.
    const refused = () => {
      if (down) notify(`✕ ${t('chat.sendHostDown', { host: cur.host.name })}`)
      else if (missing && !shell)
        notify(`✕ ${t('loadout.notInstalled', { agent: agentName(cur.session.agent), host: cur.host.name })}`)
    }
    if (shell) {
      if (route !== 'shell') return refused()
      void run(
        trackSend(
          k,
          call(cur.host.name, 'session.shell', { session: cur.session.id, command: value.slice(1).trim() }).then(() => {
            if (drafts.current.get(k) !== value) return // typed on meanwhile
            drafts.current.delete(k)
            if (selectedRow()?.key === k) (inputRef.current?.setText(''), setBang(false))
          }),
        ),
      )
      return
    }
    // A typed path to a file: attached (its placeholder replacing the path), not sent; one too big stays as typed.
    if (filePaths(value)) return void attachPath(value, () => (drafts.current.delete(k), inputRef.current?.setText('')))
    // duckdock's own (/run without its chooser is the agent's): a binding's action, the draft gone (first: the action may open another chat).
    const name = value.trim().slice(1)
    if (value.trim().startsWith('/') && Object.hasOwn(SLASH, name) && (name !== 'run' || boxesOn(cur.session))) {
      drafts.current.delete(k)
      inputRef.current?.setText('')
      // refused: the text stays
      if (!slashRun(name)) (drafts.current.set(k, value), inputRef.current?.setText(value))
      return
    }
    // Past here each step goes to the host: refused as the route is.
    if (held(guard)) return refused()
    const text = quotesOut(quoted, value)
    const clear = () => {
      if (drafts.current.get(k) !== value) return // typed on meanwhile
      drafts.current.delete(k)
      if (quoted) setQuotes(k, { chips: [] })
      if (selectedRow()?.key === k) inputRef.current?.setText('')
    }
    // An aside's follow-up (asideTo), or /btw <question>: an aside of the chat at its newest live event, sent the
    // question in the same call; refused: the text stays.
    const aside = asideTo ? sessionOf(asideTo) : undefined
    // its aside kept or gone meanwhile (another client): nothing goes to the chat, the draft stays
    if (asideTo && !(aside && isAsideOf(aside, cur.session.id)))
      return void (setAsideTo(null), notify(`✕ ${t('btw.gone')}`))
    if (aside && text.trim())
      return void run(
        trackSend(
          k,
          call(cur.host.name, 'session.send', { session: aside.id, text: text.trim() }).then(
            () => (setAsideTo(null), clear()),
          ),
        ),
      )
    if (route === 'btw') {
      const q = quotesOut(quoted, btwOf(value) ?? ''),
        host = cur.host.name,
        session = cur.session.id
      return void run(
        trackSend(
          k,
          lastLive(call, host, session, k).then((seq) =>
            seq === undefined ? undefined : call(host, 'session.fork', { session, seq, sub: true, ask: q }).then(clear),
          ),
        ),
      )
    }
    // /dismiss <finding> <reason>: a finding of the chat's review (the one a reviewer chat reviews); refused: the text stays.
    const dm = /^\/dismiss\s+(\S+)\s+([\s\S]+)$/.exec(text.trim())
    if (dm)
      return void run(
        call(cur.host.name, 'workspace.review_dismiss', {
          session: reviewedOf(cur.session),
          finding: dm[1]!,
          reason: dm[2]!.trim(),
        }).then(clear),
      )
    // As in the app; refused: the text stays.
    if (route === 'compact') {
      const words = compactOf(value),
        note = words && quotesOut(quoted, words)
      return void run(
        trackSend(
          k,
          call(cur.host.name, 'session.compact', { session: cur.session.id, ...(note && { note }) }).then(() => {
            if (drafts.current.get(k) !== value) return // typed on meanwhile
            drafts.current.delete(k)
            if (selectedRow()?.key === k) inputRef.current?.setText('')
          }),
        ),
      )
    }
    if (route === 'call')
      return imgs.length
        ? void notify(`✕ ${t('helper.callText')}`)
        : void run(trackSend(k, callBot(call, cur.host.name, cur.session.id, bot!, text).then(clear)))
    // A line builder asking the human: the prompt (its ? mark) answers it (doAct), as the app's card does, one
    // send at a time; refused, the text stays. A /command goes the usual way; images are no part of an answer.
    const a = asksHuman(cur.session) && !value.trim().startsWith('/') ? cur.session.asking! : undefined
    if (a && imgs.length) return void notify(`✕ ${t('factory.answerNoImages')}`)
    if (a)
      return void run(
        trackSend(
          k,
          doAct(
            call,
            cur.host.name,
            a,
            { do: 'answer', text: askAnswer(text, a.options) },
            askedAt.current.get(k),
          ).then(
            () => (askedAt.current.delete(k), clear()),
            (e) => {
              askedAt.current.delete(k) // the text stays: sent again, it answers the question shown now
              throw e
            },
          ),
        ),
      )
    // A message's attachments as uploaded takes them.
    const out = {
      images: imgs.flatMap((x) =>
        x.mime ? [{ mime: x.mime, data: x.data, n: x.n, ...(x.name && { name: x.name }) }] : [],
      ),
      files: imgs.flatMap((x) => (x.mime ? [] : [{ name: x.name, data: x.data, n: x.n }])),
    }
    if (ask && route === 'deny') {
      const had = attsOf(k)
      return void run(
        trackSend(
          k,
          answerPlan(call, cur.host.name, cur.session, ask.id, 'deny', text.trim(), out).then(() => {
            if (had.length && composerOf(k).atts === had) setAtts(k, []) // none added meanwhile
            clear()
          }),
        ),
      )
    }
    if (route !== 'send') return
    const pics = attsOf(k)
    const hasFiles = imgs.length > 0,
      rid = crypto.randomUUID(),
      queued = queueHolds({ status: cur.session.status, queued: cur.session.queue?.length ?? 0 }),
      seqNow = () => state.events.get(k)?.at(-1)?.seq ?? 0
    drafts.current.delete(k)
    inputRef.current?.setText('')
    if (pics.length) setAtts(k, [])
    if (quoted) setQuotes(k, { chips: [] })
    setPendingSend(k, {
      text,
      atts: imgs,
      baseSeq: seqNow(),
      progress: hasFiles ? { done: 0, total: 1 } : null,
      ...(queued && { queued: true as const, rid }),
    })
    // Refused: the text and its images come back, unless the chat got a new draft meanwhile.
    void run(
      trackSend(
        k,
        uploaded(call, cur.host.name, out, (done, total) =>
          setPendingSend(k, (was) => (was ? { ...was, progress: { done, total } } : null)),
        )
          .then((up) => {
            if (hasFiles) {
              const baseSeq = seqNow()
              setPendingSend(k, (was) => (was ? { ...was, baseSeq, progress: null } : null))
            }
            return call(cur.host.name, 'session.send', { rid, session: cur.session.id, text, ...up })
          })
          .catch((e) => {
            if (!drafts.current.get(k) && !attsOf(k).length) {
              if (hist.current.k === k) hist.current.i = -1 // a recalled message showing meanwhile gives way
              drafts.current.set(k, value)
              setAtts(k, pics)
              if (quoted) setQuotes(k, quoted)
              if (selectedRow()?.key === k) (inputRef.current?.setText(value), inputRef.current?.gotoBufferEnd())
            }
            throw e
          })
          .finally(() => setPendingSend(k, null)),
      ),
    )
  }

  return {
    drafts,
    inputRef,
    formRef,
    formRows,
    setFormRows,
    atts: slot.atts ?? NO_ATTS,
    setAtts,
    attach,
    quotes,
    quoteIn,
    pasteIn,
    liveTags,
    dropTag,
    inRows,
    slashQ,
    slashMid,
    setSlash,
    bang,
    setBang,
    plan,
    cmds,
    setCmds,
    slashErr,
    setSlashErr,
    slashIdx,
    setSlashIdx,
    slashShut,
    setSlashShut,
    compose,
    setDraft,
    putBack,
    attachPath,
    histKey,
    onText,
    submit,
    sending: !!slot.sending,
    pendingSend: slot.pending,
    asideTo,
    setAsideTo,
  }
}
export type Composer = ReturnType<typeof useComposer>
