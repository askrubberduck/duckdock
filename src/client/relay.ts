import type { Method } from '../protocol.ts'
import type { Client } from './types.ts'

// A relay on purpose: the host's own hostd parses params by their method (params-schema.ts), so they go on as they came.
export const relay = (client: Client, host: string, method: Method, params: unknown) =>
  client.call(host, method, params as never)
