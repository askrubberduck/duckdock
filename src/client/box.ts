// Containers that chats run commands in, as both frontends say them, and the choice of one for a chat.
import { AGENT_TRAITS } from '../agents.ts'
import { t } from '../i18n/index.ts'
import { type BoxEngineState, type BoxList, type BoxRow, HostError, isKind, type Session } from '../protocol.ts'
import type { BoxChoice, PeerHost } from '../settings-schema.ts'
import type { Role } from './look.ts'
import { labOn, scope } from './scope.ts'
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
// The limits that a host's settings show, each with its unit.
export const BOX_LIMITS = [
  ['memory', 'box.gb'],
  ['cpus', 'box.cores'],
  ['max', 'box.pcs'],
  ['keepDays', 'box.days'],
] as const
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
// Whether the chat takes a choice: its agent has the tool, and the lab is on or a choice is there.
export const boxesOn = (s: Pick<Session, 'agent' | 'box'>) =>
  AGENT_TRAITS[s.agent].longMcp && (labOn('boxes') || !!s.box)
// Whether the host picked is one of this client's and is down.
export const boxDown = ({ to }: BoxPick, hosts: HostState[], now: BoxesNow) =>
  !!to && hosts.some((h) => isBoxAt(to, h.name, now) && !h.connected)

const GB = 2 ** 30
const spec = (host: string) => {
  const l = scope.read('hosts').by[host]?.load.at(-1)
  return l && t('box.m.spec', { cpus: l.cpus, free: Math.round(l.memAvailable / GB) })
}
// The chooser's rows: the chat's host, the others, and the sandbox. others: the hosts it offers besides source; now:
// what each said of its containers as the chooser opened. pick: the choice that the row makes.
export type BoxOption = { on: boolean; off: boolean; note?: string; pick: BoxPick }
export function boxOptions({
  source,
  others,
  now,
  pick: { to, sandbox },
}: {
  source: string
  others: HostState[]
  now: BoxesNow
  pick: BoxPick
}): { hosts: (BoxOption & { host: string })[]; sandbox: BoxOption } {
  const at = to ? others.find((h) => isBoxAt(to, h.name, now)) : undefined
  const target = to ? at?.name : source,
    there = target === undefined ? undefined : now[target],
    engine = there?.engine.state
  const noBox =
    engine === 'docker'
      ? t('box.m.noDocker', { host: target! })
      : engine === 'gvisor'
        ? t('box.m.gvisor', { host: target! })
        : undefined
  const net = there && t(there.limits.network ? 'box.m.netOn' : 'box.m.netOff')
  return {
    hosts: [
      { host: source, on: !to, off: false, note: sandbox ? undefined : t('box.m.thisNote'), pick: { sandbox } },
      ...others.map((h) => {
        const l = now[h.name],
          me = now[source],
          on = h === at,
          noDocker = l?.engine.state === 'docker'
        const ended = on && typeof to === 'object' && l && me && !l.from.some((x) => x.machine === me.machine)
        return {
          host: h.name,
          on,
          off: !h.connected || noDocker,
          note: !h.connected
            ? t('box.m.off')
            : noDocker
              ? t('box.m.noDocker', { host: h.name })
              : ended
                ? t('box.m.ended')
                : spec(h.name),
          pick: { to: h.name, sandbox },
        }
      }),
    ],
    sandbox: {
      on: !!sandbox,
      off: !sandbox && !!noBox,
      note: (!sandbox && noBox) || [t('box.m.sandboxNote'), net].filter(Boolean).join(' '),
      pick: { to, sandbox: !sandbox },
    },
  }
}
// What the choice means for the chat, under the rows.
export function boxFoot({ to, sandbox }: BoxPick, source: string, now: BoxesNow) {
  if (!to) return t('box.m.foot')
  const days = Object.entries(now).find(([h]) => isBoxAt(to, h, now))?.[1]?.limits.keepDays
  return t(sandbox ? 'box.m.footThereSandbox' : 'box.m.footThere', {
    source,
    host: boxPickName({ to }, source),
    keep: days ? t('box.m.keep', { days }) : t('box.m.keepSome'),
  })
}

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
// This machine calls the other hosts by the names it has for them, and none calls it. Of two others the chat's calls.
async function peerOf(call: Call, h: string): Promise<PeerHost> {
  const l = await call(h, 'box.list', {})
  return { machine: l.machine, name: h === 'local' ? l.hostname : h, ...(h !== 'local' && { host: h }) }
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
    const [{ machine, name }, there] = await Promise.all([peerOf(call, source), peerOf(call, to)]),
      me = { machine, name }
    host = there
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
// The same for an automation, which runs on each of sources: all of them get through to the host, or the pick fails. The
// choice names it even if it is one of them: the automation's other hosts, those away too, need it (hostd's boxOf).
export async function withBoxOn<T>(
  call: Call,
  sources: string[],
  pick: BoxPick & { to: string | PeerHost },
  f: (box: BoxChoice) => Promise<T>,
): Promise<T> {
  if (!sources.length) throw new HostError('disconnected', t('auto.noHost'))
  const host = typeof pick.to === 'string' ? await peerOf(call, pick.to) : pick.to
  const all = sources.reduceRight(
    (next, source) => () => withBox(call, source, pick, next),
    () => f({ host, ...(pick.sandbox && { sandbox: true }) }),
  )
  return all()
}
