import { resolve } from 'node:path'

import type { AdapterEvent, AdapterStart } from '../protocol.ts'
import type { AcpNamedTool, AcpToolCall } from './acp.ts'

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
  type Approval = 'pending' | 'allowed' | 'refused'
  // told: named in an error already
  type Call = {
    files: Set<string>
    asks: boolean
    plan: boolean
    edit: boolean
    approval?: Approval
    tool?: AcpNamedTool
    told?: true
  }
  const open = new Map<string, Call>(),
    unasked = new Set<string>() // the files edited unasked and not told yet
  const own = (c: Call, files: Set<string>, isOwn: (file: string) => boolean) =>
    c.plan && files.size > 0 && [...files].every(isOwn)
  return {
    unwrapped(callId: string) {
      const tool = open.get(callId)?.tool
      return tool?.unwrapped ? tool : undefined
    },
    approval(callId: string, state: Approval) {
      const c = open.get(callId)
      if (c) c.approval = state
    },
    // A file an asked edit changes and its input does not name, so the human would not see it; undefined: none.
    hidden(c: Omit<AcpToolCall, 'sessionUpdate'>, input: unknown, cwd: string) {
      const shown = rules.path(input)
      const diffs = (c.content ?? []).flatMap((x) => (x.type === 'diff' ? [x.path ?? 'another file'] : []))
      const other = [...(c.locations ?? []).map((l) => l.path), ...diffs].find(
        (f) => !shown || resolve(cwd, f) !== resolve(cwd, shown),
      )
      return other === undefined ? undefined : `names ${shown ?? 'no file'} and changes ${other}`
    },
    // An update of a call. edit: it says that it is one. now: whether an edit that begins must ask, in plan mode or not.
    call(
      u: Omit<AcpToolCall, 'sessionUpdate'>,
      tool: AcpNamedTool | undefined,
      edit: boolean,
      now: { asks: boolean; plan: boolean },
    ) {
      const c: Call = open.get(u.toolCallId) ?? { files: new Set(), ...now, edit: false }
      open.set(u.toolCallId, c)
      if (tool && (!c.tool?.unwrapped || tool.unwrapped)) c.tool = tool
      const diffs = (u.content ?? []).filter((x) => x.type === 'diff')
      c.edit ||= edit || diffs.length > 0
      const named = [
        rules.path(tool?.input ?? u.rawInput),
        ...(u.locations ?? []).map((l) => l.path),
        ...diffs.map((d) => d.path),
      ]
      for (const f of named) if (f) c.files.add(f)
    },
    // A call's result; true: an edit ran unasked, or though it was refused, so the turn must stop.
    ended(e: Extract<AdapterEvent, { type: 'tool_result' }>, isOwn: (file: string) => boolean): boolean {
      const c = open.get(e.id)
      open.delete(e.id)
      if (!c?.asks || !c.edit || c.told || e.isError || c.approval === 'allowed' || own(c, c.files, isOwn)) return false
      for (const f of c.files.size ? c.files : ['a file']) unasked.add(f)
      return true
    },
    // The files to tell of: those edited unasked, with those of the edits still open, as a cancelled one sends no result
    // but may have run (grok 1.0.97, tried).
    tell(isOwn: (file: string) => boolean): string[] {
      const files = new Set(unasked)
      if (unasked.size)
        for (const c of open.values())
          if (c.asks && c.edit && c.files.size && !c.told && !c.approval && !own(c, c.files, isOwn)) {
            c.told = true
            for (const f of c.files) files.add(f)
          }
      unasked.clear()
      return [...files]
    },
    clear() {
      open.clear()
      unasked.clear()
    },
  }
}
