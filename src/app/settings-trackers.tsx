/** @jsxImportSource react */
// Settings › Trackers: only the trackers that are set, each a list row; Add opens one that is not. Then the agents'
// mode and the repos, each of which may list several trackers.
import { useState } from 'react'

import { loadTickets, state } from '../client/store.ts'
import { setTicketRepos } from '../client/ticket-links.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { FORGE_CLI, FORGE_CLIS, originKey } from '../protocol.ts'
import { repoOn } from '../tickets-issues.ts'
import {
  AGENTS_MODES,
  entryOf,
  isIssueTracker,
  ISSUE_SITE,
  mapsOf,
  type IssueTracker,
  TRACKER_NAME as name,
  TRACKER_SCOPE,
  TRACKERS,
  type RepoEntry,
  type RepoMap,
  type Tracker,
  type TrackersPatch,
  type TrackersView,
} from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import { useHostStatuses } from './hooks/use-host-statuses.ts'
import { useLoad, useSave, Sec, Mark, Err, type Save } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg, Select } from './ui/menu.tsx'
import { Checkbox, Empty } from './ui/ui.tsx'

export type TicketsApi = WsClient['tickets']
const titleOf = (x: Tracker) => (x === 'jira' ? 'Jira Cloud' : name[x])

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
  const [open, setOpen] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<Tracker>()
  const openRow = (id: string | undefined) => {
    setOpen(id)
    if (draft && id !== draft) setDraft(undefined)
  }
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
  const saveRepo = (k: string, m: RepoEntry | null) =>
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
        onClick={() =>
          saveKey(s, x, { [x]: null }).then((ok) => {
            if (ok && draft === x) setDraft(undefined)
          })
        }
      >
        {t('trackers.clear')}
      </button>
    </div>
  )
  const wordOf = (x: Tracker) => {
    const on = v?.[x]
    if (!on) return t('trackers.notSet')
    const host = on && 'host' in on ? on.host : undefined
    if (user[x] && host !== undefined) return t('trackers.asOn', { user: user[x], host })
    if (user[x]) return t('trackers.as', { user: user[x] })
    if (host !== undefined) return t('trackers.through', { host })
    return t('trackers.saved')
  }
  const shown = TRACKERS.filter((x) => v?.[x] || draft === x)
  const left = TRACKERS.filter((x) => !v?.[x] && draft !== x)
  const saveOf = (x: Tracker) => (x === 'linear' ? sl : x === 'jira' ? sj : issueSaves[x])
  const pick = (x: Tracker) => {
    setDraft(x)
    setOpen(x)
    setAdding(false)
  }
  const formOf = (x: Tracker) => {
    const s = saveOf(x)
    if (x === 'linear')
      return (
        <>
          <small className="muted">{t('trackers.linearNote')}</small>
          <form
            className="hrow gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const f = e.currentTarget
              void saveKey(sl, 'linear', { linear: { apiKey: String(new FormData(f).get('apiKey')) } }).then((ok) => {
                if (ok) (f.reset(), setDraft(undefined))
              })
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
        </>
      )
    if (x === 'jira')
      return (
        <>
          <small className="muted">{t('trackers.jiraNote')}</small>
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
              }).then((ok) => {
                if (ok) (el.reset(), setDraft(undefined))
              }) // the token goes from its field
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
        </>
      )
    const on = v?.[x]
    return (
      <>
        <small className="muted">{t('trackers.issuesNote')}</small>
        <IssueAccess
          key={JSON.stringify(on)}
          x={x}
          v={on}
          busy={s.busy}
          sts={sts}
          save={(p) =>
            saveKey(s, x, { [x]: p }).then((ok) => {
              if (ok) setDraft(undefined)
              return ok
            })
          }
        />
        {on && saved(s, x, on.host)}
        {on?.host !== undefined && (
          <small className="muted">
            {t(on.host === 'local' ? 'trackers.loginNoteLocal' : 'trackers.loginNote', { host: on.host })}
          </small>
        )}
        <Err e={s.err} />
      </>
    )
  }
  return (
    <>
      <Err
        e={err}
        retry={reload}
      />
      <Sec
        id="trackerAccess"
        title={t('settings.page.trackers')}
        head={
          <>
            <span className="grow" />
            {!!left.length && !!shown.length && (
              <button
                className="btn sm"
                type="button"
                onClick={() => setAdding((a) => !a)}
              >
                {t('trackers.add')}
              </button>
            )}
          </>
        }
      >
        {v && !shown.length ? (
          <Empty>
            {t('trackers.none')}
            <div className="hrow gap-2">
              <button
                className="btn solid"
                type="button"
                onClick={() => setAdding((a) => !a)}
              >
                {t('trackers.add')}
              </button>
            </div>
          </Empty>
        ) : shown.length ? (
          <List
            label={t('settings.page.trackers')}
            cols="minmax(140px, 1.2fr) minmax(160px, 1.6fr)"
            head={[t('trackers.col.tracker'), t('trackers.col.state')]}
            open={open}
            setOpen={openRow}
          >
            {shown.map((x) => (
              <ListRow
                key={x}
                id={x}
                name={titleOf(x)}
                cells={[
                  titleOf(x),
                  <ListStatus
                    key="st"
                    role={v?.[x] ? 'ok' : 'muted'}
                    word={wordOf(x)}
                    hollow={!v?.[x]}
                  />,
                ]}
                body={formOf(x)}
              />
            ))}
          </List>
        ) : null}
        {adding && !!left.length && (
          <div className="vstack gap-1">
            <small className="muted">{t('trackers.pick')}</small>
            {left.map((x) => (
              <button
                key={x}
                className="btn"
                type="button"
                onClick={() => pick(x)}
              >
                {titleOf(x)}
              </button>
            ))}
          </div>
        )}
      </Sec>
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
        {v && !!repos.size && (
          <List
            label={t('trackers.repos')}
            cols="minmax(180px, 1.6fr) minmax(120px, 1fr) minmax(100px, 0.8fr)"
            head={[t('trackers.col.repo'), t('trackers.col.tracker'), t('trackers.col.filter')]}
            open={open}
            setOpen={openRow}
          >
            {[...repos]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => {
                const ms = mapsOf(v.repos[k]),
                  label = ms.length
                    ? ms
                        .map((m) => (partOf(m) ? `${titleOf(m.tracker)} · ${partOf(m)}` : titleOf(m.tracker)))
                        .join(', ')
                    : t('trackers.allTrackers'),
                  scopes = [...new Set(ms.map((m) => m.scope ?? ''))],
                  filter = !ms.length
                    ? '—'
                    : ms.some((m) => m.jql)
                      ? ms
                          .map((m) => m.jql)
                          .filter(Boolean)
                          .join(', ')
                      : scopes.length === 1
                        ? t(
                            scopes[0] === 'free'
                              ? 'trackers.scopeFree'
                              : scopes[0] === 'all'
                                ? 'trackers.scopeAll'
                                : 'trackers.scopeMine',
                          )
                        : '—'
                return (
                  <ListRow
                    key={`${k}\0${JSON.stringify(v.repos[k] ?? null)}`}
                    id={`repo:${k}`}
                    name={k}
                    cells={[
                      <span
                        key="k"
                        className="mono"
                        title={k}
                      >
                        {k}
                      </span>,
                      label,
                      filter,
                    ]}
                    body={
                      <RepoRow
                        k={k}
                        m={v.repos[k]}
                        uses={x.uses}
                        v={v}
                        busy={sr.busy}
                        save={saveRepo}
                      />
                    }
                  />
                )
              })}
          </List>
        )}
        <small className="muted">{t('trackers.reposAll')}</small>
        <Err e={sr.err} />
      </Sec>
    </>
  )
}

// The team or project a mapping names; an issue tracker's names none, the repo is its own.
const partOf = (m: RepoMap) => {
  const f = TRACKER_SCOPE[m.tracker]
  return f && m[f]
}
// A repository's trackers and filters. Keyed by its saved entry too: a save resets the draft.
function RepoRow({
  k,
  m,
  uses,
  v,
  busy,
  save,
}: {
  k: string
  m?: RepoEntry
  uses: string[]
  v: TrackersView
  busy: boolean
  save: (k: string, m: RepoEntry | null) => void
}) {
  const saved = mapsOf(m)
  // an issue tracker has the repos of its site only
  const has = (x: Tracker) =>
    saved.some((s) => s.tracker === x) || !isIssueTracker(x) || !!repoOn(v[x]?.site ?? ISSUE_SITE[x], k)
  const [on, setOn] = useState<Tracker[]>(saved.map((s) => s.tracker))
  const [part, setPart] = useState<Partial<Record<Tracker, string>>>(
    Object.fromEntries(saved.flatMap((s) => (partOf(s) ? [[s.tracker, partOf(s)]] : []))),
  )
  const [scope, setScope] = useState<Partial<Record<Tracker, '' | 'free' | 'all'>>>(
    Object.fromEntries(saved.map((s) => [s.tracker, s.scope ?? ''])),
  )
  const toggle = (x: Tracker, yes: boolean) => {
    setOn((xs) => (yes ? [...xs, x] : xs.filter((y) => y !== x)))
    if (yes && isIssueTracker(x) && scope[x] === undefined) setScope((s) => ({ ...s, [x]: 'free' }))
  }
  return (
    <div className="vstack gap-2">
      <small className="muted">{uses.length ? uses.join(', ') : t('trackers.noProject')}</small>
      <form
        className="vstack gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          save(
            k,
            entryOf(
              on.map((tr) => {
                const was = saved.find((s) => s.tracker === tr)
                const key = (part[tr] ?? '').trim()
                const sc = scope[tr] ?? ''
                return {
                  tracker: tr,
                  ...(TRACKER_SCOPE[tr] && key && { [TRACKER_SCOPE[tr]]: key }),
                  ...(sc && { scope: sc }),
                  ...(was?.jql && { jql: was.jql }),
                }
              }),
            ),
          )
        }}
      >
        <label className="hstack gap-1">
          <Checkbox
            checked={!on.length}
            onChange={() => setOn([])}
          />{' '}
          {t('trackers.allTrackers')}
        </label>
        {TRACKERS.filter(has).map((x) => (
          <div
            key={x}
            className="vstack gap-1"
          >
            <label className="hstack gap-1">
              <Checkbox
                checked={on.includes(x)}
                onChange={(e) => toggle(x, e.target.checked)}
              />{' '}
              {v[x] ? titleOf(x) : `${titleOf(x)} (${t('trackers.notSet')})`}
            </label>
            {on.includes(x) && TRACKER_SCOPE[x] && (
              <input
                className="input"
                value={part[x] ?? ''}
                onChange={(e) => setPart((p) => ({ ...p, [x]: e.target.value }))}
                placeholder={t(`trackers.${TRACKER_SCOPE[x]}Key`)}
                spellCheck={false}
              />
            )}
            {on.includes(x) && !saved.find((s) => s.tracker === x)?.jql && (
              <Seg
                name={`scope-${k}-${x}`}
                value={scope[x] ?? ''}
                onChange={(s) => setScope((p) => ({ ...p, [x]: s }))}
                options={[
                  { value: '' as const, label: t('trackers.scopeMine') },
                  { value: 'free' as const, label: t('trackers.scopeFree') },
                  { value: 'all' as const, label: t('trackers.scopeAll') },
                ]}
              />
            )}
            {on.includes(x) && !v[x] && (
              <small className="muted">{t('trackers.notSetNote', { tracker: titleOf(x) })}</small>
            )}
            {on.includes(x) && saved.find((s) => s.tracker === x)?.jql && (
              <small className="muted">
                <code>{saved.find((s) => s.tracker === x)!.jql}</code> · {t('trackers.jqlNote')}
              </small>
            )}
          </div>
        ))}
        <div className="hrow gap-2">
          <button
            className="btn solid"
            disabled={busy}
          >
            {t('common.save')}
          </button>
          {!!saved.length && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => save(k, null)}
            >
              {t('trackers.clear')}
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
