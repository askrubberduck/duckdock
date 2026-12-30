import { defaultNamed } from '../../lib/ducks.ts'
import { capRedacted } from '../../lib/redact.ts'
import { type AgentEvent, type SessionId, titleOf } from '../../protocol.ts'
import { human } from '../approval-review.ts'
import type { Ctx, Deps } from './sessions.ts'

// Mutable for tests.
export const titling = {
  timeoutMs: 20_000,
  title: async (o: Parameters<typeof import('../../adapters/codex-title.ts').codexTitle>[0]) =>
    (await import('../../adapters/codex-title.ts')).codexTitle(o),
}
const slugOf = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 5)
    .join('-')
    .slice(0, 40)
    .replace(/-+$/, '')
    .replace(/^[^a-z]*$/, '')

export const ordinaryTitleMessage = (e: AgentEvent): e is Extract<AgentEvent, { type: 'user' }> =>
  e.type === 'user' && human(e) && !e.text.startsWith('/') && !!e.text.trim()

export function createSessionTitles(cx: Deps, mods: () => Ctx) {
  const { db, settings, must, redact, broadcast } = cx
  const pending = new Map<SessionId, AbortController>()

  function cancelTitle(id: SessionId) {
    pending.get(id)?.abort()
    pending.delete(id)
  }

  // A defaultNamed workspace without a label takes its first titled chat's title.
  function retitle(id: SessionId, title: string, labelWorkspace = true) {
    db.setTitle(id, title)
    const w = must(id).workspace
    if (!labelWorkspace || w.label || !defaultNamed(w)) return broadcast('session', must(id))
    db.setLabel(w.id, title)
    mods().wsChanged(w.id)
  }

  // Asks for a short title for the chat titled was from text (redacted); applied only while the chat still has was
  // and no rename came meanwhile. A workspace label taken from was follows, and so does its branch (renameBranch).
  // Failures are only logged.
  function autoTitle(id: SessionId, text: string, was: string) {
    cancelTitle(id)
    const ac = new AbortController()
    pending.set(id, ac)
    const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(titling.timeoutMs)])
    let secrets: Record<string, string> = {}
    void (async () => {
      const o = settings.listEnv('codex') // host layers only
      secrets = o.secrets
      const reply = redact(await titling.title({ text, env: o.env, binary: o.binary, signal }), secrets)
      const title = reply.title
        .replace(/\s+/g, ' ')
        .replace(/^[\s"'`*«»“”„]+|[\s"'`*«»“”„.!?:;,…]+$/g, '')
        .slice(0, 60)
      const slug = reply.branch.replace(/^[\s"'`*]+|[\s"'`*.]+$/g, '')
      const s = db.get(id)
      if (signal.aborted || !title || s?.title !== was) return
      db.setTitle(id, title)
      if (s.workspace.label !== was) return broadcast('session', must(id))
      db.setLabel(s.workspace.id, title)
      mods().wsChanged(s.workspace.id)
      if (slug.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+){1,4}$/.test(slug))
        await mods().renameBranch(s.workspace.id, slug)
    })()
      .catch((e) => {
        if (!ac.signal.aborted)
          console.warn(
            `duckdock hostd: auto title for ${id}: ${capRedacted(String((e as Error)?.message ?? e), (x) => redact(x, secrets), 2000, 'head')}`,
          )
      })
      .finally(() => {
        if (pending.get(id) === ac) pending.delete(id)
      })
  }

  function firstTitle(id: SessionId, text: string, secrets?: Record<string, string>, labelWorkspace = true) {
    const safe = redact(text, secrets)
    const title = titleOf(safe)
    if (!title) return
    retitle(id, title, labelWorkspace)
    if (text.trim().split(/\s+/).length > 5) autoTitle(id, safe, title)
  }

  function hasOrdinaryMessage(id: SessionId, before: number) {
    let event = db.lastEvent(id, 'user', before)
    while (event) {
      const { seq } = event
      if (ordinaryTitleMessage(event)) return true
      event = db.lastEvent(id, 'user', seq)
    }
    return false
  }

  // The agent's own name for the chat: it retitles the chat and, as autoTitle's does, the workspace label taken from the
  // old title and a fresh duck worktree's placeholder branch (its slug from the title). Ignored while a rename in
  // duckdock has not reached the agent (nameAgent); its echo is the chat's title already.
  function agentTitle(id: SessionId, t: string, secrets?: Record<string, string>) {
    const s = must(id)
    const title = titleOf(redact(t, secrets))
    // a factory chat keeps hostd's title, which names its item and role
    if (db.renamed(id) || s.kind !== 'chat' || !title) return
    cancelTitle(id)
    if (title === titleOf(s.title)) return // the echo of a rename's longer name
    db.setTitle(id, title)
    if (s.workspace.label !== s.title) return broadcast('session', must(id))
    db.setLabel(s.workspace.id, title)
    mods().wsChanged(s.workspace.id)
    const slug = slugOf(title)
    if (slug)
      mods()
        .renameBranch(s.workspace.id, slug)
        .catch((e) =>
          console.warn(
            `duckdock hostd: branch rename for ${id}: ${redact(String((e as Error)?.message ?? e), secrets)}`,
          ),
        )
  }
  return {
    agentTitle,
    cancelTitle,
    firstTitle,
    hasOrdinaryMessage,
    retitle,
    stopTitles() {
      for (const id of pending.keys()) cancelTitle(id)
    },
  }
}
