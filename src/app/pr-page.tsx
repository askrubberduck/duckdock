/** @jsxImportSource react */
// A PR of the workspace's project in the main area's PR tab (acts/tabs.ts openPr): the PR in full (pr-full.tsx).
// active: its tab shown. A hidden one stays mounted with its scroll and reads nothing: it reads once when shown if
// `tick`, a refresh or its list row moved meanwhile.
import { useRef } from 'react'

import { prsError, stackOf } from '../client/prs.ts'
import { peekPrs } from '../client/scope.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { ProjectId, Workspace } from '../protocol.ts'
import { LinkHost } from './markdown.tsx'
import { PrFull } from './pr-full.tsx'
import type { PrActs } from './pr-parts.tsx'
import { Err } from './settings-kit.tsx'
import { Empty } from './ui/ui.tsx'

export function PrPage({
  active,
  client,
  host,
  ws,
  others,
  tick,
  project,
  number,
  acts,
}: {
  active: boolean
  client: Client
  host: string
  ws: Workspace
  others: Workspace[]
  tick: number
  project: ProjectId
  number: number
  acts: PrActs
}) {
  // no list yet or a failed poll: the last good PR stays; gone only from a list read well
  const list = peekPrs(host, project),
    prs = list?.prs ?? [],
    ok = !!list && !list.error
  const live = ok ? prs.find((p) => p.number === number) : undefined
  const seen = useRef({ tick, hard: acts.hard, pr: live })
  if (active) seen.current = { tick, hard: acts.hard, pr: ok ? live : seen.current.pr }
  const { pr, hard } = seen.current
  return (
    <div style={active ? { display: 'contents' } : { display: 'none' }}>
      {!pr ? (
        !list ? (
          <Empty>{t('common.loading')}</Empty>
        ) : list.error ? (
          <div className="pad">
            <Err
              e={prsError(list.error, acts.forge)}
              retry={acts.refresh}
            />
          </div>
        ) : (
          <Empty>{t('pr.gone', { n: number })}</Empty>
        )
      ) : (
        <LinkHost.Provider value={host}>
          <PrFull
            client={client}
            host={host}
            ws={ws}
            tick={seen.current.tick}
            pr={pr}
            stack={ok ? stackOf(prs, pr) : null}
            others={others}
            acts={{ ...acts, hard }}
          />
        </LinkHost.Provider>
      )}
    </div>
  )
}
