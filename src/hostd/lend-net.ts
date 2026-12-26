// The network of an environment on an executor: it is the source's. The environment's containers have no network of
// Docker's at all. A relay (lend-relay.py) in the one next to the commands takes each connection and each name. It passes
// them down its stdin and stdout, as streams of a mux (mux.ts), to the source, which connects and resolves by itself
// (serveNet). The connection gone, there is no network.
import { lookup } from 'node:dns/promises'
import { connect } from 'node:net'

import { HostError } from '../protocol.ts'
import { createMux } from './mux.ts'
import { type End, socketEnd, taker, through } from './splice.ts'

// What the relay's image is made of (lend-docker.ts): Python's, and iptables from Alpine by the source's network, which
// may come up a moment later.
export const NET_BASE = 'python:3.14-alpine'
export const NET_ADD = [
  ...['sh', '-c', 'for i in 1 2 3 4 5 6 7 8; do apk add --no-cache iptables && exit; sleep 1; done; exit 1'],
]

// The source's half, over the relay's stdin and stdout: until the relay goes. ports: those that listen on this
// machine's localhost now.
export async function serveNet(c: End) {
  const { line, rest } = taker(c.read)
  await line().catch((e: unknown) => {
    throw e instanceof HostError ? e : new Error("the environment's network did not start")
  })
  const mux = createMux({ ...c, read: rest() }, true, (s) => void reach(s).catch(s.kill))
  return {
    closed: mux.closed,
    kill: mux.kill,
    // Once the relay has them.
    ports: async (l: number[]) => {
      const s = mux.open()
      void s.write(new TextEncoder().encode(JSON.stringify(l)))
      void s.end()
      for await (const _ of s.read);
    },
  }
}
// One connection or one name (port 0) that a command asked for. The first byte back: 0, it is there.
async function reach(s: End) {
  const { take, rest } = taker(s.read)
  const bytes = async (n: number) => Buffer.concat(await Array.fromAsync(take(n)))
  const head = await bytes(3),
    port = head.readUInt16BE(0),
    host = (await bytes(head[2]!)).toString()
  const say = (ok: boolean) => s.write(new Uint8Array([ok ? 0 : 1]))
  if (!port) {
    const ok = await lookup(host).then(
      () => true,
      () => false,
    )
    await say(ok)
    return void s.end()
  }
  const x = connect({ host, port, allowHalfOpen: true, noDelay: true })
  const up = await new Promise<boolean>((r) => x.once('connect', () => r(true)).on('error', () => r(false)))
  await say(up)
  if (!up) return void s.end()
  await through(socketEnd(x), { ...s, read: rest() })
}
