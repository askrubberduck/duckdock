import { type Client } from '../client/types.ts'
import { type Method } from '../protocol.ts'

// Read on a timer, not asked by the human: out of /log, where they would push the human's acts off its 500 lines.
const POLLED: readonly Method[] = [
  'archive.status',
  'factory.counts',
  'factory.line',
  'factory.list',
  'box.list',
  'factory.metrics',
  'factory.reviews',
  'factory.route',
  'factory.talk',
  'folders.allowed',
  'folders.status',
  'host.info',
  'host.ports',
  'host.procs',
  'host.system',
  'host.terms',
  'pr.list',
  'workspace.diff',
  'workspace.log',
  'workspace.status',
]

// call, each RPC logged with its host and outcome.
export const logged = (call: Client['call'], log: (line: string) => void) =>
  ((host, m, p) => {
    const x = call(host, m, p)
    if (!POLLED.includes(m))
      x.then(
        () => log(`${host} ${m}`),
        (e) => log(`${host} ${m} ✕ ${e?.message ?? e}`),
      )
    return x
  }) as Client['call']
