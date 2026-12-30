import { useEffect } from 'react'

import { type Nav } from './use-nav.ts'

type LastChatModel = Pick<Nav, 'at' | 'chats' | 'cur' | 'lastChat' | 'pickWs' | 'wsCur'>
// The open tab follows the workspaces row: remembered per row, and one opened when the row has tabs but none open.
export function useLastChat(m: LastChatModel) {
  const { at, chats, cur, lastChat, pickWs, wsCur } = m
  const connected = !!at?.h.connected // as this render saw it: the host's state changes in place before the effect runs
  useEffect(() => void (wsCur && cur && lastChat.current.set(wsCur, cur.key)), [wsCur, cur?.key])
  // Tabs but none open (its chat was removed, here or elsewhere): open one, as on coming back. Only on a connected host:
  // while a connect's lists land one by one (client/hosts/conn.ts), a render sees sessions before the rest and the store's first
  // selection, and the row picked then (the first project's) would stay picked.
  useEffect(
    () => void (!cur && wsCur && chats.length && connected && pickWs(wsCur)),
    [cur?.key, wsCur, chats.join(), connected],
  )
}
