// `duckdock serve` as a test runs it: its own process, its first stdout line its port and token.
import { join } from 'node:path'

import { more } from '../test-hostd.ts'

export const MAIN = join(import.meta.dir, '../main.ts')

// args after `serve` (--remote); stdin a pipe: its EOF stops serve, so a test holds it open until it kills p.
export async function spawnServe(env: Record<string, string | undefined>, args: string[] = []) {
  const p = Bun.spawn(['bun', MAIN, 'serve', ...args], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const reader = p.stdout.getReader()
  let line = ''
  try {
    while (!line.includes('\n')) line += await more(reader, `serve ${args.join(' ')}`.trim())
  } catch (e) {
    p.kill('SIGKILL') // it closed its output or never wrote the line: no serve left behind
    throw e
  }
  reader.releaseLock()
  // fingerprint: --rtc's
  const { port, token, fingerprint } = JSON.parse(line) as { port: number; token: string; fingerprint: string }
  return { p, port, token, fingerprint, url: `ws://127.0.0.1:${port}/?token=${token}` }
}
