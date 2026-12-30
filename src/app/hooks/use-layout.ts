// App's page layout: the narrow window's fold of the right column, the device (phone, tablet) and its drawers, and
// which columns show.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

import { phoneDoc, useDevice } from '../phone/phone.tsx'
import { onResize, useDrawers } from './use-drawers.ts'

const NARROW = 1024

export function useLayout(screen: unknown, dialog: unknown) {
  // At or below NARROW px the right column folds by itself (the tree untouched), so the chat keeps its room; the toggle, ⌘D,
  // ⌘J, a panel tab or a dock tab opened shows it again until the width crosses back.
  const narrow = useSyncExternalStore(onResize, () => innerWidth <= NARROW)
  const [unfold, setUnfold] = useState(false)
  useEffect(() => setUnfold(false), [narrow])
  const folded = narrow && !unfold
  // A phone (phone/phone.tsx): the chat is primary, the sidebar slides over as a left drawer and the right column opens as a
  // full-screen pane. A tablet: the columns, as drawers (useDrawers).
  const device = useDevice(),
    phone = device === 'phone',
    tablet = device === 'tablet'
  useLayoutEffect(() => phoneDoc(device), [device]) // before the first paint: no desktop flash on a phone
  const drawers = useDrawers(device, screen, dialog)
  const leftOpen = drawers.leftOpen // the sidebar (⌘B)
  // the right column may show (panes/right-column.tsx sidePane): a drawer open, else unless the narrow window folds it; the
  // tree's own fold (⌘D) and the toggle on a desktop are use-panes.ts's
  const rightOpen = tablet || phone ? drawers.right : !folded
  return { phone, tablet, drawers, leftOpen, rightOpen, setUnfold }
}
