import { useEffect, useState } from 'react'

import type { Post, PostId, ProjectId } from '../protocol.ts'
import { merged, onPost, toastable, withPost, type FeedScope } from './board.ts'
import type { Client } from './types.ts'

type Copy = { host: string; project: ProjectId }
const copyKey = (c: Copy) => `${c.host}/${c.project}`

// The all-projects feed's posts (DD-239), live while open: each scope's copies' board pages and live posts, a post
// once (a relayed copy keeps its id; its scope's main copy first). where: each post's scope; home: the copy it was read
// from, where a reply, a hide or a mute goes. Opened, and on a post that tells the human, each copy is read
// (board.seen). term: a post as the frontend may show it (the TUI's termPost); fail: a page that did not load.
export function useFeedAll(
  client: Pick<Client, 'on' | 'call'>,
  scopes: readonly FeedScope[] | null,
  { term = (p: Post) => p, fail = () => {} }: { term?: (p: Post) => Post; fail?: (e: unknown) => void } = {},
) {
  const [by, setBy] = useState<Record<string, Post[]>>({})
  const [loaded, setLoaded] = useState(false)
  const at = scopes?.map((s) => `${s.key}=${[s, ...s.on].map(copyKey).join(',')}`).join(' ') ?? ''
  useEffect(() => {
    if (!scopes) return
    let live = true
    const copies = scopes.flatMap((s) => s.on)
    let left = copies.length
    ;(setBy({}), setLoaded(!left))
    const put = (c: Copy, f: (ps: Post[]) => Post[]) => setBy((b) => ({ ...b, [copyKey(c)]: f(b[copyKey(c)] ?? []) }))
    const seen = (c: Copy) => void client.call(c.host, 'board.seen', { project: c.project }).catch(() => {})
    const offs = copies.map((c) => {
      void client
        .call(c.host, 'board.list', { project: c.project })
        .then(
          (ps) => live && put(c, (cur) => merged(ps.map(term), cur)),
          (e) => live && fail(e),
        )
        .finally(() => live && !--left && setLoaded(true))
      seen(c)
      return onPost(client, c.host, c.project, (p, fresh) => {
        put(c, (cur) => withPost(cur, term(p)))
        if (toastable(p, fresh)) seen(c)
      })
    })
    return () => void ((live = false), offs.forEach((off) => off()))
  }, [at])
  const where = new Map<PostId, FeedScope>(),
    home = new Map<PostId, Copy>(),
    posts: Post[] = []
  for (const s of scopes ?? [])
    for (const c of [s, ...s.on.filter((x) => copyKey(x) !== copyKey(s))])
      for (const p of by[copyKey(c)] ?? [])
        if (!where.has(p.id)) (where.set(p.id, s), home.set(p.id, { host: c.host, project: c.project }), posts.push(p))
  return { posts, where, home, loaded }
}
