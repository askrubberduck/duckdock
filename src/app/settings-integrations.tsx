/** @jsxImportSource react */
// The forges' sign-in (on Settings › Git): the CLIs' on every host, the tokens' in a host's row, and Settings › Trackers: Linear's and Jira's tokens, GitHub's and GitLab's Issues by a host's login or a token, then the
// trackers' agents mode and the repos mapped to their projects.
import { useState } from 'react'

import { usePageRead } from '../client/scope.ts'
import { loadTickets, state } from '../client/store.ts'
import { setTicketRepos } from '../client/ticket-links.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { FORGE_CLI, FORGE_CLIS, FORGE_TOKENS, FORGES, originKey, secretRef, TOKEN_FORGES } from '../protocol.ts'
import { repoOn } from '../tickets-issues.ts'
import {
  AGENTS_MODES,
  ISSUE_PREFIX,
  ISSUE_SITE,
  ISSUE_TRACKERS,
  type IssueTracker,
  TRACKER_NAME as name,
  TRACKER_SCOPE,
  TRACKERS,
  type RepoMap,
  type Tracker,
  type TrackersPatch,
  type TrackersView,
} from '../tickets-shared.ts'
import { KeyField } from './agent-providers.tsx'
import { HostsTable } from './agents-hosts.tsx'
import { type AgentsPage } from './agents.tsx'
import type { WsClient } from './app-types.ts'
import { useHostStatuses } from './hooks/use-host-statuses.ts'
import { useHostSettings } from './settings-host.tsx'
import { AutoField, useLoad, useSave, Row, Sec, Mark, Err, type Save } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Seg, Select } from './ui/menu.tsx'

export type TicketsApi = WsClient['tickets']

// Each forge CLI's sign-in on every host (FORGE_CLIS): one table a forge.
export function ForgeSignin({
  client,
  login,
  logout,
  install,
}: { client: Client } & Pick<Parameters<typeof AgentsPage>[0], 'login' | 'logout' | 'install'>) {
  const { sts, ask } = useHostStatuses(client)
  return (
    state.hosts.length > 0
    && FORGE_CLIS.map((cli) => (
      <HostsTable
        key={cli}
        id={cli}
        hosts={state.hosts}
        sts={sts}
        recheck={(n) => void ask(n, true)}
        login={(on, device) => login(on, cli, device)}
        logout={(on) => logout(on, cli)}
        install={install}
      />
    ))
  )
}

// One host's tokens of the forges with no CLI (FORGE_TOKENS): each a secret that the host's env names; the rest of such
// a forge's variables (an organization, an email) is plain env. Never the shared list: its copy comes to the host later or
// not at all, and a reference with no secret fails the whole host env.
export function ForgeTokens({ client, h }: { client: Client; h: HostState }) {
  const { hs, err, setHost } = useHostSettings(client, h)
  const { v: secrets, err: secretsErr, reload } = usePageRead(client.call, h.name, 'secrets')
  const s = useSave(),
    key = useSave()
  const setEnv = (k: string, v: string | null) => setHost({ env: { [k]: v } })
  // the reference goes before its secret does: the env never names a deleted one
  const save = (k: string) => (value: string | null | undefined, use: boolean) =>
    key.go(async () => {
      if (value) await client.call(h.name, 'secret.set', { name: k, value })
      const ref = use ? secretRef(k) : null
      if (ref !== (hs?.env?.[k] ?? null)) await setEnv(k, ref)
      if (value === null) await client.call(h.name, 'secret.delete', { name: k })
      await reload()
    })
  return (
    <Sec
      id="forgeTokens"
      title={t('settings.git.tokens')}
      head={
        <>
          <span className="grow" />
          <Mark s={key} />
          <Mark s={s} />
        </>
      }
    >
      <small className="muted">{t('settings.git.tokensNote')}</small>
      <Err e={err || secretsErr || key.err || s.err} />
      {hs
        && TOKEN_FORGES.map((f) => {
          const [token, ...rest] = FORGE_TOKENS[f].env
          return (
            <div key={f}>
              <b>{FORGES[f].name}</b>
              {/* one token action at a time: a token in removal may not be used again */}
              <fieldset
                className="host-page"
                disabled={key.busy}
              >
                <KeyField
                  name={token}
                  envVar={token}
                  secrets={secrets}
                  own
                  used={hs.env?.[token] === secretRef(token)}
                  save={save(token)}
                />
              </fieldset>
              {rest.map((k) => (
                <AutoField
                  key={k}
                  label={k}
                  value={hs.env?.[k] ?? ''}
                  save={(v) => s.go(() => setEnv(k, v || null))}
                  hint={t(`settings.git.tokenEnv.${k}`)}
                  className="mono"
                  name={k}
                  disabled={isRemote}
                />
              ))}
            </div>
          )
        })}
    </Sec>
  )
}

// An issue tracker's access: the gh or glab login of a host, or a token. Keyed by what is saved: a save resets the draft.
export function IssueAccess({
  x,
  v,
  busy,
  sts,
  save,
}: {
  x: IssueTracker
  v: TrackersView[IssueTracker]
  busy: boolean
  sts: ReturnType<typeof useHostStatuses>['sts']
  save: (p: { site: string; token?: string; host?: string }) => Promise<boolean>
}) {
  const [way, setWay] = useState<'login' | 'token'>(v && v.host === undefined ? 'token' : 'login')
  const [site, setSite] = useState(v?.site ?? ISSUE_SITE[x])
  const [picked, setHost] = useState(v?.host)
  const at = hostOf(site),
    signed = (h: string) => !!sts[h]?.st?.forges[x]?.logins.some((l) => l.host === at),
    // its CLI is there but does not say (an old gh, no answer in time): the human may still pick it
    unsure = (h: string) =>
      sts[h]?.st?.forges[x]?.auth === 'unknown'
      && FORGE_CLIS.some((c) => FORGE_CLI[c].forge === x && sts[h]?.st?.tools[c]),
    refused = (h: string) => !!sts[h]?.st && !signed(h) && !unsure(h)
  const host = picked ?? state.hosts.find((h) => signed(h.name))?.name ?? ''
  return (
    <form
      className="hrow gap-2 flex-wrap"
      onSubmit={(e) => {
        e.preventDefault()
        if (way === 'login') return void save({ site, host })
        const el = e.currentTarget,
          token = String(new FormData(el).get('token') ?? '')
        void save({ site, ...(token && { token }) }).then((ok) => ok && el.reset()) // the token goes from its field
      }}
    >
      <Seg
        name={`access-${x}`}
        value={way}
        onChange={setWay}
        options={[
          { value: 'login' as const, label: t('trackers.byLogin') },
          { value: 'token' as const, label: t('trackers.byToken') },
        ]}
      />
      <input
        className="input grow"
        value={site}
        onChange={(e) => {
          setSite(e.target.value)
          if (hostOf(e.target.value) !== at) setHost(undefined) // the login was the other site's
        }}
        aria-label={t('trackers.site')}
        required
        spellCheck={false}
      />
      {way === 'login' ? (
        <Select
          className="grow"
          label={t('trackers.loginHost')}
          value={host}
          onChange={setHost}
          options={[
            ...(state.hosts.some((h) => h.name === host)
              ? []
              : [{ value: host, label: host || t('trackers.pickHost') }]),
            ...state.hosts.map((h) => ({
              value: h.name,
              label: h.name,
              disabled: !signed(h.name) && !unsure(h.name),
              ...(!signed(h.name) && {
                aside: !h.connected
                  ? t('settings.nav.offline')
                  : unsure(h.name)
                    ? t('trackers.loginUnknown')
                    : t('trackers.noLogin'),
              }),
            })),
          ]}
        />
      ) : (
        <input
          className="input grow"
          type="password"
          name="token"
          autoComplete="new-password"
          placeholder={v && v.host === undefined ? t('trackers.replaceKey') : t(`trackers.${x}Token`)}
          required={!v || v.host !== undefined}
        />
      )}
      <button
        className="btn solid"
        disabled={busy || (way === 'login' && (!host || refused(host)))}
      >
        {t('common.save')}
      </button>
    </form>
  )
}
// The host name of a site as typed, with or without https://, as gh and glab name it (no port).
const hostOf = (site: string) => {
  const s = site.trim()
  return URL.parse(/^https?:\/\//i.test(s) ? s : `https://${s}`)?.hostname ?? ''
}

export function Trackers({ api, client }: { api: TicketsApi; client: Client }) {
  // each read (a save reloads) sets the repo map the ticket keys link by (ticket-links.ts)
  const [v, err, reload] = useLoad(() => api.config().then((x) => (setTicketRepos(x.repos), x)), [])
  const [user, setUser] = useState<Partial<Record<Tracker, string>>>({})
  const sl = useSave(),
    sj = useSave(),
    issueSaves = { github: useSave(), gitlab: useSave() },
    sa = useSave(),
    sr = useSave()
  const { sts } = useHostStatuses(client)
  const save = (s: Save, patch: TrackersPatch) => s.go(() => api.configure(patch).then(reload))
  // Repositories: every project's origin on every host, connected or not, and every saved mapping.
  const repos = new Map<string, { origins: Set<string>; uses: string[] }>()
  const at = (k: string) => repos.get(k) ?? repos.set(k, { origins: new Set(), uses: [] }).get(k)!
  for (const h of state.hosts)
    for (const p of h.projects) {
      const o = p.approvedOrigin ?? p.origin,
        k = o && originKey(o)
      if (o && k) (at(k).origins.add(o), at(k).uses.push(`${p.name} (${h.name})`))
    }
  for (const k of Object.keys(v?.repos ?? {})) at(k)
  // serve dropped its cached listings; the app's go stale for up to 60 s otherwise (main.tsx polls)
  const saveRepo = (k: string, m: RepoMap | null) =>
    void save(sr, { repos: { [k]: m } }).then(
      (ok) => ok && repos.get(k)?.origins.forEach((o) => void loadTickets(api.list, o)),
    )
  // a key saved or cleared: the account read with the old one goes
  const saveKey = (s: Save, x: Tracker, patch: TrackersPatch) =>
    save(s, patch).then((ok) => (ok && setUser((u) => ({ ...u, [x]: undefined })), ok))
  const test = (s: Save, x: Tracker) => s.go(() => api.test(x).then((r) => setUser((u) => ({ ...u, [x]: r.user }))))
  // host: the one whose login it goes through
  const saved = (s: Save, x: Tracker, host?: string) => (
    <div className="line-row">
      <span className="grow">
        {host !== undefined
          ? user[x]
            ? t('trackers.asOn', { user: user[x], host })
            : t('trackers.through', { host })
          : user[x]
            ? t('trackers.as', { user: user[x] })
            : t('trackers.saved')}
      </span>
      <button
        className="btn"
        disabled={s.busy}
        onClick={() => test(s, x)}
      >
        {t('trackers.test')}
      </button>
      <button
        className="btn"
        disabled={s.busy}
        onClick={() => saveKey(s, x, { [x]: null })}
      >
        {t('trackers.clear')}
      </button>
    </div>
  )
  return (
    <>
      <Err
        e={err}
        retry={reload}
      />
      <Row
        id="linear"
        icon="listChecks"
        title="Linear"
        desc={t('trackers.linearNote')}
        mark={<Mark s={sl} />}
        wide
      >
        <form
          className="hrow gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const f = e.currentTarget
            void saveKey(sl, 'linear', { linear: { apiKey: String(new FormData(f).get('apiKey')) } }).then(
              (ok) => ok && f.reset(),
            )
          }}
        >
          <input
            className="input grow"
            type="password"
            name="apiKey"
            autoComplete="new-password"
            placeholder={v?.linear ? t('trackers.replaceKey') : 'lin_api_…'}
            required
          />
          <button
            className="btn solid"
            disabled={sl.busy}
          >
            {t('common.save')}
          </button>
        </form>
        {v?.linear && saved(sl, 'linear')}
        <Err e={sl.err} />
      </Row>
      <Row
        id="jira"
        icon="board"
        title="Jira Cloud"
        desc={t('trackers.jiraNote')}
        mark={<Mark s={sj} />}
        wide
      >
        <form
          key={JSON.stringify(v?.jira)}
          className="hrow gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const el = e.currentTarget,
              f = new FormData(el),
              token = String(f.get('token'))
            void saveKey(sj, 'jira', {
              jira: { site: String(f.get('site')), email: String(f.get('email')), ...(token && { token }) },
            }).then((ok) => ok && el.reset()) // the token goes from its field
          }}
        >
          <input
            className="input grow"
            name="site"
            defaultValue={v?.jira?.site}
            placeholder="https://acme.atlassian.net"
            required
            spellCheck={false}
          />
          <input
            className="input grow"
            name="email"
            type="email"
            defaultValue={v?.jira?.email}
            placeholder="me@acme.com"
            required
          />
          <input
            className="input grow"
            type="password"
            name="token"
            autoComplete="new-password"
            placeholder={v?.jira ? t('trackers.replaceKey') : t('trackers.jiraToken')}
            required={!v?.jira}
          />
          <button
            className="btn solid"
            disabled={sj.busy}
          >
            {t('common.save')}
          </button>
        </form>
        {v?.jira && saved(sj, 'jira')}
        <Err e={sj.err} />
      </Row>
      {ISSUE_TRACKERS.map((x) => {
        const s = issueSaves[x],
          on = v?.[x]
        return (
          <Row
            key={x}
            id={x}
            icon={x}
            title={name[x]}
            desc={t('trackers.issuesNote')}
            mark={<Mark s={s} />}
            wide
          >
            <IssueAccess
              key={JSON.stringify(on)}
              x={x}
              v={on}
              busy={s.busy}
              sts={sts}
              save={(p) => saveKey(s, x, { [x]: p })}
            />
            {on && saved(s, x, on.host)}
            {on?.host !== undefined && (
              <small className="muted">
                {t(on.host === 'local' ? 'trackers.loginNoteLocal' : 'trackers.loginNote', { host: on.host })}
              </small>
            )}
            <Err e={s.err} />
          </Row>
        )
      })}
      <Sec
        id="trackerAgents"
        title={t('trackers.agents')}
        note={t('trackers.agentsNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sa} />
          </>
        }
      >
        {v && (
          <>
            <Seg
              name="agents"
              value={v.agents}
              onChange={(m) => save(sa, { agents: m })}
              options={AGENTS_MODES.map((m) => ({
                value: m,
                label: t(`trackers.mode.${m}`),
                disabled: sa.busy || isRemote,
              }))}
            />
            <small className="muted">{t(`trackers.modeNote.${v.agents}`)}</small>
            {isRemote && <small className="muted">{t('env.onComputer')}</small>}
          </>
        )}
        <Err e={sa.err} />
      </Sec>
      <Sec
        id="trackerRepos"
        title={t('trackers.repos')}
        note={t('trackers.reposNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sr} />
          </>
        }
      >
        {v
          && [...repos]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => (
              <RepoRow
                key={`${k}\0${JSON.stringify(v.repos[k] ?? null)}`}
                k={k}
                m={v.repos[k]}
                uses={x.uses}
                v={v}
                busy={sr.busy}
                save={saveRepo}
              />
            ))}
        <small className="muted">{t('trackers.reposAll')}</small>
        <Err e={sr.err} />
      </Sec>
    </>
  )
}

// The team or project a mapping names; an issue tracker's names none, the repo is its own.
const partOf = (x: Tracker, m: RepoMap) => {
  const f = TRACKER_SCOPE[x]
  return f && m[f]
}
// A repository's tracker and filter (tickets.ts RepoMap). Keyed by its saved entry too: a save resets the draft.
function RepoRow({
  k,
  m,
  uses,
  v,
  busy,
  save,
}: {
  k: string
  m?: RepoMap
  uses: string[]
  v: TrackersView
  busy: boolean
  save: (k: string, m: RepoMap | null) => void
}) {
  // an issue tracker has the repos of its site only
  const has = (x: Tracker) => {
    const i = ISSUE_TRACKERS.find((y) => y === x)
    return x === m?.tracker || !i || !!repoOn(v[i]?.site ?? ISSUE_SITE[i], k)
  }
  const own = (x: Tracker | '') => (x && x === m?.tracker ? partOf(x, m) : '') ?? ''
  const [tr, setTr] = useState<Tracker | ''>(m?.tracker ?? '')
  const [key, setKey] = useState(own(tr))
  const [scope, setScope] = useState<'' | 'free' | 'all'>(m?.scope ?? '')
  const jql = tr === 'jira' && m?.jql // Jira's only: switching to Linear drops it
  return (
    <div className="repo-row">
      <div>
        <span className="mono">{k}</span>{' '}
        <span className="muted">· {uses.length ? uses.join(', ') : t('trackers.noProject')}</span>
      </div>
      <form
        className="hrow gap-2 flex-wrap"
        onSubmit={(e) => {
          e.preventDefault()
          save(
            k,
            tr
              ? {
                  tracker: tr,
                  ...(TRACKER_SCOPE[tr] && key.trim() && { [TRACKER_SCOPE[tr]]: key.trim() }),
                  ...(scope && { scope }),
                  ...(jql && { jql }),
                }
              : null,
          )
        }}
      >
        <Seg
          className="flex-wrap"
          name={`repo-${k}`}
          value={tr}
          onChange={(x) => {
            setTr(x)
            setKey(own(x))
            // an issue often has no assignee: the human's own alone would show few
            setScope(x === m?.tracker ? (m.scope ?? '') : x && ISSUE_PREFIX[x] ? 'free' : '')
          }}
          options={[
            { value: '' as const, label: t('trackers.allTrackers') },
            ...TRACKERS.filter(has).map((x) => ({
              value: x,
              label: v[x] ? name[x] : `${name[x]} (${t('trackers.notSet')})`,
            })),
          ]}
        />
        {tr && TRACKER_SCOPE[tr] && (
          <input
            className="input grow"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={t(`trackers.${TRACKER_SCOPE[tr]}Key`)}
            spellCheck={false}
          />
        )}
        {tr && !jql && (
          <Seg
            name={`scope-${k}`}
            value={scope}
            onChange={setScope}
            options={[
              { value: '' as const, label: t('trackers.scopeMine') },
              { value: 'free' as const, label: t('trackers.scopeFree') },
              { value: 'all' as const, label: t('trackers.scopeAll') },
            ]}
          />
        )}
        <button
          className="btn solid"
          disabled={busy}
        >
          {t('common.save')}
        </button>
        {m && (
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => save(k, null)}
          >
            {t('trackers.clear')}
          </button>
        )}
      </form>
      {tr && !v[tr] && <small className="muted">{t('trackers.notSetNote', { tracker: name[tr] })}</small>}
      {jql && (
        <small className="muted">
          <code>{jql}</code> · {t('trackers.jqlNote')}
        </small>
      )}
    </div>
  )
}
