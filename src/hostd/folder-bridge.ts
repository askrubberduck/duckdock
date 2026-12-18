// `duckdock hostd --folder <machine> <group> <folder>`: its stdin and stdout are that machine's sync program. The sync
// engine runs it, with the environment that folder-link.ts gave the engine. Free of hostd's own modules: it starts often.
import { connect } from 'node:net'
import { PassThrough } from 'node:stream'

import { afterAnswer, rpcLine } from '../lines.ts'

const END_MS = 5000

export async function main([machine, group, folder]: string[]) {
  const fail = (why: string): never => {
    console.error(`duckdock: ${why.replace(/\s+/g, ' ')}`)
    process.exit(1)
  }
  const { DUCKDOCK_LINK: path, DUCKDOCK_LINK_TOKEN: token } = process.env
  if (!path || !token) return fail('only the folder sync of a running hostd starts this')
  const s = connect(path)
  s.write(rpcLine({ id: 1, token, machine, group, folder }))
  process.stdout.on('error', () => process.exit(1)) // the engine is gone
  let open = false
  // The engine is gone, or wants no more: nobody waits for an answer, and what it does not read by then goes nowhere.
  // Read from the start, else its end would not show before the answer.
  const input = process.stdin.pipe(new PassThrough())
  process.stdin.once('end', () => (open ? void setTimeout(() => process.exit(1), END_MS) : process.exit(1)))
  try {
    for await (const b of afterAnswer(s)) {
      if (!open) {
        open = true
        input.pipe(s)
      }
      if (!process.stdout.write(b)) await new Promise<void>((r) => process.stdout.once('drain', r))
    }
  } catch (e) {
    fail((e as Error).message)
  }
  if (!open) fail('hostd closed the connection')
  process.stdout.write('', () => process.exit(0))
}
