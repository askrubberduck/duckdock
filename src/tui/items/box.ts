// Containers that chats run commands in: /run's chooser and the host popup's section.
import {
  BOX_LIMITS,
  boxFoot,
  boxHost,
  boxKey,
  boxLook,
  boxName,
  boxOptions,
  endBox,
  engineDown,
  engineName,
  poolGiver,
  poolRuns,
  poolRunText,
  poolSize,
} from '../../client/box/box.ts'
import { bytes } from '../../client/format.ts'
import { installKey, installOf } from '../../client/installs/installs.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Installable } from '../../install-cmd.ts'
import type { AgentId } from '../../protocol.ts'
import type { Box } from '../hooks/use-box.ts'
import type { HostInfo } from '../hooks/use-host-info.ts'
import { C } from '../views.tsx'
import { type Item, type Run, type SetPop } from './pop.ts'

const WRAP = 66 // a menu's width less its frame and marks
const lines = (s: string, less = 0) => Bun.wrapAnsi(s, WRAP - less, { hard: true }).split('\n')
// Text under a row, each line a row of its own that runs nothing. Of a menu that filters, so not sticky (note).
const wrapped = (id: string, s: string, pre = '', more: Partial<Item> = {}): Item[] =>
  lines(s, pre.length).map((x, i) => ({ id: `${id}/${i}`, left: pre + x, right: '', fg: C.dim, keep: true, ...more }))

// /run: enter picks a host, space turns the sandbox on or off from any row. Its text and what the choice means under it.
export function boxItems(
  {
    source,
    all,
    now,
    net,
    busy,
    pick,
    agent,
  }: { source: string; all: HostState[]; agent?: AgentId } & Pick<Box, 'now' | 'busy' | 'pick'>
    & Partial<Pick<Box, 'net'>>,
  { set }: Pick<Box, 'set'>,
): Item[] {
  const { pool, hosts, sandbox } = boxOptions({ source, all, now, pick, net, agent })
  const flip = () => !sandbox.off && set(sandbox.pick)
  const to = busy && !busy.pool ? (busy.to ? boxHost(busy.to, all, now)?.name : source) : undefined
  const head = t('box.m.head', { source })
  return [
    { left: head, right: '', head: true, lines: lines(head).map((x) => [[x, C.dim]]) },
    ...(pool
      ? [
          {
            id: 'pool',
            left: `${pool.on ? '✓' : ' '} ${t('box.pool')}`,
            right: busy?.pool ? t('common.loading') : '',
            cur: pool.on,
            keep: true,
            ...(pool.off ? { fg: C.dim } : { run: () => set(pool.pick, true) }),
            keys: { space: flip },
          },
          ...wrapped('pool', pool.note ?? '', '    ', { keys: { space: flip } }),
        ]
      : []),
    ...hosts.map((x): Item => ({
      id: `host/${x.host}`,
      left: `${x.on ? '✓' : ' '} ${x.host}${x.host === source ? ` (${t('box.m.this')})` : ''}`,
      right: x.host === to ? t('common.loading') : (x.note ?? ''),
      cur: x.on,
      keep: true,
      ...(x.off ? { fg: C.dim } : { run: () => set(x.pick, true) }),
      keys: { space: flip },
    })),
    {
      id: 'sandbox',
      left: `${sandbox.on ? '[x]' : '[ ]'} ${t('box.sandbox')}`,
      right: '',
      keep: true,
      ...(sandbox.off ? { fg: C.dim } : { run: flip }),
      keys: { space: flip },
    },
    ...wrapped('sandbox', sandbox.note ?? '', '    ', { keys: { space: flip } }),
    ...wrapped('foot', `\n${boxFoot(pick, source, now)}`, '', { keys: { space: flip } }),
  ]
}

// The host popup's: the engine, the limits, the containers and the hosts whose chats run commands here.
export function hostBoxItems(
  { host, boxes, hosts }: { host: string; boxes?: HostInfo['boxes']; hosts: HostState[] },
  {
    call,
    run,
    setPop,
    reread,
    install,
  }: {
    call: Client['call']
    run: Run
    setPop: SetPop
    install: (host: string, tool: Installable) => Promise<unknown>
  } & Pick<HostInfo, 'reread'>,
): Item[] {
  if (boxes?.host !== host) return []
  const { l, err, own } = boxes,
    h = hosts.find((x) => x.name === host)
  if (!l) return wrapped('box/none', err || t('common.loading'), '', { fg: err ? C.err : C.dim })
  const put = (box: object) => call(host, 'settings.setHost', { patch: { box } }).then(() => reread(host))
  const ask = (text: string, act: () => Promise<unknown>) =>
    setPop((m) => ({ k: 'choose', at: Date.now(), text, up: m ?? undefined, opts: { y: act } }))
  const flag = (k: 'apple' | 'battery' | 'give' | 'network', def: boolean): Item[] => {
    const on = own?.[k] ?? def
    return [
      {
        id: `box/${k}`,
        left: `${t(`box.f.${k}`)}: ${t(on ? 'tui.on' : 'tui.off')}`,
        right: '↻',
        keep: true,
        run: () => run(put({ [k]: !on === def ? null : !on })),
      },
      ...wrapped(`box/${k}`, t(`box.f.${k}Hint`), '  '),
    ]
  }
  // Its install, through its whole run: a failed one opens its log (retry, terminal).
  const putIn = (tool: Installable, left: string, act: string, hint: string): Item => {
    const x = installOf(installKey(host, tool)),
      going = x && x.code === undefined
    return {
      id: `box/${tool}`,
      left,
      right: going ? t('install.installing') : x ? t('install.showLog') : act,
      ...(going ? { keep: true } : { run: x ? x.show : () => ask(`${act}?\n${hint}`, () => install(host, tool)) }),
    }
  }
  const e = l.engine
  return [
    ...(e.state === 'ready'
      ? wrapped('box/engine', engineName(e))
      : e.state === 'docker'
        ? [
            ...wrapped('box/engine', engineDown(e, host).why, '', { fg: C.err }),
            ...wrapped('box/docker', engineDown(e, host).hint),
          ]
        : [{ ...putIn('gvisor', t('box.gvisor'), t('box.install'), t('box.gvisorHint')), fg: C.warn }]),
    ...(e.apple === undefined
      ? []
      : e.apple
        ? flag('apple', true)
        : [
            putIn('apple-container', t('box.f.apple'), t('box.appleInstall'), t('box.f.appleHint')),
            ...wrapped('box/apple', t('box.f.appleHint'), '  '),
          ]),
    ...flag('give', true),
    ...(l.pool.room
      ? [
          {
            id: 'box/pool',
            left: `${t('pool.col.runs')}: ${poolRuns(l)}`,
            right: `${t('pool.col.free')}: ${poolSize(l.pool.room)}`,
            keep: true,
          },
          ...(l.pool.runs ?? []).flatMap((r) =>
            wrapped(`box/pool/${r.at}/${r.cmd}`, `${r.cmd} · ${poolRunText(r)}`, '  '),
          ),
        ]
      : []),
    ...BOX_LIMITS.map(([k, unit]): Item => {
      const v = String(own?.[k] ?? l.limits[k])
      return {
        id: `box/${k}`,
        left: `${t(`box.f.${k}`)}: ${v} ${t(unit)}`,
        right: '⏎',
        run: () =>
          setPop((m) => ({
            k: 'rename',
            text: `${t(`box.f.${k}`)}, ${t(unit)}`,
            q: v,
            note: t(`box.f.${k}Hint`),
            up: m ?? undefined,
            // empty: the default again; no number goes as typed, for the schema to refuse
            save: (q) => put({ [k]: q.trim() ? Number(q) || q : null }),
          })),
      }
    }),
    ...flag('battery', false),
    ...flag('network', true),
    ...l.boxes.map((b): Item => {
      const name = [b.from, boxName(b, h)].filter(Boolean).join(' / '),
        act = t(b.state === 'run' ? 'box.stop' : 'box.drop')
      return {
        id: `box/at/${boxKey(b)}`,
        left: name,
        right: [boxLook(b).word, b.sandbox && t('step.sandbox'), bytes(b.disk)].filter(Boolean).join(' · '),
        ...(b.state === 'build' ? { keep: true } : { run: () => ask(`${act}: ${name}?`, () => endBox(call, host, b)) }),
      }
    }),
    ...l.from.map((x): Item => ({
      id: `box/from/${x.machine}`,
      left: t('box.from', { host: x.name }),
      right: t('box.revoke'),
      run: () =>
        ask(`${t('box.revoke')}: ${x.name}?\n${t('box.fromHint')}`, () =>
          call(host, 'box.revoke', { machine: x.machine }),
        ),
    })),
    ...(l.pool.by ?? []).map((x): Item => ({
      id: `box/by/${x.by}`,
      left: poolGiver(x),
      right: t('common.remove'),
      run: () =>
        ask(`${t('common.remove')}: ${poolGiver(x)}?\n${t('pool.byHint')}`, () =>
          call(host, 'box.pool', { set: { by: x.by } }),
        ),
    })),
  ]
}
