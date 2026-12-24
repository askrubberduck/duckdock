// The one way out of a sandbox's network: an HTTP proxy in a container of its own (sandbox-docker.ts), on each sandbox's
// network and on the internet. It goes to public addresses alone. It resolves a name itself and connects to the address
// that it checked, so a name whose answer changes in between gets nowhere else.
//
// Its source goes into that container as text (egressScript), where Node runs it: it uses nothing of this module or of
// Bun. denyFile: more addresses to refuse, one a line: the engine host's own. It is read for each connection, for they
// change while the proxy runs; without it nothing is open.
import type * as Http from 'node:http'
import type * as Net from 'node:net'

export const EGRESS_PORT = 3128
export const EGRESS_DENY = '/tmp/deny'

export function egress(denyFile: string, port: number) {
  const get = (m: string) => process.getBuiltinModule(m) as unknown
  const net = get('node:net') as typeof Net,
    http = get('node:http') as typeof Http,
    dns = get('node:dns') as typeof import('node:dns'),
    fs = get('node:fs') as typeof import('node:fs')
  const closed = new net.BlockList()
  for (const [a, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10], // carrier NAT, and Tailscale's
    ['127.0.0.0', 8],
    ['169.254.0.0', 16], // link-local, and the clouds' metadata
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 3], // multicast, reserved, broadcast
  ] as const)
    closed.addSubnet(a, bits, 'ipv4')
  // IPv6: global unicast (2000::/3) alone, less what carries an IPv4 address inside.
  const global6 = new net.BlockList()
  global6.addSubnet('2000::', 3, 'ipv6')
  closed.addSubnet('2001::', 32, 'ipv6') // Teredo
  closed.addSubnet('2002::', 16, 'ipv6') // 6to4
  const open = (a: string, own: Net.BlockList) => {
    const kind = net.isIPv6(a) ? 'ipv6' : 'ipv4'
    return !closed.check(a, kind) && !own.check(a, kind) && (kind === 'ipv4' || global6.check(a, kind))
  }

  // A connection to host:port over one of its public addresses; an error where it has none.
  const dial = (host: string, to: number, done: (e: Error | null, s?: Net.Socket) => void) => {
    const name = host.replace(/^\[|\]$/g, '')
    dns.lookup(name, { all: true }, (e, all) => {
      if (e) return done(e)
      const own = new net.BlockList()
      try {
        for (const x of fs.readFileSync(denyFile, 'utf8').split('\n'))
          if (net.isIP(x)) own.addAddress(x, net.isIPv6(x) ? 'ipv6' : 'ipv4')
      } catch {
        return done(new Error('the way out is not ready'))
      }
      const a = all.filter((x) => open(x.address, own))
      if (!a.length) return done(new Error(`${name} is not a public address`))
      const go = (i: number) => {
        const s = net.connect({ host: a[i]!.address, port: to, timeout: 15_000 })
        const failed = (x: Error) => (s.destroy(), i + 1 < a.length ? go(i + 1) : done(x))
        s.once('timeout', () => failed(new Error('timed out')))
        s.once('error', failed)
        s.once('connect', () => {
          s.removeAllListeners('timeout')
          s.setTimeout(0)
          s.removeListener('error', failed)
          s.on('error', () => s.destroy())
          done(null, s)
        })
      }
      go(0)
    })
  }

  const server = http.createServer((req, res) => {
    const no = (code: number, why: string) => (
      res.headersSent || res.writeHead(code, { 'content-type': 'text/plain' }),
      res.end(`duckdock sandbox: ${why}\n`)
    )
    let u: URL
    try {
      u = new URL(req.url!)
    } catch {
      return no(400, 'not a proxy request')
    }
    if (u.protocol !== 'http:') return no(400, `no ${u.protocol} here`)
    dial(u.hostname, Number(u.port || 80), (e, s) => {
      if (e || !s) return no(403, e?.message ?? 'no connection')
      const headers: Http.OutgoingHttpHeaders = { ...req.headers, host: u.host, connection: 'close' }
      delete headers['proxy-connection']
      delete headers['proxy-authorization']
      delete headers.trailer // Node throws on one without chunks
      const up = http.request(
        { createConnection: () => s, method: req.method, path: u.pathname + u.search, headers },
        (r) => {
          delete r.headers.trailer
          try {
            res.writeHead(r.statusCode ?? 502, r.headers)
          } catch {
            return no(502, 'an answer that is no HTTP') // a status or a header that Node refuses
          }
          r.pipe(res)
          r.on('close', () => r.complete || res.destroy()) // cut short: pipe alone leaves the client waiting
        },
      )
      up.on('error', (x) => no(502, x.message))
      res.on('close', () => s.destroy())
      req.pipe(up)
    })
  })
  server.on('connect', (req, sock, head) => {
    sock.on('error', () => sock.destroy())
    const m = /^(.+):(\d{1,5})$/.exec(req.url ?? '')
    const no = (why: string) => sock.end(`HTTP/1.1 403 Forbidden\r\n\r\nduckdock sandbox: ${why}\n`)
    if (!m || !(Number(m[2]) > 0 && Number(m[2]) < 65_536)) return no('not a host and a port')
    dial(m[1]!, Number(m[2]), (e, s) => {
      if (e || !s) return no(e?.message ?? 'no connection')
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) s.write(head)
      s.pipe(sock)
      sock.pipe(s)
      sock.on('close', () => s.destroy())
      s.on('close', () => sock.destroy())
    })
  })
  server.listen(port, '0.0.0.0')
  return server
}

// One sandbox's bad traffic does not end the way out of the others.
export const EGRESS_SCRIPT = `process.on('uncaughtException', () => {});(${egress.toString()})('${EGRESS_DENY}', ${EGRESS_PORT})`
