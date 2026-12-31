// The terminals of an agent whose commands run in a container (hostd/server/term.ts): a tab like any other, whose program
// (box/pane.ts) shows a shell in that container. hostd carries the bytes, so it knows when the shell is at its prompt.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { errorHead } from '../lib/redact.ts'
import { self } from '../node/bridge.ts'
import { type HostTerm, HostError, type Session } from '../protocol.ts'
import { boxTyped, type BoxTyped } from '../schema/params/box.ts'
import { parse } from '../schema/settings.ts'
import { type End, taker } from './splice.ts'

type Size = { cols: number; rows: number }
type Its = { end: End; held: string[]; box: NonNullable<HostTerm['box']>; fill: (long?: boolean) => Promise<boolean> }
// key: its container's (sessions/box.ts boxed). busy: something came on a new line since the last prompt.
type BoxTerm = { chat: Session; key: string; busy: boolean; box: NonNullable<HostTerm['box']>; fill?: Its['fill'] }
const PROMPT = Buffer.from('\x1b]133;A\x07')
const EARLY_MAX = 1 << 16 // typed before the shell is there

// By a terminal's id. None outlives its hostd: the terminal ends with it.
const terms = new Map<string, BoxTerm>()
export const boxTermOf = (id: string) => terms.get(id)

export function createBoxTerms(o: {
  home: string
  open: (s: Session, size: Size, signal: AbortSignal) => Promise<Its> // sessions/box.ts boxTerm
  redact: (s: string) => string
}) {
  const begun = new Map<string, { t: BoxTerm; id?: string }>()
  async function run(t: BoxTerm, end: End, size: Size) {
    await Bun.sleep(0) // hostd's answer goes first
    const { line } = taker(end.read),
      gone = new AbortController(),
      bytes = (x: string) => new TextEncoder().encode(x),
      say = (x: string) => end.write(bytes(`duckdock: ${x.replaceAll('\n', '\r\n')}\r\n`))
    let to: End | undefined,
      now: BoxTyped = size,
      early = '',
      enter = () => {}
    const typed = async () => {
      for (;;) {
        const m = parse(boxTyped, JSON.parse(await line()), '')
        if ('typed' in m) {
          const x = Buffer.from(m.typed, 'base64').toString('latin1')
          if (/[\r\n]/.test(x)) enter()
          if (!to) {
            early = (early + x).slice(0, EARLY_MAX)
            continue
          }
        } else now = m
        await to?.write(bytes(`${JSON.stringify(m)}\n`))
      }
    }
    typed().catch(() => (gone.abort(), end.kill()))
    const send = (m: BoxTyped) => void on?.end.write(bytes(`${JSON.stringify(m)}\n`))
    let on: Its | undefined
    try {
      void say('the container gets ready')
      on = await o.open(t.chat, size, gone.signal)
      if (on.held.length) void say(`not here as on the host: ${o.redact(on.held.slice(0, 20).join(', '))}`)
      Object.assign(t, { box: on.box, fill: on.fill })
      gone.signal.addEventListener('abort', on.end.kill, { once: true })
      if (gone.signal.aborted) on.end.kill()
      let tail = Buffer.alloc(0)
      for await (const b of on.end.read) {
        const all = Buffer.concat([tail, b])
        const at = all.lastIndexOf(PROMPT)
        if (at >= 0) t.busy = all.includes('\n', at)
        else if (b.includes(10)) t.busy = true
        if (at >= 0 && !to) {
          // The workspace may have changed since the container took its files: what was typed meanwhile gets the new ones.
          if (early) {
            const { busy } = t
            t.busy = true // what was typed has not run yet
            try {
              if (!(await on.fill(true))) void say('a command runs in the container: the files are as of its start')
            } catch (e) {
              early = ''
              void say(`${errorHead(e, o.redact)}\nWhat was typed did not run.`)
            }
            t.busy = busy
          }
          to = on.end
          send(now)
          if (early) send({ typed: Buffer.from(early, 'latin1').toString('base64') })
        }
        tail = all.subarray(-(PROMPT.length - 1))
        await end.write(b)
      }
    } catch (e) {
      if (gone.signal.aborted) return
      void say(`${errorHead(e, o.redact)}\nPress Enter to close.`)
      t.busy = false
      await new Promise<void>((r) => ((enter = r), gone.signal.addEventListener('abort', () => r(), { once: true })))
    } finally {
      on?.end.kill()
      await end.end()
    }
  }
  return {
    // What a new terminal of the chat runs. done: its id, once it is there.
    begin(chat: Session, { sandbox, key }: { sandbox: boolean; key: string }) {
      const token = randomUUID(),
        its: { t: BoxTerm; id?: string } = { t: { chat, key, busy: true, box: { sandbox } } }
      begun.set(token, its)
      return {
        dir: o.home, // never the workspace's: a program may load what lies in its folder, and this one runs on the host
        cmd: [...self(), 'hostd', '--box', join(o.home, 'hostd.sock'), token],
        done: (id: string) => ((its.id = id), terms.set(id, its.t)),
      }
    },
    attach({ token, ...size }: Size & { token: string }, raw: () => End) {
      const its = begun.get(token)
      if (!its) throw new HostError('refused', 'this terminal is no more')
      begun.delete(token)
      void run(its.t, raw(), size)
        .catch(() => {})
        .finally(() => its.id && terms.delete(its.id))
      return {}
    },
  }
}
