/** @jsxImportSource react */
// Settings › Account: the connections as rows (GitHub: gh's sign-in on the app's current host; Linear and Jira: their
// tokens), then the trackers' agents mode and the repos mapped to their projects.
import { useState } from 'react'

import { loadTickets, state } from '../client/store.ts'
import { setTicketRepos } from '../client/ticket-links.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { originKey } from '../protocol.ts'
import {
  AGENTS_MODES,
  TRACKER_NAME as name,
  type RepoMap,
  type Tracker,
  type TrackersPatch,
} from '../tickets-shared.ts'
import { useLoad, useSave, useStatus, Row, Sec, Mark, Err, type Save, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'

export type TicketsApi = WsClient['tickets']

// host: the app's current one; toGh: Agents › GitHub on it (sign-in, the hosts table).
export function AccountPage({
  api,
  client,
  host,
  toGh,
}: {
  api: TicketsApi
  client: Pick<Client, 'call'>
  host: string
  toGh: () => void
}) {
  const connected = !!state.hosts.find((h) => h.name === host)?.connected
  const [st, stErr, refresh] = useStatus(client, host, connected)
  const gh = st?.gh
  const [busy, setBusy] = useState(false)
  return (
    <>
      <Row
        id="github"
        icon="pullRequest"
        title="GitHub"
        desc={[stErr || (st ? t(`agents.status.${gh?.auth ?? 'unknown'}`) : t('common.loading')), gh?.detail]
          .filter(Boolean)
          .join(' · ')}
        hint={t('settings.on', { host })}
      >
        <span className="row-actions">
          <button
            disabled={busy}
            onClick={() => (setBusy(true), void refresh().finally(() => setBusy(false)))}
          >
            {t('common.refresh')}
          </button>
          <button onClick={toGh}>{t('account.manage')}</button>
        </span>
      </Row>
      <Trackers api={api} />
    </>
  )
}

function Trackers({ api }: { api: TicketsApi }) {
  // each read (a save reloads) sets the repo map the ticket keys link by (ticket-links.ts)
  const [v, err, reload] = useLoad(() => api.config().then((x) => (setTicketRepos(x.repos), x)), [])
  const [user, setUser] = useState<Partial<Record<Tracker, string>>>({})
  const sl = useSave(),
    sj = useSave(),
    sa = useSave(),
    sr = useSave()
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
  const test = (s: Save, x: Tracker) => s.go(() => api.test(x).then((r) => setUser((u) => ({ ...u, [x]: r.user }))))
  const saved = (s: Save, x: Tracker) => (
    <div className="secret-row">
      <span className="grow">{user[x] ? t('trackers.as', { user: user[x] }) : t('trackers.saved')}</span>
      <button
        disabled={s.busy}
        onClick={() => test(s, x)}
      >
        {t('trackers.test')}
      </button>
      <button
        disabled={s.busy}
        onClick={() => save(s, { [x]: null }).then(() => setUser((u) => ({ ...u, [x]: undefined })))}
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
      >
        <div className="wide">
          <form
            className="secret-add"
            onSubmit={(e) => {
              e.preventDefault()
              const f = e.currentTarget
              void save(sl, { linear: { apiKey: String(new FormData(f).get('apiKey')) } }).then((ok) => ok && f.reset())
            }}
          >
            <input
              type="password"
              name="apiKey"
              autoComplete="new-password"
              placeholder={v?.linear ? t('trackers.replaceKey') : 'lin_api_…'}
              required
            />
            <button
              className="primary"
              disabled={sl.busy}
            >
              {t('common.save')}
            </button>
          </form>
          {v?.linear && saved(sl, 'linear')}
          <Err e={sl.err} />
        </div>
      </Row>
      <Row
        id="jira"
        icon="board"
        title="Jira Cloud"
        desc={t('trackers.jiraNote')}
        mark={<Mark s={sj} />}
      >
        <div className="wide">
          <form
            key={JSON.stringify(v?.jira)}
            className="secret-add"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget),
                token = String(f.get('token'))
              void save(sj, {
                jira: { site: String(f.get('site')), email: String(f.get('email')), ...(token && { token }) },
              })
            }}
          >
            <input
              name="site"
              defaultValue={v?.jira?.site}
              placeholder="https://acme.atlassian.net"
              required
              spellCheck={false}
            />
            <input
              name="email"
              type="email"
              defaultValue={v?.jira?.email}
              placeholder="me@acme.com"
              required
            />
            <input
              type="password"
              name="token"
              autoComplete="new-password"
              placeholder={v?.jira ? t('trackers.replaceKey') : t('trackers.jiraToken')}
              required={!v?.jira}
            />
            <button
              className="primary"
              disabled={sj.busy}
            >
              {t('common.save')}
            </button>
          </form>
          {v?.jira && saved(sj, 'jira')}
          <Err e={sj.err} />
        </div>
      </Row>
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
              options={AGENTS_MODES.map((m) => ({ value: m, label: t(`trackers.mode.${m}`), disabled: sa.busy }))}
            />
            <small className="dim">{t(`trackers.modeNote.${v.agents}`)}</small>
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
                set={{ linear: !!v.linear, jira: !!v.jira }}
                busy={sr.busy}
                save={saveRepo}
              />
            ))}
        <small className="dim">{t('trackers.reposAll')}</small>
        <Err e={sr.err} />
      </Sec>
    </>
  )
}

// A repository's tracker and filter (tickets.ts RepoMap). Keyed by its saved entry too: a save resets the draft.
function RepoRow({
  k,
  m,
  uses,
  set,
  busy,
  save,
}: {
  k: string
  m?: RepoMap
  uses: string[]
  set: Record<Tracker, boolean>
  busy: boolean
  save: (k: string, m: RepoMap | null) => void
}) {
  const own = (x: Tracker | '') => (x && x === m?.tracker ? m[x === 'jira' ? 'project' : 'team'] : '') ?? ''
  const [tr, setTr] = useState<Tracker | ''>(m?.tracker ?? '')
  const [key, setKey] = useState(own(tr))
  const [scope, setScope] = useState<'' | 'free' | 'all'>(m?.scope ?? '')
  const jql = tr === 'jira' && m?.jql // Jira's only: switching to Linear drops it
  return (
    <div className="repo-row">
      <div>
        <span className="mono">{k}</span>{' '}
        <span className="dim">· {uses.length ? uses.join(', ') : t('trackers.noProject')}</span>
      </div>
      <form
        className="secret-add"
        onSubmit={(e) => {
          e.preventDefault()
          save(
            k,
            tr
              ? {
                  tracker: tr,
                  ...(key.trim() && { [tr === 'jira' ? 'project' : 'team']: key.trim() }),
                  ...(scope && { scope }),
                  ...(jql && { jql }),
                }
              : null,
          )
        }}
      >
        <Seg
          name={`repo-${k}`}
          value={tr}
          onChange={(x) => (setTr(x), setKey(own(x)))}
          options={[
            { value: '' as const, label: t('trackers.allTrackers') },
            ...(['linear', 'jira'] as const).map((x) => ({
              value: x,
              label: set[x] ? name[x] : `${name[x]} (${t('trackers.notSet')})`,
            })),
          ]}
        />
        {tr && (
          <input
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={t(tr === 'jira' ? 'trackers.projectKey' : 'trackers.teamKey')}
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
          className="primary"
          disabled={busy}
        >
          {t('common.save')}
        </button>
        {m && (
          <button
            type="button"
            disabled={busy}
            onClick={() => save(k, null)}
          >
            {t('trackers.clear')}
          </button>
        )}
      </form>
      {tr && !set[tr] && <small className="dim">{t('trackers.notSetNote', { tracker: name[tr] })}</small>}
      {jql && (
        <small className="dim">
          <code>{jql}</code> · {t('trackers.jqlNote')}
        </small>
      )}
    </div>
  )
}
