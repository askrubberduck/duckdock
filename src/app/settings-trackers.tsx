/** @jsxImportSource react */
// Settings › Trackers: the trackers that are set, each a list row with its access under it; then what each repo lists
// (settings-tracker-repos.tsx) and the agents' mode.
import { useEffect, useRef, useState } from 'react'

import { state } from '../client/store.ts'
import { setTrackers } from '../client/ticket-links.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { FORGE_CLI, FORGE_CLIS } from '../protocol.ts'
import {
  AGENTS_MODES,
  configured,
  ISSUE_SITE,
  type IssueTracker,
  kindOf,
  mapsOf,
  newTracker,
  type TicketParts,
  TRACKER_NAME,
  trackerName,
  TRACKERS,
  type Tracker,
  type TrackersPatch,
  type TrackersView,
} from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import { useHostStatuses } from './hooks/use-host-statuses.ts'
import { Err, Field, Mark, Sec, useLoad, useSave } from './settings-kit.tsx'
import { RepoTrackers } from './settings-tracker-repos.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { MenuButton, Seg, Select } from './ui/menu.tsx'
import { ConfirmDialog, Empty } from './ui/ui.tsx'

export type TicketsApi = WsClient['tickets']
// A tracker's entry as serve shows it, whatever its kind.
type Entry = { name?: string; site?: string; email?: string; host?: string }
type Access = { name: string; apiKey?: string; site?: string; email?: string; token?: string; host?: string }
// What a tracker answered: whose the credentials are, or why not.
export type Checked = { user?: string; parts?: TicketParts; err?: string }
const titleOf = (x: Tracker) => (kindOf(x) === 'jira' ? 'Jira Cloud' : TRACKER_NAME[kindOf(x)])

// The host name of a site as typed, with or without https://, as gh and glab name it (no port).
const hostOf = (site: string) => {
  const s = site.trim()
  return URL.parse(/^https?:\/\//i.test(s) ? s : `https://${s}`)?.hostname ?? ''
}

// A tracker's name and access: a key, a site with an email and a token, or for issues the gh or glab login of a host.
// v: as saved, none: a new one. Keyed by it: a save resets the draft.
export function TrackerForm({
  x,
  v,
  busy,
  sts,
  save,
  drop,
}: {
  x: Tracker
  v?: Entry
  busy: boolean
  sts: ReturnType<typeof useHostStatuses>['sts']
  save: (p: Access) => Promise<boolean>
  drop: () => void
}) {
  const kind = kindOf(x),
    issues = kind === 'github' || kind === 'gitlab'
  const [name, setName] = useState(v?.name ?? '')
  const [site, setSite] = useState(v?.site ?? (issues ? ISSUE_SITE[kind] : ''))
  const [email, setEmail] = useState(v?.email ?? '')
  const [token, setToken] = useState('')
  const [way, setWay] = useState<'login' | 'token'>(issues && (!v || v.host !== undefined) ? 'login' : 'token')
  const [picked, setHost] = useState(v?.host)
  const at = hostOf(site),
    signed = (h: string) => !!sts[h]?.st?.forges[kind as IssueTracker]?.logins.some((l) => l.host === at),
    // its CLI is there but does not say (an old gh, no answer in time): the human may still pick it
    unsure = (h: string) =>
      sts[h]?.st?.forges[kind as IssueTracker]?.auth === 'unknown'
      && FORGE_CLIS.some((c) => FORGE_CLI[c].forge === kind && sts[h]?.st?.tools[c]),
    refused = (h: string) => !!sts[h]?.st && !signed(h) && !unsure(h)
  const host = picked ?? state.hosts.find((h) => signed(h.name))?.name ?? ''
  const had = !!v && v.host === undefined // a token is saved
  return (
    <form
      className="vstack gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        const own = { name: name.trim() }
        void save(
          way === 'login'
            ? { ...own, site, host }
            : kind === 'linear'
              ? { ...own, ...(token && { apiKey: token }) }
              : { ...own, site, ...(kind === 'jira' && { email }), ...(token && { token }) },
        ).then((ok) => ok && setToken('')) // the token goes from its field
      }}
    >
      <Field
        label={t('trackers.name')}
        value={name}
        set={setName}
        placeholder={trackerName({ [x]: { site: site && `https://${at}` } }, x)}
        maxLength={60}
      />
      {kind !== 'linear' && (
        <Field
          label={t('trackers.site')}
          value={site}
          set={(s) => {
            setSite(s)
            if (hostOf(s) !== at) setHost(undefined) // the login was the other site's
          }}
          placeholder="https://acme.atlassian.net"
          required
          spellCheck={false}
        />
      )}
      {kind === 'jira' && (
        <Field
          label={t('trackers.email')}
          value={email}
          set={setEmail}
          type="email"
          placeholder="me@acme.com"
          required
        />
      )}
      {issues && (
        <Seg
          name={`access-${x}`}
          value={way}
          onChange={setWay}
          options={[
            { value: 'login' as const, label: t('trackers.byLogin') },
            { value: 'token' as const, label: t('trackers.byToken') },
          ]}
        />
      )}
      {way === 'login' ? (
        <Select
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
        <Field
          label={t(kind === 'linear' ? 'trackers.linearKey' : 'trackers.token')}
          value={token}
          set={setToken}
          type="password"
          autoComplete="new-password"
          placeholder={had ? t('trackers.replaceKey') : ''}
          required={!had}
          hint={t(`trackers.${kind}Note`)}
        />
      )}
      {way === 'login' && host && (
        <small className="muted">
          {t(host === 'local' ? 'trackers.loginNoteLocal' : 'trackers.loginNote', { host })}
        </small>
      )}
      <div className="hrow gap-2">
        <button
          className="btn solid"
          disabled={busy || (way === 'login' && (!host || refused(host)))}
        >
          {t('common.save')}
        </button>
        <button
          className={v ? 'btn danger' : 'btn'}
          type="button"
          disabled={busy}
          onClick={drop}
        >
          {t(v ? 'common.remove' : 'common.cancel')}
        </button>
      </div>
    </form>
  )
}

export function Trackers({ api, client }: { api: TicketsApi; client: Client }) {
  // each read (a save reloads) sets the names and the repo map that the ticket keys link by (ticket-links.ts)
  const [v, err, reload] = useLoad(() => api.config().then((x) => (setTrackers(x), x)), [])
  const [checked, setChecked] = useState<Partial<Record<Tracker, Checked>>>({})
  const asked = useRef<Partial<Record<Tracker, number>>>({})
  const ss = useSave(),
    sa = useSave()
  const { sts } = useHostStatuses(client)
  const [open, setOpen] = useState<string>()
  const [draft, setDraft] = useState<Tracker>()
  const [gone, setGone] = useState<Tracker>() // asked before it goes: repos list from it
  const openRow = (id: string | undefined) => {
    setOpen(id)
    ss.reset() // the error was another row's
    if (draft && id !== draft) setDraft(undefined)
  }
  const check = (x: Tracker) => {
    const put = (r: Checked | undefined) => setChecked((c) => ({ ...c, [x]: r }))
    const n = (asked.current[x] = (asked.current[x] ?? 0) + 1), // the latest alone: an older one read the old access
      last = (r: Checked) => asked.current[x] === n && put(r)
    put(undefined)
    return api.test(x).then(last, (e: Error) => last({ err: e.message }))
  }
  const read = !!v
  useEffect(() => {
    if (v) for (const x of configured(v)) void check(x)
  }, [read])
  // busy till the page shows what is saved: the next edit starts from it
  const configure = (patch: TrackersPatch) => api.configure(patch).then(async (r) => (await reload(), r))
  const saveAccess = (x: Tracker, p: Access) =>
    ss
      .go(async () => {
        // a serve before 0.17.0 knows one tracker a kind, and drops another's patch unsaid
        if (!(x in (await configure({ [x]: p })))) throw new Error(t('trackers.oldServe'))
      })
      .then((ok) => {
        if (ok) (setDraft(undefined), void check(x))
        return ok
      })
  const drop = (x: Tracker) => void ss.go(() => configure({ [x]: null })).then((ok) => ok && setOpen(undefined))
  const usedBy = (x: Tracker) =>
    Object.entries(v?.repos ?? {}).flatMap(([k, e]) => (mapsOf(e).some((m) => m.tracker === x) ? [k] : []))
  const on = v ? configured(v) : []
  const shown = draft && !on.includes(draft) ? [...on, draft] : on
  const nameOf = (x: Tracker) => trackerName(v ?? {}, x)
  const add = (className: string) => (
    <MenuButton
      className={className}
      items={() =>
        TRACKERS.map((k) => ({
          label: titleOf(k),
          act: () => {
            const x = newTracker(k)
            setDraft(x)
            setOpen(x)
            ss.reset()
          },
        }))
      }
    >
      {t('trackers.add')}
    </MenuButton>
  )
  const row = (x: Tracker) => {
    const e: Entry | undefined = v?.[x],
      c = checked[x]
    return (
      <ListRow
        key={x}
        id={x}
        name={e ? nameOf(x) : t('trackers.new')}
        cells={[
          e ? nameOf(x) : t('trackers.new'),
          [titleOf(x), e?.site && hostOf(e.site)].filter(Boolean).join(' · '),
          <ListStatus
            key="st"
            role={!e || !c ? 'muted' : c.err ? 'err' : 'ok'}
            hollow={!e}
            pulse={!!e && !c}
            word={
              !e
                ? t('trackers.notSet')
                : !c
                  ? t('trackers.checking')
                  : c.err
                    ? t('trackers.refused')
                    : e.host !== undefined
                      ? t('trackers.asOn', { user: c.user ?? '', host: e.host })
                      : t('trackers.as', { user: c.user ?? '' })
            }
          />,
        ]}
        body={
          <>
            <Err
              e={c?.err ?? ''}
              retry={() => check(x)}
            />
            <TrackerForm
              key={JSON.stringify(e)}
              x={x}
              v={e}
              busy={ss.busy}
              sts={sts}
              save={(p) => saveAccess(x, p)}
              drop={() => (!e ? openRow(undefined) : usedBy(x).length ? setGone(x) : drop(x))}
            />
            <Err e={ss.err} />
          </>
        }
      />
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
        title={t('trackers.access')}
        head={
          <>
            <span className="grow" />
            {!!shown.length && add('btn sm')}
          </>
        }
      >
        {v && !shown.length ? (
          <Empty>
            {t('trackers.none')}
            <div className="hrow gap-2">{add('btn solid')}</div>
          </Empty>
        ) : shown.length ? (
          <List
            label={t('trackers.access')}
            cols="minmax(140px, 1fr) minmax(180px, 1.8fr) minmax(140px, 1fr)"
            head={[t('trackers.name'), t('trackers.col.tracker'), t('trackers.col.state')]}
            open={open}
            setOpen={openRow}
          >
            {shown.map(row)}
          </List>
        ) : null}
      </Sec>
      {v && !!on.length && (
        <>
          <RepoTrackers
            v={v}
            checked={checked}
            open={open}
            setOpen={openRow}
            configure={configure}
            list={api.list}
          />
          <Agents
            v={v}
            s={sa}
            save={(agents) => void sa.go(() => configure({ agents }))}
          />
        </>
      )}
      {gone && (
        <ConfirmDialog
          text={t('trackers.removeAsk', { name: nameOf(gone), repos: usedBy(gone).join(', ') })}
          label={t('common.remove')}
          act={() => drop(gone)}
          close={() => setGone(undefined)}
        />
      )}
    </>
  )
}

const Agents = ({
  v,
  s,
  save,
}: {
  v: TrackersView
  s: ReturnType<typeof useSave>
  save: (m: TrackersView['agents']) => void
}) => (
  <Sec
    id="trackerAgents"
    title={t('trackers.agents')}
    note={t('trackers.agentsNote')}
    head={
      <>
        <span className="grow" />
        <Mark s={s} />
      </>
    }
  >
    <Seg
      name="agents"
      value={v.agents}
      onChange={save}
      options={AGENTS_MODES.map((m) => ({
        value: m,
        label: t(`trackers.mode.${m}`),
        disabled: s.busy || isRemote,
      }))}
    />
    <small className="muted">{t(`trackers.modeNote.${v.agents}`)}</small>
    {isRemote && <small className="muted">{t('env.onComputer')}</small>}
    <Err e={s.err} />
  </Sec>
)
