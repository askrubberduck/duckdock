// The held PR's review threads on their lines in All changes (client/prs/threads.ts). Read only while on: All changes
// shows the PR's own diff (defaultPick), whose lines are GitHub's. A thread keeps its object while it stays the same: the diff draws a file again only when its threads change.
import { useRef } from 'react'

import type { LineThread } from '../../client/factory/line-threads.ts'
import { notify } from '../../client/notices.ts'
import { prLineThreads } from '../../client/prs/threads.ts'
import type { Client } from '../../client/types.ts'
import type { PrThread, ProjectId, PullRequest } from '../../protocol.ts'
import { type PrActs, usePrView } from '../pr/parts.tsx'

const NONE: LineThread[] = []

export function usePrThreads(
  client: Client,
  host: string,
  project: ProjectId | undefined,
  pr: PullRequest | undefined,
  tick: number,
  acts: Pick<PrActs, 'hard' | 'refresh' | 'forge'> | undefined,
  on: boolean,
): LineThread[] {
  const [v] = usePrView(client, host, project, on && acts ? pr : undefined, tick, acts ?? { hard: 0 })
  const live = useRef({ client, host, project, pr, acts })
  live.current = { client, host, project, pr, acts }
  const made = useRef(new Map<string, { k: string; th: LineThread }>())
  if (!v || v.error) return NONE
  // GitHub's answer, then a read past hostd's cache (acts.refresh), so the card shows it
  const done = (run: (c: typeof live.current, project: ProjectId, number: number) => Promise<unknown>) => {
    const c = live.current
    return c.pr && c.project
      ? run(c, c.project, c.pr.number).then(
          () => (c.acts?.refresh(), true),
          (e: unknown) => (notify(e), false),
        )
      : Promise.resolve(false)
  }
  const fresh = prLineThreads(
    v,
    {
      reply: (thread, body) =>
        done((c, project, number) => c.client.call(c.host, 'pr.reply', { project, number, thread, body })),
      resolve: (thread, resolved) =>
        done((c, project, number) => c.client.call(c.host, 'pr.resolve', { project, number, thread, resolved })),
    },
    acts?.forge,
  )
  const byId = new Map(v.threads.map((x): [string, PrThread] => [x.id, x]))
  const next = new Map(
    fresh.map((th) => {
      const k = JSON.stringify(byId.get(th.id)),
        was = made.current.get(th.id)
      return [th.id, was?.k === k ? was : { k, th }]
    }),
  )
  made.current = next
  return [...next.values()].map((x) => x.th)
}
