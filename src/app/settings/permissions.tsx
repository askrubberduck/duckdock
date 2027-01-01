/** @jsxImportSource react */
// Settings › Permissions: how the hosts answer their agents' approval requests. All hosts' form holds each agent's mode of
// a new chat, the common rules, reviewer and review rounds (dock.json). A host's row holds its rules over them (the host layer, edited
// in place), its repos' rules (their files', read only), a command to test them on, and the
// reviewer that answers auto chats' asks next.
import { useState, type ReactNode } from 'react'

import { isAgent, traitsOf } from '../../agents.ts'
import { agentsOf } from '../../client/agents/acp.ts'
import { configLabel, typesafeOf } from '../../client/agents/models.ts'
import { agentName } from '../../client/look.ts'
import {
  DECISIONS,
  draftOf,
  examples,
  newDraft,
  readHostRules,
  ruleOf,
  savable,
  rootBlocked,
  rulePatch,
  reviewerPatch,
  roundsPatch,
  ruleRows,
  inheritedReview,
  testLine,
  newRuleKey,
  type RuleDraft,
  type RuleRow,
} from '../../client/settings/rules-edit.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { ruleText } from '../../lib/rules.ts'
import {
  type AgentId,
  agentOn,
  AGENTS,
  defaultPermissionOf,
  type DockSettings,
  type HostSettings,
  type PermissionMode,
  REVIEW_AGENT_ROUNDS,
  REVIEW_MS,
  REVIEW_STOP,
  RISKS,
  reviewVerdict,
  SCREEN_AGENTS,
  termAgents,
} from '../../protocol.ts'
import type { PermissionRule } from '../../schema/settings.ts'
import { permissions } from '../agents/body.tsx'
import { gateMenu } from '../agents/models.tsx'
import { isRemote } from '../tauri.ts'
import { AgentGlyph } from '../ui/icons.tsx'
import { Seg } from '../ui/menu.tsx'
import { Loading } from '../ui/ui.tsx'
import { useHostSettings } from './host.tsx'
import { AutoField, Err, Leave, Mark, Over, Row, Sec, useLoad, useSave } from './kit.tsx'

// The mode that a new chat of each agent starts in, the same setting as Settings › Agents', and under the rows what the
// picked modes leave working. reviewer: a model answers auto chats' asks here.
function ModesSec({
  app,
  agents,
  dock,
  hs,
  reviewer,
  write,
}: {
  app: boolean
  agents: readonly AgentId[]
  dock?: DockSettings
  hs?: HostSettings // the host's own, over dock's; none: all hosts' form
  reviewer: boolean
  write: (patch: unknown) => Promise<unknown>
}) {
  const s = useSave()
  const modes = agents.map((a) => [a, defaultPermissionOf(dock, hs, a, false)] as const)
  const set = (a: AgentId, defaultPermission: PermissionMode | null) =>
    void s.go(() => write({ agents: { [a]: { defaultPermission } } }))
  const unseen = modes.filter(([a, m]) => m === 'bypass' && !traitsOf(a).deniesAll).map(([a]) => agentName(a))
  return (
    <Sec
      id="modes"
      title={t('perm.modes')}
      note={t('perm.modesNote')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <Err e={s.err} />
      {modes.map(([a, mode]) => {
        const label = `${t('perm.modes')}: ${agentName(a)}`
        const seg = (
          <Seg
            name={`mode-${a}`}
            label={label}
            value={mode}
            // all hosts' bypass is the default, so it is none of its own
            onChange={(p) => set(a, app && p === 'bypass' ? null : p)}
            options={permissions()}
          />
        )
        return (
          <Row
            key={a}
            id={`mode-${a}`}
            title={
              <span className="hstack gap-2">
                {isAgent(a) && <AgentGlyph agent={a} />}
                {agentName(a)}
              </span>
            }
          >
            {/* an agent over ACP has no value for all hosts */}
            {app || !isAgent(a) ? (
              seg
            ) : (
              <Over
                own={hs?.agents?.[a]?.defaultPermission !== undefined}
                inherited={t(`perm.${defaultPermissionOf(dock, undefined, a, false)}`)}
                label={label}
                onOwn={() => set(a, mode)}
                onInherit={() => set(a, null)}
              >
                {seg}
              </Over>
            )}
          </Row>
        )
      })}
      {modes.some(([, m]) => m === 'bypass') && (
        <p className="muted">
          <b className="warn">{t('perm.bypass')}</b> {t('perm.bypassLeaves')}
          {unseen.length > 0 && ` ${t('perm.bypassUnseen', { agents: unseen.join(', ') })}`}
        </p>
      )}
      {!reviewer && modes.some(([, m]) => m === 'auto') && (
        <p className="muted">
          <b>{t('perm.auto')}</b> {t(app ? 'perm.autoNoCommon' : 'perm.autoNoReviewer')}
        </p>
      )}
    </Sec>
  )
}

const PERM_ROLE = { allow: 'ok', ask: 'warn', deny: 'err' } as const

const DecisionChip = ({ d }: { d: PermissionRule['decision'] }) => (
  <span className={`mono ${PERM_ROLE[d]}`}>{t(`perm.d.${d}`)}</span>
)

// app: saves a patch of dock.json, every host's (dock), in place of the host's own.
export function PermissionsPage({
  client,
  h,
  app,
  dock,
}: {
  client: Client
  h: HostState
  app?: (patch: unknown) => Promise<unknown>
  dock?: DockSettings
}) {
  const { v, hs, err, reload, loading } = useHostSettings(client, h)
  const write = (patch: unknown) => (app ? app(patch) : client.call(h.name, 'settings.setHost', { patch }).then(reload))
  const all = app ? undefined : v?.app?.permissions, // every host's, as this host holds it
    own = app ? dock?.permissions : hs?.permissions,
    inh = inheritedReview(all)
  const s = useSave()
  const list = ruleRows(all?.rules, own?.rules ?? {})
  const [edit, setEdit] = useState<{ k?: string; d: RuleDraft; was: RuleDraft } | null>(null)
  const openRule = (d: RuleDraft, k?: string) => setEdit({ k, d, was: d })
  const typeRule = (d: RuleDraft) => setEdit((x) => x && { ...x, d })
  const [probe, setProbe] = useState('')
  const hit = testLine(Object.fromEntries(list.map((x) => [x.k, x.r])), probe)
  // one rule a write, by its name (k): another writer's rules stay
  const save = (k: string, r: PermissionRule | null) =>
    s.go(() => write(rulePatch(k, r))).then((ok) => ok && setEdit(null))
  // Each repo's file rules here, read only; its allow shows as ignored.
  const [read] = useLoad(() => readHostRules(client.call, h.name, h.projects), [h.name, h.connected, h.projects.length])
  const repos = read?.repos
  // layer: where the rule comes from, for a repo's rule its name
  const row = (r: PermissionRule, x?: RuleRow, layer?: string, k = x?.k) =>
    edit && k !== undefined && edit.k === k ? (
      <tr key={k}>
        <td colSpan={5}>
          <RuleEditor
            d={edit.d}
            set={typeRule}
            save={() => void save(k, ruleOf(edit.d))}
            cancel={() => setEdit(null)}
            busy={s.busy}
          />
        </td>
      </tr>
    ) : (
      <tr
        key={k ?? ruleText(r)}
        className={hit?.rule === r ? 'hit' : undefined}
      >
        <td>
          <DecisionChip d={r.decision} />
        </td>
        <td className={`mono${x?.at === 'all' ? ' muted' : ''}`}>
          {r.tool !== undefined && <span className="muted">{t('perm.tool')} </span>}
          {ruleText(r)}
          {r.prefix && ' …'}
        </td>
        <td className="meta">
          {layer
            ?? (app
              ? t('settings.allHosts')
              : x?.at === 'all'
                ? t('accounts.scope')
                : t('perm.onlyHost', { host: h.name }))}
          {x?.weaker && <span className="warn"> · {t('perm.weaker', { d: t(`perm.d.${x.weaker}`) })}</span>}
        </td>
        <td className="xs muted">{r.why || '—'}</td>
        <td className="num">
          {x && !app && x.at !== 'own' && (
            <span className="hstack gap-1">
              <button
                type="button"
                className="btn ghost sm"
                aria-label={`${t('env.own')}: ${ruleText(r)}`}
                onClick={() => openRule(draftOf(r), x.k)}
              >
                {t('env.own')}
              </button>
              {x.at === 'over' && (
                <button
                  type="button"
                  className="btn ghost sm"
                  aria-label={`${t('settings.asAllHosts')}: ${ruleText(r)}`}
                  onClick={() => void save(x.k, null)}
                >
                  {t('settings.asAllHosts')}
                </button>
              )}
            </span>
          )}
          {k !== undefined && (app || x?.at === 'own') && (
            <span className="hstack gap-1">
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => openRule(draftOf(r), k)}
              >
                {t('perm.edit')}
              </button>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => void save(k, null)}
              >
                {t('perm.delete')}
              </button>
            </span>
          )}
          {k === undefined && <span className="meta">{t('perm.readOnly')}</span>}
        </td>
      </tr>
    )
  // a host's own value over every host's; all hosts' form, the control alone
  const over = (mine: boolean, text: string, take: object, drop: object, label: string, control: ReactNode) =>
    app ? (
      control
    ) : (
      <Over
        own={mine}
        inherited={text}
        label={label}
        onOwn={() => void s.go(() => write(take))}
        onInherit={() => void s.go(() => write(drop))}
      >
        {control}
      </Over>
    )
  const addBtn = !edit && (
    <button
      type="button"
      className="btn solid sm"
      onClick={() => openRule(newDraft())}
    >
      + {t('perm.add')}
    </button>
  )
  return (
    <>
      <Leave
        on={!!edit && edit.d !== edit.was}
        discard={() => setEdit(null)}
      />
      {!app && hs && h.root && rootBlocked(hs, v?.app?.env).length > 0 && (
        <div className="banner warn">{t('host.root.banner')}</div>
      )}
      {hs && (!app || dock) && (
        <ModesSec
          app={!!app}
          agents={app ? AGENTS : agentsOf(h.name).filter((a) => agentOn(hs, a))}
          dock={app ? dock : v?.app}
          hs={app ? undefined : hs}
          reviewer={!!(own?.review?.model ?? inh.review)}
          write={write}
        />
      )}
      <Sec
        id="rules"
        title={t('perm.rules')}
        note={t(app ? 'perm.allNote' : 'perm.rulesNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <Err
          e={err || s.err}
          retry={err ? reload : undefined}
        />
        <Loading on={loading} />
        {hs && (
          <>
            {!app && (
              <div className="hrow gap-2">
                <input
                  className="input mono grow"
                  name="probe"
                  value={probe}
                  placeholder={t('perm.probe')}
                  aria-label={t('perm.probe')}
                  onChange={(e) => setProbe(e.target.value)}
                />
                {probe.trim()
                  && (hit ? (
                    <>
                      <DecisionChip d={hit.decision} />
                      <span className="xs muted">{t('perm.probeBy', { rule: ruleText(hit.rule) })}</span>
                    </>
                  ) : (
                    <span className="xs muted">{t('perm.probeNone')}</span>
                  ))}
                {addBtn}
              </div>
            )}
            {(list.length > 0
              || (edit && edit.k === undefined)
              || (!app && repos?.some((p) => p.rules.length > 0 || p.ignored > 0))) && (
              <table className="table perm-rules">
                <thead>
                  <tr>
                    <th>{t('perm.answer')}</th>
                    <th>{t('perm.what')}</th>
                    <th>{t('perm.layer')}</th>
                    <th>{t('perm.why')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((x) => row(x.r, x))}
                  {edit && edit.k === undefined && (
                    <tr>
                      <td colSpan={5}>
                        <RuleEditor
                          d={edit.d}
                          set={typeRule}
                          save={() => void save(newRuleKey(), ruleOf(edit.d))}
                          cancel={() => setEdit(null)}
                          busy={s.busy}
                        />
                      </td>
                    </tr>
                  )}
                  {!app
                    && repos?.flatMap((p) => [
                      ...p.rules.map((r) => row(r, undefined, t('perm.fromRepo', { repo: p.name }))),
                      ...(p.ignored > 0
                        ? [
                            <tr key={`${p.name}/ignored`}>
                              <td
                                colSpan={5}
                                className="xs warn"
                              >
                                {tn('perm.ignored', p.ignored)}
                              </td>
                            </tr>,
                          ]
                        : []),
                    ])}
                </tbody>
              </table>
            )}
            {app && <div className="hrow justify-end">{addBtn}</div>}
          </>
        )}
      </Sec>
      {hs && (
        <Sec
          id="reviewer"
          title={t('perm.reviewer')}
          note={t('perm.reviewerNote')}
        >
          <Row
            id="reviewerModel"
            title={t('perm.reviewerModel')}
          >
            {over(
              own?.review?.model !== undefined,
              configLabel(inh.review, typesafeOf(hs).provider.model),
              reviewerPatch(inh.review),
              reviewerPatch(null),
              t('perm.reviewer'),
              gateMenu({
                call: client.call,
                host: h.name,
                typesafe: typesafeOf(hs).provider.model,
                cur: own?.review?.model,
                set: (c) => void s.go(() => write(reviewerPatch(c ?? (app ? null : false)))),
                note: t('perm.reviewerModel'),
              }),
            )}
            {!(own?.review?.model ?? inh.review) && <span className="muted">{t('perm.reviewerOff')}</span>}
          </Row>
          <Row
            id="agentRounds"
            title={t('perm.agentRounds')}
            desc={t('perm.agentRoundsNote')}
          >
            {over(
              own?.review?.agentRounds !== undefined,
              String(inh.agentRounds),
              roundsPatch(inh.agentRounds),
              roundsPatch(null),
              t('perm.agentRounds'),
              <AutoField
                label=""
                aria-label={t('perm.agentRounds')}
                type="number"
                min={1}
                value={own?.review?.agentRounds === undefined ? '' : String(own.review.agentRounds)}
                placeholder={String(REVIEW_AGENT_ROUNDS)}
                name="agent-rounds"
                save={(x) => s.go(() => write(roundsPatch(x ? Number(x) : null)))}
              />,
            )}
          </Row>
          {(app || isRemote) && (
            <>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('perm.risk')}</th>
                    <th>{t('perm.asked')}</th>
                    <th>{t('perm.notAsked')}</th>
                  </tr>
                </thead>
                <tbody>
                  {RISKS.map((r) => (
                    <tr key={r}>
                      <td>{t(`perm.risk.${r}`)}</td>
                      {[true, false].map((asked) => (
                        <td key={String(asked)}>
                          <DecisionChip d={reviewVerdict(r, asked)} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">
                {t('perm.reviewerStop', {
                  row: REVIEW_STOP.row,
                  of: REVIEW_STOP.of,
                  last: REVIEW_STOP.last,
                  s: REVIEW_MS / 1000,
                })}
              </p>
            </>
          )}
        </Sec>
      )}
      {hs && !app && (
        <Sec
          id="agentTerms"
          title={t('dock.terms')}
        >
          <Row
            id="agentTermsMay"
            title={t('screen.set.agents')}
            desc={t('perm.termsHint')}
          >
            <Seg
              name="agentTerms"
              label={t('screen.set.agents')}
              value={termAgents(hs.terms)}
              onChange={(v) => void s.go(() => write({ terms: v === 'off' ? null : { agents: v } }))}
              options={SCREEN_AGENTS.map((value) => ({ value, label: t(`screen.agents.${value}`) }))}
            />
          </Row>
        </Sec>
      )}
    </>
  )
}

// A rule's form, in place in the list (and under an approval's "Always…" without examples). The command is one line,
// as typed in a terminal; | joins a word's alternatives. Save waits till every example passes.
export function RuleEditor({
  d,
  set,
  save,
  cancel,
  busy,
  saveLabel,
  bare,
}: {
  d: RuleDraft
  set: (d: RuleDraft) => void
  save: () => void
  cancel: () => void
  busy?: boolean
  saveLabel?: string
  bare?: boolean // no kind switch and no examples: "Always…"
}) {
  const ex = examples(d),
    r = ruleOf(d)
  const lines = (k: 'match' | 'notMatch') => (
    <label className="vstack gap-1">
      <span className="xs muted">{t(`perm.${k}`)}</span>
      <textarea
        className="textarea mono"
        rows={2}
        name={k}
        value={d[k].join('\n')}
        placeholder={t(`perm.${k}Hint`)}
        onChange={(e) => set({ ...d, [k]: e.target.value.split('\n') })}
      />
      {ex[k].map((x) => (
        <span
          key={x.s}
          className={`xs mono ${x.ok ? 'ok' : 'err'}`}
        >
          {x.ok ? '✓' : '✕'} {x.s}
          {!x.ok && ` · ${t(k === 'match' ? 'perm.misses' : 'perm.catches')}`}
        </span>
      ))}
    </label>
  )
  return (
    <div className="card">
      <div className="setting-row compact first">
        <span className="muted">{t('perm.answer')}</span>
        <span className="setting-ctl">
          <Seg
            value={d.decision}
            name="decision"
            label={t('perm.answer')}
            options={DECISIONS.map((x) => ({ value: x, label: t(`perm.do.${x}`) }))}
            onChange={(decision) => set({ ...d, decision })}
          />
        </span>
      </div>
      {!bare && (
        <div className="setting-row compact">
          <span className="muted">{t('perm.what')}</span>
          <span className="setting-ctl">
            <Seg
              value={d.kind}
              name="kind"
              label={t('perm.what')}
              options={[
                { value: 'command', label: t('perm.command') },
                { value: 'tool', label: t('perm.tool') },
              ]}
              onChange={(kind) => set({ ...d, kind })}
            />
          </span>
        </div>
      )}
      <label className="setting-row compact">
        <span className="muted">{t(d.kind === 'tool' ? 'perm.tool' : 'perm.command')}</span>
        <span className="vstack">
          <input
            className="input mono"
            name="line"
            value={d.line}
            placeholder={d.kind === 'tool' ? 'Edit, duckdock.ticket_create' : 'git push|push-all'}
            onChange={(e) => set({ ...d, line: e.target.value })}
          />
          {r?.prefix && (
            <span className="word-bar">
              {r.prefix.map((alts, i) => (
                <span
                  key={i}
                  className="pword"
                >
                  {alts.join(` ${t('perm.or')} `)}
                </span>
              ))}
              <span className="pword any">… {t('perm.anyAfter')}</span>
            </span>
          )}
        </span>
      </label>
      {d.decision === 'deny' && (
        <label className="setting-row compact">
          <span className="muted">{t('perm.why')}</span>
          <span className="vstack gap-1">
            <input
              className="input"
              name="why"
              value={d.why}
              onChange={(e) => set({ ...d, why: e.target.value })}
            />
            <small className="muted">{t('perm.whyHint')}</small>
          </span>
        </label>
      )}
      {!bare && (
        <details open={d.match.length + d.notMatch.length > 0}>
          <summary className="muted">{t('perm.examples')}</summary>
          <div className="perm-ex">
            {lines('match')}
            {lines('notMatch')}
          </div>
        </details>
      )}
      <div className="hrow justify-end gap-2">
        <button
          type="button"
          className="btn ghost"
          onClick={cancel}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={busy || !savable(d)}
          onClick={save}
        >
          {saveLabel ?? t('perm.save')}
        </button>
      </div>
    </div>
  )
}
