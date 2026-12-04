// App's page layout: the narrow window's fold of the right column, the device (phone, tablet) and its drawers, and
// which columns show. The right column's toggle (⌘D) lives here too.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

import { phoneDoc, useDevice } from '../phone.tsx'
import { prefs, setPrefs } from '../prefs.ts'
import { onResize, useDrawers } from './use-drawers.ts'

const NARROW = 1024

export function useLayout(overlay: unknown) {
  // At or below NARROW px the right column folds by itself (prefs untouched), so the chat keeps its room; the toggle, ⌘D,
  // ⌘J, a panel tab or a dock tab opened shows it again until the width crosses back.
  const narrow = useSyncExternalStore(onResize, () => innerWidth <= NARROW)
  const [unfold, setUnfold] = useState(false)
  useEffect(() => setUnfold(false), [narrow])
  const folded = narrow && !unfold
  // A phone (phone.tsx): the chat is primary, the sidebar slides over as a left drawer and the right column opens as a
  // full-screen pane. A tablet: the columns, as drawers (useDrawers).
  const device = useDevice(),
    phone = device === 'phone',
    tablet = device === 'tablet'
  useLayoutEffect(() => phoneDoc(device), [device]) // before the first paint: no desktop flash on a phone
  const drawers = useDrawers(device, overlay)
  const leftOpen = drawers.leftOpen // the sidebar (⌘B)
  const rightOpen = tablet || phone ? drawers.right : !folded && prefs().sideOpen // the right column shows (dock.tsx Side)
  const toggleSide =
    tablet || phone
      ? drawers.toggleRight
      : () => (narrow ? (setUnfold(!rightOpen), setPrefs({ sideOpen: true })) : setPrefs({ sideOpen: !rightOpen }))
  return { phone, tablet, drawers, leftOpen, rightOpen, toggleSide, setUnfold }
}
