// Types the app's modules share: the client the app talks through, and a row of the sidebar's list.
import type { rows } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'

export type Row = ReturnType<typeof rows>[number]
export type WsClient = ReturnType<typeof createWsClient>
