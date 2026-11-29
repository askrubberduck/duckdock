/** @jsxImportSource react */
// A workspace file shown by its type: md rendered, html in a sandbox, pdf and images from their bytes (workspace.read
// as 'bytes'), the rest as text. The file is the agent's, so untrusted: html runs no script and gets an opaque origin,
// svg goes through <img> (no script there), never inline.
import { useEffect, useState } from 'react'

import { byteType, type FileContent } from '../protocol.ts'
import { Markdown } from './markdown.tsx'

export const isMd = (path: string) => /\.(md|markdown)$/i.test(path)
export const isHtml = (path: string) => /\.html?$/i.test(path)
// A type with a rendered view and its source.
export const hasSource = (path: string) => isMd(path) || isHtml(path)

// A blob: URL of base64 data, revoked when it changes or the view goes.
function useBlobUrl(data: string | undefined, type: string | undefined) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (data === undefined || !type) return setUrl(null)
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }))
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

export function Viewer({ file, source }: { file: FileContent; source: boolean }) {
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
    case 'text':
      return <pre className="code">{file.text}</pre>
  }
}
