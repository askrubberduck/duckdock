import { statSync } from 'node:fs'

import { chatNames, fileTagsIn, liveIn, REFS_HEAD, taggable, tagsIn, type Session } from '../protocol.ts'
import { unfence } from './handoff.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'

const SNAPSHOT_TEXT = 1_000
const SNAPSHOT_MAX = 20 // snapshots a message gets; the tags after them stay plain text

// A message's tags as the feed reads them (tagsIn, chatNames), and @<path> of a file of the sender's workspace: each
// one's snapshot, fenced as untrusted input. A tag that names nothing stays plain text.
export function createReferences({ db, redact, mcp }: Deps, mods: () => Ctx) {
  const snapshot = async (s: Session, text: string) => {
    const project = s.workspace.projectId
    const local = db.list().filter((x) => liveIn(x, project) && x.id !== s.id)
    const remote = mods().boardRemote(project)
    const names = chatNames([...remote, ...local]) // a local chat's name wins
    const out: Promise<string | null>[] = []
    for (const t of tagsIn(text, names).slice(0, SNAPSHOT_MAX)) {
      if (t.kind === 'ticket') out.push(ticket(project, t.ref))
      else if (t.kind === 'chat') {
        const c = local.find((x) => x.id === t.ref)
        if (c) out.push(chat(s, c))
        else {
          const r = remote.find((x) => x.id === t.ref)!
          const tag = `@${r.handle ?? r.id}`
          out.push(Promise.resolve(`Chat ${tag} ${r.title} [${r.id}] on host ${r.host}\nAsk it with feed_post ${tag}.`))
        }
      }
    }
    for (const path of fileTagsIn(text, names).slice(0, SNAPSHOT_MAX - out.length))
      out.push(Promise.resolve(file(s, path)))
    return (await Promise.all(out)).filter((x) => x !== null)
  }
  const ticket = async (project: Session['workspace']['projectId'], key: string) => {
    let t
    try {
      t = await mcp?.get?.(project, key)
    } catch {}
    return t ? `Ticket ${key}: ${t.ticket.title}. Read it with ticket_get.\n${t.body}` : null
  }
  const chat = async (s: Session, c: Session) => {
    const stat = await mods()
      .workspaceDiff({ id: c.workspace.id })
      .then(
        (d) => d.stat,
        () => null,
      )
    const diff = stat
      ? `${stat.length} files changed, +${stat.reduce((n, x) => n + x.added, 0)} -${stat.reduce((n, x) => n + x.removed, 0)}`
      : 'diff unavailable'
    const tag = `@${c.handle ?? c.id}`
    return [
      `Chat ${tag} ${c.title} [${c.id}] in ${c.workspace.label ?? c.workspace.name} (${c.status})`,
      `Branch: ${c.workspace.branch ?? 'none'}. ${diff}`,
      `Read it with session_read ${c.id}${taggable(c, s.workspace.projectId) ? `; ask it with feed_post ${tag}` : ''}.`,
      mods().peerResult(c.id, s.id),
    ]
      .filter(Boolean)
      .join('\n')
  }
  const file = (s: Session, path: string) => {
    try {
      const { real } = mods().fileIn(s.workspace, path)
      return statSync(real).isFile() ? `File ${path}: ${real}` : null
    } catch {
      return null
    }
  }
  // Redacted before the cut, so a secret cut in two never shows a half.
  const refsText = async (s: Session, text: string) => {
    const secrets = mods().liveSecrets(s.id)
    const found = (await snapshot(s, text)).map((x) =>
      unfence(capRedacted(x, (v) => redact(v, secrets), SNAPSHOT_TEXT, 'head')),
    )
    return found.length ? `${REFS_HEAD}\n<duckdock-message>\n${found.join('\n\n')}\n</duckdock-message>` : ''
  }
  return { refsText }
}
