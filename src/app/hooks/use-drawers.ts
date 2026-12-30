import { useEffect, useState, useSyncExternalStore } from 'react'

import { type Device, WIDE } from '../phone/phone.tsx'
import { prefs, setPrefs } from '../prefs.ts'

export const onResize = (f: () => void) => (addEventListener('resize', f), () => removeEventListener('resize', f))

// Touch drawers (phone/phone.tsx): on a phone the sidebar is always a left drawer over a scrim and the right column is a
// full-screen pane. On a tablet at WIDE and over the sidebar stays, whatever ⌘B left; below, it is a left drawer over
// a scrim; the right column is a right drawer at any width, under the main bar. One drawer open at a time; a pick (a
// chat, a workspace: picked, the selected one too), a turn across WIDE or a device change closes it. Elsewhere: the
// sidebar as ⌘B left it (prefs leftOpen), no drawer. Any screen or dialog opening or switching (Work, Factory, Board, Settings,
// the palette, a dialog) closes both drawers.
export function useDrawers(device: Device, screen: unknown, dialog: unknown) {
  const wide = useSyncExternalStore(onResize, () => innerWidth >= WIDE)
  const [open, setOpen] = useState<'left' | 'right' | null>(null)
  const phone = device === 'phone',
    tablet = device === 'tablet',
    drawer = phone || (tablet && !wide)
  const close = () => setOpen(null)
  const shutLeft = () => setOpen((o) => (o === 'left' ? null : o))
  useEffect(shutLeft, [wide])
  useEffect(close, [device])
  useEffect(() => void (screen && setOpen(null)), [screen])
  useEffect(() => void (dialog && setOpen(null)), [dialog]) // its own: one that closes over a page opens nothing
  const flip = (x: 'left' | 'right') => () => setOpen((o) => (o === x ? null : x))
  return {
    drawer,
    leftOpen: phone ? open === 'left' : tablet ? wide || open === 'left' : prefs().leftOpen,
    right: (phone || tablet) && open === 'right',
    scrim: drawer && open === 'left',
    toggleLeft: phone || tablet ? flip('left') : () => setPrefs({ leftOpen: !prefs().leftOpen }),
    toggleRight: flip('right'),
    showRight: () => setOpen('right'),
    picked: phone ? close : shutLeft,
    close,
  }
}
