import { useRef } from 'react'

import { foremenNeeds, useForemen } from '../../client/factory/foremen.ts'
import { type HostTalk, useLineTalk } from '../../client/factory/line-talk.ts'
import { readFactory, useFactoryLists } from '../../client/factory/reads.ts'
import { haltLine, type ScreenProject } from '../../client/factory/screen.ts'
import { run } from '../../client/notices.ts'
import { labOn } from '../../client/scope.ts'
import { connectedHosts } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type Tickets } from '../../trackers/tickets.ts'
import type { Pop } from '../items/pop.ts'
import { type Nav } from './use-nav.ts'

// What /factory reads while it is open, also under a popup of its own: each connected host's list and the foreman's talk.
// needs: what waits for the human there, for the palette's row.
export function useFactory(m: Pick<Nav, 'pop'> & { call: Client['call']; client: Client; tickets: Tickets }) {
  const { call, client, tickets, pop } = m
  const inPage = (p?: Pop | null): boolean => !!p && ((p.k === 'menu' && p.kind === 'factory') || inPage(p.up))
  const open = inPage(pop),
    up = connectedHosts(),
    fac = useFactoryLists(client, up, open)
  const reread = () => up.forEach((h) => void readFactory(call, h).catch(() => {}))
  const lines = Object.entries(fac).flatMap(([host, r]) =>
    Object.entries(r.projects).flatMap(([id, p]) => (p?.config ? [{ host, id, foreman: p.config.foreman }] : [])),
  )
  const talk = useLineTalk(
    call,
    up.filter((h) => lines.some((x) => x.host === h)),
    lines.map((x) => `${x.id}/${JSON.stringify(x.foreman)}`).join(),
    reread,
  )
  const last = useRef(talk) // a popup's save outlives the render that made it
  last.current = talk
  const halt = (projects: readonly ScreenProject[], on: boolean) =>
    run(haltLine((h, project, on) => call(h, 'factory.halt', { project, on }), projects, on).finally(reread))
  return {
    fac,
    talk,
    ask: (text: string, again?: HostTalk) => last.current.ask(text, again),
    step: (...x: Parameters<typeof talk.act>) => last.current.act(...x),
    create: (d: { title: string; body: string }, origin: string) =>
      tickets.create([{ ref: 'new', ...d }], origin).then((r) => {
        if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
        return r.created[0].key
      }),
    halt,
    needs: foremenNeeds(useForemen(client, labOn('factory')).rows),
  }
}
