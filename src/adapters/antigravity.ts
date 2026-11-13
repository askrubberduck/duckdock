import { capDiff, unified } from '../diff.ts'
import { AGY_EVENTS, agyEvent, agyPeek, type AgyEvent } from '../external-schema.ts'
import { exitOf, killGroup, lines } from '../hostd/proc.ts'
import {
  kindOf,
  type AdapterEvent,
  type AdapterFactory,
  type AdapterStart,
  type ListModels,
  type Location,
  type ModelInfo,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { AgentImport } from './import.ts'

// Google Antigravity's CLI (agy) in print mode over stream-json: one long-lived process runs a turn per stdin line.
// It cannot ask for approval headless: an "ask" chat runs without --dangerously-skip-permissions, so agy denies on its
// own what its settings.json does not allow, and the result's denied_actions become an error event.
// -p= goes last: -p takes the next argument as its prompt otherwise.
export const agyArgs = (o: Pick<AdapterStart, 'binary' | 'permission' | 'model' | 'effort' | 'resume'>) => [
  o.binary ?? 'agy',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  ...(o.permission === 'bypass' ? ['--dangerously-skip-permissions'] : []),
  ...(o.model ? ['--model', o.model] : []),
  ...(o.effort ? ['--effort', o.effort] : []),
  ...(o.resume ? ['--conversation', o.resume] : []),
  '-p=',
]

// text: an agent_response's streamed deltas by step index; tools: tool steps shown ACTIVE; said: the turn has text.
export const newAgyState = () => ({ text: new Map<number, string>(), tools: new Set<number>(), said: false })
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v))

// The files a step names: its parameters' path-like strings (Path, AbsolutePath, TargetFile, …).
const locationsOf = (params: Record<string, unknown>): Location[] =>
  Object.entries(params).flatMap(([k, v]) =>
    /(path|file)$/i.test(k) && typeof v === 'string' && v ? [{ path: v }] : [],
  )

// The event parsed (a bad one throws); null: an event duckdock does not read, or no event at all.
const agyOf = (m: unknown): AgyEvent | null =>
  AGY_EVENTS.has(agyPeek.safeParse(m).data?.event) ? parse(agyEvent, m, 'agy event') : null
export function mapAgyEvent(m: unknown, st: ReturnType<typeof newAgyState>): AdapterEvent[] {
  const e = agyOf(m)
  return e ? mapAgy(e, st) : []
}
function mapAgy(m: AgyEvent, st: ReturnType<typeof newAgyState>): AdapterEvent[] {
  if (m.event === 'step_update') {
    const s = m.step_update,
      i: number = s.step_index,
      done = s.state !== 'ACTIVE'
    // A queued line's turn (a send while one ran) begins here; hostd opened the first already.
    if (s.step_type === 'user_input') return done ? [{ type: 'turn_started' }] : []
    if (s.step_type === 'agent_response') {
      const text = (st.text.get(i) ?? '') + (s.text_delta ?? '')
      if (!done) return (st.text.set(i, text), [])
      st.text.delete(i)
      return text.trim() ? ((st.said = true), [{ type: 'assistant_text', text: text.trimEnd() }]) : []
    }
    if (s.step_type !== 'tool') return []
    const info = s.tool_info ?? {},
      id = `${s.conversation_id}:${i}`,
      name: string = info.name ?? s.tool_name ?? 'tool',
      input = info.parameters ?? {}
    const locations = locationsOf(input)
    const kind = kindOf(name),
      call: AdapterEvent = { type: 'tool_call', id, name, input, kind, ...(locations.length && { locations }) }
    if (!done) return st.tools.has(i) ? [] : (st.tools.add(i), [call])
    // A diff only when the output holds one. agy's edit_file and write_file report only their file (no output, no
    // content; live, its ACTIVE comes some 30 ms before the write, too close to read the file's before reliably), so
    // their rows show the file without lines.
    const output = str(info.output),
      isError = s.state !== 'DONE'
    const diff = !isError && /^@@ -\d/m.test(output) ? capDiff(unified(output, locations[0]?.path)) : {}
    const result: AdapterEvent = { type: 'tool_result', id, output, isError, ...diff }
    return st.tools.delete(i) ? [result] : [call, result]
  }
  if (m.event !== 'result') return []
  const r = m.result,
    said = st.said
  st.said = false
  const denied = (r.denied_actions ?? []).map((d) => d.display_name || d.action || '')
  return [
    ...(!said && r.response?.trim() ? [{ type: 'assistant_text' as const, text: r.response.trimEnd() }] : []),
    ...(r.status !== 'SUCCESS'
      ? [{ type: 'error' as const, message: `antigravity: ${str(r.error) || r.status || 'turn failed'}` }]
      : []),
    ...(denied.length
      ? [
          {
            type: 'error' as const,
            message: `antigravity denied ${denied.join(', ')}: agy cannot ask for approval; allow it under permissions.allow in agy's settings.json, or use a bypass chat`,
          },
        ]
      : []),
    { type: 'turn_complete' },
  ]
}

// `agy models`: "id\tName" lines (after a "Fetching…" line on stderr). The effort is part of the id.
const agyModels = (out: string): ModelInfo[] =>
  out.split('\n').flatMap((l) => {
    const [id, name] = l.split('\t')
    return id?.trim() && name?.trim() ? [{ id: id.trim(), name: name.trim(), efforts: [] }] : []
  })

export const listModels: ListModels = async (o) => {
  const p = Bun.spawn([o.binary ?? 'agy', 'models'], {
    cwd: o.cwd,
    env: { ...process.env, ...o.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0) throw new Error(err.trim().split('\n').at(-1) || `agy models exited with ${code}`)
  return { models: agyModels(out) }
}

// ponytail: no project prompt (instructions) nor duckdock's MCP server: agy takes neither on its command line.
export const antigravity: AdapterFactory = async (opts) => {
  let { model, effort } = opts
  let conversation = opts.resume ?? null
  let proc: { p: Bun.Subprocess<'pipe', 'pipe', 'pipe'>; killed: boolean } | null = null
  let running = 0 // lines sent whose result has not come
  let restart = false // configure changed a flag: the next idle send starts a new process
  let queue = Promise.resolve()
  let stopped = false
  let epoch = 0 // sends queued before an interrupt or stop are dropped
  // The written line's turn: a queued send waits for its result (or an interrupt, exit, stop) before its checkpoint.
  let turn = Promise.resolve(),
    endTurn = () => {}
  // The written line's send, settled by agy's first event after it (its user_input step): a turn that ends first
  // (an interrupt, exit or stop) rejects it. A written line alone proves nothing: Bun reports no broken pipe.
  let heard: PromiseWithResolvers<void> | null = null

  function start() {
    const p = Bun.spawn(agyArgs({ ...opts, model, effort, resume: conversation ?? undefined }), {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: !!opts.spawned,
    })
    const me = { p, killed: false }
    const gone = opts.spawned?.(p.pid)
    const st = newAgyState()
    let inited = false,
      errTail = ''
    void (async () => {
      const dec = new TextDecoder()
      for await (const c of p.stderr) errTail = (errTail + dec.decode(c, { stream: true })).slice(-2000)
    })()
    const read = (async () => {
      for await (const line of lines(p.stdout)) {
        if (!line.trim() || me.killed) continue
        let raw: unknown, m: AgyEvent | null
        try {
          raw = JSON.parse(line)
        } catch {
          continue // not an event: agy's own chatter
        }
        try {
          m = agyOf(raw)
        } catch (e) {
          opts.emit({ type: 'error', message: `antigravity: ${(e as Error).message}` })
          // A result not of its shape still ends its turn, so a queued send never waits on it.
          if (agyPeek.safeParse(raw).data?.event === 'result')
            ((running = Math.max(0, running - 1)),
              (st.said = false),
              endTurn(),
              opts.emit({ type: 'turn_complete', ...(model && { model }) }))
          continue
        }
        if (!m) continue
        if (m.event !== 'init') (heard?.resolve(), (heard = null))
        if (m.event === 'init') ((inited = true), (conversation = m.conversation_id ?? conversation))
        if (m.event === 'result') ((running = Math.max(0, running - 1)), endTurn())
        for (const e of mapAgy(m, st)) opts.emit(e.type === 'turn_complete' && model ? { ...e, model } : e)
      }
    })()
    // its last events first: the reader hands lines over a microtask at a time, the exit may land between them (a
    // grandchild holding stdout open waits a second at most)
    void exitOf(p).then(async (code) => {
      await Promise.race([read.catch(() => {}), Bun.sleep(1000)])
      gone?.()
      if (proc === me) proc = null
      if (me.killed || stopped) return
      running = 0
      endTurn()
      const why = errTail.trim().split('\n').at(-1)
      opts.emit({
        type: 'exit',
        message: `agy exited${code === null ? '' : ` with ${code}`}${why ? `: ${why}` : ''}`,
        ...(opts.resume && !inited && { resume: true as const }),
      })
    })
    return me
  }
  function kill(me: NonNullable<typeof proc>) {
    me.killed = true
    killGroup(me.p.pid, 'SIGTERM', () => me.p.kill())
  }

  proc = start()
  return {
    get agentSessionId() {
      return conversation
    },
    send(text, images) {
      if (images?.length)
        opts.emit({ type: 'error', message: 'antigravity: images are not sent; agy takes text only here' })
      if (restart && !running && proc) (kill(proc), (proc = null), (restart = false))
      running++
      const e = epoch
      // No pre-tool hook: the start checkpoint precedes the whole turn.
      const live = () => e === epoch && !stopped
      const took = Promise.withResolvers<void>()
      took.promise.catch(() => {}) // the caller's to observe; reported as events too
      queue = queue
        .then(() => turn)
        .then(() => (live() ? opts.beforeTool() : undefined))
        .then(() => {
          if (!live()) return took.reject(new Error('antigravity: interrupted before agy took the text'))
          proc ??= start()
          turn = new Promise(
            (r) =>
              (endTurn = () => {
                r()
                heard?.reject(new Error('antigravity: the turn ended before agy took the text'))
                heard = null
              }),
          )
          heard = took
          void proc.p.stdin.write(JSON.stringify({ event: 'user', message: { role: 'user', content: text } }) + '\n')
          void proc.p.stdin.flush()
        })
        .catch((err) => {
          took.reject(err)
          // No result will follow a line that was not written.
          endTurn()
          if (!live()) return
          running = Math.max(0, running - 1)
          opts.emit({ type: 'error', message: `antigravity: ${err.message}` })
          opts.emit({ type: 'turn_complete', ...(model && { model }) })
        })
      return took.promise
    },
    // ponytail: agy has no interrupt over stream-json; the process is killed and the next send resumes the
    // conversation (--conversation) in a new one. Queued lines go with it, and sends still waiting on their checkpoint.
    async interrupt() {
      epoch++
      const me = proc
      if (!running) return
      running = 0
      // A send in the wait queues behind this turn's turn_complete, so hostd opens its turn after the idle; then it
      // starts a fresh agy (proc cleared), not this dying one.
      const end = endTurn,
        held = Promise.withResolvers<void>()
      turn = held.promise
      endTurn = () => {}
      end()
      if (me) {
        kill(me)
        if (proc === me) proc = null
        await exitOf(me.p)
      }
      opts.emit({ type: 'turn_complete', ...(model && { model }) })
      held.resolve()
    },
    approve() {}, // never asks
    async configure(c) {
      ;({ model, effort } = c)
      restart = true
    },
    async stop() {
      stopped = true
      endTurn()
      if (!proc) return
      kill(proc)
      await exitOf(proc.p)
    },
  }
}

// agy has no API for its conversations (import.ts): none to read or list, and no way to name one.
export const importer: AgentImport = { session: null, rename: null }
