import { lines } from '../hostd/proc.ts'
import { ssh } from './deploy.ts'

// What -v prints besides errors: debug lines, the version banner, the auth and transfer reports.
const NOT_ERRORS = /^(debug|OpenSSH_|Authenticated to |Transferred: |Bytes per second)/
// One ssh tunnel to host: forward is its -D or -L, at its local port. Keepalive as conn.ts's bridge: a tunnel dead after
// sleep exits, not hangs. ExitOnForwardFailure: a port taken first fails it rather than serving through the taker.
// Up by ssh's own word (-v: "Local forwarding listening on 127.0.0.1 port N."), never by a connect: a program that
// took the port first would pass a connect, and the traffic would go through it.
// Its own connection (no ControlMaster): a mux client's listener is the master's, which logs the line and keeps the
// port after this ssh exits.
// up: null once it listens; else why not (ssh's last error line, 'ssh exited' or 'timeout'), and it is killed.
// ended: its stderr closed, so it has left the port.
export function tunnel(host: string, forward: string[], at: number, upMs = 15_000) {
  const proc = Bun.spawn(
    [
      ...ssh(),
      '-v',
      '-N',
      ...forward,
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=2',
      '-o',
      'ControlMaster=no',
      '-o',
      'ControlPath=none',
      host,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  const listening = `Local forwarding listening on 127.0.0.1 port ${at}.`
  const word = Promise.withResolvers<string | null>()
  const ended = (async () => {
    let last = ''
    for await (const l of lines(proc.stderr)) {
      if (l.includes(listening)) word.resolve(null)
      else if (l.trim() && !NOT_ERRORS.test(l)) last = l.trim()
    }
    word.resolve(last || 'ssh exited')
  })()
  const timer = setTimeout(() => word.resolve('timeout'), upMs)
  const up = word.promise.then((why) => {
    clearTimeout(timer)
    if (why !== null) proc.kill()
    return why
  })
  return { proc, up, ended }
}
