// Containers that chats run commands in, as both frontends say them, and the choice of one for a chat.
import { t, tn } from '../i18n/index.ts'
import {
  type BoxEngineState,
  type BoxNet,
  type BoxList,
  type BoxRow,
  HostError,
  isKind,
  type PoolGiver,
  type PoolRun,
  type PoolWait,
  type PoolWhy,
  openToAll,
  type ProjectId,
  type Session,
  type WorkspaceId,
} from '../protocol.ts'
import type { BoxChoice, PeerHost } from '../settings-schema.ts'
import { bytes } from './archive-rule.ts'
import type { Role } from './look.ts'
import { labOn, scope } from './scope.ts'
import { ago, timer } from './store.ts'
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
// The pool: why a command runs on a host or not, and what a host has.
const secs = (sec: number) => timer(sec * 1000)
export function poolWhy(w: PoolWhy): string {
  if (w.k === 'cores') return tn('pool.why.cores', Math.ceil(w.need), { free: Math.floor(w.free) })
  if (w.k === 'memory' || w.k === 'big') return t(`pool.why.${w.k}`, { need: bytes(w.need), free: bytes(w.free) })
  if (w.k === 'queue') return t('pool.why.queue', { n: w.n })
  if (w.k === 'first' || w.k === 'slower') return t(`pool.why.${w.k}`, { time: secs(w.sec) })
  return t(`pool.why.${w.k}`)
}
export const poolWaits = (w: PoolWait) => t('pool.waits', { cmd: w.cmd, why: poolWhy(w.why) })
export const poolGiver = (x: PoolGiver) =>
  t('pool.by', { name: x.name || x.by, when: ago(x.at), hosts: tn('pool.hosts', x.hosts) })
export const poolSize = (x: { cores: number; memory: number }) =>
  [tn('pool.cores', Math.floor(x.cores)), bytes(x.memory)].join(' · ')
// What it runs, and how many usual ones fit beside; none: not in the pool, or a hostd before 0.16.0.
export const poolRuns = ({ pool }: BoxList) =>
  pool?.room
  && [pool.room.running, pool.more !== undefined && t('pool.more', { n: pool.more ? `~${pool.more}` : 0 })]
    .filter((x) => x !== false)
    .join(' · ')
export const poolRunText = (r: PoolRun) =>
  [
    r.from || t('box.m.this'),
    poolSize({ cores: Math.ceil(r.cores), memory: r.memory ?? 0 }),
    ago(Date.now() - r.at),
  ].join(' · ')
export const poolState = (h: HostState, l: BoxList | null | undefined): { role: Role; word: string } =>
  !h.connected
    ? { role: 'muted', word: t('box.m.off') }
    : !l
      ? { role: 'muted', word: t('common.loading') }
      : l.engine.state === 'docker'
        ? { role: 'err', word: t('pool.noDocker') }
        : !l.pool
          ? { role: 'muted', word: t('pool.old') }
          : l.pool.give
            ? { role: 'ok', word: t('pool.in') }
            : { role: 'muted', word: t('pool.own') }
// The free part of all that this list's hosts give.
export const poolFree = (l: BoxList[]) =>
  l.reduce(
    (n, x) => ({ cores: n.cores + (x.pool?.room?.cores ?? 0), memory: n.memory + (x.pool?.room?.memory ?? 0) }),
    { cores: 0, memory: 0 },
  )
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
// pool: its heavy commands may go to any host of the pool, or its sandbox. auto: with it, on a host before 0.16.0, which has the
// hosts named, in the same two ways.
export type BoxPick = { to?: string | PeerHost; sandbox?: boolean; pool?: boolean; auto?: (string | PeerHost)[] }
export const pickOf = (b: BoxChoice | undefined): BoxPick => ({
  ...{ to: b?.host, sandbox: b?.sandbox },
  ...((b?.pool || b?.auto) && { pool: true }),
})
const hostName = (x: string | PeerHost) => (typeof x === 'object' ? x.name : x)
export const boxPickName = ({ to, sandbox, pool }: BoxPick, source: string) =>
  [pool ? t('box.pool') : to ? hostName(to) : source, sandbox && t('step.sandbox')].filter(Boolean).join(' · ')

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
// The projects that say what a sandbox of the workspace may reach: its own, and a task's repositories.
export const boxProjects = (h: HostState | undefined, ws: WorkspaceId): ProjectId[] =>
  h?.workspaces.filter((w) => w.id === ws || w.parent === ws).map((w) => w.projectId) ?? []
// What they open to it. A host before 0.16.0 says nothing: its sandboxes have all the internet.
export const boxNet = async (call: Call, host: string, projects: ProjectId[]) =>
  openToAll(
    await Promise.all(
      projects.map((project) =>
        call(host, 'settings.get', { project }).then(
          ({ effective: { sandbox: x } }) => ({ network: 'all', ...x }) as const,
        ),
      ),
    ),
  )
// Opens site to the project's sandboxes, or shuts it again, on this host.
export async function openSite(call: Call, host: string, project: ProjectId, site: string, open: boolean) {
  const { sites = [] } = (await call(host, 'settings.get', { project })).effective.sandbox ?? {}
  const next = [...sites.filter((x) => x !== site), ...(open ? [site] : [])]
  await call(host, 'settings.setLocal', { project, patch: { sandbox: { sites: next } } })
}
// Whether to is this client's host: by its machine once that is known, else by the name it was picked under.
export const isBoxAt = (to: string | PeerHost, host: string, now: BoxesNow) =>
  typeof to === 'string' ? to === host : now[host] ? now[host].machine === to.machine : (to.host ?? 'local') === host
// Whether the chat takes a choice: the lab is on or a choice is there.
export const boxesOn = (s: Pick<Session, 'box'>) => labOn('boxes') || !!s.box
// Whether the host picked is one of this client's and is down.
export const boxDown = ({ to }: BoxPick, hosts: HostState[], now: BoxesNow) =>
  !!to && hosts.some((h) => isBoxAt(to, h.name, now) && !h.connected)

const GB = 2 ** 30
const spec = (host: string) => {
  const l = scope.read('hosts').by[host]?.load.at(-1)
  return l && t('box.m.spec', { cpus: l.cpus, free: Math.round(l.memAvailable / GB) })
}
// The hosts that a chat before 0.16.0 names for the pool: connected, and with Docker as far as is known.
const autoHosts = (others: HostState[], now: BoxesNow = {}) =>
  others.filter((h) => h.connected && now[h.name]?.engine.state !== 'docker').map((h) => h.name)
// The chooser's rows: the pool (none with no other host), the chat's host, the sandbox, and the other hosts: only those
// that the chat has already, unless its host is before 0.16.0 or fixed. fixed: an automation's, whose pool is for sandboxes.
// others: the hosts it offers besides source; now: what each said of its containers as the chooser opened. pick: the
// choice that the row makes.
type BoxOption = { on: boolean; off: boolean; note?: string; pick: BoxPick }
export function boxOptions({
  source,
  others,
  now,
  pick: { to, sandbox, pool },
  fixed,
  net: open,
}: {
  source: string
  others: HostState[]
  now: BoxesNow
  pick: BoxPick
  fixed?: boolean
  net?: BoxNet // what the project opens to its sandboxes; none: not known yet
}): { pool?: BoxOption; hosts: (BoxOption & { host: string })[]; sandbox: BoxOption } {
  const at = to ? others.find((h) => isBoxAt(to, h.name, now)) : undefined
  const target = to ? at?.name : source,
    there = target === undefined ? undefined : now[target],
    engine = there?.engine.state
  // an automation of several hosts has no source: any of them tells the pool
  const mine = now[source] ?? (fixed ? Object.values(now).find((l) => l?.pool?.hosts.length) : undefined),
    old = mine?.auto && !mine.pool ? autoHosts(others, now) : undefined,
    n = old?.length ?? mine?.pool?.hosts.length ?? 0
  const lists = [source, ...others.map((h) => h.name)].flatMap((h) => now[h] ?? []),
    inPool = lists.filter((l) => l === mine || mine?.pool?.hosts.some((x) => x.machine === l.machine)),
    known = inPool.filter((l) => l.pool?.room)
  const noBox = pool
    ? old
      ? t('box.m.poolSandbox')
      : inPool.length > n && inPool.every((l) => l.engine.state !== 'ready')
        ? t('box.m.poolGvisor')
        : undefined
    : engine === 'docker'
      ? t('box.m.noDocker', { host: target! })
      : engine === 'gvisor'
        ? t('box.m.gvisor', { host: target! })
        : undefined
  const net = there?.limits.network === false ? t('box.m.netOff') : open && t(`box.m.net.${open}`)
  // The pool has them all: one that the chat names already stays to be seen.
  const shown = fixed || !mine?.pool ? others : others.filter((h) => h === at)
  return {
    ...((fixed ? pool || (n && !old) : pool || n || (others.length && mine?.auto)) && {
      pool: {
        on: !!pool,
        off: !n,
        note: fixed
          ? t('box.m.poolFixed')
          : !n
            ? t('box.m.poolNone')
            : known.length > 1
              ? t('pool.free', { size: poolSize(poolFree(known)), hosts: tn('pool.hosts', known.length) })
              : t('box.m.poolNote', { n: n + 1 }),
        pick: { pool: true, ...(old ? { auto: old } : { sandbox: fixed || sandbox }) },
      },
    }),
    hosts: [
      {
        host: source,
        on: !to && !pool,
        off: false,
        note: sandbox ? undefined : t('box.m.thisNote'),
        pick: { sandbox },
      },
      ...shown.map((h) => {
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
      pick: { to, pool: pool && !fixed, sandbox: !sandbox },
    },
  }
}
// What the choice means for the chat, under the rows.
export function boxFoot({ to, sandbox, pool }: BoxPick, source: string, now: BoxesNow) {
  if (pool) return t(sandbox ? 'box.m.footPoolSandbox' : 'box.m.footPool', { source })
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
// back. auto goes on without a host that fails, as long as one is left.
export async function withBox<T>(
  call: Call,
  source: string,
  { to, sandbox, pool, auto }: BoxPick,
  f: (box: BoxChoice) => Promise<T>,
): Promise<T> {
  const more = sandbox ? { sandbox: true as const } : {}
  if (pool && !auto) return f({ pool: true, ...more })
  if (!auto && (!to || to === source)) {
    if (sandbox) canRun((await call(source, 'box.list', { refresh: true })).engine, true, source)
    return f(more)
  }
  const asked = await Promise.allSettled((auto ?? [to!]).map((x) => letIn(call, source, x, sandbox))),
    ins = asked.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  if (!ins.length)
    throw asked.find((x) => x.status === 'rejected')?.reason ?? new HostError('refused', t('box.m.poolNone'))
  try {
    return await f(auto ? { auto: ins.map((x) => x.host) } : { host: ins[0]!.host, ...more })
  } catch (e) {
    await Promise.all(ins.map((x) => x.undo()))
    throw e
  }
}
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
