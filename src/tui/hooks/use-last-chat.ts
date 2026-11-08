import { useEffect } from 'react'

import { type Nav } from './use-nav.ts'

type LastChatModel = Pick<Nav, 'chats' | 'cur' | 'lastChat' | 'pickWs' | 'wsCur'>
// The open tab follows the workspaces row: remembered per row, and one opened when the row has tabs but none open.
export function useLastChat(m: LastChatModel) {
  const { chats, cur, lastChat, pickWs, wsCur } = m
  useEffect(() => void (wsCur && cur && lastChat.current.set(wsCur, cur.key)), [wsCur, cur?.key])
  // Tabs but none open (its chat was removed, here or elsewhere): open one, as on coming back.
  useEffect(() => void (!cur && wsCur && chats.length && pickWs(wsCur)), [cur?.key, wsCur, chats.join()])
}
