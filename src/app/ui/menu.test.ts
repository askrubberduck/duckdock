import { expect, test } from 'bun:test'

import { place } from './menu.tsx'

// A popover stays inside the frame whatever its side, anchor and height: the side with more room when its own is short,
// no taller than that room (the slash list over a composer the keyboard pushed up: anchor 260…360, frame 63…376).
test('a popover is placed inside the frame, on the side with room, no taller than it', () => {
  const f = { L: 4, R: 386, T: 63, B: 376 }
  expect(place({ left: 8, right: 382, top: 260, bottom: 360 }, 374, 300, f, 'up')).toEqual({
    left: 8,
    top: 63,
    room: 197,
    side: 'up',
  })
  expect(place({ left: 8, right: 80, top: 70, bottom: 100 }, 200, 120, f, 'down')).toMatchObject({ top: 100 })
  expect(place({ left: 8, right: 80, top: 300, bottom: 330 }, 200, 120, f, 'down')).toMatchObject({ top: 180 }) // flipped
  expect(place({ left: -308, right: -200, top: 70, bottom: 100 }, 200, 120, f, 'down')).toMatchObject({ left: 4 }) // in a closed drawer
  for (const side of ['down', 'up', 'right'])
    for (let y = 0; y <= 440; y += 20)
      for (const h of [40, 200, 500]) {
        const a = { left: 300, right: 360, top: y, bottom: y + 30 },
          p = place(a, 200, h, f, side),
          fit = Math.min(h, p.room)
        expect([side, y, h, p.top >= f.T, p.top + fit <= f.B, p.left >= f.L, p.left + 200 <= f.R]).toEqual([
          side,
          y,
          h,
          true,
          true,
          true,
          true,
        ])
      }
})
