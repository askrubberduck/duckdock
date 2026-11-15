import { useEffect, useReducer, useState } from 'react'

import type { SearchMode } from '../protocol.ts'
import { messageSearch } from './search.ts'
import type { Client } from './types.ts'

// One search box's hits for q (client/search.ts messageSearch); more: the full list's next pages.
export function useMessageSearch(call: Client['call'], mode: SearchMode, q: string) {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [s] = useState(() => messageSearch({ call }, mode, bump))
  useEffect(() => s.set(q), [s, q])
  useEffect(() => () => s.stop(), [s])
  return { found: s.get(), more: s.more }
}
