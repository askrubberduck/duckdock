/** @jsxImportSource react */
// The automation's form (automations.tsx): when, where and what to do, with one sentence of what will happen.
import { Fragment, type ReactNode, useEffect, useState } from 'react'

import { traitsOf } from '../agents.ts'
import {
  asOf,
  type AutoForm,
  automationOf,
  autoName,
  boxOf,
  byScripts,
  canBox,
  canReply,
  gitSource,
  oneHost,
  placeOf,
  sameBox,
  type Source,
  SOURCES,
  sumText,
  tellsEvent,
} from '../client/automation-form.ts'
import { autoActs, type Automations, useForgeItems } from '../client/automation-reads.ts'
import { atText, cronOf, EVERY, myZone, type Period, PERIODS, weekday, type When } from '../client/automation-when.ts'
import { hostsText, placeText, type Repo, sameRepo } from '../client/automations.ts'
import { botLack, hasBot } from '../client/bots.ts'
import { type BoxPick, boxPickName } from '../client/box.ts'
import { useHelpers, worksIn } from '../client/helpers.ts'
import { groupList, toggleGroup } from '../client/kit-look.ts'
import { agentName, namesHint } from '../client/look.ts'
import { slotOf } from '../client/models.ts'
import { loginName } from '../client/native.ts'
import { labOn, readHost } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import { type MsgKey, t, tn } from '../i18n/index.ts'
import {
  type Automation,
  type AutomationId,
  automationOn,
  BOT_KINDS,
  AGENTS,
  BOTS,
  DUCK_EVENTS,
  FORGE_AUTHORS,
  FORGE_EVENTS,
  type ForgeCli,
  type ForgeEvent,
  FORGES,
  isKind,
  isPrEvent,
  itemRef,
  type MachineId,
  type RunItem,
  type SessionId,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { BotNotice } from './bots.tsx'
import { BoxChip } from './box-chip.tsx'
import { Link } from './markdown.tsx'
import { lab, ModelMenu } from './models.tsx'
import {
  hasReviewer,
  PermChip,
  PlanBadge,
  PlanGlyph,
  planKey,
  type PlanToggle,
  useHostSettingsValue,
} from './perm-plan.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Seg, Select, Toggles } from './ui/menu.tsx'
import { Dialog, DialogX, Switch } from './ui/ui.tsx'

const ACTS = ['chat', 'run', 'send', 'ticket'] as const
const PLACES = ['repo', 'folder', 'own'] as const
const MANY = ['machines', 'groups', 'all'] as const // more than one host
type Many = (typeof MANY)[number]
const GIT_NOTE: Partial<Record<ForgeEvent, MsgKey>> = {
  'pr-new': 'auto.f.prNew',
  'pr-pushed': 'auto.f.prPushed',
  'pr-checks': 'auto.f.prChecks',
}
const flip = <T,>(xs: readonly T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x])
// One question of the form: when, where, what to do.
const Part = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="frow au-part">
    <b>{label}</b>
    <div className="au-stack">{children}</div>
  </div>
)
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
  was,
  close,
  saved,
  login,
}: {
  client: WsClient
  autos: Automations
  repos: readonly Repo[]
  init: AutoForm
  was?: Automation
  close: () => void
  saved: (id: AutomationId) => void
  login: (host: string, cli: ForgeCli, f: AutoForm) => void // it leaves the page: the form waits for the way back
}) {
  const { machines, groups } = autos
  const [typed, setF] = useState(init)
  const helpers = useHelpers(client.call).rows.flatMap((r) => {
      const m = machines.find((y) => y.host === r.host)
      return m ? [{ ...r, machine: m.id }] : []
    }),
    by = asOf(typed) && helpers.find((r) => r.x.id === typed.helper),
    // hostd starts the chat with the helper's own, as they are now
    f = by ? { ...typed, slot: slotOf(by.x), permission: by.x.permission } : typed
  const [several, setSeveral] = useState(init.hosts.kind === 'machines' && init.hosts.ids.length > 1)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const put = (x: Partial<AutoForm>) => setF((y) => ({ ...y, ...x }))
  const when = (x: Partial<When>) => put({ when: { ...f.when, ...x } })
  const timed = f.source === 'schedule',
    git = f.source === 'forge',
    talks = f.source === 'bot',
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
  const place = placeOf(f)
  const botAt = (host: string | undefined) => (host ? autos.bots[host]?.find((b) => b.kind === f.bot) : undefined),
    bot = botAt(at),
    noBot = talks && autos.bots[at] ? botLack(bot) : undefined
  // The hosts that have work, each with how many places it runs in.
  const doing = machines.flatMap((m) => {
    if (!m.group || !automationOn({ hosts: f.hosts }, m.id, m.group)) return []
    const n = place === 'repo' ? picked.filter((r) => r.at.some((x) => x.host === m.host)).length : 1
    return n ? [{ ...m, n }] : []
  })
  const chats = state.hosts.flatMap((h) => {
      const m = machines.find((x) => x.host === h.name)
      return m ? h.sessions.filter((s) => s.kind === 'chat' && !s.archivedAt).map((s) => ({ m, s })) : []
    }),
    chat = chats.find((c) => c.s.id === f.session)
  // A message goes to its chat's host, a ticket and a forge's event to the first picked one; the hosts from before wait
  // for the way back, unless the human picks another one meanwhile.
  const [spread, setSpread] = useState<AutoForm['hosts']>()
  const turnTo = (x: Partial<Pick<AutoForm, 'act' | 'source' | 'check' | 'helper'>>) => {
    const to = { ...f, ...x }
    if (!oneHost(to)) return (put({ ...x, ...(spread && { hosts: spread }) }), setSpread(undefined))
    if (!oneHost(f)) setSpread(f.hosts)
    const own = to.source === 'bot' && f.source !== 'bot' ? machines.find((m) => botAt(m.host))?.id : undefined, // where the bot is
      its = asOf(to) && helpers.find((r) => r.x.id === to.helper)?.machine,
      first = its ?? own ?? (f.hosts.kind === 'machines' ? f.hosts.ids[0] : undefined) ?? machines[0]?.id,
      sends = to.act === 'send',
      id = sends ? chat?.m.id : first
    put({ ...x, hosts: { kind: 'machines', ids: id ? [id] : [] }, ...(sends && !chat && { session: null }) })
  }
  const ids = f.hosts.kind === 'machines' ? f.hosts.ids : [],
    many = f.hosts.kind !== 'machines' || (several && !oneHost(f)),
    hostPick: Many | MachineId | '' = many ? f.hosts.kind : (ids[0] ?? '')
  // Where its commands run: a host by its name here, if this client has it, and none if it is the automation's one.
  const { to: had, sandbox } = boxOf(f),
    to = typeof had === 'object' ? (machines.find((m) => m.id === had.machine)?.host ?? had) : had,
    own = !many && machines.find((m) => m.id === ids[0])?.host === to,
    box: BoxPick = { to: own ? undefined : to, sandbox }
  const whole = automationOf({ ...f, box }, was),
    lacks = 'lacks' in whole ? whole.lacks : undefined
  const setHosts = (v: Many | MachineId | '') => {
    const kind = MANY.find((k) => k === v),
      one = machines.find((m) => m.id === v) // none: the one not connected, picked already
    if (!kind && !one) return
    setSeveral(kind === 'machines')
    setSpread(undefined)
    put({
      hosts:
        kind === 'all'
          ? { kind }
          : kind === 'groups'
            ? { kind, ids: groups ? [groups.main] : [] }
            : { kind: 'machines', ids: one ? [one.id] : ids.length ? ids : doing.map((m) => m.id) },
    })
  }
  const names = namesHint(helpers.find((y) => y.host === at)?.x.name, labOn('factory'))
  // projects that the helper was not given: their runs are skipped
  const notIn =
    by && place === 'repo'
      ? picked.flatMap((r) => r.at.flatMap((y) => (y.host === by.host && !worksIn(by.x, y.project.id) ? [r.name] : [])))
      : []
  const away = picked.filter((r) => !r.at.some((x) => x.host === at)) // projects that the one host has not
  // The one host moves to one that has the first project picked; one that is not connected stays.
  const setRepos = (next: string[]) => {
    const has = repos.find((r) => next[0] && sameRepo(r.origin, next[0]))?.at.map((x) => x.host) ?? [],
      here = machines.find((m) => m.id === ids[0])?.host,
      to = machines.find((m) => has.includes(m.host))
    const move = f.act !== 'send' && !asOf(f) && !talks && !many && to && (here ? !has.includes(here) : !ids.length)
    if (move) setSpread(undefined)
    put({ repos: next, ...(move && { hosts: { kind: 'machines', ids: [to.id] } }) })
  }
  const fits = useForgeItems(
      client.call,
      at,
      git && !(f.git === 'label-added' && !f.label?.trim()) ? gitSource(f) : undefined,
      picked.map((r) => r.origin),
      { ms: TYPING_MS },
    ),
    noLogin = isKind(fits.err, 'gh') ? 'gh' : isKind(fits.err, 'forge') ? 'glab' : undefined, // the CLI with no login there
    noCli = useNoCli(client, at, noLogin),
    forge = FORGES[picked[0]?.at[0]?.project.forge?.kind ?? 'github'].name
  // its button takes a condition off; asked: the event needs it
  const condition = (k: 'branch' | 'label', hint: string, asked = false) => {
    const label = t(`auto.f.${k}`),
      v = f[k]
    if (v === null && !asked)
      return (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => put({ [k]: '' })}
        >
          <Icon name="plus" />
          {label}
        </button>
      )
    return (
      <span className="au-if">
        <input
          className="input mono"
          aria-label={label}
          placeholder={asked ? label : `${label}: ${hint}`}
          maxLength={250}
          value={v ?? ''}
          onChange={(e) => put({ [k]: e.target.value })}
        />
        {!asked && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('auto.f.unset', { what: label })}
            onClick={() => put({ [k]: null })}
          >
            <Icon name="x" />
          </button>
        )}
      </span>
    )
  }
  const up = (host: string) => state.hosts.some((h) => h.name === host && h.connected)
  const save = () => {
    if ('lacks' in whole || busy) return
    setBusy(true)
    setErr('')
    // Each save lets in the hosts that work now. While the other host is away, an edit of the rest keeps the choice.
    const kept = automationOf(f, was),
      same = was && !was.draft && !('lacks' in kept) && sameBox(kept, was),
      on = doing.map((m) => m.host).filter(up),
      skip = same && !(on.length && typeof box.to === 'string' && up(box.to))
    autoActs(client.call)
      .put(skip && box.to ? kept : whole, box.to && !skip ? { pick: { to: box.to, sandbox }, on } : undefined)
      .then(
        () => (close(), saved(whole.id)),
        (e) => (setErr(msg(e)), setBusy(false)),
      )
  }
  // as a chat's composer has it: the glyph, ⇧Tab and the word beside the model
  const plan: PlanToggle | undefined =
    f.act === 'chat' && traitsOf(f.slot.agent).plan ? { on: f.plan, set: (on) => put({ plan: on }) } : undefined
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
  const boxChip = (
    <BoxChip
      call={client.call}
      source={many ? t('auto.f.boxOwn') : at}
      agent={f.act === 'run' ? 'claude' : f.slot.agent}
      pick={box}
      set={(box) => put({ box })}
      form={{ hosts: lab('boxes') || box.to ? state.hosts : [] }}
    />
  )
  return (
    <Dialog
      className="au-form"
      aria-label={t(was ? 'auto.f.edit' : 'auto.f.new')}
      aria-busy={busy}
      dirty={typed !== init}
      onClose={close}
      onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), save())}
    >
      <div className="dialog-head">
        <b className="grow">{t(was ? 'auto.f.edit' : 'auto.f.new')}</b>
        <DialogX />
      </div>
      <Part label={t('auto.f.when')}>
        <div className="au-ctl">
          <Select
            label={t('auto.f.when')}
            value={f.source}
            options={SOURCES.map((k) => ({ value: k, label: t(`auto.source.${k}`) }))}
            onChange={(source: Source) =>
              turnTo({
                source,
                ...(source === 'bot' && { act: 'chat', check: null, bot: hasBot(autos.bots) ?? f.bot }),
              })
            }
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
          ) : git ? (
            <>
              <Select
                label={t('auto.f.event')}
                value={f.git}
                options={FORGE_EVENTS.map((k) => ({ value: k, label: t(`auto.event.${k}`) }))}
                onChange={(git) => put({ git })}
              />
              {f.git === 'label-added' && condition('label', '', true)}
            </>
          ) : talks ? (
            <Select
              label={t('auto.f.bot')}
              value={f.bot}
              options={BOT_KINDS.map((k) => ({ value: k, label: BOTS[k].name }))}
              onChange={(bot) => put({ bot })}
            />
          ) : (
            <Select
              label={t('auto.f.event')}
              value={f.event}
              options={DUCK_EVENTS.map((k) => ({ value: k, label: t(`auto.event.${k}`) }))}
              onChange={(event) => put({ event })}
            />
          )}
        </div>
        {git && f.git !== 'release-new' && (
          <div className="au-ctl">
            <Select
              label={t('auto.f.author')}
              value={f.who}
              options={FORGE_AUTHORS.map((k) => ({ value: k, label: t(`auto.who.${k}`) }))}
              onChange={(who) => put({ who })}
            />
            {isPrEvent(f.git) && condition('branch', 'main')}
            {f.git !== 'label-added' && condition('label', 'bug')}
          </div>
        )}
        {git && f.git !== 'release-new' && f.who === 'all' && (
          <p className="xs warn">
            {f.act === 'chat'
              ? t('auto.f.strangers', { perm: t(`perm.${f.permission}`) })
              : f.act !== 'ticket' && t('auto.f.strangersRun')}
          </p>
        )}
        {noBot && (
          <BotNotice
            client={client}
            bots={autos.bots}
            kind={f.bot}
            host={at}
            lack={noBot}
            role="warn"
          />
        )}
        {noLogin ? (
          <div className="au-notice warn">
            <p className="grow">
              {t(noCli ? 'auto.f.noCli' : 'auto.f.noLogin', { host: at, cli: noLogin, forge: loginName(noLogin) })}
            </p>
            {!noCli && (
              <button
                type="button"
                className="btn sm"
                onClick={() => login(at, noLogin, f)}
              >
                {t('agents.login')}
              </button>
            )}
          </div>
        ) : fits.err ? (
          <p className="xs warn">{t('auto.blind', { why: msg(fits.err) })}</p>
        ) : null}
        <p className={`xs ${timed && !times ? 'err' : 'muted'}`}>
          {git && GIT_NOTE[f.git] && `${t(GIT_NOTE[f.git]!)} `}
          {git
            ? fits.v && (
                <Fits items={fits.v.map((x) => ({ ...x, at: placeText({ kind: 'repo', origin: x.origin }, repos) }))} />
              )
            : talks
              ? bot && !noBot && t('auto.f.botOnly', { bot: bot.name })
              : !timed
                ? t('auto.f.eventNote')
                : !times
                  ? t('auto.f.cronBad')
                  : f.when.k === 'cron'
                    ? times.map((x) => atText(x)).join('  /  ')
                    : times[0] && t('auto.next', { at: atText(times[0]) })}
        </p>
        {talks && names && <p className="xs muted">{names}</p>}
      </Part>
      {(f.act !== 'send' || git) && (
        <Part label={t('auto.f.where')}>
          <div className="au-ctl">
            {f.act !== 'ticket' && !git && !talks && (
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
                    ...repos.flatMap((r) => {
                      const off = git && !r.at.some((x) => x.project.forge?.caps.includes('events'))
                      return off && !picked.includes(r)
                        ? []
                        : { value: r.origin, label: r.name, title: r.at.map((x) => x.host).join(', '), off }
                    }),
                    ...lost.map((origin) => ({
                      value: origin,
                      label: placeText({ kind: 'repo', origin }, repos),
                      off: true,
                    })),
                  ]}
                  onChange={(o) =>
                    setRepos(
                      f.repos.some((x) => sameRepo(x, o)) ? f.repos.filter((x) => !sameRepo(x, o)) : [...f.repos, o],
                    )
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
          </div>
          {f.act !== 'send' && (
            <div className="au-ctl">
              <Select
                label={t('auto.f.hosts')}
                value={hostPick}
                options={[
                  ...machines
                    .filter((m) => !by || m.id === by.machine)
                    .map((m) => ({ value: m.id, label: t('auto.f.hostIs', { host: m.host }) })),
                  ...(machines.some((m) => m.id === hostPick) || MANY.some((k) => k === hostPick)
                    ? []
                    : [{ value: hostPick, label: t(hostPick ? 'auto.hosts.away' : 'auto.f.pick') }]),
                  ...(oneHost(f)
                    ? []
                    : MANY.filter((k) => k !== 'groups' || groups).map((k) => ({
                        value: k,
                        label: t(`auto.hosts.${k}`),
                      }))),
                ]}
                onChange={setHosts}
              />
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
              {hostPick === 'machines' && (
                <Toggles
                  label={t('auto.hosts.machines')}
                  on={ids}
                  options={[
                    ...machines.map((m) => ({ value: m.id, label: m.host })),
                    ...ids
                      .filter((id) => !machines.some((m) => m.id === id))
                      .map((id) => ({ value: id, label: t('auto.hosts.away'), off: true })),
                  ]}
                  onChange={(id) => put({ hosts: { kind: 'machines', ids: flip(ids, id) } })}
                />
              )}
            </div>
          )}
          {!many && place === 'repo' && !!away.length && (
            <p className="xs warn">{t('auto.f.notHere', { host: at, names: away.map((r) => r.name).join(', ') })}</p>
          )}
          {talks && f.repos.length > 1 && <p className="xs muted">{t('auto.f.botPick')}</p>}
          {timed && doing.length > 1 && (
            <p className="xs muted">
              {tn(
                'auto.f.eachHost',
                doing.reduce((n, m) => n + m.n, 0),
              )}
            </p>
          )}
        </Part>
      )}
      <Part label={t('auto.f.what')}>
        {!talks && (
          <div className="au-ctl">
            <Seg
              label={t('auto.f.what')}
              value={f.act}
              options={ACTS.map((k) => ({ value: k, label: t(k === 'chat' ? 'auto.act.chat' : `auto.task.${k}`) }))}
              onChange={(act) => turnTo({ act })}
            />
          </div>
        )}
        {f.act === 'send' && (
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
        )}
        {f.act === 'ticket' && (
          <input
            className="input"
            aria-label={t('auto.f.title')}
            placeholder={t('auto.f.title')}
            maxLength={255}
            value={f.title}
            onChange={(e) => put({ title: e.target.value })}
          />
        )}
        {f.act === 'chat' && ((labOn('bots') && helpers.length > 0) || f.helper) && (
          <>
            <div className="au-ctl">
              <span>{t('helper.by')}</span>
              <Select
                label={t('helper.by')}
                value={f.helper ?? ''}
                options={[
                  { value: '', label: t('helper.no') },
                  ...helpers.map((r) => ({
                    value: r.x.id as string,
                    label: r.x.name,
                    ...(machines.length > 1 && { aside: r.host }),
                  })),
                  ...(f.helper && !by ? [{ value: f.helper as string, label: t('auto.skip.helper') }] : []),
                ]}
                onChange={(id) => turnTo({ helper: helpers.find((y) => y.x.id === id)?.x.id })}
              />
            </div>
            {by && <p className="xs muted">{t('helper.byNote')}</p>}
            {by?.x.projects && place === 'own' && <p className="xs warn">{t('helper.notOwn', { name: by.x.name })}</p>}
            {notIn.length > 0 && (
              <p className="xs warn">{t('helper.notIn', { name: by!.x.name, names: notIn.join(', ') })}</p>
            )}
          </>
        )}
        {f.act === 'run' ? (
          <>
            <div className="au-ctl">{exec(f.exec, (exec) => put({ exec }), t('auto.f.exec'))}</div>
            {canBox(f) ? boxChip : <p className="xs muted">{t('auto.f.boxRepo')}</p>}
          </>
        ) : (
          <div className={`dock-comp au-task${plan?.on ? ' plan' : ''}`}>
            <div className="dock-main">
              {f.act === 'chat' && <PlanGlyph plan={plan} />}
              <textarea
                className="textarea"
                rows={4}
                aria-label={t(talks ? 'auto.guide' : 'auto.f.task')}
                placeholder={t(talks ? 'auto.f.guideHint' : 'auto.f.taskHint')}
                value={f.text}
                onChange={(e) => put({ text: e.target.value })}
                onKeyDown={(e) => plan && planKey(e, () => plan.set(!plan.on))}
              />
            </div>
            {f.act === 'chat' && (
              <div className="au-chips">
                {!f.helper && (
                  <ModelMenu
                    call={client.call}
                    host={at}
                    agents={AGENTS}
                    value={f.slot}
                    set={(slot) => put({ slot })}
                  />
                )}
                {plan && <PlanBadge {...plan} />}
                {!f.helper && (
                  <PermChip
                    value={f.permission}
                    set={(v) => v && put({ permission: v })}
                    reviewer={reviewer}
                  />
                )}
                {place === 'repo' && (lab('boxes') || box.to || box.sandbox) && boxChip}
              </div>
            )}
          </div>
        )}
        {(box.to || box.sandbox) && (
          <p className="xs muted">
            {[
              f.act === 'run' && t('auto.f.boxCopy'),
              t(box.sandbox ? 'auto.f.boxClosed' : 'auto.f.boxOpen', { host: boxPickName({ to: box.to }, at) }),
              many && box.to && state.hosts.some((h) => !h.connected) && t('auto.f.boxAway'),
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
        {talks && (
          <>
            <label className="au-on">
              <Switch
                checked={f.approve}
                onChange={() => put({ approve: !f.approve })}
              />
              {t('auto.f.approve')}
            </label>
            <p className="xs muted">
              {t(!f.approve ? 'auto.f.approveOff' : labOn('factory') ? 'auto.f.approveOnLine' : 'auto.f.approveOn', {
                name: BOTS[f.bot].name,
              })}
            </p>
            {labOn('factory') && (
              <>
                <label className="au-on">
                  <Switch
                    checked={f.approve && f.foreman}
                    disabled={!f.approve}
                    onChange={() => put({ foreman: !f.foreman })}
                  />
                  {t('auto.f.foreman')}
                </label>
                <p className="xs muted">{t(f.approve ? 'auto.f.foremanNote' : 'auto.f.foremanOff')}</p>
              </>
            )}
          </>
        )}
        {canReply(f) && (
          <label className="au-on">
            <Switch
              checked={f.reply}
              onChange={() => put({ reply: !f.reply })}
            />
            {t(isPrEvent(f.git) ? 'auto.f.replyPr' : f.git === 'issue-new' ? 'auto.f.replyIssue' : 'auto.f.replyBoth')}
          </label>
        )}
        {canReply(f) && f.reply && <p className="xs muted">{t('auto.f.replyNote', { forge })}</p>}
        {f.act === 'chat' && !f.helper && (
          <>
            <label className="au-on">
              <Switch
                checked={f.memory}
                onChange={() => put({ memory: !f.memory })}
              />
              {t('auto.f.memory')}
            </label>
            {f.memory && <p className="xs muted">{t(git ? 'auto.f.memoryRead' : 'auto.f.memoryNote')}</p>}
          </>
        )}
        {tellsEvent(f) && <p className="xs muted">{t('auto.f.eventText')}</p>}
      </Part>
      <Part label={t('auto.f.name')}>
        <input
          className="input"
          aria-label={t('auto.f.name')}
          placeholder={'lacks' in whole ? undefined : autoName(whole)}
          maxLength={100}
          value={f.name}
          onChange={(e) => put({ name: e.target.value })}
        />
      </Part>
      {!talks && (
        <details open={!!init.check || undefined}>
          <summary>
            <Chev />
            {t('auto.f.more')}
          </summary>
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
      )}
      <div className="dialog-foot au-foot">
        <span
          className={`xs grow ${err ? 'err' : 'muted'}`}
          aria-live="polite"
        >
          {err
            || ('lacks' in whole
              ? t('auto.f.lacks', { what: t(whole.lacks) })
              : sumText(whole, {
                  ...(by && { agent: agentName(by.x.agent) }),
                  hosts: hostsText(whole, machines, groups),
                  repos,
                  chat: chat?.s.title,
                  box,
                }))}
        </span>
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
          {t(was?.draft ? 'auto.f.accept' : was ? 'common.save' : 'auto.f.create')}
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
// Whether the host lacks the forge's CLI: asked once its events did not come.
function useNoCli(client: WsClient, host: string, cli?: ForgeCli) {
  const [none, setNone] = useState(false)
  useEffect(() => {
    setNone(false)
    if (!cli) return
    let on = true
    void readHost(client.call, host, 'status').then(
      (st) => on && setNone(!st.tools[cli]),
      () => {},
    )
    return () => void (on = false)
  }, [host, cli])
  return none
}
// What would start now, the first of them as links.
const SHOWN = 4
function Fits({ items }: { items: (RunItem & { at: string })[] }) {
  if (!items.length) return t('auto.f.fitsNone')
  const more = items.length - SHOWN
  return (
    <>
      {t('auto.f.fits')}
      {items.slice(0, SHOWN).map((x, i) => (
        <Fragment key={x.url}>
          {i ? ', ' : ' '}
          <Link
            kind="git"
            href={x.url}
          >{`${x.at} ${itemRef(x)}`}</Link>
        </Fragment>
      ))}
      {more > 0 && ` ${t('auto.f.fitsMore', { n: more })}`}
      {`. ${t('auto.f.fitsNote')}`}
    </>
  )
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
