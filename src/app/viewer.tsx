/** @jsxImportSource react */
// A workspace file shown by its type: md rendered, html in a sandbox, pdf and images from their bytes (workspace.read
// as 'bytes'), the rest as text. The file is the agent's, so untrusted: html runs no script and gets an opaque origin,
// svg goes through <img> (no script there), never inline.
import { lazy, Suspense, useEffect, useState } from 'react'

import type { LineRange, LineThread } from '../client/line-threads.ts'
import { byteType, type FileContent, isHtml, isMd } from '../protocol.ts'
import type { Focus } from './diff.tsx'
import { Markdown } from './markdown.tsx'

// the diff's chunk (@pierre/diffs + shiki); until it loads, the plain text
const CodeFile = lazy(() => import('./code-file.tsx'))
// A line comment's sends (code-file.tsx): to the chat's draft, to a thread on the artifact; the cards on the lines and
// the one to open (focus).
export type LineComment = {
  toChat?: (r: LineRange, text: string, quote: string) => Promise<boolean> | void
  toThread?: (quote: string, text: string) => Promise<boolean> | void
  threads?: LineThread[]
  focus?: Focus
}

// A type with a rendered view and its source.
export const hasSource = (path: string) => isMd(path) || isHtml(path)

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
export function viewOf(file: FileContent, source: boolean): 'pdf' | 'image' | 'md' | 'html' | 'text' {
  const type = file.data === undefined ? undefined : byteType(file.path)
  if (type) return type === 'application/pdf' ? 'pdf' : 'image'
  if (!source && isMd(file.path)) return 'md'
  if (!source && isHtml(file.path)) return 'html'
  return 'text'
}

export function Viewer({ file, source, lines }: { file: FileContent; source: boolean; lines?: LineComment }) {
  const view = viewOf(file, source)
  const url = useBlobUrl(file.data, file.data === undefined ? undefined : byteType(file.path))
  switch (view) {
    case 'pdf':
    case 'image':
      if (!url) return null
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
      return (
        <iframe
          className="viewer-frame"
          title={file.path}
          sandbox=""
          srcDoc={file.text ?? ''}
        />
      )
    case 'text': {
      const plain = <pre className="code">{file.text}</pre>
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
