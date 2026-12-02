/** @jsxImportSource react */
// A file's text as the diff shows code (lazy chunk with diff.tsx: @pierre/diffs + shiki): highlighted by its name,
// line numbers (prefs), and a gutter "+" (or a drag, or picked line numbers then "+") that opens a comment box under
// the lines. To chat: the comment goes to the chat's draft; Thread (an artifact's): a thread quoting the lines' text.
import { CodeView, type CodeViewFileItem, type CodeViewHandle } from '@pierre/diffs/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { LineRange, LineThread } from '../client/line-threads.ts'
import { t } from '../i18n/index.ts'
import { type Acts, type Box, CSS, type Focus, lineThreads, type Mark, NO_THREADS, Pool, THEME, VIEW } from './diff.tsx'
import { prefs } from './prefs.ts'

// artComment's cap (file-view.tsx): a longer quote keeps its start
const QUOTE = 2000

// a send's outcome: an artifact's chat or thread answers (false: failed); the chat's draft takes it at once
type Sent = Promise<boolean> | void | undefined

const linesOf = (text: string, r: LineRange) =>
  text
    .split('\n')
    .slice(Math.min(r.start, r.end) - 1, Math.max(r.start, r.end))
    .join('\n')
    .slice(0, QUOTE)

export default function CodeFile({
  path,
  text,
  toChat,
  toThread,
  threads = NO_THREADS,
  focus,
}: {
  path: string
  text: string
  toChat?: (r: LineRange, text: string, quote: string) => Sent
  toThread?: (quote: string, text: string) => Sent
  threads?: LineThread[] // cards on their lines: keep the array while it stays the same
  focus?: Focus // a card to scroll to and open to edit
}) {
  const [box, setBox] = useState<Box | null>(null)
  const acts = useRef<Acts>(null!)
  acts.current = {
    open: setBox,
    close: () => setBox(null),
    submit: (b, note) => void done(toChat?.(b.range, note, linesOf(text, b.range))),
    ...(toThread && { thread: (b: Box, note: string) => void done(toThread(linesOf(text, b.range), note)) }),
  }
  // a send that failed (false) keeps the box and its text
  const done = async (r: Sent) => (await r) !== false && setBox(null)
  // the agent rewrote the file under an open box: its lines may be gone
  useEffect(() => setBox(null), [text])
  const comments = !!(toChat || toThread)
  const lines = lineThreads(threads, box, acts, t('file.toChat'), focus)
  const focused = lines.focused(path)
  const at = box && Math.max(box.range.start, box.range.end)
  const versions = useRef(0)
  const item: CodeViewFileItem<Mark> = useMemo(
    () => ({
      id: path,
      type: 'file',
      file: { name: path, contents: text },
      annotations: lines
        .marks(path)
        .map(({ range: r, metadata }) => ({ lineNumber: Math.max(r.start, r.end), metadata })),
      version: ++versions.current,
    }),
    [path, text, at, threads, focused],
  )
  const options = useMemo(
    () =>
      ({
        ...VIEW,
        theme: THEME,
        themeType: prefs().theme,
        unsafeCSS: CSS,
        disableFileHeader: true,
        disableLineNumbers: !prefs().lineNumbers,
        enableGutterUtility: comments,
        enableLineSelection: true,
        onGutterUtilityClick: (range: LineRange) => acts.current.open({ path, range }),
      }) as const,
    [prefs().theme, prefs().lineNumbers, comments, path],
  )
  // A chip's click: its card's lines.
  const view = useRef<CodeViewHandle<Mark, undefined>>(null)
  useEffect(() => {
    const th = focused ? threads.find((x) => x.id === focus?.id) : undefined
    if (th)
      view.current?.scrollTo({
        type: 'line',
        id: path,
        lineNumber: Math.max(th.range.start, th.range.end),
        align: 'center',
      })
  }, [focused])
  return (
    <Pool>
      <CodeView
        ref={view}
        className="code-file"
        items={[item]}
        options={options}
        renderAnnotation={(a, _f, it) => lines.render(a.metadata, it.id)}
      />
    </Pool>
  )
}
