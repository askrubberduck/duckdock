// A workspace's screen: a page in the host's own Chrome, shown to each viewer as a stream (rpc-screen.ts screen.attach).
// Zod- and node-free: the app bundles it.

// What a frame carries. state: a ScreenState as JSON. key, delta: H.264 at one pixel a CSS pixel (annex B), a delta only
// after the frame before it. still: a JPEG at SCREEN_SCALE pixels a CSS pixel, sent once the picture rests; it stands until the next
// key, delta or jpeg. jpeg: a whole picture at one pixel a CSS pixel, for a viewer without H.264.
export const SCREEN_FRAME = { state: 0, key: 1, delta: 2, still: 3, jpeg: 4 } as const
// The page's own device pixel ratio, whatever its viewer's.
export const SCREEN_SCALE = 2
export type ScreenFrameKind = (typeof SCREEN_FRAME)[keyof typeof SCREEN_FRAME]

export interface ScreenState {
  url: string
  title: string
  loading: boolean
  back: boolean // there is a page to go back to
  forward: boolean
  width: number // CSS pixels: what an input's x and y count in
  height: number
  touch: boolean
  field: '' | 'text' | 'secret' // what the page types into now; secret: a password. '': nothing known
  codec: string // what a VideoDecoder is configured with for the key and delta frames
}

export interface ScreenFrame {
  kind: ScreenFrameKind
  seq: number // 1, 2, 3… of this connection; the viewer acks it
  video: number // 1, 2, 3… of its key and delta frames alone: a gap is a lost one, or one that is late. 0: another kind
  data: Uint8Array
}
// On the connection: [length of the rest u32][kind u8][seq u32][video u32][data], big-endian.
const HEAD = 13
export function screenFrame({ kind, seq, video, data }: ScreenFrame) {
  const b = new Uint8Array(HEAD + data.length),
    v = new DataView(b.buffer)
  v.setUint32(0, HEAD - 4 + data.length)
  v.setUint8(4, kind)
  v.setUint32(5, seq)
  v.setUint32(9, video)
  b.set(data, HEAD)
  return b
}
// The stream's chunks as whole frames.
export function screenFrames() {
  let rest = new Uint8Array(0)
  return (chunk: Uint8Array): ScreenFrame[] => {
    const b = new Uint8Array(rest.length + chunk.length),
      v = new DataView(b.buffer),
      out: ScreenFrame[] = []
    b.set(rest)
    b.set(chunk, rest.length)
    let at = 0
    for (let end; b.length - at >= HEAD && (end = at + 4 + v.getUint32(at)) <= b.length; at = end)
      out.push({
        kind: v.getUint8(at + 4) as ScreenFrameKind,
        seq: v.getUint32(at + 5),
        video: v.getUint32(at + 9),
        data: b.slice(at + HEAD, end),
      })
    rest = b.slice(at)
    return out
  }
}
