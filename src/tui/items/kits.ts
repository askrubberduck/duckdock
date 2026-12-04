import {
  askChoices,
  freshAsk,
  kitAsk,
  kitHostLook,
  kitRole,
  kitRow,
  kitScriptLook,
  kitToolLook,
  kitToolSplit,
  kitToolsLine,
  kitWord,
  moveBanner,
  reviewText,
} from '../../client/kit-look.ts'
import type { Seen } from '../../client/kit-reads.ts'
import type { Stuck } from '../../client/kit-sync.ts'
import { AGENT_NAME } from '../../client/look.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import type { HostKit, KitConflict, KitReview, LibraryKit, Result } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

type KitsModel = {
  source: string // the kits' source (kitSource)
  lib: Result<'kit.list'> | undefined
  moves: { stuck: Stuck | null; other: string | null }
  have: Record<string, HostKit[]>
  hosts: HostState[]
}
type KitsActions = {
  assign: (name: string, hosts: 'all' | string[] | null) => Promise<unknown>
  remove: (name: string) => Promise<unknown>
  setDir: (dir: string) => Promise<unknown> // the library's folder on the source; its files move there
  resolve: (host: string, name: string, c: KitConflict, take: 'take' | 'keep') => Promise<unknown>
  importFile: (path: string) => Promise<string[]> // what in it looks like a key
  exportFile: (name: string, path: string) => Promise<string>
  capture: (line: string) => Promise<unknown>
  agent: () => unknown // the form of a chat that makes a kit
  editShell: (name: string) => Promise<boolean> // false: nothing changed
  edit: (k: LibraryKit) => Promise<unknown> // its editor (items/kit-edit.ts)
  note: (text: string) => void // a line on the notice bar
  review: (name: string) => Promise<KitReview>
  approve: (name: string, exec: string) => Promise<unknown>
  rerun: (host: string, name: string, script: boolean) => Promise<unknown>
  log: (host: string, name: string) => Promise<string>
  term: (host: string, name: string, argv: string[]) => Promise<unknown>
  answer: (host: string, name: string, tool: string | undefined, at: number, text: string) => Promise<unknown> // kit.answer
  fresh: (host: string, seen: Seen) => Promise<unknown> // the library there empty, its pending copy given up
  stop: (x: Stuck) => Promise<unknown> // the move that did not land stopped
  clock: () => number
  run: Run
  setPop: SetPop
}

// A tool's or a run's time: a running one's from its start, an ended one's as text.
const since = (l: { from?: number; time?: string }): Cell[] =>
  l.from !== undefined ? [[' ', C.dim, 'since', l.from]] : l.time ? [[` ${l.time}`, C.dim]] : []

// /kits: a row per library kit, its hosts' states under it. space: all hosts or none; h: the chosen hosts (a list);
// r: its conflicts, by number, then t (the kit's) or k (the host's); a: the folder's version's approval (y);
// enter: answer a host's question (kitAsk), ←→ its choices; t: a tool's install that asks or wants a password, in
// this terminal; x: run its tools and install.sh again on a host
// (by number); l: a host's log (by number); e: export it to a file here; d: remove the kit (y); i on any row: import
// a .ddkit by its path here; f on the source's line: the library's folder; p: its editor (its parts, a check each to add); o: the kit in a folder here and a shell in it, packed back on its exit; c: a new kit from a host's agent (name [host] [agent]);
// n: a chat that makes a kit;
// n on the move's line: start the library again (y), with two that hold one: n on the other host, o on the source; s there: stop the move that did not land (y).
export function kitsItems({ source, lib, moves, have, hosts }: KitsModel, a: KitsActions): Item[] {
  const importKit = () =>
    a.setPop((m) => ({
      k: 'rename',
      text: t('tui.kits.importPrompt'),
      q: '',
      up: m ?? undefined,
      save: (v) => a.importFile(v.trim()).then((ws) => ws.forEach((w) => a.note(t('kits.keyWarn', { at: w })))),
    }))
  const capture = () =>
    a.setPop((m) => ({ k: 'rename', text: t('tui.kits.capturePrompt'), q: '', up: m ?? undefined, save: a.capture }))
  const keys = { i: importKit, c: capture, ...(lib && !lib.pending && { n: () => void a.agent() }) }
  if (!lib) return [{ left: t('tui.kits.loading'), right: '', fg: C.dim, keep: true, keys }]
  const row = (k: Result<'kit.list'>['kits'][number]): Item => {
    const per = hosts.map((h) => {
      const mine = have[h.name]?.find((x) => x.name === k.name)
      return { h, mine, l: kitHostLook(k, h, mine) }
    })
    const status = kitRow(
      k,
      per.map((x) => ({ host: x.h.name, l: x.l })),
    )
    const conflicts = per.flatMap((x) => (x.mine?.conflicts ?? []).map((c) => ({ host: x.h.name, c })))
    const asks = per.flatMap(({ h, mine }) => {
      const q = mine && kitAsk(mine)
      return q ? [{ host: h.name, q }] : []
    })
    const lines: Cell[][] = [
      [
        [k.title ?? k.name, C.text],
        ...(k.title ? [[`  ${k.name}`, C.dim] as Cell] : []),
        [`  ${status.word}`, C[status.role]],
        ...(k.missing ? [] : [[`  ${k.version.slice(0, 4)}`, C.dim] as Cell]), // gone: the status says it
        [
          `  ${k.hosts === null ? t('kits.hostsNone') : k.hosts === 'all' ? t('kits.all') : k.own ? t('kits.own', { host: k.hosts.join(', ') }) : k.hosts.join(', ')}`,
          C.dim,
        ],
        ...(k.description ? [[`  ${k.description}`, C.dim] as Cell] : []),
      ],
      ...(k.tools ? [[[`  ${kitToolsLine(k.tools)}`, C.dim] as Cell]] : []),
      ...(per.some((x) => x.l.k !== 'none')
        ? [
            per
              .filter((x) => x.l.k !== 'none')
              .flatMap((x): Cell[] => [
                [`  ${x.h.name} `, C.dim],
                [kitWord(x.l), C[kitRole(x.l)]],
                ...since(x.l.k === 'running' ? x.l : {}),
              ]),
          ]
        : []),
      // per host: a line per tool not installed and install.sh, its state, its time and a failure's cause; the files
      // another kit puts; the installed ones as one line of counts
      ...per.flatMap(({ h, mine }): Cell[][] => {
        if (!mine) return []
        const split = kitToolSplit(mine.tools),
          sh = kitScriptLook(mine.script)
        return [
          ...split.open.flatMap((x): Cell[][] => {
            const l = kitToolLook(x)
            return [
              [
                [`    ${h.name} ${x.agent ? `${AGENT_NAME[x.agent]} ` : ''}${x.name} `, C.dim],
                [l.word, C[l.role]],
                ...since(l),
              ],
              ...(x.state === 'failed' && x.why ? [[[`      ${x.why}`, C.err] as Cell]] : []),
            ]
          }),
          ...(sh ? [[[`    ${h.name} ${sh.name} `, C.dim] as Cell, [sh.word, C[sh.role]] as Cell, ...since(sh)]] : []),
          ...(sh?.why ? [[[`      ${sh.why}`, C.err] as Cell]] : []),
          ...mine.shared.map((x): Cell[] => [[`    ${h.name} ${tn('kits.shared', x.files, { kit: x.kit })}`, C.dim]]),
          ...(split.installed ? [[[`    ${h.name} ${split.installed}`, C.dim] as Cell]] : []),
        ]
      }),
      // a question: its last lines, the keys
      ...asks.flatMap(({ host, q }): Cell[][] => [
        [
          [`    ${host} `, C.dim],
          [t('kits.state.asks', { tool: q.name }), C.warn],
          [' ', C.dim, 'since', q.ask.at],
        ],
        ...q.ask.text
          .trimEnd()
          .split('\n')
          .slice(-3)
          .map((l, i, all): Cell[] => [[`      ${l}`, i === all.length - 1 ? C.text : C.dim]]),
        [[`      ${t('tui.kits.askKeys')}`, C.dim]],
      ]),
      ...(k.approve ? [[[`  ${t('kits.waits', { name: k.name, v: k.version.slice(0, 4) })}`, C.warn] as Cell]] : []),
    ]
    // One host of hosts, by number (one alone: at once).
    const pickHost = (hosts: string[], go: (h: string) => void) =>
      hosts.length === 1
        ? go(hosts[0]!)
        : hosts.length
          && a.setPop((m) => ({
            k: 'choose',
            at: a.clock(),
            text: hosts
              .slice(0, 9)
              .map((h, i) => `${i + 1} ${h}`)
              .join('  '),
            up: m ?? undefined,
            opts: Object.fromEntries(hosts.slice(0, 9).map((h, i) => [String(i + 1), () => go(h)])),
          }))
    const pickConflict = () =>
      conflicts.length
      && a.setPop((m) => ({
        k: 'choose',
        at: a.clock(),
        text: conflicts
          .slice(0, 9)
          .map((x, i) => `${i + 1} ${x.host} ${x.c.path}: ${t(`kits.why.${x.c.reason}`)}`)
          .join('\n'),
        hint: t('tui.moveKeys'),
        up: m ?? undefined,
        opts: Object.fromEntries(
          conflicts.slice(0, 9).map((x, i) => [
            String(i + 1),
            () =>
              a.setPop({
                k: 'choose',
                at: a.clock(),
                text: `${x.host} ${x.c.path}`,
                hint: t('tui.kits.resolveKeys'),
                up: m ?? undefined,
                opts: {
                  t: () => void a.run(a.resolve(x.host, k.name, x.c, 'take')),
                  k: () => void a.run(a.resolve(x.host, k.name, x.c, 'keep')),
                },
              }),
          ]),
        ),
      }))
    const answer = () =>
      pickHost(
        asks.map((x) => x.host),
        (h) => {
          const { q } = asks.find((x) => x.host === h)!
          const picks = askChoices(q.ask.text).map(([v]) => v)
          a.setPop((m) => ({
            k: 'rename',
            text: t('tui.kits.answerTitle', {
              tool: q.name,
              host: h,
              q: q.ask.text.trimEnd().split('\n').at(-1) ?? '',
            }),
            q: picks[0] ?? '',
            ...(picks.length && { picks }),
            up: m ?? undefined,
            save: (v) => a.answer(h, k.name, q.tool, q.ask.at, v).then(() => a.note(t('ke.q.sent', { tool: q.name }))),
          }))
        },
      )
    return {
      lines,
      left: k.name,
      right: '',
      keep: true,
      ...(asks.length && { run: answer }),
      keys: {
        ...keys,
        space: () => void a.run(a.assign(k.name, k.hosts === null ? 'all' : null)),
        h: () =>
          a.setPop((m) => ({
            k: 'rename',
            text: t('tui.kits.hostsPrompt'),
            q: Array.isArray(k.hosts) ? k.hosts.join(', ') : '',
            up: m ?? undefined,
            save: (v) =>
              a.assign(
                k.name,
                v
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
              ),
          })),
        r: pickConflict,
        p: () => !k.missing && void a.run(a.edit(k)),
        o: () =>
          void a.run(
            a
              .editShell(k.name)
              .then((ch) => a.note(t(ch ? 'tui.kits.edited' : 'tui.kits.unchanged', { name: k.name }))),
          ),
        e: () =>
          a.setPop((m) => ({
            k: 'rename',
            text: t('tui.kits.exportPrompt'),
            q: `${k.name}.ddkit`,
            up: m ?? undefined,
            save: (v) =>
              a.exportFile(k.name, v.trim()).then((to) => a.note(t('tui.kits.exported', { name: k.name, to }))),
          })),
        a: () =>
          k.approve
          && void a.run(
            a.review(k.name).then((r) =>
              a.setPop((m) => ({
                k: 'choose',
                at: a.clock(),
                title: t('kits.approve.title', {
                  name: k.name,
                  from: r.from ? r.from.version.slice(0, 4) : '—',
                  to: r.to.version.slice(0, 4),
                }),
                text: `${t('kits.approve.scope', { n: per.filter((x) => x.l.k !== 'none').length })}\n\n${reviewText(r)}`,
                hint: t('tui.kits.approveKeys', { v: r.to.version.slice(0, 4) }),
                up: m ?? undefined,
                opts: { y: () => void a.run(a.approve(k.name, r.to.exec)) },
              })),
            ),
          ),
        t: () => {
          const q = asks.find((y) => y.q.argv)
          if (q) return void a.run(a.term(q.host, k.name, q.q.argv!))
          const x = per.find((y) => y.l.k === 'password' && y.mine)
          const tool = x?.mine?.tools.find((y) => y.state === 'password')
          if (x && tool?.argv) void a.run(a.term(x.h.name, k.name, tool.argv))
        },
        x: () =>
          pickHost(
            per.filter((y) => y.mine).map((y) => y.h.name),
            (h) => {
              const st = per.find((y) => y.h.name === h)?.mine?.script?.state
              void a.run(a.rerun(h, k.name, st === 'failed' || st === 'unknown'))
            },
          ),
        l: () =>
          pickHost(
            per.filter((y) => y.mine).map((y) => y.h.name),
            (h) =>
              void a.run(
                a.log(h, k.name).then((text) =>
                  a.setPop((m) => ({
                    k: 'choose',
                    at: a.clock(),
                    title: t('kits.logTitle', { name: k.name, host: h }),
                    text: text || t('kits.logNone'),
                    up: m ?? undefined,
                    opts: {},
                  })),
                ),
              ),
          ),
        d: () =>
          a.setPop((m) => ({
            k: 'choose',
            at: a.clock(),
            text: t('kits.removeAsk', { name: k.name }),
            up: m ?? undefined,
            opts: { y: () => void a.run(a.remove(k.name)) },
          })),
      },
    }
  }
  const banner = moveBanner(lib, source, moves),
    stuck = moves.stuck
  return [
    {
      left: `${source === 'local' ? t('kits.sourceLocal') : t('kits.sourceHub', { host: source })} · ${lib.dir}`,
      right: `f ${t('kits.dir')}`,
      fg: C.dim,
      keep: true,
      keys: {
        ...keys,
        f: () =>
          a.setPop((m) => ({
            k: 'rename',
            text: `${t('kits.dir')}: ${t('kits.dirHint')}`,
            q: lib.dir,
            up: m ?? undefined,
            save: (v) => a.setDir(v.trim()),
          })),
      },
    },
    ...(banner.text
      ? [
          {
            left: banner.text,
            right: stuck
              ? `s ${t('kits.stop')}`
              : banner.fresh.map((h, i) => `${'no'[i]} ${t('kits.fresh', { host: h })}`).join('  '),
            fg: C.warn,
            keep: true,
            keys: {
              ...keys,
              ...Object.fromEntries(
                banner.fresh.map((h, i) => [
                  'no'[i]!,
                  () => {
                    const ask = freshAsk(lib, source, h)
                    a.setPop((m) => ({
                      k: 'choose',
                      at: a.clock(),
                      text: ask.text,
                      up: m ?? undefined,
                      opts: { y: () => void a.run(a.fresh(h, ask.seen)) },
                    }))
                  },
                ]),
              ),
              ...(stuck && {
                s: () =>
                  a.setPop((m) => ({
                    k: 'choose',
                    at: a.clock(),
                    text: t(stuck.dead ? 'kits.stopAskDead' : 'kits.stopAsk', { from: stuck.host, to: stuck.to }),
                    up: m ?? undefined,
                    opts: { y: () => void a.run(a.stop(stuck)) },
                  })),
              }),
            },
          } satisfies Item,
        ]
      : []),
    ...(lib.kits.length ? lib.kits.map(row) : [{ left: t('kits.none'), right: '', fg: C.dim, keep: true, keys }]),
  ]
}
