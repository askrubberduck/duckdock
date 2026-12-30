import { useEffect, useRef, useState } from 'react'

import { traitsOf } from '../../agents.ts'
import { boxesOn } from '../../client/box/box.ts'
import { chatAt, complete, mentionAt, pickMention, tagSpans, useMentions } from '../../client/chat/complete.ts'
import {
  askSlash,
  peekSlash,
  slashAt,
  slashKey as keyOf,
  slashList as listOf,
  unlisted,
  type SlashSrc,
} from '../../client/chat/slash.ts'
import { msg } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type AgentId } from '../../protocol.ts'
import { type FormPop } from '../items/pop.ts'
import { KEYS, SLASH, caret } from '../keys.ts'
import { formProject, isShell, wsChoices } from '../nav.ts'
import { type Composer } from './use-composer.ts'
import { type ChatForm } from './use-form.tsx'
import { type Nav } from './use-nav.ts'
import { type Prompts } from './use-prompts.ts'

// The slash menu of the composer and the new-chat form: the agent's commands and duckdock's own; in the composer an @
// or # word's candidates (client/chat/complete.ts) in the same menu, and in the form's message.
const TAG_HL = 1 // the composer's tag highlights, as one ref
type SlashModel = Pick<ChatForm, 'formPrompt'>
  & Pick<Nav, 'cur' | 'focus' | 'pop' | 'popRef'>
  & Pick<
    Composer,
    | 'cmds'
    | 'drafts'
    | 'formRef'
    | 'inputRef'
    | 'setCmds'
    | 'setSlash'
    | 'setSlashErr'
    | 'setSlashIdx'
    | 'setSlashShut'
    | 'slashIdx'
    | 'slashMid'
    | 'slashQ'
    | 'slashShut'
  >
  & Pick<Prompts, 'asking' | 'questing'> & { call: Client['call'] }
export function useSlash(m: SlashModel) {
  const {
    asking,
    call,
    cmds,
    cur,
    drafts,
    focus,
    formPrompt,
    formRef,
    inputRef,
    pop,
    popRef,
    questing,
    setCmds,
    setSlash,
    setSlashErr,
    setSlashIdx,
    setSlashShut,
    slashIdx,
    slashMid,
    slashQ,
    slashShut,
  } = m
  // The same menu serves the new-chat form's first message: the commands a new chat of its agent would have
  // (agent.commands, as no session exists yet) and none of duckdock's own (they act on a chat).
  const formSlash = formPrompt(pop) ? (pop as FormPop) : undefined
  const formProj = formSlash && formProject(formSlash)
  const ask: { host: string; src: SlashSrc } | undefined = formSlash
    ? {
        host: formSlash.values.host!,
        src: { agent: formSlash.values.agent as AgentId, ...(formProj && { project: formProj }) },
      }
    : cur && { host: cur.host.name, src: { session: cur.session.id } }
  const slashSrc = ask && keyOf(ask.host, ask.src)
  const slashing = (!!formSlash || !!cur) && !formSlash?.handoff && slashQ !== null
  // Asked on each opening: claude's list changes as skills are found.
  useEffect(() => {
    if (!slashing || !slashSrc) return
    let live = true
    setCmds(peekSlash(slashSrc) ?? [])
    setSlashErr('')
    askSlash(call, ask!.host, ask!.src).then(
      (cs) => live && setCmds(cs),
      (e) => live && setSlashErr(msg(e).slice(0, 80)),
    )
    return () => void (live = false)
  }, [slashSrc, slashing])
  useEffect(() => setSlashIdx(0), [slashQ])
  // Into or out of the form's message: the query is that field's, or the composer's again.
  useEffect(() => (setSlashShut(null), reslash()), [!!formSlash])
  const desc = (id: string) => ((b) => t(b.desc ?? b.label))(KEYS.find((b) => b.id === id)!)
  // unlisted (client/chat/slash.ts) reads a command's name; the palette's reads the binding: the lab-gated ones' are alike.
  // /run (alike too) with its lab, or a choice made with it on, for an agent that has the tool.
  // /remote (name and binding alike) only on a chat that takes it: hostd refuses it on another agent's.
  const hidden = (name: string, q: string) =>
    unlisted(name, q)
    || (name === 'remote' && !!cur && !traitsOf(cur.session.agent).remote)
    || (name === 'run' && !(cur && boxesOn(cur.session)))
  const own = () =>
    Object.entries(SLASH).flatMap(([name, id]) => (hidden(name, slashQ ?? '') ? [] : [{ name, description: desc(id) }]))
  const slashOf = (q: string | null, mid: boolean) =>
    (q !== null
      && !formSlash?.handoff // its message is the plan: no command
      && (!!formSlash || !!cur)
      && (formSlash || (!pop && focus === 'composer' && !asking && !questing))
      && slashShut !== q
      && listOf(
        { q, whole: !mid },
        cmds,
        formSlash
          ? undefined
          : {
              btw: !!cur && canSubchat(cur.session),
              note: !!cur && traitsOf(cur.session.agent).compactNote,
              extra: own(),
            },
      ))
    || []
  const slashList = slashOf(slashQ, slashMid)
  // The composer's @ or # word, as text and caret: state only while one is typed.
  const [ment, setMent] = useState<{ text: string; caret: number } | null>(null)
  const [mentShut, setMentShut] = useState<string | null>(null) // the word esc closed it at
  const [tagged, setTagged] = useState(false) // the composer's text holds an @: its files and remote chats get read
  // the form's: its project, and its workspace unless a new one
  const formWs = formSlash && wsChoices(ask!.host).find((c) => c.label === formSlash.values.workspace)?.id
  const can = useMentions(
    call,
    ask?.host,
    formSlash ? formProj && { project: formProj, ...(formWs && { ws: formWs }) } : cur && chatAt(cur.session),
    !!ment || tagged,
  )
  const canRef = useRef(can)
  canRef.current = can
  // The tags hostd reads, as a ticket link looks (markup.link.label), set on the textarea itself: no render a key.
  // A highlight counts the buffer's own cells (tabs, wide graphemes) without newlines.
  function mark(shell: boolean) {
    const ta = inputRef.current,
      style = ta?.syntaxStyle?.getStyleId('markup.link.label'),
      text = ta?.plainText ?? ''
    if (!ta || style == null) return
    ta.removeHighlightsByRef(TAG_HL)
    if (shell || !canRef.current) return
    const cells = (i: number) => ta.editBuffer.stringIndexToCellOffset(i) - (text.slice(0, i).match(/\n/g)?.length ?? 0)
    for (const [a, b] of tagSpans(text, canRef.current))
      ta.addHighlightByCharRange({ start: cells(a), end: cells(b), styleId: style, hlRef: TAG_HL })
  }
  // A new textarea (another chat or view: its initialValue fires no change, focus or not), or a change in what the tags
  // may name (a chat's start, end or new handle; the files and remote reads): marked from its draft.
  const seen = useRef<{ ta: unknown; files: unknown; key: string }>({ ta: null, files: null, key: '' })
  useEffect(() => {
    const ta = inputRef.current,
      files = can?.files.length ? can.files : null, // an unread list is a new [] each render
      key = JSON.stringify([
        cur?.key,
        can && [...can.chats, ...can.remote].map((c) => [c.id, c.handle, 'aliases' in c && c.aliases]),
      ])
    if (ta === seen.current.ta && files === seen.current.files && key === seen.current.key) return
    seen.current = { ta, files, key }
    const d = (cur && drafts.current.get(cur.key)) ?? ''
    setTagged(!isShell(d) && d.includes('@'))
    mark(!cur || isShell(d))
  })
  const mentionOf = (s: string, c: number) => {
    const w = mentionAt(s, c)
    return (
      (can
        && w
        && (formSlash || (!pop && focus === 'composer' && !asking && !questing))
        && mentShut !== s.slice(w.from, c)
        && complete(s, c, can))
      || null
    )
  }
  const mention = ment && !slashList.length ? mentionOf(ment.text, ment.caret) : null,
    mentionList = mention?.items ?? [],
    mentionQ = mention ? ment!.text.slice(mention.from + 1, ment!.caret) : '' // the word typed, after its mark
  useEffect(() => setSlashIdx(0), [mention?.from, ment?.text])
  // true: the key was the popup's (so neither the textarea nor a panel sees it).
  // The query and list are the text's now, not the render's: a key in the burst that typed the query (a fast
  // "/new⏎") would act on the menu of its first character.
  function slashKey(id: string) {
    const form = formPrompt(popRef.current),
      ta = form ? formRef.current : inputRef.current,
      s = ta?.plainText ?? ''
    const at = ta && (form || !(cur && isShell(drafts.current.get(cur.key)))) ? slashAt(s, caret(ta)) : null
    const q = at?.q ?? null,
      list = q === slashQ ? slashList : slashOf(q, !!at && !at.whole),
      idx = q === slashQ ? slashIdx : 0
    if (!ta || !at || !list.length) return !!ta && mentionKey(ta, id, s, caret(ta))
    const enter = id === 'return' || id === 'kpenter'
    if (enter && list.some((c) => c.name === q)) return false // complete already: submit sends it
    if (id === 'down' || id === 'up') setSlashIdx((i) => (i + (id === 'down' ? 1 : list.length - 1)) % list.length)
    else if (id === 'tab' || enter) {
      const head = s.slice(0, at.from) + `/${list[Math.min(idx, list.length - 1)]!.name} `
      ta.setText(head) // its end, in the textarea's units, is where the cursor goes back to
      ta.gotoBufferEnd()
      const end = ta.cursorOffset
      ta.setText(head + s.slice(at.to).replace(/^ /, ''))
      ta.cursorOffset = end
    } else if (id === 'escape') setSlashShut(q)
    else return false
    return true
  }
  function mentionKey(ta: NonNullable<typeof inputRef.current>, id: string, s: string, c: number) {
    const m = mentionOf(s, c)
    if (!m) return false
    const enter = id === 'return' || id === 'kpenter',
      n = m.items.length
    if (id === 'down' || id === 'up') setSlashIdx((i) => (i + (id === 'down' ? 1 : n - 1)) % n)
    else if (id === 'tab' || enter) {
      const r = pickMention(s, m, m.items[Math.min(slashIdx, n - 1)]!)
      ta.setText(r.text.slice(0, r.at)) // its end, in the textarea's units, is where the cursor goes back to
      ta.gotoBufferEnd()
      const end = ta.cursorOffset
      ta.setText(r.text)
      ta.cursorOffset = end
    } else if (id === 'escape') setMentShut(s.slice(m.from, c))
    else return false
    return true
  }
  // The word at the cursor: typed, or the cursor moved onto or off it.
  function reslash() {
    if (formPrompt(popRef.current)) {
      const fa = formRef.current
      setSlash(fa ? slashAt(fa.plainText, caret(fa)) : null)
      return void setMent(fa && mentionAt(fa.plainText, caret(fa)) ? { text: fa.plainText, caret: caret(fa) } : null)
    }
    const ta = inputRef.current
    const shell = !ta || !cur || isShell(drafts.current.get(cur.key))
    if (!shell) setSlash(slashAt(ta.plainText, caret(ta)))
    else setSlash(null)
    const c = ta ? caret(ta) : 0
    setMent(!shell && mentionAt(ta.plainText, c) ? { text: ta.plainText, caret: c } : null)
    setTagged(!shell && ta.plainText.includes('@'))
    mark(shell)
  }

  return { desc, unlisted: hidden, slashList, mentionList, mentionQ, slashKey, reslash }
}
export type Slash = ReturnType<typeof useSlash>
