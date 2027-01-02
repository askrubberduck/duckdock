// The live output of a chat: its commands' and blocks' streams, and its background tasks' output.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'

import { capRedacted, redactStream, safeAt, settledText } from '../../lib/redact.ts'
import { lastState } from '../../lib/redraw.ts'
import {
  LIVE_CAP,
  OUTPUT_LINES,
  OUTPUT_TAIL,
  type AdapterEvent,
  type LiveKind,
  type Params,
  type Session,
  type SessionId,
} from '../../protocol.ts'
import type { Live, LiveBlock, Out } from './live.ts'
import type { Ctx, Deps } from './sessions.ts'

// A running command's output notifications (Notifications.output) go at most this often.
const OUTPUT_MS = 250
// A block the agent is still writing goes at most every LIVE_MS (Notifications.live): what it gained, and whole (its
// last LIVE_CAP characters) at its first and then every LIVE_FULL_MS.
const LIVE_MS = 100,
  LIVE_FULL_MS = 2000
// What Notifications.output carries of a command's output: its last lines, a line redrawn by \r as it shows last.
function outputTail(text: string) {
  const s = text
    .replace(/\r*\n$/, '')
    .split('\n')
    .slice(-OUTPUT_LINES)
    .map(lastState)
    .join('\n')
  const at = s.length - OUTPUT_TAIL
  return at > 0 ? s.slice(at + +/[\uDC00-\uDFFF]/.test(s[at]!)) : s
}
const TASK_TAIL = 16 << 10,
  AGENT_TAIL = 1 << 20

export function createOutput(
  cx: Deps,
  mods: () => Ctx,
  lives: Map<SessionId, Live>,
  liveSession: (id: SessionId) => Session,
) {
  const { settings, redact, broadcast, must } = cx
  // A running shell's or tool call's (run) output, redacted as it streams, to the chat's subscribers as its tail at most
  // every OUTPUT_MS; its end drops it (outEnd), a send still pending too.
  function liveOut(id: SessionId, run: string, chunk: string, secrets?: Record<string, string>) {
    const l = lives.get(id)
    if (!l) return
    const outs = (l.outs ??= new Map())
    let o = outs.get(run)
    if (!o) {
      const x: Out = { buf: '', take: () => {} }
      x.take = redactStream(
        () => settings.secretLines(secrets, l.secrets),
        (d) => {
          // l.secrets: as it grows (a secret answer)
          const b = x.buf + d
          x.cut ||= b.length > 2 * OUTPUT_TAIL
          x.buf = b.slice(-2 * OUTPUT_TAIL)
          x.timer ??= setTimeout(() => {
            x.timer = undefined
            if (lives.get(id) === l && outs.get(run) === x)
              broadcast('output', { session: id, id: run, tail: outputTail(x.buf) })
          }, OUTPUT_MS)
        },
        256,
      ) // a long line without a newline yet (a progress bar) shows too
      outs.set(run, (o = x))
    }
    o.take(chunk)
  }
  const outEnd = (l: Live | undefined, run: string) => {
    clearTimeout(l?.outs?.get(run)?.timer)
    l?.outs?.delete(run)
    l?.files?.delete(run)
  }
  // A block the agent is still writing (AdapterEvent delta), redacted as it streams, to the chat's subscribers as what
  // it gained at most every LIVE_MS, whole every LIVE_FULL_MS. Its completed text or thinking (of its parent: the main
  // thread's or a sub-agent's) drops it (textsEnd), and so do its sub-agent's result and the turn's end.
  function liveText(id: SessionId, l: Live, e: Extract<AdapterEvent, { type: 'delta' }>) {
    const texts = (l.texts ??= new Map())
    let o = texts.get(e.id)
    if (!o && l.textsDone?.has(e.id)) return
    if (!o) {
      const x: LiveBlock = {
        kind: e.kind,
        parent: e.parent,
        buf: '',
        take: () => {},
        send: () => {},
        end: 0,
        sent: 0,
        fullAt: 0,
      }
      const p = x.parent && { parent: x.parent }
      x.send = () => {
        x.timer = undefined
        if (lives.get(id) !== l || texts.get(e.id) !== x) return
        const now = Date.now()
        // whole when a client may lack it, or its gain is no longer kept; again with today's secrets on the way out:
        // one set mid-block hides in what went out before it
        if (now - x.fullAt >= LIVE_FULL_MS || x.end - x.sent > x.buf.length) {
          const chunk = capRedacted(x.buf, (s) => settings.redactStored(s, l.secrets), LIVE_CAP, 'tail', '')
          broadcast('live', { session: id, id: e.id, kind: x.kind, at: x.end - chunk.length, chunk, full: true, ...p })
          x.fullAt = now
        } else {
          const chunk = x.buf.slice(x.buf.length - (x.end - x.sent))
          broadcast('live', { session: id, id: e.id, kind: x.kind, at: x.sent, chunk, ...p })
        }
        x.sent = x.end
      }
      x.take = redactStream(
        () => settings.secretLines(l.secrets),
        (d) => {
          x.buf = (x.buf + d).slice(-2 * LIVE_CAP)
          x.end += d.length
          x.timer ??= setTimeout(x.send, LIVE_MS)
        },
        1, // the line still being written goes too
      )
      texts.set(e.id, (o = x))
    }
    o.take(e.chunk)
  }
  // all, or those of a kind and a parent (undefined: the main thread's)
  const textsEnd = (l: Live, end?: { kind?: LiveKind; parent?: string; id?: string }) => {
    for (const [k, x] of l.texts ?? [])
      if (!end || (end.id ? k === end.id : (!end.kind || x.kind === end.kind) && x.parent === end.parent))
        (clearTimeout(x.timer), l.texts!.delete(k), (l.textsDone ??= new Set()).add(k))
  }
  // The agent's calls end with its turn or its process (one interrupted gets no result); shells run on, and so does a
  // call a running background task carries on (BgTask.tool: a codex terminal), its output session.taskOutput's.
  const bgCall = (l: Live, run: string) =>
    [...(l.tasks?.values() ?? [])].some((x) => x.task.status === 'running' && x.task.tool === run)
  const callsEnd = (l: Live) => {
    for (const run of [...(l.outs?.keys() ?? []), ...(l.files?.keys() ?? [])])
      if (!l.shells?.has(run) && !bgCall(l, run)) outEnd(l, run)
    textsEnd(l)
    l.textsDone = undefined
  }

  const api = {
    // A client subscribed to the chat (session.events): its open blocks go whole, past the reply, not at the next
    // LIVE_FULL_MS. Till then it drops their gains (store.ts): it joined mid-block.
    liveAgain(id: SessionId) {
      for (const x of lives.get(id)?.texts?.values() ?? []) ((x.fullAt = 0), (x.timer ??= setTimeout(x.send, LIVE_MS)))
    },

    async taskOutput(p: Params<'session.taskOutput'>) {
      must(p.session)
      const l = lives.get(p.session)
      const x = l?.tasks?.get(p.task),
        file = x ? x.out : l?.files?.get(p.task) // no task: a running call's
      if (!x && !file) throw new Error(`no task ${p.task} in session ${p.session}`)
      if (!file) {
        // no file: its call's output as it streamed (liveOut), redacted, while the task runs (a codex terminal)
        const o = x?.task.tool ? l?.outs?.get(x.task.tool) : undefined
        return { text: o?.buf ?? '', truncated: !!o?.cut }
      }
      // The path is the agent's: never duckdock's own files, also not through a link or a parent swapped for one.
      const own = new Error(`task ${p.task} output is one of duckdock's own files`)
      let fd: number, real: string
      try {
        real = realpathSync(file)
        if (mods().ownFile(real)) throw own
        fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) // a FIFO can't block us
      } catch (e) {
        if (e === own) throw e
        return { text: '', truncated: false } // not written yet, or cleaned up
      }
      try {
        const st = fstatSync(fd)
        let again: string, st2
        try {
          again = realpathSync(file)
          st2 = statSync(again)
        } catch {
          return { text: '', truncated: false }
        }
        if (mods().ownFile(again) || st2.dev !== st.dev || st2.ino !== st.ino) throw own
        if (!st.isFile()) throw new Error(`task ${p.task} output is not a file`)
        // A secret's length more is read before the tail, and the tail starts where no secret runs (lib/redact.ts): a
        // secret its start falls in is dropped whole, and the part of one begun before the read is in what is dropped.
        // An agent's is its transcript: a longer tail, shown as a chat (whole lines only, redacted once parsed). ponytail:
        // parsed again on every read; keep the chat by offset if a poll of a long transcript shows.
        const agent = x?.task.kind === 'agent',
          tail = agent ? AGENT_TAIL : TASK_TAIL
        const lines = settings.secretLines(l!.secrets)
        const more = Math.max(0, Math.min(Math.max(0, ...lines.map(([, v]) => Buffer.byteLength(v))), st.size - tail))
        const buf = Buffer.alloc(Math.min(st.size, tail + more))
        let n = 0
        for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, st.size - buf.length + n));) n += r
        // A cut tail may start mid-character: drop its continuation bytes.
        let i = 0
        if (st.size > buf.length) while (i < 3 && i < n && (buf[i]! & 0xc0) === 0x80) i++
        const bytes = buf.subarray(i, n)
        // stream: a character a running call has half written is left out, else it would hide a secret's start (settledText)
        const raw = x
          ? bytes.toString('utf8')
          : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: true })
        if (agent) {
          const chat = (await import('../../adapters/claude-import.ts')).agentChat(raw)
          return {
            text: capRedacted(chat, (s) => redact(s, l!.secrets), TASK_TAIL, 'tail'),
            truncated: st.size > tail || chat.length > TASK_TAIL,
          }
        }
        const at = safeAt(raw, lines, more > i ? buf.subarray(i, more).toString('utf8').length : 0, 'forward')
        if (!x)
          return {
            text: outputTail(redact(settledText(raw.slice(at), lines), l!.secrets)),
            truncated: st.size > OUTPUT_TAIL,
          }
        return { text: redact(raw.slice(at), l!.secrets), truncated: st.size > TASK_TAIL }
      } finally {
        closeSync(fd)
      }
    },

    async stopTask(p: Params<'session.stopTask'>) {
      liveSession(p.session)
      const l = lives.get(p.session)
      if (l?.tasks?.get(p.task)?.task.status !== 'running')
        throw new Error(`no running task ${p.task} in session ${p.session}`)
      const a = await l.adapter
      if (!a?.stopTask) throw new Error(`session ${p.session} cannot stop a task`)
      await a.stopTask(p.task)
      return {}
    },

    async mcpRestart(p: Params<'session.mcpRestart'>) {
      liveSession(p.session)
      const a = await lives.get(p.session)?.adapter
      if (!a?.mcpRestart) throw new Error(`session ${p.session} cannot restart an MCP server`)
      await a.mcpRestart(p.server)
      return {}
    },
  }
  // Stops each running background task of a chat (interrupt): one failed stop leaves the others to stop.
  async function stopTasks(id: SessionId) {
    const l = lives.get(id),
      running = [...(l?.tasks?.values() ?? [])].filter((x) => x.task.status === 'running')
    if (!running.length) return
    const a = await l!.adapter
    if (a?.stopTask) await Promise.allSettled(running.map((x) => a.stopTask!(x.task.id)))
  }
  return { api, liveOut, outEnd, liveText, textsEnd, bgCall, callsEnd, stopTasks }
}
