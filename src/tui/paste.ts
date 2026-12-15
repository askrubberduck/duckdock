import { type PasteEvent, stripAnsiSequences, decodePasteBytes } from '@opentui/core'

import { clipAtts } from '../client/clip-files.ts'
import { notify } from '../client/notices.ts'
import { bigPaste, finderMatches } from '../client/quotes.ts'
import { selectedRow } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { clipText } from './clip.ts'
import { type AddProject } from './hooks/use-add-project.ts'
import { type Board } from './hooks/use-board.ts'
import { type Composer } from './hooks/use-composer.ts'
import { type Nav } from './hooks/use-nav.ts'
import { type Prompts } from './hooks/use-prompts.ts'
import { run } from './nav.ts'

type PasteActsModel = Pick<Nav, 'cur' | 'filter' | 'focusRef' | 'mode' | 'popRef' | 'setPop'>
  & Pick<Prompts, 'prompt' | 'qRef' | 'setQ'>
  & Pick<Composer, 'attach' | 'attachPath' | 'compose' | 'inputRef' | 'pasteIn'>
  & Pick<Board, 'boardPaste'>
  & Pick<AddProject, 'addPaste'>
// Pastes: ^v's clipboard image or text, and a bracketed paste: to the prompt (dropped), "Other…"'s field, the
// composer (image paths attach), the board's prompt, the add popup's query or, with no input focused, into the composer.
export function pasteActs(m: PasteActsModel) {
  const {
    addPaste,
    attach,
    attachPath,
    boardPaste,
    compose,
    cur,
    filter,
    focusRef,
    inputRef,
    mode,
    pasteIn,
    popRef,
    prompt,
    qRef,
    setPop,
    setQ,
  } = m
  // ctrl+v: the clipboard's image or copied file, else its text (a terminal's own paste is a bracketed one, below).
  function pasteClip() {
    const k = cur?.key,
      q = qRef.current
    if (!k) return
    // "Other…": text only, into its field while it is still open (the paste may land after the question went)
    if (q.other)
      return void run(
        clipText().then((s) => s && qRef.current === q && q.other && !q.done && setQ({ typed: q.typed + s })),
      )
    // over ssh the clipboard read is the host's, not the human's machine
    if (process.env.SSH_CONNECTION) return void notify(t('attach.ssh'))
    void run(
      clipAtts().then(async ({ atts, why }) => {
        if (why) notify(`✕ ${why}`)
        if (atts.length) return void atts.forEach((a) => attach(k, a))
        if (why) return
        const s = await clipText()
        if (!s || selectedRow()?.key !== k) return
        if (bigPaste(s)) pasteIn(s)
        else inputRef.current?.insertText(s)
      }),
    )
  }
  // true: taken (else the focused input's).
  function onPaste(e: PasteEvent) {
    mode.current.escAt = 0
    // A paste on the approval prompt is not an answer, nor a draft: dropped, and the prompt waits again.
    if (prompt.current.id && !popRef.current) return ((prompt.current.at = Date.now()), true)
    if (qRef.current.id && !popRef.current) return qRef.current.other ? false : ((qRef.current.at = Date.now()), true) // "Other…": its field's
    const text = stripAnsiSequences(decodePasteBytes(e.bytes))
    // a hidden prompt (a secret's value) has no input of its own: the paste goes into its value, one line (a line break
    // at its end dropped); more lines are refused, not joined
    const p = popRef.current
    if (p?.k === 'rename' && p.hide) {
      const s = text.replace(/[\r\n]+$/, '')
      if (/[\r\n]/.test(s)) notify(`✕ ${t('tui.env.oneLine')}`)
      else setPop((x) => (x?.k === 'rename' ? { ...x, q: x.q + s } : x))
      return true
    }
    const free = !popRef.current && !filter?.typing // the composer's, focused or not
    if (free && attachPath(text)) return true // dragged files' paths, the composer focused or no input
    if (boardPaste(text) || addPaste(text)) return true
    // a terminal pastes a Finder copy as its names, \r between, or nothing for a picture: the clipboard's files go
    // instead. A multiline paste is text: it skips the clipboard read.
    if (
      free
      && focusRef.current === 'composer'
      && !text.includes('\n')
      && text.length < 4096
      && !process.env.SSH_CONNECTION
    ) {
      const k = cur?.key
      void run(
        clipAtts().then(({ atts, why, names }) => {
          // the clipboard's own files, as the terminal named them (or nothing: a picture); else the text as pasted
          if (k && atts.length && (!text.trim() || finderMatches(text, [], names))) {
            if (why) notify(`✕ ${why}`)
            return atts.forEach((a) => attach(k, a))
          }
          if (!text || selectedRow()?.key !== k) return
          if (bigPaste(text.replace(/\r\n?/g, '\n'))) pasteIn(text)
          else inputRef.current?.insertText(text)
        }),
      )
      return true
    }
    // a long paste: a chip, as in the app (a terminal may send its newlines as \r)
    if (free && cur && focusRef.current === 'composer' && bigPaste(text.replace(/\r\n?/g, '\n')))
      return (pasteIn(text), true)
    if (popRef.current || filter?.typing || focusRef.current === 'composer') return false
    compose(text)
    return true
  }
  return { pasteClip, onPaste }
}
export type Paste = ReturnType<typeof pasteActs>
