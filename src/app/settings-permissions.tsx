/** @jsxImportSource react */
// Settings › Permissions & runtime: how the hosts answer their agents' approval requests. All hosts' form holds the
// common rules, reviewer and review rounds (dock.json). A host's row holds its rules over them (the host layer, edited
// in place), its repos' rules (their files', read only), a command to test them on, and the
// reviewer that answers auto chats' asks next.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { configLabel } from '../client/models.ts'
import {
  DECISIONS,
  draftOf,
  examples,
  newDraft,
  readHostRules,
  ruleOf,
  savable,
  rulePatch,
  reviewerPatch,
  roundsPatch,
  ruleRows,
  inheritedReview,
  testLine,
  newRuleKey,
  hostRulesOf,
  permSummary,
  type RuleDraft,
  type RuleRow,
} from '../client/rules-edit.ts'
import { readSettings } from '../client/scope.ts'
import { spawnUnder } from '../client/spawn.ts'
import { tasksUnder } from '../client/tasks.ts'
import type { Client, HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { type DockSettings, REVIEW_AGENT_ROUNDS, REVIEW_MS, REVIEW_STOP, RISKS, reviewVerdict } from '../protocol.ts'
import { ruleText } from '../rules.ts'
import type { PermissionRule } from '../settings-schema.ts'
import { gateMenu, lab } from './models.tsx'
import { useHostSettings } from './settings-host.tsx'
import { AutoField, Err, Loading, Mark, Over, Sec, useLoad, useSave } from './settings-kit.tsx'
import { SpawnSec } from './settings-spawn.tsx'
import { TasksSec } from './settings-tasks.tsx'
import { isRemote } from './tauri.ts'
import { Seg } from './ui/menu.tsx'

// The flow over the hosts: what a request passes through, each step a section of a host's row.
export function PermFlow() {
  return (
    <div className="perm-flow">
      {(['agent', 'rules', 'reviewer', 'you'] as const).map((k, i) => (
        <span key={k}>
          {i > 0 && <span className="dim">→</span>}
          <span className="st">
            <b>{t(`perm.flow.${k}`)}</b>
            <small className="dim">{t(`perm.flow.${k}Note`)}</small>
          </span>
        </span>
      ))}
    </div>
  )
}

// Each connected host's row line (permSummary), read as the page opens (on), after its page saves (saved), and as the
// window comes back into focus (another client may have changed it: hostd sends no settings change). A reply older
// than the host's latest read is dropped.
export function usePermSummaries(client: Pick<Client, 'call'>, hosts: HostState[], on: boolean) {
  const [sums, setSums] = useState<Record<string, string>>({})
  const reads = useRef(new Map<string, number>())
  const read = (host: string) => {
    const n = (reads.current.get(host) ?? 0) + 1
    reads.current.set(host, n)
    return readSettings(client.call, host).then(
      (v) => reads.current.get(host) === n && setSums((x) => ({ ...x, [host]: permSummary(hostRulesOf(v)) })),
      () => {},
    )
  }
  const up = hosts
    .filter((h) => h.connected)
    .map((h) => h.name)
    .join(' ')
  useEffect(() => {
    if (!on) return
    const all = () =>
      up
        .split(' ')
        .filter(Boolean)
        .forEach((h) => void read(h))
    all()
    addEventListener('focus', all)
    return () => removeEventListener('focus', all)
  }, [on, up])
  return { of: (h: HostState) => sums[h.name] ?? null, saved: (host: string) => void read(host) }
}

const DecisionChip = ({ d, off }: { d: PermissionRule['decision']; off?: boolean }) => (
  <span className={`perm-chip ${d}${off ? ' off' : ''}`}>{t(`perm.d.${d}`)}</span>
)

// app: saves a patch of dock.json, every host's (dock), in place of the host's own.
export function PermissionsPage({
  client,
  h,
  saved,
  app,
  dock,
}: {
  client: Client
  h: HostState
  saved?: () => void
  app?: (patch: unknown) => Promise<unknown>
  dock?: DockSettings
}) {
  const { v, hs, err, reload: load, loading } = useHostSettings(client, h)
  const reload = () => load().then(saved)
  const write = (patch: unknown) => (app ? app(patch) : client.call(h.name, 'settings.setHost', { patch }).then(reload))
  const all = app ? undefined : v?.app?.permissions, // every host's, as this host holds it
    own = app ? dock?.permissions : hs?.permissions,
    inh = inheritedReview(all)
  const s = useSave()
  const list = ruleRows(all?.rules, own?.rules ?? {})
  const [edit, setEdit] = useState<{ k?: string; d: RuleDraft } | null>(null)
  const [probe, setProbe] = useState('')
  const hit = testLine(Object.fromEntries(list.map((x) => [x.k, x.r])), probe)
  // one rule a write, by its name (k): another writer's rules stay
  const save = (k: string, r: PermissionRule | null) =>
    s.go(() => write(rulePatch(k, r))).then((ok) => ok && setEdit(null))
  // Each repo's file rules here, read only; its allow shows as ignored.
  const [read] = useLoad(() => readHostRules(client.call, h.name, h.projects), [h.name, h.connected, h.projects.length])
  const repos = read?.repos
  const row = (r: PermissionRule, x?: RuleRow, k = x?.k) =>
    edit && k !== undefined && edit.k === k ? (
      <RuleEditor
        key={k}
        d={edit.d}
        set={(d) => setEdit({ k, d })}
        save={() => void save(k, ruleOf(edit.d))}
        cancel={() => setEdit(null)}
        busy={s.busy}
      />
    ) : (
      <div
        key={k ?? ruleText(r)}
        className={`perm-rule${hit?.rule === r ? ' hl' : ''}`}
      >
        <DecisionChip d={r.decision} />
        <span>
          {r.tool !== undefined && <span className="dim">{t('perm.tool')} </span>}
          <span className={`mono${x?.at === 'all' ? ' dim' : ''}`}>{ruleText(r)}</span>
          {r.prefix && <span className="perm-word any">…</span>}
          {r.why && <span className="dim small"> · {r.why}</span>}
        </span>
        {x && !app && x.at !== 'own' && (
          <span className="dim small">
            {x.at === 'all' && t('accounts.scope')}
            {x.weaker && <span className="warn">{t('perm.weaker', { d: t(`perm.d.${x.weaker}`) })}</span>}{' '}
            <button
              type="button"
              className="link"
              aria-label={`${t('archive.own')}: ${ruleText(r)}`}
              onClick={() => setEdit({ k: x.k, d: draftOf(r) })}
            >
              {t('archive.own')}
            </button>
            {x.at === 'over' && (
              <>
                {' '}
                <button
                  type="button"
                  className="link"
                  aria-label={`${t('archive.inherit')}: ${ruleText(r)}`}
                  onClick={() => void save(x.k, null)}
                >
                  {t('archive.inherit')}
                </button>
              </>
            )}
          </span>
        )}
        {k !== undefined && (app || x?.at === 'own') && (
          <span className="row">
            {!app && <span className="dim small">{t('perm.onlyHost', { host: h.name })}</span>}
            <span className="acts">
              <button
                type="button"
                className="ghost sm"
                onClick={() => setEdit({ k, d: draftOf(r) })}
              >
                {t('perm.edit')}
              </button>
              <button
                type="button"
                className="ghost sm"
                onClick={() => void save(k, null)}
              >
                {t('perm.delete')}
              </button>
            </span>
          </span>
        )}
      </div>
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
  return (
    <>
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
              <div className="row perm-probe">
                <input
                  className="input mono"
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
                      <span className="dim small">{t('perm.probeBy', { rule: ruleText(hit.rule) })}</span>
                    </>
                  ) : (
                    <span className="dim small">{t('perm.probeNone')}</span>
                  ))}
              </div>
            )}
            <div className="perm-rules">
              {list.map((x) => row(x.r, x))}
              {edit && edit.k === undefined && (
                <RuleEditor
                  d={edit.d}
                  set={(d) => setEdit({ d })}
                  save={() => void save(newRuleKey(), ruleOf(edit.d))}
                  cancel={() => setEdit(null)}
                  busy={s.busy}
                />
              )}
              {!app
                && repos?.map(
                  (p) =>
                    (p.rules.length > 0 || p.ignored > 0) && (
                      <div key={p.name}>
                        <div className="perm-grp dim small">{t('perm.fromRepo', { repo: p.name })}</div>
                        {p.rules.map((r) => row(r))}
                        {p.ignored > 0 && <div className="warn small perm-grp">{tn('perm.ignored', p.ignored)}</div>}
                      </div>
                    ),
                )}
            </div>
            {!edit && (
              <div className="row">
                <button
                  type="button"
                  className="ghost sm"
                  onClick={() => setEdit({ d: newDraft() })}
                >
                  + {t('perm.add')}
                </button>
              </div>
            )}
          </>
        )}
      </Sec>
      {hs && (
        <Sec
          id="reviewer"
          title={t('perm.reviewer')}
          note={t('perm.reviewerNote')}
        >
          <div className="row">
            <span className="dim">{t('perm.reviewerModel')}</span>
            {over(
              own?.review?.model !== undefined,
              configLabel(inh.review, hs.typesafe?.model),
              reviewerPatch(inh.review),
              reviewerPatch(null),
              t('perm.reviewer'),
              gateMenu({
                call: client.call,
                host: h.name,
                typesafe: hs.typesafe?.model,
                cur: own?.review?.model,
                set: (c) => void s.go(() => write(reviewerPatch(c ?? (app ? null : false)))),
                note: t('perm.reviewerModel'),
              }),
            )}
            {!(own?.review?.model ?? inh.review) && <span className="dim small">{t('perm.reviewerOff')}</span>}
          </div>
          <div className="row">
            <span className="dim">{t('perm.agentRounds')}</span>
            {over(
              own?.review?.agentRounds !== undefined,
              String(inh.agentRounds),
              roundsPatch(inh.agentRounds),
              roundsPatch(null),
              t('perm.agentRounds'),
              <AutoField
                label=""
                type="number"
                min={1}
                value={own?.review?.agentRounds === undefined ? '' : String(own.review.agentRounds)}
                placeholder={String(REVIEW_AGENT_ROUNDS)}
                name="agent-rounds"
                save={(x) => s.go(() => write(roundsPatch(x ? Number(x) : null)))}
              />,
            )}
          </div>
          <p className="dim small">{t('perm.agentRoundsNote')}</p>
          {(app || isRemote) && (
            <>
              <table className="perm-matrix">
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
              <p className="dim small">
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
      {hs && (
        <SpawnSec
          call={client.call}
          host={h.name}
          own={app ? dock?.spawn : hs.spawn}
          under={spawnUnder([app ? undefined : v?.app?.spawn])}
          write={write}
          base={!!app}
        />
      )}
      {hs && !app && (lab('tasks') || lab('factory')) && (
        <TasksSec
          call={client.call}
          host={h.name}
          own={hs.tasks}
          under={tasksUnder([v?.app?.tasks])}
          write={write}
        />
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
    <label className="perm-f">
      <span className="dim">{t(`perm.${k}`)}</span>
      <span>
        <textarea
          className="input mono"
          rows={2}
          name={k}
          value={d[k].join('\n')}
          placeholder={t(`perm.${k}Hint`)}
          onChange={(e) => set({ ...d, [k]: e.target.value.split('\n') })}
        />
        <span className="perm-live">
          {ex[k].map((x) => (
            <span
              key={x.s}
              className={`perm-word ${x.ok ? 'ok' : 'bad'}`}
            >
              {x.s} {x.ok ? '✓' : `✕ ${t(k === 'match' ? 'perm.misses' : 'perm.catches')}`}
            </span>
          ))}
        </span>
      </span>
    </label>
  )
  return (
    <div className="perm-edit">
      <div className="perm-f">
        <span className="dim">{t('perm.answer')}</span>
        <Seg
          value={d.decision}
          name="decision"
          label={t('perm.answer')}
          options={DECISIONS.map((x) => ({ value: x, label: t(`perm.do.${x}`) }))}
          onChange={(decision) => set({ ...d, decision })}
        />
      </div>
      {!bare && (
        <div className="perm-f">
          <span className="dim">{t('perm.what')}</span>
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
        </div>
      )}
      <label className="perm-f">
        <span className="dim">{t(d.kind === 'tool' ? 'perm.tool' : 'perm.command')}</span>
        <span>
          <input
            className="input mono"
            name="line"
            value={d.line}
            placeholder={d.kind === 'tool' ? 'Edit, duckdock.ticket_create' : 'git push|push-all'}
            onChange={(e) => set({ ...d, line: e.target.value })}
          />
          {r?.prefix && (
            <span className="perm-live">
              {r.prefix.map((alts, i) => (
                <span
                  key={i}
                  className="perm-word"
                >
                  {alts.join(` ${t('perm.or')} `)}
                </span>
              ))}
              <span className="perm-word any">… {t('perm.anyAfter')}</span>
            </span>
          )}
        </span>
      </label>
      {d.decision === 'deny' && (
        <label className="perm-f">
          <span className="dim">{t('perm.why')}</span>
          <span>
            <input
              className="input"
              name="why"
              value={d.why}
              onChange={(e) => set({ ...d, why: e.target.value })}
            />
            <small className="dim">{t('perm.whyHint')}</small>
          </span>
        </label>
      )}
      {!bare && (
        <details open={d.match.length + d.notMatch.length > 0}>
          <summary className="dim small">{t('perm.examples')}</summary>
          {lines('match')}
          {lines('notMatch')}
        </details>
      )}
      <div className="row">
        <span className="grow" />
        <button
          type="button"
          className="ghost"
          onClick={cancel}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !savable(d)}
          onClick={save}
        >
          {saveLabel ?? t('perm.save')}
        </button>
      </div>
    </div>
  )
}
