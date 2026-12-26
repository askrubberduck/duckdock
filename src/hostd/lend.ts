// Commands on another host (protocol/lend.ts), both sides of it on this hostd: the connections (lend-link.ts), and as an
// executor what sources ask (lend-service.ts) and the environments that it keeps (lend-boxes.ts). As a source the chats'
// commands are sessions-borrow.ts': open is their way there.
import { hostname } from 'node:os'

import type { Lifetime } from '../lifetime.ts'
import type { MachineId, Params, Result } from '../protocol.ts'
import type { LendSettings } from '../settings-schema.ts'
import type { Way } from './dial.ts'
import { createLendBoxes } from './lend-boxes.ts'
import { lendState } from './lend-engine.ts'
import { createLendLink } from './lend-link.ts'
import { createLendService } from './lend-service.ts'
import type { End } from './splice.ts'

export function createLend<S>(o: {
  home: string
  life: Lifetime
  machine: () => MachineId // this hostd's own
  lend: () => LendSettings | undefined // this host's
  way: (host: string) => Way
  raw: (s: S) => End
  redact: (s: string) => string
  log: (s: string) => void
}) {
  const boxes = createLendBoxes(o)
  boxes.sweep(o.life)
  const link = createLendLink<S>({ ...o, serve: createLendService({ ...o, boxes }) })
  o.life.add(link.stop)
  link.sync()
  return {
    open: link.open,
    sync: link.sync,
    handlers: {
      ...link.handlers,
      'lend.check': async ({ executor }: Params<'lend.check'>) => lendState(await link.open(executor)),
      'lend.status': async (): Promise<Result<'lend.status'>> => {
        const lend = o.lend()
        return {
          machine: o.machine(),
          hostname: hostname().replace(/\.(local|lan)$/, ''),
          ...(lend && { lend }),
          ...(lend?.on ? await boxes.status() : { boxes: [] }),
        }
      },
      'lend.stop': async (p: Params<'lend.stop'>) => (await boxes.stop(p.machine, p.name), {}),
      'lend.drop': async (p: Params<'lend.drop'>) => (await boxes.drop(p.machine, p.name), {}),
    },
  }
}
