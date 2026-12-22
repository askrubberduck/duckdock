// The panel behind the human's own HTTPS proxy or tunnel (front.ts): it leads to a port of the panel's own on 127.0.0.1.
// Anyone on the internet may reach that port through it, so a request proves nothing but the device's token: every login
// is "", and no answer names this machine.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { PREFS, readRemote } from '../client/prefs.ts'
import type { Lifetime } from '../lifetime.ts'
import { type RemoteDoubt, proxyState } from '../serve-schema.ts'
import type { Front } from './front.ts'

// This process, as GET /pair names it: how the check knows its own panel from another one.
const ID = crypto.randomUUID()

// What the other processes that ask see of it (remote-cli.ts remoteStatus).
const STATE = () => join(dirname(PREFS), 'proxy.state')
type State = { pid: number; busy?: true; doubt?: RemoteDoubt }
const tell = (s: Omit<State, 'pid'>) => writeFileSync(STATE(), JSON.stringify({ pid: process.pid, ...s }))
function told(): State | undefined {
  try {
    const s = proxyState.parse(JSON.parse(readFileSync(STATE(), 'utf8')))
    return process.kill(s.pid, 0) ? s : undefined
  } catch {
    return // no file, or no such process
  }
}

// Whether the address leads to this panel, asked from here: none, it does.
export async function doubtOf(origin: string, id: string = ID): Promise<RemoteDoubt | undefined> {
  let r: Response
  try {
    r = await fetch(`${origin}/pair`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  } catch {
    return { kind: 'silent' }
  }
  const body: unknown = await r.json().catch(() => undefined)
  if (r.ok && body && typeof body === 'object' && 'panel' in body && body.panel === id) return
  const to = r.headers.get('location')
  const host = to && URL.canParse(to, origin) ? `, ${new URL(to, origin).host}` : ''
  return { kind: 'other', text: `HTTP ${r.status}${host}` }
}
export const doubtWhy = (d: RemoteDoubt | undefined) =>
  d?.kind === 'silent'
    ? 'the address does not answer this machine'
    : d?.kind === 'other'
      ? `the address answers, but not as this panel: ${d.text}`
      : 'the address leads to this panel'

// Asked again each minute, and each 10 s while in doubt: the human may be setting the proxy up.
function keep(_port: number, life: Lifetime) {
  const origin = readRemote().proxy
  let stopped = false,
    due = 0,
    said = '',
    asking = false
  tell(origin ? { doubt: { kind: 'checking' } } : {})
  const tick = async () => {
    if (!origin || stopped || asking || Date.now() < due) return
    asking = true
    const doubt = await doubtOf(origin).finally(() => (asking = false))
    if (stopped) return
    due = Date.now() + (doubt ? 10_000 : 60_000)
    tell({ doubt })
    if (doubtWhy(doubt) !== said) console.error(`serve --remote: ${origin}: ${(said = doubtWhy(doubt))}`)
  }
  void tick()
  life.every(5000, () => void tick(), { unref: true })
  return {
    async stop() {
      stopped = true
      rmSync(STATE(), { force: true })
    },
  }
}

export const proxy: Front = {
  id: 'proxy',
  port: () => readRemote().proxyPort,
  taken: () => tell({ busy: true }),
  address: () => ({ origin: readRemote().proxy, login: '', panel: ID }),
  link(code) {
    const origin = readRemote().proxy
    return origin && `${origin}/#pair=${code}`
  },
  login: () => '',
  status() {
    const { proxy: origin, proxyPort: port } = readRemote(),
      s = told()
    if (s?.busy) return { why: `another program has port ${port}`, cause: { kind: 'port', port } }
    if (!origin) return { why: 'its address is not set', cause: { kind: 'address' } }
    if (s) return { doubt: s.doubt }
    const log = join(dirname(PREFS), 'remote.log')
    return { why: `the panel does not listen for it yet: see ${log}`, cause: { kind: 'stopped', log } }
  },
  keep,
  end: async () => rmSync(STATE(), { force: true }),
  keys: { export: () => '', import() {}, forget() {} },
  moves: { blocked: () => undefined, lacks: () => undefined },
}
