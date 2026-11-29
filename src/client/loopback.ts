// A link to a remote host's own server (http://localhost:5173 in a chat, a workspace's port) opens in this machine's
// browser through a forward: its port, the host's, goes to a local one (hostlogin.ts hostForward, serve's
// url.forward), and the link opens there. Other links open as they are.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']) // 0.0.0.0: as dev servers print it

// The host's port a link points at, when it points at the host itself; v6: at its ::1. Else undefined.
function loopback(url: string): { port: number; v6: boolean } | undefined {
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
// ponytail: a link's forward is held till serve or the TUI exits, one per host and port; give it back when host.ports
// no longer lists the port, if a held local port bites.
export function localUrl(
  url: string,
  host: string | undefined,
  forward: (host: string, port: number, v6: boolean) => Promise<{ port: number }>,
): Promise<string> | undefined {
  const l = host && host !== 'local' ? loopback(url) : undefined
  return (
    l
    && forward(host!, l.port, l.v6).then(({ port }) => {
      const u = new URL(url)
      u.hostname = '127.0.0.1'
      u.port = String(port)
      return u.toString()
    })
  )
}
