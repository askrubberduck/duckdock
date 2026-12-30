/** @jsxImportSource react */
// The comments on a workspace's screen (screen/screen.tsx), over its picture: a numbered pin at each thread's element, and the
// comment mode: the element under the pointer or a dragged area, then the field for the words.
import { type PointerEvent, type RefObject, useEffect, useRef, useState } from 'react'

import { waitsAgent } from '../../client/artifacts.ts'
import type { MentionSrc } from '../../client/chat/complete.ts'
import { t } from '../../i18n/index.ts'
import {
  type ArtifactThread,
  pageOf,
  SCREEN_SCALE,
  type ScreenPins as Places,
  type ScreenRect,
  type ScreenSpot,
  type ScreenState,
} from '../../protocol.ts'
import { ReplyBox } from '../chat/sel-pop.tsx'
import type { Player } from './player.ts'

type Spot = NonNullable<ScreenSpot['found']>
export type Mark = { n: number; tone: 'waits' | 'answered' | 'done'; gone: boolean }
const SLOP = 6, // px before a press is an area
  AROUND = 16, // CSS px of the page around the element in its picture
  SIDE_MAX = 1000, // px of that picture
  BOX = { width: 360, height: 130 },
  LIST_H = 200 // px over the field for the names that an @ gives; less: they go under it

// The page's threads as their pins and cards show them: numbered in the order they came.
export const marksOf = (threads: ArtifactThread[], places: Places) =>
  new Map<string, Mark>(
    threads
      .toSorted((a, b) => a.at - b.at)
      .map((th, i) => [
        th.id,
        {
          n: i + 1,
          tone: th.state === 'resolved' ? 'done' : waitsAgent(th) ? 'waits' : 'answered',
          gone: places[th.id] === null,
        },
      ]),
  )

// The element as the canvas shows it now, with a little around: a JPEG in base64.
function shotOf(canvas: HTMLCanvasElement, r: ScreenRect) {
  const x = Math.max(0, (r.x - AROUND) * SCREEN_SCALE),
    y = Math.max(0, (r.y - AROUND) * SCREEN_SCALE),
    w = Math.min(canvas.width, (r.x + r.width + AROUND) * SCREEN_SCALE) - x,
    h = Math.min(canvas.height, (r.y + r.height + AROUND) * SCREEN_SCALE) - y
  if (w < 1 || h < 1) return
  const k = Math.min(1, SIDE_MAX / Math.max(w, h)),
    to = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * k), height: Math.ceil(h * k) })
  to.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, to.width, to.height)
  return to.toDataURL('image/jpeg', 0.8).split(',')[1]
}

export function ScreenPins({
  state,
  fit,
  canvas,
  player,
  places,
  marks,
  labels,
  on,
  held,
  took,
  sheet,
  chats,
  close,
  open,
  send,
  add,
}: {
  state: ScreenState
  fit: number // the picture's px for a CSS px of the page
  canvas: RefObject<HTMLCanvasElement | null>
  player: RefObject<Player | null>
  places: Places
  marks: Map<string, Mark>
  labels: Map<string, string>
  on: boolean // the comment mode
  held?: { x: number; y: number } // a finger rested there: comment on it
  took: () => void // held is asked about: it opens no second field
  sheet: boolean // the field at the foot, not beside the element
  chats: MentionSrc['chats'] // that an @<name> calls
  close: () => void // the mode ends
  open: (thread: string) => void // a pin's click
  send: (at: Spot, shot: string | undefined, text: string) => Promise<boolean>
  add: (at: Spot, text: string) => void // into the chat's draft
}) {
  const box = useRef<HTMLDivElement>(null),
    asks = useRef(false), // a hover's answer is on the way
    from = useRef<{ x: number; y: number }>(null)
  const [over, setOver] = useState<Spot>(),
    [area, setArea] = useState<ScreenRect>(),
    [at, setAt] = useState<{ spot: Spot; shot?: string }>()
  useEffect(() => (setOver(undefined), setArea(undefined), setAt(undefined)), [pageOf(state.url), on])

  const place = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect(),
      to = (v: number, max: number) => Math.min(Math.max(v / fit, 0), max - 1)
    return { x: to(e.clientX - r.left, state.width), y: to(e.clientY - r.top, state.height) }
  }
  const choose = async (r: { x: number; y: number; width?: number; height?: number }) => {
    const spot = await player.current?.at(r)
    setArea(undefined)
    if (!spot) return
    setOver(undefined)
    const picture = await player.current?.picture()
    setAt({ spot, shot: picture && shotOf(picture, spot.rect) })
  }
  useEffect(() => {
    if (held) (took(), void choose(held))
  }, [held])
  const move = (e: PointerEvent) => {
    if (at) return
    const p = place(e),
      f = from.current
    if (f) {
      const r = {
        x: Math.min(f.x, p.x),
        y: Math.min(f.y, p.y),
        width: Math.abs(p.x - f.x),
        height: Math.abs(p.y - f.y),
      }
      setArea(Math.max(r.width, r.height) * fit > SLOP ? r : undefined)
    } else if (e.pointerType === 'mouse' && !asks.current) {
      asks.current = true
      void player.current?.at(p).then((x) => {
        asks.current = false
        if (!from.current) setOver(x)
      })
    }
  }
  const css = (r: ScreenRect) => ({ left: r.x * fit, top: r.y * fit, width: r.width * fit, height: r.height * fit })
  const w = state.width * fit,
    h = state.height * fit,
    shown = at?.spot ?? over
  const beside = (r: ScreenRect) => ({
    left: Math.max(0, Math.min(r.x * fit, w - BOX.width)),
    top: Math.max(0, Math.min((r.y + r.height) * fit + 8, h - BOX.height)),
  })
  return (
    <div
      ref={box}
      className={`screen-pins${on ? ' on' : ''}`}
      style={{ width: w, height: h }}
      onPointerDown={(e) => {
        if (!on || e.button || e.target !== e.currentTarget) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setAt(undefined)
        from.current = place(e)
      }}
      onPointerMove={on ? move : undefined}
      onPointerUp={() => {
        const f = from.current
        from.current = null
        if (f) void choose(area ?? f)
      }}
      onPointerCancel={() => ((from.current = null), setArea(undefined))}
      onWheel={(e) => on && canvas.current?.dispatchEvent(new WheelEvent('wheel', e.nativeEvent))}
    >
      {area ? (
        <span
          className="screen-spot"
          style={css(area)}
        />
      ) : (
        shown && (
          <span
            className="screen-spot"
            style={css(shown.rect)}
          >
            <span className={`mono${shown.rect.y * fit < 24 ? ' in' : ''}`}>{shown.tip}</span>
          </span>
        )
      )}
      {[...marks].map(([id, m]) => {
        const r = places[id]
        return (
          r
          && r.width > 0
          && r.x + r.width > 0
          && r.x < state.width
          && r.y + r.height > 0
          && r.y < state.height && (
            <button
              key={id}
              type="button"
              className={`screen-pin ${m.tone}`}
              // on the element's corner, whole within the picture
              style={{
                left: Math.min(Math.max(r.x * fit - 12, 0), w - 24),
                top: Math.min(Math.max(r.y * fit - 12, 0), h - 24),
              }}
              title={labels.get(id)}
              aria-label={`${m.n}: ${labels.get(id) ?? ''}`}
              onClick={() => open(id)}
            >
              {m.n}
            </button>
          )
        )
      })}
      {at && (
        <ReplyBox
          key={`${at.spot.rect.x} ${at.spot.rect.y} ${at.spot.label}`}
          quote={at.spot.label}
          placeholder={t('screen.commentPh')}
          chats={chats}
          send={async (text) => {
            const ok = await send(at.spot, at.shot, text)
            if (ok) close()
            return ok
          }}
          add={(text) => (add(at.spot, text), setAt(undefined))}
          close={() => (setAt(undefined), sheet && close())}
          className={sheet ? 'screen-sheet' : beside(at.spot.rect).top < LIST_H ? 'screen-high' : undefined}
          style={sheet ? undefined : { position: 'absolute', ...beside(at.spot.rect) }}
        />
      )}
    </div>
  )
}
