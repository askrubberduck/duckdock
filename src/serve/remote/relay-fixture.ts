// The meeting service in a test: its real rooms (relay/room.ts) behind Bun's WebSockets, with a STUN server on the same
// port, where remote/relay.ts asks for it. Keys and the limit are the test's.
import { createSocket } from 'node:dgram'

import { classes, Message, methods, parseMessage } from 'werift'

import { room, type Sock } from '../../../relay/room.ts'
import type { RelayLimit } from '../../schema/relay.ts'

export async function relayFixture() {
  const socks = new Set<Sock>(),
    state = { limit: undefined as RelayLimit | undefined, machines: 0, stun: 0, shut: 0 } // what came so far; shut: this many next calls fail
  const rooms = room({
    sockets: () => [...socks],
    keys: async () => (state.limit ? { limit: state.limit } : { iceServers: [] }),
    limit: async () => state.limit,
  })
  const server = Bun.serve<{ sock?: Sock; url: URL }>({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req, s) {
      if (state.shut && state.shut--) return new Response()
      return s.upgrade(req, { data: { url: new URL(req.url) } }) ? undefined : new Response()
    },
    websocket: {
      open(ws) {
        let tag: ReturnType<Sock['tag']>
        const { url } = ws.data
        if (url.searchParams.get('as') === 'machine') state.machines++
        const sock: Sock = (ws.data.sock = {
          tag: () => tag,
          keep: (t) => void (tag = t),
          send: (s) => void ws.send(s),
          close: (code, why) => (socks.delete(sock), ws.close(code, why)),
        })
        rooms.greet(
          sock,
          url.searchParams.get('as') === 'machine' ? 'machine' : 'phone',
          url.host,
          url.pathname.slice(6),
          '',
        )
        socks.add(sock)
      },
      message: (ws, m) => (m === 'ping' ? void ws.send('pong') : rooms.heard(ws.data.sock!, String(m))),
      close: (ws) => void socks.delete(ws.data.sock!),
    },
  })
  const udp = createSocket('udp4')
  udp.on('message', (b, r) => {
    state.stun++
    const m = parseMessage(b)
    if (m?.messageMethod !== methods.BINDING) return
    const re = new Message(methods.BINDING, classes.RESPONSE, m.transactionId)
    udp.send(re.setAttribute('XOR-MAPPED-ADDRESS', [r.address, r.port]).addFingerprint().bytes, r.port, r.address)
  })
  await new Promise<void>((ok) => udp.bind(server.port!, '127.0.0.1', ok))
  return {
    state,
    host: `127.0.0.1:${server.port}`,
    limited: rooms.limited,
    async stop() {
      udp.close()
      await server.stop(true)
    },
  }
}
