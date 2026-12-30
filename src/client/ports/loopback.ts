// A link to a remote host's own server (http://localhost:5173 in a chat, a workspace's port) opens in this machine's
// browser through a forward: its port, the host's, goes to a local one (hosts/forward.ts hostForward, serve's
// url.forward), and the link opens there. Other links open as they are.
import { report, scope } from '../scope.ts'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']) // 0.0.0.0: as dev servers print it

// The host's port a link points at, when it points at the host itself; v6: at its ::1. Else undefined.
export function loopback(url: string): { port: number; v6: boolean } | undefined {
  try {
    const u = new URL(url)
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    if (!/^https?:$/.test(u.protocol) || !LOOPBACK.has(u.hostname) || !port) return undefined
    return { port, v6: u.hostname === '[::1]' }
  } catch {
    return undefined
  }
}
// A remote host's loopback link as this machine's browser opens it: on its forward's local port, at 127.0.0.1 where the
// forward listens (localhost may reach this machine's own server on ::1). undefined: no forward, it opens as it is.
// A forward to a port its host's ports load lists is held till the port stops listening (ports/forwards.ts).
// ponytail: a forward to any other port is held till serve or the TUI exits, one per host and port; give it back on
// a timer, if a held local port bites.
export function localUrl(
  url: string,
  host: string | undefined,
  forward: (host: string, port: number, v6: boolean) => Promise<{ port: number; id?: number }>,
): Promise<string> | undefined {
  const l = host && host !== 'local' ? loopback(url) : undefined
  return (
    l
    && forward(host!, l.port, l.v6).then(({ port, id }) => {
      if (id !== undefined && scope.read('hosts').by[host!]?.ports?.some((p) => p.port === l.port))
        scope.emit('portForwards.held', { host: host!, port: l.port, id }).catch(report)
      const u = new URL(url)
      u.hostname = '127.0.0.1'
      u.port = String(port)
      return u.toString()
    })
  )
}
// The link as this machine opens it, for Open and Copy alike: a remote host's loopback one through a forward.
export const macUrl: (...a: Parameters<typeof localUrl>) => Promise<string> = (url, host, forward) =>
  localUrl(url, host, forward) ?? Promise.resolve(url)
