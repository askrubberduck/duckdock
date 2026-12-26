// Containers that chats run commands in, as both frontends say them, and the choice of one for a chat.
import { t } from '../i18n/index.ts'
import { type BoxEngineState, type BoxList, type BoxRow, HostError, isKind } from '../protocol.ts'
import type { BoxChoice, PeerHost } from '../settings-schema.ts'
import type { Role } from './look.ts'
import { ago } from './store.ts'
import type { Client, HostState } from './types.ts'

const ROLE: Record<BoxRow['state'], Role> = { run: 'ok', build: 'warn', idle: 'muted', stopped: 'muted' }
export const boxLook = (b: BoxRow) => ({
  role: ROLE[b.state],
  word: [t(`box.state.${b.state}`), (b.state === 'idle' || b.state === 'stopped') && ago(Date.now() - b.at)]
    .filter(Boolean)
    .join(', '),
})
export const boxCount = (l: BoxList) =>
  t('box.count', { n: l.boxes.filter((b) => b.state === 'run' || b.state === 'idle').length, max: l.limits.max })
// The workspace as the sidebar names it, in its project; another host's as that host names it.
export const boxName = (b: BoxRow, h?: Pick<HostState, 'workspaces'>) => {
  const w = !b.machine && h?.workspaces.find((x) => x.id === b.workspace)
  return [b.project, w && (w.label ?? w.name)].filter(Boolean).join(' / ')
}
export const boxKey = (b: BoxRow) => `${b.machine ?? ''} ${b.name}`
type Call = Client['call']
// Its command ends; one with no command goes, with its files.
export const endBox = (call: Call, host: string, b: BoxRow) =>
  call(host, b.state === 'run' ? 'box.stop' : 'box.drop', { machine: b.machine, name: b.name })

// Where a chat is to run its commands. to: another host, by its name here as the human picks it, or as the chat has it.
export type BoxPick = { to?: string | PeerHost; sandbox?: boolean }
export const boxPickName = ({ to, sandbox }: BoxPick, source: string) =>
  [typeof to === 'object' ? to.name : (to ?? source), sandbox && t('step.sandbox')].filter(Boolean).join(' · ')

// Each host's containers, as it last said.
export type BoxesNow = Record<string, BoxList | undefined>
export async function boxesNow(
  call: Call,
  hosts: HostState[],
  only: string[] | undefined,
  got: (f: (was: BoxesNow) => BoxesNow) => void,
) {
  await Promise.all(
    hosts
      .filter((h) => h.connected && (!only || only.includes(h.name)))
      .map(async ({ name }) => {
        const l = await call(name, 'box.list', {}).catch(() => undefined) // the pick itself says why
        got((was) => ({ ...was, [name]: l }))
      }),
  )
}
// Whether to is this client's host: by its machine once that is known, else by the name it was picked under.
export const isBoxAt = (to: string | PeerHost, host: string, now: BoxesNow) =>
  typeof to === 'string' ? to === host : now[host] ? now[host].machine === to.machine : (to.host ?? 'local') === host

function canRun(e: BoxEngineState, sandbox: boolean | undefined, host: string) {
  if (e.state === 'docker') throw new HostError('refused', t('box.docker', { host, error: e.error ?? '' }))
  if (e.state === 'gvisor' && sandbox) throw new HostError('refused', t('box.m.gvisor', { host }))
}
const TRIES = 5,
  AGAIN_MS = 1000
// Whether the chat's host gets through to it. Just let in, one that calls the chat's host itself needs a moment.
async function reach(call: Call, source: string, to: PeerHost) {
  for (let i = 1; ; i++)
    try {
      return await call(source, 'box.check', { to })
    } catch (e) {
      if (to.host || i === TRIES || !isKind(e, 'disconnected')) throw e
      await new Promise((r) => setTimeout(r, AGAIN_MS))
    }
}
// f with the choice that pick means for a chat of source, once it can work: the other host lets source in (the human's
// pick is the grant), answers it, and has the engine. If any of it or f fails, a grant made here is taken back.
export async function withBox<T>(
  call: Call,
  source: string,
  { to, sandbox }: BoxPick,
  f: (box: BoxChoice) => Promise<T>,
): Promise<T> {
  const more = sandbox ? { sandbox: true as const } : {}
  if (!to || to === source) {
    if (sandbox) canRun((await call(source, 'box.list', { refresh: true })).engine, true, source)
    return f(more)
  }
  let host: PeerHost,
    undo = async () => {}
  if (typeof to === 'object') host = to
  else {
    const peer = async (h: string) => {
      const l = await call(h, 'box.list', {})
      return { machine: l.machine, name: h === 'local' ? l.hostname : h }
    }
    const [me, there] = await Promise.all([peer(source), peer(to)])
    // This machine calls the other hosts by the names it has for them, and none calls it. Of two others the chat's calls.
    host = { ...there, ...(to !== 'local' && { host: to }) }
    const { fresh } = await call(to, 'box.grant', { from: { ...me, ...(to === 'local' && { host: source }) } })
    if (fresh) undo = async () => void (await call(to, 'box.revoke', { machine: me.machine }))
  }
  try {
    canRun(await reach(call, source, host), sandbox, host.name)
    return await f({ host, ...more })
  } catch (e) {
    await undo().catch(() => {}) // that host sweeps nothing here: the chat's error matters more
    throw e
  }
}
