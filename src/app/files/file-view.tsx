/** @jsxImportSource react */
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { callable, readFile, threadActs, threadsOn, useThreads, watchFile } from '../../client/artifacts.ts'
import { artQuote } from '../../client/chat/quotes.ts'
import type { LineRange, LineThread } from '../../client/line-threads.ts'
import { notify, clear } from '../../client/notices.ts'
import type { Client } from '../../client/types.ts'
import { locale, t } from '../../i18n/index.ts'
import {
  type Artifact,
  type SessionId,
  byteType,
  type FileContent,
  isHtml,
  type Workspace,
  QUOTE_MAX,
} from '../../protocol.ts'
import { OriginalLink } from '../chat/markdown.tsx'
import { ReplyBox, type QuoteActs, SelPop } from '../chat/sel-pop.tsx'
import { type HtmlClient, useHtmlPage } from '../hooks/use-html-page.ts'
import { EDITORS } from '../items/files.tsx'
import { prefs } from '../prefs.ts'
import { isRemote } from '../tauri.ts'
import { Seg } from '../ui/menu.tsx'
import { Empty, IconButton, Loading } from '../ui/ui.tsx'
import type { Focus } from './diff.tsx'
import { Threads } from './threads.tsx'
import { hasSource, type LineComment, Viewer } from './viewer.tsx'

// A file a main-area tab shows (acts/tabs.ts openFile). art: an artifact (the Artifacts list, a transcript card):
// comments and threads on it.
export type TabFile = Pick<Artifact, 'path' | 'title'> & { art?: Pick<Artifact, 'note' | 'url' | 'session'> }

const bytes = (n: number) =>
  new Intl.NumberFormat(locale(), { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(n)

// One file of the workspace by its type (files/viewer.tsx): md rendered or its source, html in a sandbox or whole
// (use-html-page.ts), pdf and images from their bytes, in a main-area tab (acts/tabs.ts openFile). close: its tab's,
// when the first read fails; note: the agent's words on it, above it. active: its tab shown; a hidden one stays mounted
// with its scroll and drafts, reads nothing and takes no keys, and reads once on showing if the file changed meanwhile.
export function FileView({
  client,
  host,
  ws,
  path,
  tick,
  editor,
  close,
  active,
  note,
  url,
  comment,
  artifact,
  tabs,
  lineComment,
  drafts,
  focus,
  pin,
}: {
  client: Client & HtmlClient
  host: string
  ws: Workspace
  path: string
  tick: number
  editor: (file: string, real?: string) => void // real: a file outside the workspace
  close: () => void
  active: boolean
  note?: string
  url?: string // an artifact's original: its link beside Open
  comment?: QuoteActs & { session: SessionId } // an artifact's chat (artifacts.html steps 4, 5): a selection, Comment and a new thread go there
  artifact?: boolean // its threads (step 5) read and shown under it
  tabs?: ReactNode // a phone's file tabs (panes/registry.tsx mainPane), its header row's left
  lineComment?: (path: string, r: LineRange, text: string) => void // a file's line comment: the chat's draft
  drafts?: LineThread[] // the draft comments' cards on their lines
  focus?: Focus // a card to scroll to and open to edit
  pin?: () => void // its tab kept, when a preview one (acts/tabs.ts)
}) {
  const [file, setFile] = useState<FileContent | null>(null)
  const threads = useThreads(client, artifact ? host : undefined, ws, active)?.v ?? undefined
  const [commenting, setCommenting] = useState(false)
  const view = useRef<HTMLDivElement>(null)
  const tActs = threadActs(client.call, host, ws.id, path)
  const newThread = (quote: string | undefined, text: string) =>
    tActs.start({
      session: comment!.session,
      ...(quote && { quote: quote.slice(0, QUOTE_MAX) }), // hostd's cap: a longer selection keeps its start
      text,
    })
  // A line comment (file-view.html, the gutter "+"): an artifact's to its chat (as a selection's Reply) or a thread
  // on the lines' text, a file's to the chat's draft (as the diff's). Either pins its tab.
  const lines: LineComment | undefined = comment
    ? {
        toChat: (_r, text, quote) => (pin?.(), comment.reply(artQuote(path, quote), text)),
        toThread: (quote, text) => (pin?.(), newThread(quote, text)),
      }
    : lineComment && { toChat: (r, text) => (pin?.(), lineComment(path, r, text)), threads: drafts, focus }
  const sel: QuoteActs | undefined = comment && {
    ...(comment.add && { add: (s: string) => comment.add!(artQuote(path, s)) }),
    reply: (s, text) => comment.reply(artQuote(path, s), text),
    thread: newThread,
  }
  const [source, setSource] = useState<'preview' | 'source'>('preview')
  const html = isHtml(path)
  const page = useHtmlPage(client, host, ws.id, path, html && active, file?.text)
  const running = html && page.full && source === 'preview'
  // a chip's click on a comment here: its lines are in the source (a rendered md or html has none)
  useEffect(() => {
    if (focus && drafts?.some((th) => th.id === focus.id && th.path === path)) setSource('source')
  }, [focus?.n])
  // A file read whole (a pdf, an image) is not read again on each tick: up to 13 MB of base64 a turn end. Its re-read
  // keeps the shown file until the new one comes.
  const whole = !!byteType(path)
  const [again, setAgain] = useState(0) // the agent changed it (watchFile)
  useEffect(() => watchFile(client, host, ws.id, path, () => setAgain((n) => n + 1)), [host, ws.id, path])
  // what to read; set once read, so a read that hiding cut off runs again on showing
  const want = `${host}/${ws.id}/${path}/${whole ? 0 : tick}/${again}`,
    read = useRef('')
  useEffect(() => {
    if (!active || read.current === want) return
    let live = true
    setFile((f) => (f?.path === path ? f : null))
    readFile(client.call, host, ws.id, path).then(
      (r) => live && ((read.current = want), setFile(r), clear(`load:file:${host}/${ws.id}/${path}`)),
      // none read yet: the tab closes; else mid-edit (a rewrite by rename), the shown one stays
      (e) => live && !read.current && (close(), notify(e, 'error', { cause: `load:file:${host}/${ws.id}/${path}` })),
    )
    return () => void (live = false)
  }, [want, active])
  return (
    <div
      className="fileview"
      data-path={path}
      style={active ? undefined : { display: 'none' }}
    >
      {(tabs || hasSource(path) || comment || url || !isRemote) && (
        <div className="subbar">
          {tabs}
          <span className="hstack flex-none ml-auto">
            {hasSource(path) && (
              <Seg
                value={source}
                onChange={setSource}
                options={[
                  { value: 'preview', label: t('panel.preview'), icon: 'eye' },
                  { value: 'source', label: t('panel.source'), icon: 'braces' },
                ]}
              />
            )}
            {html && (
              <>
                <IconButton
                  icon="play"
                  label={t(page.full ? 'panel.htmlSafe' : 'panel.htmlFull')}
                  aria-pressed={page.full}
                  onClick={page.toggle}
                />
                {!isRemote && ( // the Mac's browser
                  <IconButton
                    icon="globe"
                    label={t('panel.htmlBrowser')}
                    onClick={page.browse}
                  />
                )}
              </>
            )}
            {comment && (
              <IconButton
                icon="quote"
                label={t('panel.comment')}
                onClick={() => setCommenting(true)}
              />
            )}
            {url && <OriginalLink url={url} />}
            {!isRemote && ( // the Mac's editor
              <IconButton
                icon="pencil"
                label={
                  prefs().editor === 'custom'
                    ? t('menu.openEditor')
                    : t('bar.openIn', { editor: EDITORS[prefs().editor]() })
                }
                disabled={!file} // its real path comes with the read
                onClick={() => editor(path, file?.real)}
              />
            )}
          </span>
        </div>
      )}
      {commenting && comment && (
        <ReplyBox
          quote={path}
          chats={callable(comment.session)}
          send={(text) => newThread(undefined, text)} // step 5: a thread on the whole file
          close={() => setCommenting(false)}
          style={{ position: 'relative', width: 'auto', margin: 'var(--sp-2)' }}
        />
      )}
      {note && <div className="art-note">{note}</div>}
      {!file ? (
        <Loading />
      ) : file.binary && file.data === undefined ? (
        <Empty>{t('panel.binary', { size: bytes(file.size) })}</Empty>
      ) : (
        <>
          {file.truncated && !running && (
            <div className="banner warn flat">{t('panel.truncated', { size: bytes(file.size) })}</div>
          )}
          <div className="fv-split">
            <div
              ref={view}
              className="viewer-wrap"
            >
              {running && !page.page ? (
                <Loading />
              ) : (
                <Viewer
                  file={file}
                  source={source === 'source'}
                  lines={lines}
                  page={running ? page.page : undefined}
                />
              )}
            </div>
            {sel && (
              <SelPop
                root={view}
                acts={sel}
                off={!active}
              />
            )}
            <Threads
              list={threadsOn(threads, path)}
              acts={tActs}
            />
          </div>
        </>
      )}
    </div>
  )
}
