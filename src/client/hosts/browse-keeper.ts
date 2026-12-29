import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

import type { Subprocess } from 'bun'

import { self } from '../../node/bridge.ts'
import { freePort, lines } from '../../node/proc.ts'
import { proxyFlag } from '../browser.ts'
import { alive, commandOf, loginLog } from '../held.ts'
import { tunnel } from './tunnel.ts'

// `duckdock browse-keeper <host> <file>`: the proxy port of one browser through a host (hosts/browse.ts launch).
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
    sshd: Subprocess | undefined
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

  // null once ssh -D listens on a new inner port; else why not (hosts/tunnel.ts)
  const dig = async () => {
    inner = freePort()
    const t = tunnel(host, ['-D', `127.0.0.1:${inner}`], inner, limits.upMs)
    sshd = t.proc
    void t.ended.then(() => sshd === t.proc && (up = false)) // no connection goes to a port it has left (an old one's late end: not)
    const why = await t.up
    return stopping ? 'stopped' : why
  }
  const shutdown = async () => {
    if (stopping) return
    stopping = true
    try {
      // first: no client takes it for live and hands a link to its closing port
      if (file && readFileSync(file, 'utf8').startsWith(`${process.pid} `)) rmSync(file, { force: true })
    } catch {}
    up = false // connections close at once
    // The port stays bound until no browser names it, two reads in a row (one spawned between them shows): TERM, KILL
    // after 3 s.
    for (let end = Date.now() + 3000, empty = 0; empty < 2 && Date.now() < end + 2000; await Bun.sleep(100)) {
      const pids = await browsers().catch(() => [])
      empty = pids.length ? 0 : empty + 1
      for (const pid of pids)
        try {
          process.kill(pid, Date.now() < end ? 'SIGTERM' : 'SIGKILL')
        } catch {}
    }
    server.close()
    sshd?.kill()
    if (sshd) await Promise.race([sshd.exited, Bun.sleep(3000)]) // its exit means its tunnel is gone too
    loginLog(`${host}: keeper port=${port} closed`)
    process.exit(0)
  }
  process
    .on('SIGTERM', shutdown)
    .on('SIGINT', shutdown)
    .on('SIGHUP', () => {})
    .on('uncaughtException', shutdown)
    .on('unhandledRejection', shutdown)
  server.on('error', shutdown)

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
      await sshd!.exited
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
    else if (seen ? ++misses >= 2 : Date.now() - start > limits.graceMs) await shutdown()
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
