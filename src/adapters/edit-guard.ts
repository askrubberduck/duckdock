import { resolve } from 'node:path'

import type { AdapterEvent, AdapterStart } from '../protocol.ts'
import type { AcpToolCall } from './acp.ts'

// What an agent that asks before each edit says of its edits (AcpHooks.edits). path: the file an edit's input names,
// which the human is shown; own: a file of its own that it writes unasked in plan mode.
export interface EditRules {
  path: (input: unknown) => string | undefined
  own: (file: string, sessionId: string, o: AdapterStart) => boolean
}

// A chat's edits against its asks: an agent's own settings may let it edit unasked. It grants nothing.
export function editGuard(rules: EditRules) {
  const open = new Map<string, string[]>(), // the edit calls shown and not ended: the files each names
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
    // Reads an event; true: an edit ran unasked, so the turn must stop.
    saw(e: AdapterEvent, own: (file: string) => boolean): boolean {
      if (e.type === 'tool_call' && e.kind === 'edit') {
        const named = rules.path(e.input) // its first update may name the file only in its input
        open.set(e.id, [...(e.locations ?? []).map((l) => l.path), ...(named ? [named] : [])])
      }
      if (e.type !== 'tool_result') return false
      const files = [...new Set([...(open.get(e.id) ?? []), ...(e.diff ?? []).map((d) => d.path)])]
      const ran = (open.has(e.id) || !!e.diff?.length) && !asked.has(e.id) && !e.isError
      open.delete(e.id)
      asked.delete(e.id)
      if (!ran || (files.length && files.every(own))) return false
      for (const f of files.length ? files : ['a file']) unasked.add(f)
      return true
    },
    // The turn's end: the files edited unasked in it, with those of the edits still open then, as a cancelled one sends
    // no result but may have run (grok 1.0.97, tried).
    end(): string[] {
      const rest = unasked.size ? [...open].flatMap(([id, fs]) => (asked.has(id) ? [] : fs)) : []
      const files = [...new Set([...unasked, ...rest])]
      for (const x of [open, asked, unasked]) x.clear()
      return files
    },
  }
}
