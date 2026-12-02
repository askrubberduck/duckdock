import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

import type { Subprocess } from 'bun'

import { self } from '../hostd/bridge.ts'
import { lines } from '../hostd/proc.ts'
import { proxyFlag } from './browser.ts'
import { ssh } from './deploy.ts'
import { alive, commandOf, freePort, loginLog } from './held.ts'

// `duckdock browse-keeper <host> <file>`: the proxy port of one browser through a host (browse.ts startBrowse).
// Fail closed: the port the browser's --proxy-server names is bound here from before the browser starts until no
// browser names it, so nothing else can take it. Each connection goes on to ssh -D on a private port; while that ssh is
// down, connections close at once and the ssh starts again. Detached: a client exiting or updating leaves it. Any exit
// but SIGKILL stops the browsers on its port first.
// ponytail: a SIGKILLed keeper leaves its browser on a free port (a client still watching stops it) and its ssh orphaned.
// Its stdout's one line: `ready <port>`, or `fail <ssh's last stderr line>` when the first ssh never came up.
// file (none for a one-time profile): `<pid> <port> <host>`, for a later client to adopt its browser.
const limits = { pollMs: 2000, graceMs: 15_000, upMs: 15_000 }

export async function main([host = '', file = '']: string[]) {
  let inner = 0,
    up = false,
    stopping = false,
    tunnel: Subprocess | undefined
  const server = createServer((c) => {
    if (!up) return void c.destroy()
    const u = connect(inner, '127.0.0.1')
    // an error drops both; an end goes on to the other side, which drains what it still holds
    c.on('error', () => u.destroy()).on('close', () => u.end())
    u.on('error', () => c.destroy()).on('close', () => c.end())
    c.pipe(u).pipe(c)
  })
  await new Promise<void>((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', res))
  const a = server.address()
  if (!a || typeof a === 'string') throw new Error('browse-keeper: no port')
  const port = a.port,
    flag = ` ${proxyFlag(port)} `
  // The pids whose command line names this port: its browsers (-ww: procps would cut a line to $COLUMNS).
  const browsers = async () => {
    const p = Bun.spawn(['ps', '-ww', '-Ao', 'pid=,args='], { stdio: ['ignore', 'pipe', 'ignore'] })
    return (await new Response(p.stdout).text())
      .split('\n')
      .filter((l) => ` ${l} `.includes(flag))
      .map((l) => Number(l.trim().split(' ')[0]))
  }

  // null once ssh -D listens; else why not. Up by ssh's own word (-v: "Local forwarding listening on … port N"), not
  // by a connect: a program that took the inner port first would pass a connect, and the browser would go through it.
  const dig = async () => {
    inner = freePort()
    const p = (tunnel = Bun.spawn(
      [
        ...ssh(),
        '-v',
        '-N',
        '-D',
        `127.0.0.1:${inner}`,
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=2',
        host,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    ))
    const listening = `Local forwarding listening on 127.0.0.1 port ${inner}.`
    const said = Promise.withResolvers<string | null>()
    void (async () => {
      let last = ''
      for await (const l of lines(p.stderr)) {
        if (l.includes(listening)) said.resolve(null)
        else if (l.trim() && !l.startsWith('debug')) last = l.trim()
      }
      up = false // its stderr ends with it: no connection goes to a port it has left
      said.resolve(last || 'ssh exited')
    })()
    const timer = setTimeout(() => (p.kill(), said.resolve('timeout')), limits.upMs)
    const why = await said.promise
    clearTimeout(timer)
    if (why !== null) p.kill()
    return stopping ? 'stopped' : why
  }
  const stop = async () => {
    if (stopping) return
    stopping = true
    up = false
    server.close()
    for (const pid of await browsers().catch(() => []))
      try {
        process.kill(pid)
      } catch {}
    tunnel?.kill()
    try {
      if (file && readFileSync(file, 'utf8').startsWith(`${process.pid} `)) rmSync(file, { force: true })
    } catch {}
    loginLog(`${host}: keeper port=${port} closed`)
    process.exit(0)
  }
  process
    .on('SIGTERM', stop)
    .on('SIGINT', stop)
    .on('SIGHUP', () => {})
    .on('uncaughtException', stop)
    .on('unhandledRejection', stop)
  server.on('error', stop)

  const why = await dig()
  if (why !== null) {
    process.stdout.write(`fail ${why}\n`)
    process.exit(1)
  }
  if (file) writeFileSync(file, `${process.pid} ${port} ${host}`)
  up = true
  loginLog(`${host}: keeper port=${port} up`)
  process.stdout.write(`ready ${port}\n`)

  void (async () => {
    for (let delay = 1000; !stopping;) {
      await tunnel!.exited
      up = false
      if (stopping) return
      loginLog(`${host}: keeper tunnel down`)
      while ((await Bun.sleep(delay), !stopping) && (await dig()) !== null) delay = Math.min(delay * 2, 10_000)
      if (stopping) return
      up = true
      delay = 1000
      loginLog(`${host}: keeper tunnel up`)
    }
  })()

  // Stops once no process names the port for two polls in a row (one before the first browser shows: the grace).
  let seen = false,
    misses = 0
  for (const start = Date.now(); !stopping; await Bun.sleep(limits.pollMs)) {
    if ((await browsers()).length) ((seen = true), (misses = 0))
    else if (seen ? ++misses >= 2 : Date.now() - start > limits.graceMs) await stop()
  }
}

// The client's side: its argv, its one stdout line, its file. Changed here alone, the two sides cannot drift.
const MODE = 'browse-keeper'
const argvOf = (host: string, file: string) => [...self(), MODE, host, file]
// A keeper started for host (file: none for a one-time profile), and its word: its port once ssh is up, else why not
// ('' when it exited without one: killed, or crashed). detached: a terminal's ^C to the TUI leaves it.
export function startKeeper(host: string, file: string) {
  const proc = Bun.spawn(argvOf(host, file), { stdio: ['ignore', 'pipe', 'ignore'], env: process.env, detached: true })
  const word = (async () => {
    let said = ''
    for await (const l of lines(proc.stdout)) {
      said = l
      break
    }
    return { port: Number(/^ready (\d+)$/.exec(said)?.[1]), why: said.replace(/^fail /, '') }
  })()
  return { proc, word }
}
// A kept profile's keeper, as its file names it: alive, and that very keeper (a reused pid, or another profile's
// keeper on it, is not).
export const keeperFile = (dir: string) => join(dir, 'duckdock-keeper')
export function keeperOf(dir: string) {
  let pid: number, port: number, host: string
  try {
    const [a = '', b = '', ...h] = readFileSync(keeperFile(dir), 'utf8').split(' ')
    ;[pid, port, host] = [Number(a), Number(b), h.join(' ')]
  } catch {
    return null
  }
  return pid > 0 && alive(pid) && commandOf(pid).endsWith(` ${argvOf(host, keeperFile(dir)).slice(-3).join(' ')}`)
    ? { pid, port, host }
    : null
}
