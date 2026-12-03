import { configLabel } from '../../client/models.ts'
import {
  DECISIONS,
  draftOf,
  examples,
  newDraft,
  permSummary,
  ruleOf,
  testLine,
  newRuleKey,
  type HostRules,
  type RuleDraft,
} from '../../client/rules-edit.ts'
import { t, tn } from '../../i18n/index.ts'
import { REVIEW_AGENT_ROUNDS, type GateConfig } from '../../protocol.ts'
import { ruleText, type RuleDecision } from '../../rules.ts'
import type { PermissionRule } from '../../settings-schema.ts'
import { C } from '../views.tsx'
import { gatePick, type Cell, type Item, type Run, type SetPop } from './pop.ts'

type PermissionsModel = {
  hosts: { name: string; connected: boolean }[]
  rules: Record<string, HostRules | undefined> // each connected host's, once read
}
export type PermissionsActions = {
  save: (host: string, k: string, r: PermissionRule | null) => Promise<unknown> // one rule of the host layer, by name
  review: (host: string, c: GateConfig | null) => Promise<unknown> // the host's reviewer (null: off)
  codexServer: (host: string, on: boolean) => Promise<unknown> // one codex app-server for the host's chats
  agentRounds: (host: string, n: number | null) => Promise<unknown> // the review rounds a chat's agent may start (null: default)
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

// /permissions: a host a row (its rule count), its rules under it (e edits one, d deletes it), its repos' file rules
// (read only), from any row a adds a rule to that host, t tests a command on its rules; its reviewer's row last, m
// picking its model as a factory gate's (gatePick); then codex's shared app-server, o turning it on or off; then the
// review rounds a chat's agent may start, n typing the count (empty: the default).
export function permissionItems(
  { hosts, rules }: PermissionsModel,
  { save, review, codexServer, agentRounds, say, clock, run, setPop }: PermissionsActions,
): Item[] {
  return hosts.flatMap((h): Item[] => {
    const hr = rules[h.name]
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
    const own = hr.rules
    const put = (k: string, r: PermissionRule | null) => save(h.name, k, r)
    const keys = {
      a: () => editRule(newDraft(), (r) => put(newRuleKey(), r), { clock, setPop, say }),
      t: () =>
        setPop({
          k: 'rename',
          text: t('perm.probe'),
          q: '',
          save: async (v) => {
            const hit = testLine(own, v)
            say(
              hit
                ? `${t(`perm.d.${hit.decision}`)} · ${t('perm.probeBy', { rule: ruleText(hit.rule) })}`
                : t('perm.probeNone'),
            )
          },
        }),
    }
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
        left: h.name,
        right: '',
        keep: true,
        keys,
        lines: [
          [
            [h.name, C.text],
            [`  ${permSummary(hr)}`, C.dim],
          ],
        ],
      },
      ...Object.entries(own).map(([k, r]): Item => ({
        left: `${h.name} ${ruleText(r)}`,
        right: '',
        keep: true,
        lines: [line(r)],
        keys: {
          ...keys,
          e: () => editRule(draftOf(r), (x) => put(k, x), { clock, setPop, say }),
          d: () =>
            setPop({
              k: 'choose',
              at: clock(),
              text: t('tui.perm.delete', { rule: ruleText(r) }),
              opts: { y: () => run(put(k, null)) },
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
        left: `${h.name} ${t('perm.reviewer')}`,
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
              host: h.name,
              title: `${t('perm.reviewer')} · ${h.name}`,
              pick: gatePick(hr.review, hr.typesafe, (c) => review(h.name, c)),
            }),
        },
        lines: [
          [
            [`  ${t('perm.reviewer')}: `, C.dim],
            hr.review ? [configLabel(hr.review, hr.typesafe), C.text] : [t('perm.reviewerOff'), C.dim],
            ['  (m)', C.dim],
          ],
        ],
      },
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
      },
      {
        left: `${h.name} ${t('perm.agentRounds')}`,
        right: '',
        keep: true,
        keys: {
          ...keys,
          n: () =>
            setPop({
              k: 'rename',
              text: t('tui.perm.agentRounds', { n: REVIEW_AGENT_ROUNDS }),
              q: hr.agentRounds === undefined ? '' : String(hr.agentRounds),
              save: async (v) => run(agentRounds(h.name, v.trim() ? Number(v) : null)),
            }),
        },
        lines: [
          [
            [`  ${t('perm.agentRounds')}: `, C.dim],
            [String(hr.agentRounds ?? REVIEW_AGENT_ROUNDS), hr.agentRounds === undefined ? C.dim : C.text],
            ['  (n)', C.dim],
          ],
        ],
      },
    ]
  })
}
