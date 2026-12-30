import type { Renderable, Selection } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { type RefObject, useEffect, useState } from 'react'

// The text last selected with the mouse in the open chat's transcript (main.tsx copies it as ever): ^l adds it to the
// composer, ^r replies to it (client/chat/quotes.ts); esc, either, or a selection elsewhere drops it.
export function useQuoteSel(mainRef: RefObject<Renderable | null>) {
  const r = useRenderer()
  const [sel, setSel] = useState<string | null>(null)
  useEffect(() => {
    const inside = (x: Renderable | null) => {
      for (; x; x = x.parent) if (x === mainRef.current) return true
      return false
    }
    const on = (s: Selection) => {
      const text = s.getSelectedText().trim()
      setSel(text && s.selectedRenderables.length && s.selectedRenderables.every(inside) ? text : null)
    }
    r.on('selection', on)
    return () => void r.off('selection', on)
  }, [])
  return { sel, drop: () => setSel(null) }
}
export type QuoteSel = ReturnType<typeof useQuoteSel>
