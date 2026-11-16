// A hostd on fake agents in $DUCKDOCK_HOME, for tests that kill it (SIGKILL): each text an agent gets is appended to
// $DD_SENDS, one JSON line; with $DD_HOLD the agent never answers a send (hostd never hears its receipt).
import { appendFileSync } from 'node:fs'

import { fake } from '../adapters/fake.ts'
import { startServer } from '../hostd/server.ts'
import type { AdapterFactory } from '../protocol.ts'

const factory: AdapterFactory = async (o) => {
  const a = await fake(o)
  return {
    ...a,
    send: (...x: Parameters<typeof a.send>) => {
      appendFileSync(process.env.DD_SENDS!, `${JSON.stringify(x[0])}\n`)
      void a.send(...x)
      return process.env.DD_HOLD ? new Promise<void>(() => {}) : undefined
    },
  }
}
await startServer(process.env.DUCKDOCK_HOME!, () => factory)
// Gone with the test that spawned it: its parent dead, it is reparented.
const parent = process.ppid
setInterval(() => process.ppid !== parent && process.exit(0), 500)
