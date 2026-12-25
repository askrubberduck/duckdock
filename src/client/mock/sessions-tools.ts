// What a chat does besides its turns: shell, compact, tasks, interrupt, and the reads of its events.

import { AGENT_TRAITS, compactCheck, compactText, remoteCheck } from '../../agents.ts'
import { midTurn, runningBg, SEARCH_BEST, SEARCH_PAGE, settled, snippetOf, liveEvents } from '../../protocol.ts'
import type { BgTask, MessageHit, Session } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { type Core, type Later, notReleased } from './sessions-core.ts'
import type { Queue } from './sessions-queue.ts'
import type { Send } from './sessions-send.ts'
import type { Turns } from './sessions-turns.ts'

export function createTools(cx: Deps, mods: () => Ctx, c: Core, q: Queue, t: Turns, s: Send, later: Later) {
  const { hosts, emit } = cx
  const { log, turns, timers, find, row } = c
  const { pauseQueue } = q
  const { modelNow } = t
  const { dismissProposal } = s
  const { push, play } = later
  const shells = new Map<string, (() => void)[]>() // session -> running "sleep" shells' ends
  // Stops these tasks of a chat (session.stopTask, session.interrupt) and counts its background work again.
  const stop = (s: Session, xs: BgTask[]) => {
    for (const x of xs) Object.assign(x, { status: 'stopped', endedAt: Date.now() })
    s.bg = runningBg(s.tasks) || undefined
  }
  const api = {
    // Echoes the command; "false…" fails, "sleep…" runs until session.interrupt, printing "tick n" every 300 ms.
    'session.shell': (host, p) => {
      const { s } = find(host, p.session)
      notReleased(s)
      if (!p.command.trim()) throw new Error('command must be a non-empty string')
      const id = Math.random().toString(16).slice(2, 10)
      push(host, s.id, { type: 'shell', id, command: p.command })
      const end = () =>
        push(host, s.id, {
          type: 'shell_end',
          id,
          output: `[mock] ${p.command}\nline 2\nline 3`,
          exitCode: p.command.startsWith('false') ? 1 : 0,
        })
      if (p.command.startsWith('sleep')) {
        let n = 0
        const tick = setInterval(
          () =>
            emit({
              type: 'output',
              host,
              session: s.id,
              id,
              tail: Array.from({ length: ++n }, (_, i) => `tick ${i + 1}`)
                .slice(-10)
                .join('\n'),
            }),
          300,
        )
        shells.set(s.id, [
          ...(shells.get(s.id) ?? []),
          () => (clearInterval(tick), push(host, s.id, { type: 'shell_end', id, output: '', exitCode: null })),
        ])
      } else setTimeout(end, 500)
      return { id }
    },
    'session.remote': (host, p) => {
      const { s } = find(host, p.session)
      remoteCheck(s.agent, p, !!s.agentOpen)
      if (p.on) s.remote = `https://claude.ai/code/cse_mock${s.id}`
      else delete s.remote
      emit(row(host, s))
      return s
    },
    'session.compact': (host, p) => {
      const { s } = find(host, p.session)
      compactCheck(s.agent, p)
      if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
      if (!s.context) throw new Error(`session ${s.id} has no context to compact yet`)
      const n = (turns.get(s.id) ?? 0) + 1
      turns.set(s.id, n)
      play(host, s.id, [
        [0, { type: 'user', text: compactText(p.note) }],
        [0, { type: 'status', status: 'working' }],
        [0, { type: 'turn_start', turn: n }],
        [1200, { type: 'turn_end', turn: n, costUsd: 0.05, model: modelNow(host, s.id) }],
        [0, { type: 'status', status: 'idle' }],
      ])
      setTimeout(
        () => ((s.context = { ...s.context!, used: Math.round(s.context!.window * 0.04) }), emit(row(host, s))),
        1250,
      )
      return {}
    },
    'session.commands': (host, p) => {
      const { s } = find(host, p.session)
      if (!AGENT_TRAITS[s.agent].commands || s.status === 'released') return { commands: [] }
      return {
        commands: [
          { name: 'review', description: 'Review the current changes', argumentHint: '[pr]' },
          { name: 'init', description: 'Write an AGENTS.md for this repository' },
          { name: 'compact', description: 'Clear history but keep a summary in context' },
        ],
      }
    },
    'session.taskOutput': (host, p) => {
      const x = find(host, p.session).s.tasks?.find((x) => x.id === p.task)
      if (!x) throw new Error(`no task ${p.task} in session ${p.session}`)
      const n = Math.floor((Date.now() - x.startedAt) / 1000)
      const text =
        x.kind === 'agent'
          ? 'Reading src/log.ts\nGrep: "email" in src/\n3 matches; checking each'
          : x.status === 'running'
            ? Array.from(
                { length: 30 },
                (_, i) =>
                  `[dev] ${new Date(Date.now() - (30 - i) * 1000).toISOString().slice(11, 19)} GET /health 200 ${(n % 7) + (i % 5)}ms`,
              ).join('\n')
            : 'bun test v1.3.0\n\n 42 pass\n 0 fail\nRan 42 tests across 9 files. [1.2s]'
      return { text, truncated: x.status === 'running' }
    },
    'session.dump': (_, p) => ({ path: `/tmp/event-${p.session}-${p.seq}.txt` }),
    'session.stopTask': (host, p) => {
      const { s } = find(host, p.session),
        x = s.tasks?.find((x) => x.id === p.task)
      if (x?.status !== 'running') throw new Error(`no running task ${p.task} in session ${p.session}`)
      stop(s, [x])
      emit(row(host, s))
      return {}
    },
    // As hostd: any name goes to the running agent; here the server comes up.
    'session.mcpRestart': (host, p) => {
      const { s } = find(host, p.session)
      s.mcp = s.mcp?.filter((x) => x.name !== p.server)
      if (!s.mcp?.length) delete s.mcp
      emit(row(host, s))
      return {}
    },
    'session.interrupt': (host, p) => {
      const { s } = find(host, p.session)
      shells.get(s.id)?.forEach((f) => f())
      shells.delete(s.id)
      pauseQueue(host, s) // first: the idle it brings drains nothing
      dismissProposal(host, s)
      const running = s.tasks?.filter((x) => x.status === 'running') ?? []
      if (running.length || s.bg) {
        stop(s, running)
        emit(row(host, s))
      }
      if (midTurn(s.status)) {
        timers.get(p.session)?.forEach(clearTimeout)
        // what it asks is the human's decline, as hostd's
        if (s.approval) push(host, p.session, { type: 'approval_resolved', id: s.approval.id, decision: 'deny' })
        if (s.question) push(host, p.session, { type: 'answered', id: s.question.id, answers: null })
        push(host, p.session, { type: 'error', message: 'interrupted by user' })
        push(host, p.session, { type: 'turn_end', turn: turns.get(p.session) ?? 0 })
        push(host, p.session, { type: 'status', status: 'idle' })
      }
      return {}
    },
    'session.events': (host, p) => {
      find(host, p.session)
      const evs = (log.get(p.session) ?? []).filter((e) => e.seq > p.since && (p.before == null || e.seq < p.before))
      return p.limit ? evs.slice(-p.limit) : evs
    },
    // hostd's (chat-search.ts): the same messages and order; every word as a substring.
    'session.search': (host, p) => {
      const ws = p.q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
      const hits = (hosts.find((h) => h.name === host)?.sessions ?? []).flatMap((s) =>
        liveEvents(log.get(s.id) ?? []).flatMap((e): MessageHit[] => {
          if (!((e.type === 'user' && !e.relay) || (e.type === 'assistant_text' && !e.parent))) return []
          const low = e.text.toLowerCase()
          if (!ws.length || !ws.every((w) => low.includes(w))) return []
          return [
            {
              session: s.id,
              seq: e.seq,
              ts: e.ts,
              role: e.type === 'user' ? 'user' : 'agent',
              snippet: snippetOf(e.text, p.q),
            },
          ]
        }),
      )
      const down = (a: MessageHit, b: MessageHit) =>
        b.ts - a.ts || (b.session > a.session ? 1 : b.session < a.session ? -1 : 0) || b.seq - a.seq
      const below = (h: MessageHit) => !p.after || down(h, { ...p.after, role: 'user', snippet: '' }) > 0
      return p.mode === 'best'
        ? { hits: hits.sort(down).slice(0, SEARCH_BEST), total: hits.length }
        : { hits: hits.sort(down).filter(below).slice(0, SEARCH_PAGE), total: hits.length }
    },
  } satisfies Partial<Handlers>
  return { api }
}
