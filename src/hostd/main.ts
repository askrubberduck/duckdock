import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { duckdockHome } from '../node/home.ts'
import { PATH_STALE, reloadPath } from '../node/proc.ts'
import { watchdog } from '../node/watchdog.ts'
import { startServer } from './server/server.ts'

export async function main(args: string[]) {
  if (args.includes('--bridge')) {
    try {
      return await (await import('../node/bridge.ts')).bridge()
    } catch (e) {
      console.error(`duckdock hostd --bridge: ${(e as Error).message}`)
      process.exit(1)
    }
  }
  // main.ts's stamp, already in VERSION: not for the scripts and agents this hostd spawns.
  delete process.env.DUCKDOCK_BUILD
  // launchd's job markers, for this process alone: a child with the desktop's XPC_FLAGS=0x2 finds nothing in the
  // login keychain, so `claude auth status` says signed out right after a login.
  delete process.env.XPC_FLAGS
  delete process.env.XPC_SERVICE_NAME
  const home = duckdockHome()
  const pidfile = join(home, 'hostd.pid')
  const exit = () => {
    try {
      if (readFileSync(pidfile, 'utf8') === String(process.pid)) rmSync(pidfile) // not a successor's
    } catch {}
    process.exit(0)
  }
  const server = await startServer(home, undefined, exit)
  if (!server) {
    console.error('duckdock hostd: already running')
    process.exit(0)
  }
  // One bad event (an adapter's stream, a callback) must not take every chat down with it.
  process.on('unhandledRejection', (e) => console.error('duckdock hostd: unhandled rejection:', e))
  process.on('uncaughtException', (e) => console.error('duckdock hostd: uncaught exception:', e))
  // Lets deploy stop an old hostd with plain `kill` (no pkill on minimal hosts).
  writeFileSync(pidfile, String(process.pid))
  console.error(`duckdock hostd listening on ${server.path}`)
  server.onStop(watchdog({ dumps: home })) // a stop may take its time
  if (process.env[PATH_STALE]) {
    delete process.env[PATH_STALE]
    void reloadPath(console.error) // which() reads process.env.PATH at each lookup: tools show up once it's back
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => void server.stop().then(exit))
  }
  // A test's hostd (src/test-setup.ts sets the test process's pid) stops with that process, however it ended: a killed
  // run skips the tests' cleanup, and this one runs detached, in its own session.
  const testPid = Number(process.env.DUCKDOCK_TEST_PID)
  delete process.env.DUCKDOCK_TEST_PID // as DUCKDOCK_BUILD: not for what this hostd spawns
  if (testPid) {
    const watch = setInterval(() => {
      try {
        process.kill(testPid, 0)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') (clearInterval(watch), void server.stop().then(exit))
      }
    }, 500)
  }
  // Its socket gone (its home deleted, as a test's temp home is): no client can reach it, whoever started it.
  const gone = setInterval(() => existsSync(server.path) || (clearInterval(gone), void server.stop().then(exit)), 5000)
}
