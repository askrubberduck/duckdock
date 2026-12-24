// The mock's screen: one still picture, its address, and the pages it was on. Only on the local host: the others have no
// Chrome.
import { HostError, SCREEN_FRAME, type ScreenFrameKind, screenFrame, type ScreenState } from '../../protocol.ts'
import type { Screen, ScreenOpts } from '../types.ts'

// A grey JPEG of 8 by 8 pixels: the viewer draws it over the whole page.
const GREY = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAIAAgBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiiv/9k=',
  'base64',
)

export async function mockScreen({ host, params, data, exit }: ScreenOpts): Promise<Screen> {
  if (host !== 'local') throw new HostError('browser', 'no Chrome on this host')
  let { width, height, touch } = params
  let seq = 0,
    over = false,
    at = 0
  const pages = ['']
  const send = (kind: ScreenFrameKind, b: Uint8Array) =>
    over || data(screenFrame({ kind, seq: ++seq, video: 0, data: b }))
  const show = () => {
    const url = pages[at]!
    const s: ScreenState = {
      url,
      title: url && new URL(url).host,
      loading: false,
      back: at > 0,
      forward: at < pages.length - 1,
      width,
      height,
      touch,
      field: '',
      codec: 'avc1.42E01F',
    }
    send(SCREEN_FRAME.state, new TextEncoder().encode(JSON.stringify(s)))
    send(SCREEN_FRAME.jpeg, GREY)
  }
  setTimeout(show) // after its answer
  return {
    input(x) {
      if (x.do === 'open') pages.splice(++at, Infinity, x.url)
      else if (x.do === 'go' && x.to !== 'reload')
        at = Math.min(Math.max(at + (x.to === 'back' ? -1 : 1), 0), pages.length - 1)
      else if (x.do === 'size') ({ width, height, touch } = x)
      else if (x.do !== 'go' && x.do !== 'again') return
      show()
    },
    close() {
      if (!over) ((over = true), exit())
    },
  }
}
