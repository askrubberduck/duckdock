import { type useRenderer, useKeyboard } from '@opentui/react'
import { useEffect, useRef } from 'react'

import { tellHere } from '../../client/here.ts'
import type { Client } from '../../client/types.ts'

// The hosts told whether the human is at this computer (client/here.ts): its focus reports and keys, where no system says it.
export function useHere(client: Client, r: ReturnType<typeof useRenderer>) {
  const here = useRef<ReturnType<typeof tellHere>>(undefined)
  useEffect(() => {
    let timer: Timer | undefined
    const h = (here.current = tellHere(client, (ms, f) => (timer = setInterval(f, ms))))
    r.on('focus', h.input)
    r.on('blur', h.left)
    return () => {
      clearInterval(timer)
      r.off('focus', h.input)
      r.off('blur', h.left)
      h.off()
    }
  }, [client, r])
  useKeyboard(() => here.current?.input())
}
