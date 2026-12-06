import { configLabel } from '../../client/models.ts'
import {
  DECISIONS,
  draftOf,
  inheritedReview,
  examples,
  newDraft,
  permSummary,
  ruleRows,
  ruleOf,
  testLine,
  newRuleKey,
  type HostRules,
  type RuleDraft,
} from '../../client/rules-edit.ts'
import { spawnUnder } from '../../client/spawn.ts'
import { tasksUnder } from '../../client/tasks.ts'
import { t, tn } from '../../i18n/index.ts'
import type { GateConfig } from '../../protocol.ts'
import { ruleText, type RuleDecision } from '../../rules.ts'
import type { PermissionRule } from '../../settings-schema.ts'
import { C } from '../views.tsx'
import { gatePick, type Cell, type Item, type Run, type SetPop } from './pop.ts'
import { spawnItems } from './spawn.ts'
import { taskItems } from './tasks.ts'

type PermissionsModel = {
  hosts: { name: string; connected: boolean }[]
  rules: Record<string, HostRules | undefined> // each connected host's, once read
  all?: HostRules | { locked: string } // every host's (dock.json), over the hosts; locked: why it is not safe to write
}
export type PermissionsActions = {
  // host '': every host's. One rule of the layer, by name.
  save: (host: string, k: string, r: PermissionRule | null) => Promise<unknown>
  review: (host: string, c: GateConfig | false | null) => Promise<unknown> // the reviewer (false: off, null: none here)
  codexServer: (host: string, on: boolean) => Promise<unknown> // one codex app-server for the host's chats
  agentRounds: (host: string, n: number | null) => Promise<unknown> // the review rounds a chat's agent may start (null: none here)
  write: (host: string, patch: object) => Promise<unknown> // a patch of the layer's settings
  say: (s: string) => void
  clock: () => number
  run: Run
  setPop: SetPop
}
const LOOK: Record<RuleDecision, string> = { allow: C.ok, ask: C.warn, deny: C.err }
const TOOL = 'tool:' // "tool:Edit" in the command's prompt: a tool rule

// A rule's prompts, one after another: its answer (1 2 3), its command (or tool:<name>), for a deny its why, then the
// commands it must catch and must not, ; between them; done gets the rule once every example holds (a failed one is
// said and its prompt opens again). d: what they start from (a rule edited, "always" on a request's command).
// note: said over the command line (a cut the agent proposed, so the human sees the line is not the whole command).
export function editRule(
  d: RuleDraft,
  done: (r: PermissionRule) => Promise<unknown>,
  a: Pick<PermissionsActions, 'clock' | 'setPop' | 'say'>,
  note?: string,
) {
  const finish = (x: RuleDraft) => {
    const r = ruleOf(x)
    return r ? done(r) : Promise.resolve(a.say(`✕ ${t('tui.perm.noCommand')}`))
  }
  // the examples typed, split at a ; outside quotes (a quoted one stays in its word)
  const split = (v: string) => {
    const out = ['']
    let q = ''
    for (const c of v) {
      if (q) q = c === q ? '' : q
      else if (c === "'" || c === '"') q = c
      else if (c === ';') {
        out.push('')
        continue
      }
      out[out.length - 1] += c
    }
    return out.map((x) => x.trim()).filter(Boolean)
  }
  const example = (x: RuleDraft, at: 'match' | 'notMatch', next: (y: RuleDraft) => unknown) =>
    a.setPop({
      k: 'rename',
      text: t(`tui.perm.${at}`),
      q: x[at].join('; '),
      save: async (v) => {
        const y = { ...x, [at]: split(v) }
        const bad = examples(y)[at].find((e) => !e.ok)
        if (!bad) return next(y)
        a.say(`✕ ${t(`perm.${at}`)}: ${bad.s}`)
        example(y, at, next)
      },
    })
  const tests = (x: RuleDraft) => example(x, 'match', (y) => example(y, 'notMatch', finish))
  const why = (x: RuleDraft) =>
    a.setPop({ k: 'rename', text: t('tui.perm.why'), q: x.why, save: async (v) => tests({ ...x, why: v }) })
  const line = (x: RuleDraft) =>
    a.setPop({
      k: 'rename',
      text: note ? `${note} ${t('tui.perm.line', { bar: '|' })}` : t('tui.perm.line', { bar: '|' }),
      q: x.kind === 'tool' ? TOOL + x.line : x.line,
      save: async (v) => {
        const tool = v.trim().startsWith(TOOL)
        const y: RuleDraft = { ...x, kind: tool ? 'tool' : 'command', line: tool ? v.trim().slice(TOOL.length) : v }
        return y.decision === 'deny' ? why(y) : tests(y)
      },
    })
  a.setPop({
    k: 'choose',
    at: a.clock(),
    text: t('tui.perm.answer', { now: t(`perm.d.${d.decision}`) }),
    hint: DECISIONS.map((x, i) => `${i + 1} ${t(`perm.do.${x}`)}`).join(' · '),
    opts: Object.fromEntries(DECISIONS.map((x, i) => [String(i + 1), () => line({ ...d, decision: x })])),
  })
}

// All hosts' layer first, then each host's; one that is not safe to write, off line or not read yet says so in a row.
function layerItems(
  { hosts, rules, all }: PermissionsModel,
  body: (h: { name: string }, hr: HostRules, label: string, common: boolean) => Item[],
): Item[] {
  const layers = [...(all ? [{ name: '', connected: true }] : []), ...hosts]
  return layers.flatMap((h): Item[] => {
    const common = h.name === '' // All hosts
    if (common && all && 'locked' in all)
      return [
        {
          left: t('settings.allHosts'),
          right: '',
          lines: [[[t('settings.allHosts'), C.text]], [[`  ${all.locked}`, C.warn]]],
        },
      ]
    const hr = !common ? rules[h.name] : all && !('locked' in all) ? all : undefined
    if (!h.connected || !hr)
      return [
        {
          left: h.name,
          right: '',
          lines: [
            [
              [h.name, C.dim],
              [`  ${t(h.connected ? 'common.loading' : 'tui.perm.down')}`, C.dim],
            ],
          ],
        },
      ]
    return body(h, hr, common ? t('settings.allHosts') : h.name, common)
  })
}

// /permissions: a host a row (its rule count), its rules under it (e edits one, d deletes it), its repos' file rules
// (read only), from any row a adds a rule to that host, t tests a command on its rules; its reviewer's row last, m
// picking its model as a factory gate's (gatePick); then codex's shared app-server, o turning it on or off; then the
// review rounds a chat's agent may start, n typing the count (empty: every host's). All hosts' rows first, the same but t and o;
// a host shows its own over them, e on one of theirs makes the host's in its place, d gives theirs back.
export function permissionItems(
  model: PermissionsModel,
  { save, review, codexServer, agentRounds, say, clock, run, setPop }: Omit<PermissionsActions, 'write'>,
): Item[] {
  const { hosts } = model
  return layerItems(model, (h, hr, label, common) => {
    const list = ruleRows(hr.app?.rules, hr.rules),
      inh = inheritedReview(hr.app),
      reviewer = hr.review ?? inh.review
    const put = (k: string, r: PermissionRule | null) => save(h.name, k, r)
    const keys = {
      a: () => editRule(newDraft(), (r) => put(newRuleKey(), r), { clock, setPop, say }),
      ...(!common && {
        t: () =>
          setPop({
            k: 'rename',
            text: t('perm.probe'),
            q: '',
            save: async (v) => {
              const hit = testLine(Object.fromEntries(list.map((x) => [x.k, x.r])), v)
              say(
                hit
                  ? `${t(`perm.d.${hit.decision}`)} · ${t('perm.probeBy', { rule: ruleText(hit.rule) })}`
                  : t('perm.probeNone'),
              )
            },
          }),
      }),
    }
    // Off: at All hosts none, on a host over theirs; a host's own can go back to theirs
    const pick = gatePick(hr.review ?? inh.review, hr.typesafe, (c) => review(h.name, c ?? (common ? null : false)))
    const back = {
      label: `${t('settings.asAllHosts')} (${configLabel(inh.review, hr.typesafe)})`,
      checked: hr.review === undefined,
      pick: () => review(h.name, null),
    }
    const reviewerPick = common
      ? pick
      : { ...pick, head: [back, ...pick.head!.map((x) => ({ ...x, checked: x.checked && hr.review !== undefined }))] }
    const line = (r: PermissionRule, dim?: boolean): Cell[] => [
      [`  ${t(`perm.d.${r.decision}`).padEnd(10)}`, dim ? C.dim : LOOK[r.decision]],
      [
        `${r.tool !== undefined ? `${t('perm.tool')} ` : ''}${ruleText(r)}${r.prefix ? ' …' : ''}`,
        dim ? C.dim : C.text,
      ],
      ...(r.why ? [[`  ${r.why}`, C.dim] as Cell] : []),
    ]
    return [
      {
        left: label,
        right: '',
        keep: true,
        keys,
        lines: [
          [
            [label, C.text],
            [`  ${permSummary(hr, common)}`, C.dim],
          ],
        ],
      },
      ...list.map(({ k, r, at, weaker }): Item => ({
        left: `${label} ${ruleText(r)}`,
        right: '',
        keep: true,
        lines: [
          [
            ...line(r, at === 'all'),
            ...(at === 'all' ? [[`  ${t('accounts.scope')}`, C.dim] as Cell] : []),
            ...(weaker ? [[`  ${t('perm.weaker', { d: t(`perm.d.${weaker}`) })}`, C.warn] as Cell] : []),
          ],
        ],
        keys: {
          ...keys,
          e: () => editRule(draftOf(r), (x) => put(k, x), { clock, setPop, say }),
          ...(at !== 'all' && {
            d: () =>
              setPop({
                k: 'choose',
                at: clock(),
                text: t('tui.perm.delete', { rule: ruleText(r) }),
                opts: { y: () => run(put(k, null)) },
              }),
          }),
        },
      })),
      ...hr.repos.flatMap((p): Item[] => [
        {
          left: `${h.name} ${p.name}`,
          right: '',
          keys,
          lines: [[[`  ${t('perm.fromRepo', { repo: p.name })}`, C.dim]]],
        },
        ...p.rules.map((r): Item => ({
          left: `${h.name} ${p.name} ${ruleText(r)}`,
          right: '',
          keys,
          lines: [line(r, true)],
        })),
        ...(p.ignored
          ? [{ left: '', right: '', keys, lines: [[[`  ${tn('perm.ignored', p.ignored)}`, C.warn] as Cell]] }]
          : []),
      ]),
      {
        left: `${label} ${t('perm.reviewer')}`,
        right: '',
        keep: true,
        keys: {
          ...keys,
          m: () =>
            setPop({
              k: 'menu',
              kind: 'modelPick',
              q: '',
              idx: 0,
              host: h.name || hosts.find((x) => x.connected)?.name, // whose models it lists
              title: `${t('perm.reviewer')} · ${label}`,
              pick: reviewerPick,
            }),
        },
        lines: [
          [
            [`  ${t('perm.reviewer')}: `, C.dim],
            reviewer
              ? [configLabel(reviewer, hr.typesafe), hr.review === undefined ? C.dim : C.text]
              : [t('perm.reviewerOff'), C.dim],
            ['  (m)', C.dim],
          ],
        ],
      },
      ...(common
        ? []
        : [
            {
              left: `${h.name} codex`,
              right: '',
              keep: true,
              keys: { ...keys, o: () => run(codexServer(h.name, !hr.codexServer)) },
              lines: [
                [
                  [`  codex · ${t('perm.codexServer')}: `, C.dim],
                  [t(hr.codexServer ? 'tui.on' : 'tui.off'), hr.codexServer ? C.text : C.dim],
                  ['  (o)', C.dim],
                ],
              ],
            } as Item,
          ]),
      {
        left: `${label} ${t('perm.agentRounds')}`,
        right: '',
        keep: true,
        keys: {
          ...keys,
          n: () =>
            setPop({
              k: 'rename',
              text: t('tui.perm.agentRounds', { n: inh.agentRounds }),
              q: hr.agentRounds === undefined ? '' : String(hr.agentRounds),
              save: async (v) => run(agentRounds(h.name, v.trim() ? Number(v) : null)),
            }),
        },
        lines: [
          [
            [`  ${t('perm.agentRounds')}: `, C.dim],
            [String(hr.agentRounds ?? inh.agentRounds), hr.agentRounds === undefined ? C.dim : C.text],
            ['  (n)', C.dim],
          ],
        ],
      },
    ]
  })
}

// /subchats: a layer a row, the bounds of its chats' subchats under it (spawnItems), with the Labs' tasks the matrix.
export function subchatItems(
  model: PermissionsModel & { tasks?: boolean },
  { write, run, setPop }: Pick<PermissionsActions, 'write' | 'run' | 'setPop'>,
): Item[] {
  return layerItems(model, (h, hr, label) => {
    const at = { label, host: h.name || model.hosts.find((x) => x.connected)?.name }
    const put = { write: (patch: object) => write(h.name, patch), run, setPop }
    return [
      { left: label, right: '', lines: [[[label, C.text]]], keep: true },
      ...spawnItems({ ...at, own: hr.spawn, under: spawnUnder([hr.appSpawn]) }, put),
      ...(model.tasks ? taskItems({ ...at, own: hr.tasks, under: tasksUnder([hr.appTasks]) }, put) : []),
    ]
  })
}
