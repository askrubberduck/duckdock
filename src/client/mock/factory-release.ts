// local's [factory.release] on demo (p1): the candidate, its last tags and the human's sign-off on it.

import { asProjectId } from '../../ids.ts'
import { because } from '../../protocol.ts'
import type { FactoryEvent, FactoryItem, ProjectId } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'

// The candidate (origin's main head) waiting for the human's sign-off (R5).
export const CANDIDATE = 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19'

export function createRelease(cx: Deps, fItems: FactoryItem[], fEvents: FactoryEvent[]) {
  const { H } = cx
  let signed = false // no longer offered
  return {
    // factory.list's: the sign-off it waits for, and hostd's releases: by project with a [factory.release] rule (p1's),
    // the candidate and its last tags
    list: (ids: ProjectId[]) => ({
      ...(!signed && ids.includes(asProjectId('p1')) && { signoff: { p1: CANDIDATE } }),
      releases: ids.includes(asProjectId('p1'))
        ? {
            p1: {
              next: 'v0.4.13',
              sha: CANDIDATE,
              tags: [
                { tag: 'v0.4.12', sha: '9c4e2a7f1b3d5e8a0c6f9b2d4e7a1c3f5b8d0e2a' },
                { tag: 'v0.4.11', sha: '2b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d' },
              ].map((x) => ({
                ...x,
                n: new Set(fItems.filter((i) => i.project === 'p1' && i.release === x.tag).map((i) => i.key)).size,
              })),
            },
          }
        : {},
    }),
    api: {
      'factory.release_signoff': (host, p) => {
        if (!H(host).projects.some((x) => x.id === p.project)) throw new Error(`no project ${p.project}`)
        const sha = p.sha.trim().toLowerCase(),
          cand = p.project === 'p1' && CANDIDATE.startsWith(sha)
        fEvents.push({
          project: p.project,
          ts: Date.now(),
          what: cand ? 'signed' : 'signed-other',
          text: sha,
          by: 'the human',
        })
        if (cand) {
          signed = true
          for (const i of fItems)
            if (i.releaseWhy?.code === 'R5') i.releaseWhy = because('releaseReady', { sha: CANDIDATE.slice(0, 12) })
        }
        return {}
      },
    } satisfies Partial<Handlers>,
  }
}
