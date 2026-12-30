// `duckdock hostd --box <hostd's socket> <token>`: the program of a terminal that runs in a chat's container
// (hostd/box-terms.ts). It joins the terminal to hostd, which reaches into the container. Free of hostd's own modules.
import { connect } from 'node:net'

import { afterAnswer, rpcLine } from '../../lib/lines.ts'
import type { BoxTyped } from '../../schema/params/box.ts'

export async function main([path = '', token]: string[]) {
  const { stdin, stdout } = process
  const s = connect(path)
  const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 })
  const say = (m: BoxTyped) => void s.write(rpcLine(m))
  stdin.setRawMode(true)
  s.write(rpcLine({ id: 1, method: 'term.box', params: { token, ...size() } }))
  let open = false
  try {
    for await (const b of afterAnswer(s)) {
      if (!open) {
        open = true
        say(size()) // it may have changed since the ask
        stdout.on('resize', () => say(size()))
        stdin.on('data', (x: Buffer) => say({ typed: x.toString('base64') }))
      }
      if (!stdout.write(b)) await new Promise<void>((r) => stdout.once('drain', r))
    }
  } catch (e) {
    console.error(`duckdock: ${(e as Error).message}`)
  }
  stdin.setRawMode(false)
  stdout.write('', () => process.exit(0))
}
