// `duckdock hostd --osc <session>`: tmux runs it on a terminal's output (tmuxPipe, terms.ts). Each change of what the
// program says (osc-status.ts) goes onto the pane (tmuxStatus), where hostd's list of terminals reads it, and wakes the
// hostd that waits for it (tmuxWait). A program that asks whether its status is read gets the answer first: it waits.
// One small process a terminal, which ends with the terminal's output.
import { tmuxReply, tmuxSaid, tmuxStatus, tmuxWait } from '../lib/tmux.ts'
import { PROGRAM_REPLY, programAsks, programSaid, readSaid, saidText } from '../protocol.ts'

const tmux = async (argv: string[]) => {
  const p = Bun.spawn(argv, { stdin: 'ignore', stderr: 'ignore' })
  const text = await new Response(p.stdout).text()
  await p.exited
  return text.trim()
}

export async function main(session: string) {
  const says = programSaid(readSaid(await tmux(tmuxSaid(session)))), // an earlier reader's
    asks = programAsks(),
    dec = new TextDecoder()
  for await (const b of Bun.stdin.stream()) {
    const text = dec.decode(b, { stream: true })
    if (asks(text)) await tmux(tmuxReply(session, PROGRAM_REPLY))
    const said = says(text, Date.now())
    if (!said) continue
    await tmux(tmuxStatus(session, saidText(said)))
    await tmux(tmuxWait(true))
  }
}
