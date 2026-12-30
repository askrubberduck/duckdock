// The @ and # completion of the feed's and the chats' composers: the word at the caret as tagsIn (and hostd's file tag,
// hostd/sessions/refs.ts) reads it, and what it may name. A pick is plain text: the word becomes its insert and a space.
import { useEffect } from 'react'

import { t } from '../../i18n/index.ts'
import {
  chatNames,
  fileTagsIn,
  callsBots,
  refNames,
  refsIn,
  type BoardChat,
  type MessageRef,
  type ProjectId,
  type Session,
  type SessionId,
  type WorkspaceId,
} from '../../protocol.ts'
import { callable, type Callable, calledAt } from '../bots/helpers.ts'
import { duckLabel } from '../ducks.ts'
import { peekTickets, readHost, readKey, scope, useDomainValue } from '../scope.ts'
import { state } from '../store.ts'
import type { Client } from '../types.ts'

export type Mention = { label: string; insert: string; group: 'bots' | 'chats' | 'files' | 'tickets'; detail: string }
// bots: the human calls one in an open chat; chats: the project's (ws's first); remote: the origin's on other hosts; files: ws's, relative.
export type MentionSrc = {
  bots?: readonly Callable[]
  chats: readonly Pick<Session, 'id' | 'title' | 'handle' | 'aliases' | 'workspace'>[]
  ws?: WorkspaceId
  remote?: readonly BoardChat[]
  files?: readonly string[]
  tickets: readonly { key: string; title?: string }[]
}
const MAX = 12
// A workspace file as its tag reads it whole (fileTagsIn): LICENSE as ./LICENSE.
const fileTag = (f: string) => (/[/.]/.test(f) ? f : `./${f}`)

// The @ or # word the caret is in, not after a word character, @ or # (tagsIn's boundary); from, to: its span.
export function mentionAt(text: string, caret: number) {
  const m = /(?<![\p{L}\p{N}_@#])([@#])([\p{L}\p{N}_./-]*)$/u.exec(text.slice(0, caret))
  if (!m) return null
  return { mark: m[1]!, q: m[2]!, from: m.index, to: caret + /^[\p{L}\p{N}_./-]*/u.exec(text.slice(caret))![0].length }
}

// The word's candidates, bots, chats, then files for @, tickets for #, at most MAX; null: no word, or nothing matches.
export function complete(text: string, caret: number, src: MentionSrc) {
  const w = mentionAt(text, caret)
  if (!w) return null
  const q = w.q.toLowerCase(),
    has = (...xs: (string | undefined)[]) => xs.some((x) => x?.toLowerCase().includes(q))
  const chat = (tag: string, detail: (string | undefined)[]): Mention => ({
    label: `@${tag}`,
    insert: `@${tag}`,
    group: 'chats',
    detail: detail.filter(Boolean).join(' · '),
  })
  let items: Mention[]
  if (w.mark === '#')
    items = src.tickets
      .filter((k) => k.key.toLowerCase().startsWith(q) || has(k.title))
      .map((k) => ({ label: `#${k.key}`, insert: `#${k.key}`, group: 'tickets', detail: k.title ?? '' }))
  else {
    const here = (s: MentionSrc['chats'][number]) => !!src.ws && s.workspace.id === src.ws
    const names = chatNames(src.chats) // a local chat's name wins, as in hostd
    const named = new Set([...names].flatMap(([n, id]) => (has(n) ? [id] : []))) // by its id, handle or an alias
    items = [
      ...(src.bots ?? [])
        .filter((b) => has(b.name))
        .map((b): Mention => ({ label: b.name, insert: `@${b.name}`, group: 'bots', detail: b.what })),
      ...[...src.chats.filter(here), ...src.chats.filter((s) => !here(s))]
        .filter(
          (s) => named.has(s.id) || has(s.title, s.handle && duckLabel(s.handle), s.workspace.branch ?? undefined),
        )
        .map((s) => chat(s.handle ?? s.id, [s.title, here(s) ? t('mention.here') : (s.workspace.branch ?? undefined)])),
      ...(src.remote ?? [])
        .filter((r) => !names.has(r.handle ?? r.id) && has(r.handle, r.title, r.branch, r.host))
        .map((r) => chat(r.handle ?? r.id, [r.title, r.host && t('mention.host', { host: r.host })])),
      // a path with other characters than a file tag's: none
      ...(src.files ?? [])
        .map(fileTag)
        .filter((f) => f.toLowerCase().includes(q) && fileTagsIn(`@${f}`, names)[0] === f)
        .slice(0, MAX)
        .map((f): Mention => ({ label: `@${f}`, insert: `@${f}`, group: 'files', detail: '' })),
    ]
  }
  return items.length ? { from: w.from, to: w.to, items: items.slice(0, MAX) } : null
}
// The text with the word replaced by m and a space; at: where the cursor goes.
export function pickMention(text: string, w: { from: number; to: number }, m: Mention) {
  const head = `${text.slice(0, w.from)}${m.insert} `
  return { text: head + text.slice(w.to).replace(/^ /, ''), at: head.length }
}

// The spans [from, to) of text's tags that hostd reads at send (refsIn), for the composers to highlight: src's chats
// are refNames' set. A file tag is marked when the workspace lists it (./ or not). None in a slash command (hostd sends
// it alone); a shell line (session.shell) the composer knows, and marks nothing.
export function tagSpans(text: string, src: MentionSrc): [number, number][] {
  if (text.startsWith('/')) return []
  const files = new Set((src.files ?? []).map(fileTag)),
    call = calledAt(text, src.bots ?? [])
  const tags = refsIn(text, chatNames([...(src.remote ?? []), ...src.chats]))
    .filter((r) => r.kind !== 'file' || files.has(r.ref) || files.has(r.ref.replace(/^\.\//, '')))
    .map((r): [number, number] => [r.from, r.to])
  return call ? [[call.from, call.to], ...tags.filter(([from]) => from < call.from || from >= call.to)] : tags
}

// Where a composer's message goes: its project, its workspace (none: a new one, no files yet) and the chat (none: a new
// chat, its first message).
export type MentionAt = { project: ProjectId; ws?: WorkspaceId; self?: SessionId }
export const chatAt = (s: Session): MentionAt => ({ project: s.workspace.projectId, ws: s.workspace.id, self: s.id })
// What a message may name, as hostd reads it at send: its project's other live chats, the origin's on other hosts, its
// workspace's files and its project's listed tickets. on: a word is typed; the reads go out as it opens.
export function useMentions(call: Client['call'], host: string | undefined, at: MentionAt | undefined, on: boolean) {
  const ws = at?.ws,
    project = at?.project
  useEffect(() => {
    if (!on || !host || !project) return
    if (ws) void readHost(call, host, 'files', { ws }).catch(() => {})
    void readHost(call, host, 'remote', { project }).catch(() => {})
  }, [on, host, ws, project])
  const files = useDomainValue('hosts', (x) => (host && ws ? x.by[host]?.reads[readKey('files', { ws })]?.v : null))
  const remote = useDomainValue('hosts', (x) =>
    host && project ? x.by[host]?.reads[readKey('remote', { project })]?.v : null,
  )
  if (!project) return null
  const h = state.hosts.find((x) => x.name === host),
    origin = h?.projects.find((p) => p.id === project)?.approvedOrigin,
    names = refNames(h?.sessions ?? [], remote ?? [], at?.self, project)
  const self = at?.self && h?.sessions.find((x) => x.id === at.self)
  return {
    bots: host && self && callsBots(self) ? callable(host, project) : [],
    chats: h?.sessions.filter((x) => names.get(x.id) === x.id) ?? [],
    ws,
    remote: remote ?? [],
    files: files ?? [],
    tickets: (origin && peekTickets(origin)?.tickets) || [],
  } satisfies MentionSrc
}

// The links of a message that chat sent: the tags hostd read (refsIn over refNames, the origin's chats on other hosts
// as last read) that open here, a chat of its host or a file of its workspace (its path without ./). None in a slash
// command (hostd reads none). A ticket key links as TicketText.
export function sentRefs(text: string, session: SessionId): MessageRef[] {
  if (!text.includes('@') || text.startsWith('/')) return []
  const h = state.hosts.find((x) => x.sessions.some((c) => c.id === session))
  const project = h?.sessions.find((c) => c.id === session)!.workspace.projectId
  if (!h || !project) return []
  const remote = scope.read('hosts').by[h.name]?.reads[readKey('remote', { project })]?.v ?? []
  return refsIn(text, refNames(h.sessions, remote, session, project)).flatMap((r): MessageRef[] =>
    r.kind === 'file'
      ? [{ ...r, ref: r.ref.replace(/^\.\//, '') }]
      : r.kind === 'chat' && h.sessions.some((c) => c.id === r.ref)
        ? [r]
        : [],
  )
}
