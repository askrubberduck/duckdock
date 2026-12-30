/** @jsxImportSource react */
// A workspace file shown by its type: md rendered, html in a sandbox (page: with its scripts), pdf and images from their bytes (workspace.read
// as 'bytes'), the rest as text. The file is the agent's, so untrusted: html runs no script and gets an opaque origin,
// svg goes through <img> (no script there), never inline.
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { readFile } from '../../client/artifacts.ts'
import type { LineRange, LineThread } from '../../client/factory/line-threads.ts'
import { FRAME_PATH } from '../../client/html-page.ts'
import type { Client } from '../../client/types.ts'
import { byteType, type FileContent, isHtml, isMd, type WorkspaceId } from '../../protocol.ts'
import { Markdown } from '../chat/markdown.tsx'
import type { Focus } from '../files/diff.tsx'
import type { HtmlPage } from '../hooks/use-html-page.ts'

// the diff's chunk (@pierre/diffs + shiki); until it loads, the plain text
const CodeFile = lazy(() => import('../files/code-file.tsx'))
// A line comment's sends (files/code-file.tsx): to the chat's draft, to a thread on the artifact; the cards on the lines and
// the one to open (focus).
export type LineComment = {
  toChat?: (r: LineRange, text: string, quote: string) => Promise<boolean> | void
  toThread?: (quote: string, text: string) => Promise<boolean> | void
  threads?: LineThread[]
  focus?: Focus
}

// A type with a rendered view and its source.
export const hasSource = (path: string) => isMd(path) || isHtml(path)
// A type that shows other than as its text.
export const rendered = (path: string) => !!byteType(path) || hasSource(path)

// Where a chat's files are read (panes/chat.tsx sets it): its host and workspace.
export type FileAt = { call: Client['call']; host: string; ws: WorkspaceId }

// A file shown in place (a chat's open Read step), read once while it shows; a failed read or a file too large to
// read whole shows nothing.
export function FilePreview({ at, path }: { at: FileAt; path: string }) {
  const [file, setFile] = useState<FileContent | null>(null)
  useEffect(() => {
    let live = true
    readFile(at.call, at.host, at.ws, path).then(
      (f) => live && setFile(f),
      () => {},
    )
    return () => void (live = false)
  }, [at.host, at.ws, path])
  if (!file || viewOf(file, false) === 'text') return null
  return (
    <div className="tool-view">
      <Viewer
        file={file}
        source={false}
      />
    </div>
  )
}

// A blob: URL of base64 data, revoked when it changes or the view goes.
function useBlobUrl(data: string | undefined, type: string | undefined) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (data === undefined || !type) return setUrl(null)
    const u = URL.createObjectURL(new Blob([Uint8Array.fromBase64(data)], { type }))
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [data, type])
  return url
}

// How a read file shows: source asks for the text of a type with a rendered view.
function viewOf(file: FileContent, source: boolean): 'pdf' | 'image' | 'md' | 'html' | 'text' {
  const type = file.data === undefined ? undefined : byteType(file.path)
  if (type) return type === 'application/pdf' ? 'pdf' : 'image'
  if (!source && isMd(file.path)) return 'md'
  if (!source && isHtml(file.path)) return 'html'
  return 'text'
}

// An HTML file whole on a paired device: its text goes to the frame's own page (serve/page.ts FRAME) each time that asks.
function HtmlFrame({ title, html }: { title: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const on = (e: MessageEvent) => {
      const to = frame.current?.contentWindow
      if (to && e.source === to && e.data === 'ready') to.postMessage(html, '*') // an opaque origin has no name
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [html])
  return (
    <iframe
      ref={frame}
      className="viewer-frame"
      title={title}
      sandbox="allow-scripts"
      src={FRAME_PATH}
    />
  )
}

// page: an HTML file whole, once the human asked for it whole (hooks/use-html-page.ts).
export function Viewer({
  file,
  source,
  lines,
  page,
}: {
  file: FileContent
  source: boolean
  lines?: LineComment
  page?: HtmlPage
}) {
  const view = viewOf(file, source)
  const url = useBlobUrl(file.data, file.data === undefined ? undefined : byteType(file.path))
  switch (view) {
    case 'pdf':
    case 'image':
      if (!url) return null
      // ponytail: no sandbox on the pdf's frame: a sandboxed frame shows no pdf in Chromium. Its type is ours
      // (byteType, by the name), so the bytes never load as a page.
      return view === 'pdf' ? (
        <iframe
          className="viewer-frame"
          title={file.path}
          src={url}
        />
      ) : (
        <div className="viewer-img">
          <img
            src={url}
            alt={file.path}
          />
        </div>
      )
    case 'md':
      return (
        <div className="md-view pad">
          <Markdown text={file.text ?? ''} />
        </div>
      )
    case 'html':
      return page?.html !== undefined ? (
        <HtmlFrame
          key={page.html} // the file changed: loaded again
          title={file.path}
          html={page.html}
        />
      ) : page ? (
        <iframe
          key={file.text} // the file changed: loaded again
          className="viewer-frame"
          title={file.path}
          sandbox="allow-scripts"
          src={page.url}
        />
      ) : (
        <iframe
          className="viewer-frame"
          title={file.path}
          sandbox=""
          srcDoc={file.text ?? ''}
        />
      )
    case 'text': {
      const plain = <pre className="code viewer-plain">{file.text}</pre>
      return (
        <Suspense fallback={plain}>
          <CodeFile
            path={file.path}
            text={file.text ?? ''}
            {...lines}
          />
        </Suspense>
      )
    }
  }
}
