import { useEffect, useState, useSyncExternalStore } from 'react'

import { type Device, WIDE } from '../phone.tsx'
import { prefs, setPrefs } from '../prefs.ts'

export const onResize = (f: () => void) => (addEventListener('resize', f), () => removeEventListener('resize', f))

// A tablet's drawers (phone.tsx): at WIDE and over the sidebar stays, whatever ⌘B left; below, it is a left drawer over a
// scrim. The right column is a right drawer at any width, under the main bar. One drawer open at a time; a pick (a chat,
// a workspace: picked, the selected one too) or the screen turned wide closes the left one. Elsewhere: the sidebar as ⌘B
// left it (prefs leftOpen; a phone's is its list pane), no drawer. Any overlay opening (a screen, a board, the palette,
// a dialog: covered) closes both drawers.
export function useDrawers(device: Device, overlaid: boolean) {
  const wide = useSyncExternalStore(onResize, () => innerWidth >= WIDE)
  const [open, setOpen] = useState<'left' | 'right' | null>(null)
  const shut = () => setOpen((o) => (o === 'left' ? null : o))
  useEffect(shut, [wide])
  useEffect(() => void (overlaid && setOpen(null)), [overlaid])
  const tablet = device === 'tablet',
    flip = (x: 'left' | 'right') => () => setOpen((o) => (o === x ? null : x))
  return {
    leftOpen: tablet ? wide || open === 'left' : device === 'desktop' && prefs().leftOpen,
    right: tablet && open === 'right',
    scrim: tablet && !wide && open === 'left',
    toggleLeft: tablet ? flip('left') : () => setPrefs({ leftOpen: !prefs().leftOpen }),
    toggleRight: flip('right'),
    showRight: () => setOpen('right'),
    picked: shut,
    close: () => setOpen(null),
  }
}
