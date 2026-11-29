import { useEffect, useMemo } from 'react'

import type { Post, PostId, ProjectId } from '../protocol.ts'
import { followBoard, onPost, readBoard, toastable, type FeedScope } from './board.ts'
import { useDomainValue } from './scope.ts'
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
  const at = scopes?.map((s) => `${s.key}=${[s, ...s.on].map(copyKey).join(',')}`).join(' ') ?? ''
  const keys = [...new Set((scopes ?? []).flatMap((s) => s.on.map(copyKey)))]
  useEffect(() => {
    if (!scopes) return
    let live = true
    followBoard(client)
    const seen = (c: Copy) => void client.call(c.host, 'board.seen', { project: c.project }).catch(() => {})
    const offs = scopes
      .flatMap((s) => s.on)
      .map((c) => {
        readBoard(client.call, c.host, c.project).catch((e) => live && fail(e))
        seen(c)
        return onPost(c.host, c.project, (p, fresh) => void (toastable(p, fresh) && seen(c)))
      })
    return () => void ((live = false), offs.forEach((off) => off()))
  }, [at])
  // each copy's page in the board domain (board.ts): a copy opened before shows its last page at once
  const pages = useDomainValue('board', (s) => s.pages)
  const loaded = keys.every((k) => pages[k]?.loaded)
  // a post once (a relayed copy keeps its id; its scope's main copy first), the same objects while no page moved
  const { posts, where, home } = useMemo(() => {
    const where = new Map<PostId, FeedScope>(),
      home = new Map<PostId, Copy>(),
      posts: Post[] = []
    for (const s of scopes ?? [])
      for (const c of [s, ...s.on.filter((x) => copyKey(x) !== copyKey(s))])
        for (const p of pages[copyKey(c)]?.posts ?? [])
          if (!where.has(p.id))
            (where.set(p.id, s), home.set(p.id, { host: c.host, project: c.project }), posts.push(term(p)))
    return { posts, where, home }
  }, [pages, at])
  return { posts, where, home, loaded }
}
