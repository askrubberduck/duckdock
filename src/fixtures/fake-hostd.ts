// A hostd on fake agents in $DUCKDOCK_HOME, for tests that kill it (SIGKILL): each text an agent gets is appended to
// $DD_SENDS, one JSON line; with $DD_HOLD the agent never answers a send (hostd never hears its receipt). With
// $DD_TICK the watchdog runs at that tick, and a send of `block <ms>` blocks the loop so long.
import { appendFileSync } from 'node:fs'

import { fake } from '../adapters/fake.ts'
import { startServer } from '../hostd/server/server.ts'
import { watchdog } from '../node/watchdog.ts'
import type { AdapterFactory } from '../protocol.ts'

const factory: AdapterFactory = async (o) => {
  const a = await fake(o)
  return {
    ...a,
    send: (...x: Parameters<typeof a.send>) => {
      appendFileSync(process.env.DD_SENDS!, `${JSON.stringify(x[0])}\n`)
      const block = process.env.DD_TICK && /^block (\d+)$/.exec(String(x[0]))
      if (block) for (const end = Date.now() + Number(block[1]); Date.now() < end; );
      void a.send(...x)
      return process.env.DD_HOLD ? new Promise<void>(() => {}) : undefined
    },
  }
}
await startServer(process.env.DUCKDOCK_HOME!, () => factory)
if (process.env.DD_TICK) watchdog({ tickMs: Number(process.env.DD_TICK) })
// Gone with the test that spawned it: its parent dead, it is reparented.
const parent = process.ppid
setInterval(() => process.ppid !== parent && process.exit(0), 500)
