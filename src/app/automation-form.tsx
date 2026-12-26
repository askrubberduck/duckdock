/** @jsxImportSource react */
// The automation's form (automations.tsx): what to do, when and where, with one sentence of what will happen.
import { type ReactNode, useEffect, useState } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import {
  type AutoForm,
  automationOf,
  byScripts,
  inSandbox,
  oneHost,
  placeOf,
  type Source,
  SOURCES,
  sumText,
  tellsEvent,
  templateForm,
  TEMPLATES,
} from '../client/automation-form.ts'
import { autoActs, type Automations } from '../client/automation-reads.ts'
import { atText, cronOf, EVERY, myZone, type Period, PERIODS, weekday, type When } from '../client/automation-when.ts'
import { hostsText, placeText, type Repo, sameRepo } from '../client/automations.ts'
import { groupList, toggleGroup } from '../client/kit-look.ts'
import { readHost, useViewReads } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { type Automation, type AutomationId, automationOn, DUCK_EVENTS, type SessionId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { ModelMenu, type Slot } from './models.tsx'
import {
  hasReviewer,
  PermChip,
  PlanBadge,
  PlanGlyph,
  planKey,
  type PlanToggle,
  useHostSettingsValue,
} from './perm-plan.tsx'
import { Chev } from './ui/icons.tsx'
import { Select, Toggles } from './ui/menu.tsx'
import { Dialog, DialogX, Switch } from './ui/ui.tsx'

const ACTS = ['chat', 'run', 'send', 'ticket'] as const
const PLACES = ['repo', 'folder', 'own'] as const
const HOSTS = ['all', 'groups', 'machines'] as const
const flip = <T,>(xs: readonly T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x])
const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="frow">
    {label}
    <div className="au-ctl">{children}</div>
  </div>
)

export function AutomationForm({
  client,
  autos,
  repos,
  init,
  from,
  was,
  slot,
  close,
  saved,
}: {
  client: WsClient
  autos: Automations
  repos: readonly Repo[]
  init: AutoForm
  from?: string // the template that init came from
  was?: Automation
  slot: Slot
  close: () => void
  saved: (id: AutomationId) => void
}) {
  const { machines, groups } = autos
  const [f, setF] = useState(init)
  const [tpl, setTpl] = useState<string>(from ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const put = (x: Partial<AutoForm>) => setF((y) => ({ ...y, ...x }))
  const when = (x: Partial<When>) => put({ when: { ...f.when, ...x } })
  const whole = automationOf(f, was),
    lacks = 'lacks' in whole ? whole.lacks : undefined
  const timed = f.source === 'schedule',
    times = useTimes(client, cronOf(f.when), f.tz)
  // the host whose models and approvals the task's chips show
  const at =
      (f.hosts.kind === 'machines' ? f.hosts.ids : []).flatMap((id) => machines.find((m) => m.id === id)?.host ?? [])[0]
      ?? machines[0]?.host
      ?? 'local',
    reviewer = hasReviewer(useHostSettingsValue(client.call, at, at))
  const picked = repos.filter((r) => f.repos.some((o) => sameRepo(o, r.origin))),
    lost = f.repos.filter((o) => !repos.some((r) => sameRepo(o, r.origin))), // on no host known now
    scripts = useScripts(client, picked)
  // Of the hosts that it runs on, those that have a picked project and no sandboxes.
  const shut = useSandboxesOff(
    client,
    inSandbox(f)
      ? machines
          .filter((m) => m.group && automationOn({ hosts: f.hosts }, m.id, m.group))
          .map((m) => m.host)
          .filter((h) => picked.some((r) => r.at.some((x) => x.host === h)))
      : [],
  )
  const chats = state.hosts.flatMap((h) => {
      const m = machines.find((x) => x.host === h.name)
      return m ? h.sessions.filter((s) => s.kind === 'chat' && !s.archivedAt).map((s) => ({ m, s })) : []
    }),
    chat = chats.find((c) => c.s.id === f.session)
  // A message goes to its chat's host and a ticket to the first picked one; the hosts from before wait for the way back.
  const [spread, setSpread] = useState<AutoForm['hosts']>()
  const setAct = (act: AutoForm['act']) => {
    if (!oneHost(act)) return (put({ act, ...(spread && { hosts: spread }) }), setSpread(undefined))
    if (!oneHost(f.act)) setSpread(f.hosts)
    const first = f.hosts.kind === 'machines' ? f.hosts.ids[0] : machines[0]?.id,
      id = act === 'send' ? chat?.m.id : first
    put({ act, hosts: { kind: 'machines', ids: id ? [id] : [] }, ...(act === 'send' && !chat && { session: null }) })
  }
  const setHosts = (kind: (typeof HOSTS)[number]) =>
    put({
      hosts:
        kind === 'all'
          ? { kind }
          : kind === 'groups'
            ? { kind, ids: groups ? [groups.main] : [] }
            : { kind, ids: machines.slice(0, 1).map((m) => m.id) },
    })
  const save = () => {
    if ('lacks' in whole || busy) return
    setBusy(true)
    setErr('')
    autoActs(client.call)
      .put(whole)
      .then(
        () => (close(), saved(whole.id)),
        (e) => (setErr(msg(e)), setBusy(false)),
      )
  }
  // as a chat's composer has it: the glyph, ⇧Tab and the word beside the model
  const plan: PlanToggle | undefined =
    f.act === 'chat' && AGENT_TRAITS[f.slot.agent].plan ? { on: f.plan, set: (on) => put({ plan: on }) } : undefined
  const place = placeOf(f)
  const exec = (x: AutoForm['exec'], set: (x: AutoForm['exec']) => void, label: string) =>
    byScripts(place, x) ? (
      scripts.length || x.scripts.length ? (
        <Toggles
          label={label}
          on={x.scripts}
          onChange={(s) => set({ ...x, scripts: flip(x.scripts, s) })}
          options={[...new Set([...scripts, ...x.scripts])].map((s) => ({
            value: s,
            label: s,
            off: !scripts.includes(s),
          }))}
        />
      ) : (
        <span className="muted">{t('auto.f.noScripts')}</span>
      )
    ) : (
      <input
        className="input mono"
        aria-label={label}
        value={x.command}
        onChange={(e) => set({ ...x, command: e.target.value })}
      />
    )
  return (
    <Dialog
      className="au-form"
      aria-label={t(was ? 'auto.f.edit' : 'auto.f.new')}
      aria-busy={busy}
      dirty={f !== init}
      onClose={close}
      onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), save())}
    >
      <div className="dialog-head">
        <b className="grow">{t(was ? 'auto.f.edit' : 'auto.f.new')}</b>
        <label className="au-on">
          {t('auto.f.on')}
          <Switch
            checked={f.on}
            onChange={() => put({ on: !f.on })}
          />
        </label>
        <DialogX />
      </div>
      {!was && (
        <Row label={t('auto.f.template')}>
          <Select
            label={t('auto.f.template')}
            value={tpl}
            options={[
              { value: '', label: t('auto.f.noTemplate') },
              ...TEMPLATES.map((x) => ({ value: x.id as string, label: t(`auto.tpl.${x.id}`) })),
            ]}
            onChange={(v) => {
              const x = TEMPLATES.find((y) => y.id === v)
              setTpl(v)
              if (!x) return
              setF({ ...templateForm(x, slot), id: f.id, hosts: spread ?? f.hosts, repos: f.repos })
              setSpread(undefined)
            }}
          />
        </Row>
      )}
      <Row label={t('auto.f.name')}>
        <input
          className="input"
          aria-label={t('auto.f.name')}
          maxLength={100}
          autoFocus
          value={f.name}
          onChange={(e) => put({ name: e.target.value })}
        />
      </Row>
      {f.act === 'send' && (
        <Row label={t('auto.f.chat')}>
          <Select
            label={t('auto.f.chat')}
            value={f.session ?? ''}
            options={[
              ...(chat ? [] : [{ value: f.session ?? '', label: t('auto.f.pick') }]),
              ...chats.map(({ m, s }) => ({ value: s.id as string, label: s.title || s.id, aside: m.host })),
            ]}
            onChange={(v) => {
              const c = chats.find((x) => x.s.id === v)
              if (c) put({ session: c.s.id satisfies SessionId, hosts: { kind: 'machines', ids: [c.m.id] } })
            }}
          />
        </Row>
      )}
      {f.act === 'ticket' && (
        <Row label={t('auto.f.title')}>
          <input
            className="input"
            aria-label={t('auto.f.title')}
            maxLength={255}
            value={f.title}
            onChange={(e) => put({ title: e.target.value })}
          />
        </Row>
      )}
      {f.act !== 'run' && (
        <div className={`dock-comp au-task${plan?.on ? ' plan' : ''}`}>
          <div className="dock-main">
            {f.act === 'chat' && <PlanGlyph plan={plan} />}
            <textarea
              className="textarea"
              rows={4}
              aria-label={t('auto.f.task')}
              placeholder={t('auto.f.taskHint')}
              value={f.text}
              onChange={(e) => put({ text: e.target.value })}
              onKeyDown={(e) => plan && planKey(e, () => plan.set(!plan.on))}
            />
          </div>
          {f.act === 'chat' && (
            <div className="au-chips">
              <ModelMenu
                call={client.call}
                host={at}
                value={f.slot}
                set={(slot) => put({ slot })}
              />
              {plan && <PlanBadge {...plan} />}
              <PermChip
                value={f.permission}
                set={(v) => v && put({ permission: v })}
                reviewer={reviewer}
              />
            </div>
          )}
        </div>
      )}
      {tellsEvent(f) && <p className="xs muted">{t('auto.f.eventText')}</p>}
      <Row label={t('auto.f.when')}>
        <Select
          label={t('auto.f.when')}
          value={f.source}
          options={SOURCES.map((k) => ({ value: k, label: t(`auto.source.${k}`) }))}
          onChange={(source: Source) => put({ source })}
        />
        {timed ? (
          <>
            <Select
              label={t('auto.f.period')}
              value={f.when.k}
              options={PERIODS.map((k) => ({ value: k, label: t(`auto.when.${k}`) }))}
              onChange={(k: Period) => when({ k, cron: k === 'cron' ? cronOf(f.when) || f.when.cron : f.when.cron })}
            />
            <WhenFields
              w={f.when}
              set={when}
            />
          </>
        ) : (
          <Select
            label={t('auto.f.event')}
            value={f.event}
            options={DUCK_EVENTS.map((k) => ({ value: k, label: t(`auto.event.${k}`) }))}
            onChange={(event) => put({ event })}
          />
        )}
      </Row>
      <p className={`xs au-under ${timed && !times ? 'err' : 'muted'}`}>
        {!timed ? t('auto.f.eventNote') : times ? times.map((x) => atText(x)).join('  /  ') : t('auto.f.cronBad')}
      </p>
      {f.act !== 'send' && (
        <Row label={t('auto.f.hosts')}>
          {!oneHost(f.act) && (
            <Select
              label={t('auto.f.hosts')}
              value={f.hosts.kind}
              options={HOSTS.map((k) => ({ value: k, label: t(`auto.hosts.${k}`) }))}
              onChange={setHosts}
            />
          )}
          {f.hosts.kind === 'groups' && groups && (
            <Toggles
              label={t('auto.hosts.groups')}
              on={f.hosts.ids}
              options={groupList(groups).map((g) => ({ value: g.id, label: g.name }))}
              onChange={(id) =>
                f.hosts.kind === 'groups' && put({ hosts: { kind: 'groups', ids: toggleGroup(f.hosts.ids, id) } })
              }
            />
          )}
          {f.hosts.kind === 'machines' && (
            <Toggles
              label={t('auto.hosts.machines')}
              on={f.hosts.ids}
              options={[
                ...machines.map((m) => ({ value: m.id, label: m.host })),
                ...f.hosts.ids
                  .filter((id) => !machines.some((m) => m.id === id))
                  .map((id) => ({ value: id, label: t('auto.hosts.away'), off: true })),
              ]}
              onChange={(id) =>
                f.hosts.kind === 'machines'
                && put({ hosts: { kind: 'machines', ids: oneHost(f.act) ? [id] : flip(f.hosts.ids, id) } })
              }
            />
          )}
        </Row>
      )}
      {f.act !== 'send' && (
        <Row label={t('auto.f.place')}>
          {f.act !== 'ticket' && (
            <Select
              label={t('auto.f.place')}
              value={f.place}
              options={PLACES.map((k) => ({ value: k, label: t(`auto.place.${k}`) }))}
              onChange={(place) => put({ place })}
            />
          )}
          {place === 'repo'
            && (repos.length || lost.length ? (
              <Toggles
                label={t('auto.place.repo')}
                on={[...picked.map((r) => r.origin), ...lost]}
                options={[
                  ...repos.map((r) => ({
                    value: r.origin,
                    label: r.name,
                    title: r.at.map((x) => x.host).join(', '),
                  })),
                  ...lost.map((origin) => ({
                    value: origin,
                    label: placeText({ kind: 'repo', origin }, repos),
                    off: true,
                  })),
                ]}
                onChange={(o) =>
                  put({
                    repos: f.repos.some((x) => sameRepo(x, o))
                      ? f.repos.filter((x) => !sameRepo(x, o))
                      : [...f.repos, o],
                  })
                }
              />
            ) : (
              <span className="muted">{t('auto.f.noRepos')}</span>
            ))}
          {place === 'folder' && (
            <input
              className="input mono"
              aria-label={t('auto.f.path')}
              placeholder="~/"
              value={f.folder}
              onChange={(e) => put({ folder: e.target.value })}
            />
          )}
        </Row>
      )}
      {f.act === 'run' && (
        <>
          <Row label={t('auto.f.exec')}>{exec(f.exec, (exec) => put({ exec }), t('auto.f.exec'))}</Row>
          <Row label={t('auto.f.sandbox')}>
            <Switch
              aria-label={t('auto.f.sandbox')}
              checked={inSandbox(f)}
              disabled={place !== 'repo'}
              onChange={() => put({ sandbox: !f.sandbox })}
            />
          </Row>
          {(inSandbox(f) || place !== 'repo') && (
            <p className="xs muted au-under">{t(place === 'repo' ? 'auto.f.sandboxNote' : 'auto.f.sandboxRepo')}</p>
          )}
          {!!shut.length && <p className="xs au-under warn">{t('auto.f.sandboxOff', { hosts: shut.join(', ') })}</p>}
        </>
      )}
      <details open={init.act !== 'chat' || !!init.check || init.when.k === 'cron' || undefined}>
        <summary>
          <Chev />
          {t('auto.f.more')}
        </summary>
        <Row label={t('auto.f.act')}>
          <Select
            label={t('auto.f.act')}
            value={f.act}
            options={ACTS.map((k) => ({ value: k, label: t(`auto.act.${k}`) }))}
            onChange={setAct}
          />
        </Row>
        {timed && (
          <Row label={t('auto.f.tz')}>
            <Select
              label={t('auto.f.tz')}
              value={f.tz}
              options={[...new Set([myZone(), f.tz, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map((z) => ({
                value: z,
                label: z,
              }))}
              onChange={(tz) => put({ tz })}
            />
          </Row>
        )}
        <Row label={t('auto.f.check')}>
          <Switch
            aria-label={t('auto.f.check')}
            checked={!!f.check}
            onChange={() => put({ check: f.check ? null : { scripts: [], command: '' } })}
          />
          {f.check && exec(f.check, (check) => put({ check }), t('auto.f.check'))}
        </Row>
        {f.check && <p className="xs muted au-under">{t('auto.f.checkNote')}</p>}
      </details>
      <div
        className={`au-sum${err ? ' err' : ''}`}
        aria-live="polite"
      >
        {err
          || ('lacks' in whole
            ? t('auto.f.lacks', { what: t(whole.lacks) })
            : sumText(whole, {
                hosts: hostsText(whole, machines, groups),
                repos,
                chat: chat?.s.title,
                next: timed ? times?.[0] : undefined,
              }))}
      </div>
      <div className="dialog-foot">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={!!lacks || (timed && !times) || busy}
          onClick={save}
        >
          {t(was?.draft && f.on ? 'auto.f.accept' : was ? 'common.save' : 'auto.f.create')}
        </button>
      </div>
    </Dialog>
  )
}

function WhenFields({ w, set }: { w: When; set: (x: Partial<When>) => void }) {
  if (w.k === 'every')
    return (
      <Select
        label={t('auto.f.every')}
        value={String(w.n)}
        options={EVERY.map((n) => ({ value: String(n), label: String(n) }))}
        onChange={(n) => set({ n: Number(n) })}
      />
    )
  if (w.k === 'hourly')
    return (
      <input
        className="input au-min"
        type="number"
        min={0}
        max={59}
        aria-label={t('auto.f.minute')}
        value={Number.isNaN(w.minute) ? '' : w.minute}
        onChange={(e) => set({ minute: e.target.valueAsNumber })}
      />
    )
  if (w.k === 'cron')
    return (
      <input
        className="input mono"
        aria-label="cron"
        maxLength={200}
        value={w.cron}
        onChange={(e) => set({ cron: e.target.value })}
      />
    )
  return (
    <>
      {w.k === 'weekly' && (
        <Select
          label={t('auto.f.day')}
          value={String(w.day)}
          options={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: weekday(d) }))}
          onChange={(d) => set({ day: Number(d) })}
        />
      )}
      <input
        className="input"
        type="time"
        aria-label={t('auto.f.time')}
        value={w.time}
        onChange={(e) => set({ time: e.target.value })}
      />
    </>
  )
}

const TYPING_MS = 250
// The schedule's next times, as hostd reads it; null: it refuses it, or a field is empty.
function useTimes(client: WsClient, cron: string, tz: string) {
  const [times, setTimes] = useState<number[] | null>([])
  useEffect(() => {
    if (!cron) return setTimes(null)
    let on = true
    const land = (x: number[] | null) => on && setTimes(x)
    const wait = setTimeout(
      () =>
        void autoActs(client.call)
          .times(cron, tz)
          .then(land, () => land(null)),
      TYPING_MS,
    )
    return () => ((on = false), clearTimeout(wait))
  }, [cron, tz])
  return times
}
// The hosts whose sandboxes are off; one that has not answered is not among them.
function useSandboxesOff(client: WsClient, hosts: readonly string[]) {
  const { known, read } = useViewReads(client.call, 'settings', hosts)
  useEffect(() => {
    for (const h of hosts) if (state.hosts.some((x) => x.name === h && x.connected)) void read(h).catch(() => {})
  }, [hosts.join()])
  return hosts.filter((h) => known[h] && !known[h].host.sandbox?.on)
}
// The run scripts that the picked projects have, on the first connected host of each.
function useScripts(client: WsClient, repos: readonly Repo[]) {
  const [names, setNames] = useState<string[]>([])
  useEffect(() => {
    let on = true
    void Promise.all(
      repos.flatMap(({ at }) => {
        const x = at.find((y) => state.hosts.some((h) => h.name === y.host && h.connected))
        return x
          ? readHost(client.call, x.host, 'settings', { project: x.project.id }).then(
              (v) => Object.keys(v.effective.scripts?.run ?? {}),
              () => [],
            )
          : []
      }),
    ).then((all) => on && setNames([...new Set(all.flat())]))
    return () => void (on = false)
  }, [repos.map((r) => r.origin).join()])
  return names
}
