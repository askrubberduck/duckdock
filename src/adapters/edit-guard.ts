import { resolve } from 'node:path'

import type { AdapterEvent, AdapterStart } from '../protocol.ts'
import type { AcpToolCall } from './acp.ts'

// What an agent that asks before each edit says of its edits (AcpHooks.edits). path: the file an edit's input names,
// which the human is shown; own: a file of its own that it writes unasked in plan mode.
export interface EditRules {
  path: (input: unknown) => string | undefined
  own: (file: string, sessionId: string, o: AdapterStart) => boolean
}

// A chat's edits against its asks: catches an agent that stops asking (its own settings, a new version), not one that lies
// about the file it was allowed to edit. It grants nothing. A call keeps what held as it began: a turn or plan mode may end
// before its result.
export function editGuard(rules: EditRules) {
  type Call = { files: string[]; plan: boolean; told?: true } // told: named in a turn's error
  const open = new Map<string, Call | null>(), // the edit calls shown and not ended; null: one that need not ask
    asked = new Set<string>(), // the calls it asked for
    unasked = new Set<string>() // the files edited unasked in this turn
  return {
    ask: (callId: string) => void asked.add(callId),
    // A file an asked edit changes and its input does not name, so the human would not see it; undefined: none.
    hidden(c: Omit<AcpToolCall, 'sessionUpdate'>, cwd: string) {
      const shown = rules.path(c.rawInput)
      const diffs = (c.content ?? []).flatMap((x) => (x.type === 'diff' ? [x.path ?? 'another file'] : []))
      const other = [...(c.locations ?? []).map((l) => l.path), ...diffs].find(
        (f) => !shown || resolve(cwd, f) !== resolve(cwd, shown),
      )
      return other === undefined ? undefined : `names ${shown ?? 'no file'} and changes ${other}`
    },
    // Reads an event; true: an edit ran unasked, so the turn must stop. now: whether an edit that begins must ask, in plan
    // mode or not; own: whether a file is the agent's own.
    saw(e: AdapterEvent, now: { asks: boolean; plan: boolean }, own: (file: string) => boolean): boolean {
      if (e.type === 'tool_call' && e.kind === 'edit') {
        const named = rules.path(e.input) // its first update may name the file only in its input
        const files = [...(e.locations ?? []).map((l) => l.path), ...(named ? [named] : [])]
        const was = open.get(e.id) // shown before: a late update may show it again
        if (was) was.files.push(...files)
        else if (was === undefined) open.set(e.id, now.asks ? { files, plan: now.plan } : null)
      }
      if (e.type !== 'tool_result') return false
      const began = open.get(e.id)
      const c = began !== undefined ? began : e.diff?.length && now.asks ? { files: [], plan: now.plan } : null
      const wasAsked = asked.delete(e.id)
      open.delete(e.id)
      if (!c || c.told || wasAsked || e.isError) return false
      const files = [...new Set([...c.files, ...(e.diff ?? []).map((d) => d.path)])]
      if (c.plan && files.length && files.every(own)) return false
      for (const f of files.length ? files : ['a file']) unasked.add(f)
      return true
    },
    // The turn's end: the files edited unasked in it, with those of the edits still open then, as a cancelled one sends
    // no result but may have run (grok 1.0.97, tried).
    end(): string[] {
      const files = new Set(unasked)
      if (unasked.size)
        for (const [id, c] of open)
          if (c && !asked.has(id)) {
            c.told = true
            for (const f of c.files) files.add(f)
          }
      unasked.clear()
      return [...files]
    },
  }
}
