// A viewer of a workspace's screen (Client.screen): a hostd connection of its own, screen.attach on it, then the stream's
// raw bytes (protocol/screen.ts screenFrames reads them) and a line for each input.
import { afterAnswer, rpcLine } from '../lib/lines.ts'
import { HostError } from '../protocol.ts'
import { remoteBin } from './hosts/hosts.ts'
import { connectLocal } from './hosts/local.ts'
import { routeOf } from './hosts/route.ts'
import { spawnWire } from './terms.ts'
import type { Screen, ScreenOpts } from './types.ts'

async function localWire() {
  const s = await connectLocal()
  return {
    write: (x: string) => void s.write(x),
    read: s as AsyncIterable<Uint8Array>,
    err: Promise.resolve(''),
    kill: () => void s.destroy(),
  }
}

export async function hostScreen({ host, params, data, exit }: ScreenOpts): Promise<Screen> {
  const w = host === 'local' ? await localWire() : spawnWire(routeOf(host).bridge(host, remoteBin(host)))
  let over = false
  const end = () => {
    if (over) return
    over = true
    w.kill()
    exit()
  }
  w.write(rpcLine({ id: 1, method: 'screen.attach', params }))
  const read = afterAnswer(w.read)
  const first = await read.next().catch((e: unknown) => {
    w.kill()
    throw e
  })
  if (first.done) {
    w.kill()
    // ssh's shared connection may hold stderr open after it
    const why = (await Promise.race([w.err, Bun.sleep(500).then(() => '')])).trim().split('\n').at(-1)
    throw new HostError('disconnected', why || `no connection to ${host}`)
  }
  void (async () => {
    await Bun.sleep(0) // the caller has its Screen before the first bytes
    if (first.value.length && !over) data(first.value)
    for await (const b of read) if (!over) data(b)
  })()
    .catch(() => {}) // cut: its end says it
    .finally(end)
  return { input: (x) => over || w.write(rpcLine(x)), close: end }
}
