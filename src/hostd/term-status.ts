// `duckdock hostd --osc <session>`: tmux runs it on a workspace terminal's output (tmuxPipe, terms.ts). Each change of
// the program's OSC 7501 status goes onto the pane (tmuxStatus), where hostd's list of terminals reads it. One small
// process a terminal, which ends with the terminal's output.
import { tmuxStatus } from '../lib/tmux.ts'
import { programStatus, statusText } from '../protocol.ts'

export async function main(session: string) {
  const osc = programStatus(),
    dec = new TextDecoder()
  let last = ''
  for await (const b of Bun.stdin.stream()) {
    const { status } = osc(dec.decode(b, { stream: true }))
    if (status === undefined || statusText(status) === last) continue
    last = statusText(status)
    await Bun.spawn(tmuxStatus(session, last), { stdio: ['ignore', 'ignore', 'ignore'] }).exited
  }
}
