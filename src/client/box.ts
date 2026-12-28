// Containers that chats run commands in, as both frontends say them, and the choice of one for a chat.
import { traitsOf } from '../agents.ts'
import { locale, t } from '../i18n/index.ts'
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
// Why no command runs there, and what to do.
export const engineDown = (e: BoxEngineState, host: string) => ({
  why: t(e.kind === 'apple' ? 'box.appleDown' : 'box.docker', { host, error: e.error ?? '' }),
  hint: t(e.kind === 'apple' ? 'box.appleDownHint' : 'box.dockerHint'),
})
// The engine that works there, as its settings name it.
export const engineName = (e: BoxEngineState) =>
  [t('box.ready'), e.version && `${e.kind === 'apple' ? 'Apple container' : 'Docker'} ${e.version}`]
    .filter(Boolean)
    .join(' · ')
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
// auto: alone, the hosts that its heavy commands may go to by themselves, named in the same two ways.
export type BoxPick = { to?: string | PeerHost; sandbox?: boolean; auto?: (string | PeerHost)[] }
export const pickOf = (b: BoxChoice | undefined): BoxPick => ({ to: b?.host, sandbox: b?.sandbox, auto: b?.auto })
const hostName = (x: string | PeerHost) => (typeof x === 'object' ? x.name : x)
export const boxPickName = ({ to, sandbox, auto }: BoxPick, source: string) =>
  auto ? t('box.auto') : [to ? hostName(to) : source, sandbox && t('step.sandbox')].filter(Boolean).join(' · ')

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
export const boxesOn = (s: Pick<Session, 'agent' | 'box'>) => traitsOf(s.agent).longMcp && (labOn('boxes') || !!s.box)
// Whether the host picked is one of this client's and is down.
export const boxDown = ({ to }: BoxPick, hosts: HostState[], now: BoxesNow) =>
  !!to && hosts.some((h) => isBoxAt(to, h.name, now) && !h.connected)

const GB = 2 ** 30
const spec = (host: string) => {
  const l = scope.read('hosts').by[host]?.load.at(-1)
  return l && t('box.m.spec', { cpus: l.cpus, free: Math.round(l.memAvailable / GB) })
}
// The hosts that «Auto» may use: connected, and with Docker as far as is known.
const autoHosts = (others: HostState[], now: BoxesNow = {}) =>
  others.filter((h) => h.connected && now[h.name]?.engine.state !== 'docker').map((h) => h.name)
const orList = (l: string[]) => new Intl.ListFormat(locale(), { type: 'disjunction' }).format(l)
const andList = (l: string[]) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(l)
// The chooser's rows: «Auto» (none with no other host or an older hostd), the chat's host, the others, and the sandbox.
// others: the hosts it offers besides source; now: what each said of its containers as the chooser opened. pick: the
// choice that the row makes.
export type BoxOption = { on: boolean; off: boolean; note?: string; pick: BoxPick }
export function boxOptions({
  source,
  others,
  now,
  pick: { to, sandbox, auto },
}: {
  source: string
  others: HostState[]
  now: BoxesNow
  pick: BoxPick
}): { auto?: BoxOption; hosts: (BoxOption & { host: string })[]; sandbox: BoxOption } {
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
  const can = autoHosts(others, now)
  return {
    ...((auto || (others.length && now[source]?.auto)) && {
      auto: {
        on: !!auto,
        off: !can.length,
        note: can.length ? t('box.m.autoNote', { hosts: orList([source, ...can]) }) : t('box.m.autoNone'),
        pick: { auto: can },
      },
    }),
    hosts: [
      {
        host: source,
        on: !to && !auto,
        off: false,
        note: sandbox ? undefined : t('box.m.thisNote'),
        pick: { sandbox },
      },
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
      off: !!auto || (!sandbox && !!noBox),
      note: auto
        ? t('box.m.autoSandbox')
        : (!sandbox && noBox) || [t('box.m.sandboxNote'), net].filter(Boolean).join(' '),
      pick: { to, sandbox: !sandbox },
    },
  }
}
// What the choice means for the chat, under the rows.
export function boxFoot({ to, sandbox, auto }: BoxPick, source: string, now: BoxesNow) {
  if (auto) return t('box.m.footAuto', { source, hosts: andList(auto.map(hostName)) })
  if (!to) return t('box.m.foot')
  const days = Object.entries(now).find(([h]) => isBoxAt(to, h, now))?.[1]?.limits.keepDays
  return t(sandbox ? 'box.m.footThereSandbox' : 'box.m.footThere', {
    source,
    host: hostName(to),
    keep: days ? t('box.m.keep', { days }) : t('box.m.keepSome'),
  })
}

function canRun(e: BoxEngineState, sandbox: boolean | undefined, host: string) {
  if (e.state === 'docker') throw new HostError('refused', engineDown(e, host).why)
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
// The other host lets source in (the human's pick is the grant), answers it, and has the engine. undo takes back a grant
// made here; one that fails has done so.
async function letIn(call: Call, source: string, to: string | PeerHost, sandbox?: boolean) {
  let host: PeerHost,
    undo = async () => {}
  if (typeof to === 'object') host = to
  else {
    const [{ machine, name }, there] = await Promise.all([peerOf(call, source), peerOf(call, to)]),
      me = { machine, name }
    host = there
    const { fresh } = await call(to, 'box.grant', { from: { ...me, ...(to === 'local' && { host: source }) } })
    // that host sweeps nothing here: the chat's error matters more
    if (fresh)
      undo = () =>
        call(to, 'box.revoke', { machine: me.machine }).then(
          () => {},
          () => {},
        )
  }
  try {
    canRun(await reach(call, source, host), sandbox, host.name)
    return { host, undo }
  } catch (e) {
    await undo()
    throw e
  }
}
// f with the choice that pick means for a chat of source, once it can work. If it or f fails, a grant made here is taken
// back. «Auto» goes on without a host that fails, as long as one is left.
export async function withBox<T>(
  call: Call,
  source: string,
  { to, sandbox, auto }: BoxPick,
  f: (box: BoxChoice) => Promise<T>,
): Promise<T> {
  const more = sandbox ? { sandbox: true as const } : {}
  if (!auto && (!to || to === source)) {
    if (sandbox) canRun((await call(source, 'box.list', { refresh: true })).engine, true, source)
    return f(more)
  }
  const asked = await Promise.allSettled((auto ?? [to!]).map((x) => letIn(call, source, x, sandbox))),
    ins = asked.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  if (!ins.length)
    throw asked.find((x) => x.status === 'rejected')?.reason ?? new HostError('refused', t('box.m.autoNone'))
  try {
    return await f(auto ? { auto: ins.map((x) => x.host) } : { host: ins[0]!.host, ...more })
  } catch (e) {
    await Promise.all(ins.map((x) => x.undo()))
    throw e
  }
}
// Whether new chats on host start on «Auto», with the hosts that work as it is turned on. put: host's settings.
export const putAuto = (
  call: Call,
  host: string,
  hosts: HostState[],
  on: boolean,
  put: (box: object) => Promise<unknown>,
) => (on ? withBox(call, host, { auto: autoHosts(hosts.filter((h) => h.name !== host)) }, put) : put({ auto: null }))
export const autoHint = (auto: PeerHost[] | undefined) =>
  [t('box.f.autoHint'), auto && t('box.f.autoOn', { hosts: andList(auto.map(hostName)) })].filter(Boolean).join(' ')
// The same as withBox for an automation, which runs on each of sources: all of them get through to the host, or the pick fails. The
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
