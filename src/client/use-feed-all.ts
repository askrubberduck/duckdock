import { useEffect, useState } from 'react'

import type { Post, PostId } from '../protocol.ts'
import { merged, onPost, toastable, withPost, type FeedScope } from './board.ts'
import type { Client } from './types.ts'

// The all-projects feed's posts (DD-239), live while open: each scope's board page and live posts, and the scope each
// post is in. Opened, and on a post that tells the human, each scope's copies are read (board.seen). term: a post as
// the frontend may show it (the TUI's termPost); fail: a page that did not load.
export function useFeedAll(
  client: Pick<Client, 'on' | 'call'>,
  scopes: readonly FeedScope[] | null,
  { term = (p: Post) => p, fail = () => {} }: { term?: (p: Post) => Post; fail?: (e: unknown) => void } = {},
) {
  const [by, setBy] = useState<Record<string, Post[]>>({})
  const [loaded, setLoaded] = useState(false)
  const at = scopes?.map((s) => `${s.key}=${s.host}/${s.project}`).join(' ') ?? ''
  useEffect(() => {
    if (!scopes) return
    let live = true,
      left = scopes.length
    ;(setBy({}), setLoaded(!left))
    const seen = (s: FeedScope) => {
      for (const x of s.on) void client.call(x.host, 'board.seen', { project: x.project }).catch(() => {})
    }
    const put = (s: FeedScope, f: (ps: Post[]) => Post[]) => setBy((b) => ({ ...b, [s.key]: f(b[s.key] ?? []) }))
    const offs = scopes.map((s) => {
      void client
        .call(s.host, 'board.list', { project: s.project })
        .then(
          (ps) => live && put(s, (cur) => merged(ps.map(term), cur)),
          (e) => live && fail(e),
        )
        .finally(() => live && !--left && setLoaded(true))
      seen(s)
      return onPost(client, s.host, s.project, (p, fresh) => {
        put(s, (cur) => withPost(cur, term(p)))
        if (toastable(p, fresh)) seen(s)
      })
    })
    return () => void ((live = false), offs.forEach((off) => off()))
  }, [at])
  const where = new Map<PostId, FeedScope>()
  for (const s of scopes ?? []) for (const p of by[s.key] ?? []) where.set(p.id, s)
  return { posts: (scopes ?? []).flatMap((s) => by[s.key] ?? []), where, loaded }
}
