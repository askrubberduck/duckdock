/** @jsxImportSource react */
// Settings › Trackers, the repos: which of the trackers that are set each repo takes its tickets from, by what team or
// project, and whose. A change saves at once.
import { useState } from 'react'

import { loadTickets, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { originKey } from '../protocol.ts'
import { repoOn } from '../tickets-issues.ts'
import {
  configured,
  entryOf,
  isIssueTracker,
  kindOf,
  mapsOf,
  prefixOfMap,
  type RepoMap,
  type TicketParts,
  TRACKER_NAME,
  TRACKER_SCOPE,
  type Tracker,
  trackerName,
  type TrackersPatch,
  type TrackersView,
} from '../tickets-shared.ts'
import { Err, Mark, Sec, useSave } from './settings-kit.tsx'
import type { Checked, TicketsApi } from './settings-trackers.tsx'
import { List, ListRow } from './ui/list.tsx'
import { MenuButton, Seg, Select } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

const SCOPES = { '': 'trackers.scopeMine', free: 'trackers.scopeFree', all: 'trackers.scopeAll' } as const
type Checks = Partial<Record<Tracker, Checked>>
// The team or project a mapping names; an issue tracker's names none, the repo is its own.
const partOf = (m: RepoMap) => {
  const f = TRACKER_SCOPE[kindOf(m.tracker)]
  return f && m[f]
}
const nameOf = (v: TrackersView, x: Tracker) =>
  v[x] ? trackerName(v, x) : `${TRACKER_NAME[kindOf(x)]}: ${t('trackers.notSet')}`

export function RepoTrackers({
  v,
  checked,
  open,
  setOpen,
  configure,
  list,
}: {
  v: TrackersView
  checked: Checks
  open?: string
  setOpen: (id: string | undefined) => void
  configure: (p: TrackersPatch) => Promise<unknown>
  list: TicketsApi['list']
}) {
  const s = useSave()
  // every project's origin on every host, connected or not, and every saved mapping
  const repos = new Map<string, { origins: Set<string>; uses: string[] }>()
  const at = (k: string) => repos.get(k) ?? repos.set(k, { origins: new Set(), uses: [] }).get(k)!
  for (const h of state.hosts)
    for (const p of h.projects) {
      const o = p.approvedOrigin ?? p.origin,
        k = o && originKey(o)
      if (o && k) (at(k).origins.add(o), at(k).uses.push(`${p.name} (${h.name})`))
    }
  for (const k of Object.keys(v.repos)) at(k)
  // serve dropped its cached listings; the app's go stale for up to 60 s otherwise (main.tsx polls)
  const save = (k: string, ms: RepoMap[]) =>
    s
      .go(() => configure({ repos: { [k]: entryOf(ms) } }))
      .then((ok) => (ok && repos.get(k)?.origins.forEach((o) => void loadTickets(list, o)), ok))
  if (!repos.size) return null
  return (
    <Sec
      id="trackerRepos"
      title={t('trackers.repos')}
      note={t('trackers.reposNote')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <List
        label={t('trackers.repos')}
        cols="minmax(180px, 1.7fr) minmax(160px, 1.5fr) minmax(110px, 0.7fr)"
        head={[t('trackers.col.repo'), t('trackers.col.tracker'), t('trackers.col.filter')]}
        open={open}
        setOpen={setOpen}
      >
        {[...repos]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => {
            const ms = mapsOf(v.repos[k]),
              kinds = [...new Set(ms.map((m) => (m.jql ? 'JQL' : t(SCOPES[m.scope ?? '']))))]
            return (
              <ListRow
                key={k}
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
                  ms.map((m) => [nameOf(v, m.tracker), partOf(m)].filter(Boolean).join(' · ')).join(', ')
                    || t('trackers.unmapped'),
                  kinds.length > 1 ? t('trackers.scopeMixed') : (kinds[0] ?? '—'),
                ]}
                body={
                  <RepoMaps
                    k={k}
                    ms={ms}
                    uses={x.uses}
                    v={v}
                    checked={checked}
                    busy={s.busy}
                    save={(to) => save(k, to)}
                  />
                }
              />
            )
          })}
      </List>
      <small className="muted">{t('trackers.reposAll')}</small>
      <Err e={s.err} />
    </Sec>
  )
}

// A repo's trackers, a line each. One added that needs a team or project is a draft till it has one.
export function RepoMaps({
  k,
  ms,
  uses,
  v,
  checked,
  busy,
  save,
}: {
  k: string
  ms: RepoMap[]
  uses: string[]
  v: TrackersView
  checked: Checks
  busy: boolean
  save: (ms: RepoMap[]) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<RepoMap>()
  // an issue tracker has the repos of its site only, and a repo's issues are one tracker's
  const left = configured(v).filter(
    (x) =>
      !ms.some((m) => m.tracker === x || (isIssueTracker(x) && kindOf(m.tracker) === kindOf(x)))
      && (!isIssueTracker(x) || !!repoOn(v[x]!.site, k)),
  )
  const put = async (m: RepoMap, to: RepoMap) => {
    if (m !== draft) return save(ms.map((x) => (x === m ? to : x)))
    if (!partOf(to)) return (setDraft(to), true)
    const ok = await save([...ms, to])
    if (ok) setDraft(undefined)
    return ok
  }
  const add = (x: Tracker) =>
    TRACKER_SCOPE[kindOf(x)] ? setDraft({ tracker: x }) : void save([...ms, { tracker: x, scope: 'free' }])
  return (
    <div className="vstack gap-2">
      <small className="muted">{uses.length ? uses.join(', ') : t('trackers.noProject')}</small>
      {[...ms, ...(draft ? [draft] : [])].map((m) => {
        const x = m.tracker,
          f = TRACKER_SCOPE[kindOf(x)],
          { scope: _, ...rest } = m
        return (
          <div
            key={x}
            className="bind"
          >
            <span className="trunc">{nameOf(v, x)}</span>
            {v[x] && f && (
              <Part
                key={partOf(m)}
                field={f}
                value={partOf(m) ?? ''}
                parts={checked[x]?.parts?.filter((p) => !ms.some((y) => y !== m && prefixOfMap(y) === p.key))}
                fresh={m === draft}
                busy={busy}
                set={(key) => put(m, { ...m, [f]: key })}
              />
            )}
            {v[x]
              && (m.jql ? (
                <small className="muted scope">
                  <code>{m.jql}</code> · {t('trackers.jqlNote')}
                </small>
              ) : (
                <Seg
                  className="scope"
                  name={`scope-${k}-${x}`}
                  label={t('trackers.col.filter')}
                  value={m.scope ?? ''}
                  onChange={(s) => void put(m, { ...rest, ...(s && { scope: s }) })}
                  options={(['', 'free', 'all'] as const).map((s) => ({
                    value: s,
                    label: t(SCOPES[s]),
                    disabled: busy,
                  }))}
                />
              ))}
            <IconButton
              icon="x"
              label={`${t('common.remove')}: ${nameOf(v, x)}`}
              disabled={busy}
              onClick={() => (m === draft ? setDraft(undefined) : void save(ms.filter((y) => y !== m)))}
            />
          </div>
        )
      })}
      {!!left.length && !draft && (
        <div className="hrow">
          <MenuButton
            className="btn"
            disabled={busy}
            items={() => left.map((x) => ({ label: trackerName(v, x), act: () => add(x) }))}
          >
            {t(ms.length ? 'trackers.addTo' : 'trackers.choose')}
          </MenuButton>
        </div>
      )}
    </div>
  )
}

// A map's team or project: of those the tracker lists (less the repo's other maps' keys: a key is one ticket's), else typed. fresh: one is still to be chosen.
function Part({
  field,
  value,
  parts,
  fresh,
  busy,
  set,
}: {
  field: 'team' | 'project'
  value: string
  parts?: TicketParts
  fresh: boolean
  busy: boolean
  set: (key: string) => Promise<boolean>
}) {
  const [text, setText] = useState(value)
  // refused: the field shows what is saved
  const commit = () => {
    const key = text.trim()
    if (key && key !== value) void set(key).then((ok) => ok || setText(value))
  }
  if (!parts?.length)
    return (
      <input
        className="input part"
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commit())}
        placeholder={t(`trackers.${field}Key`)}
        aria-label={t(`trackers.${field}`)}
        spellCheck={false}
      />
    )
  const known = parts.some((p) => p.key === value)
  return (
    <Select
      className="part"
      label={t(`trackers.${field}`)}
      value={value}
      disabled={busy}
      onChange={(key) => void set(key)}
      options={[
        ...(known
          ? []
          : [{ value, label: value || t(fresh ? `trackers.${field}Pick` : `trackers.${field}Any`), disabled: true }]),
        ...parts.map((p) => ({ value: p.key, label: `${p.key} · ${p.name}` })),
      ]}
    />
  )
}
