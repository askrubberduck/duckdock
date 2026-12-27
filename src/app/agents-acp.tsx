/** @jsxImportSource react */
// An agent over ACP in Settings › Agents: one host's sections of it, and the dialog that adds one, from the
// catalog of the hosts or by the human's own command.
import { useEffect, useState } from 'react'

import { acpAll, acpName, addOwn, argvOf, catalogOf, ownId } from '../client/acp.ts'
import { install } from '../client/installs.ts'
import { readHost, readSettings, useDomainValue } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t, type MsgKey } from '../i18n/index.ts'
import {
  defaultPermissionOf,
  toolOn,
  type AcpId,
  type CatalogAgent,
  type DockSettings,
  type PermissionMode,
} from '../protocol.ts'
import { quoted } from '../shell-words.ts'
import { AgentEnv, permissions } from './agents-body.tsx'
import type { Known } from './hooks/use-host-statuses.ts'
import { useHostSettings } from './settings-host.tsx'
import { AutoField, Err, Mark, Row, useSave, type Rows } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { Checkbox, ConfirmDialog, Dialog, IconButton, Loading } from './ui/ui.tsx'

// Shown first when the catalog opens with no search.
const FREQUENT: AcpId[] = ['acp:github-copilot-cli', 'acp:cursor', 'acp:kimi-code', 'acp:qwen-code', 'acp:goose']

export function AcpBody({
  client,
  h,
  a,
  dock,
  recheck,
}: {
  client: Client
  h: HostState
  a: AcpId
  dock?: DockSettings
  recheck: () => void // its program and its sign-in again
}) {
  const { v, hs, err, setHost, reload } = useHostSettings(client, h)
  const permS = useSave(),
    cmdS = useSave()
  const [draft, setDraft] = useState<Rows | null>(null)
  const [drop, setDrop] = useState(false)
  if (!hs)
    return err ? (
      <Err
        e={err}
        retry={reload}
      />
    ) : (
      <Loading on />
    )
  const cur = hs.agents?.[a]
  if (!cur) return null
  const put = (x: unknown) => setHost({ agents: { [a]: x } })
  return (
    <fieldset
      className="host-page"
      disabled={!h.connected}
    >
      <Row
        id="defaults"
        title={t('settings.agents.defaultPermission')}
        desc={t('acp.asks')}
        mark={<Mark s={permS} />}
      >
        <Seg
          name={`${a}-permission`}
          label={t('settings.agents.defaultPermission')}
          value={defaultPermissionOf(dock ?? v?.app ?? {}, hs, a, false)}
          onChange={(p: PermissionMode) => void permS.go(() => put({ defaultPermission: p }))}
          options={permissions()}
        />
      </Row>
      <Err e={permS.err} />
      <Row
        id="command"
        title={t('acp.command')}
        desc={t('acp.commandHint')}
        mark={<Mark s={cmdS} />}
        wide
      >
        <AutoField
          label=""
          aria-label={t('acp.command')}
          name={`${a}-command`}
          className="mono"
          disabled={isRemote}
          value={cur.command?.map(quoted).join(' ') ?? ''}
          save={(line) => cmdS.go(async () => put({ command: argvOf(line) }).then(recheck))}
        />
      </Row>
      <Err e={cmdS.err} />
      <AgentEnv
        a={a}
        env={cur.env}
        draft={draft}
        setDraft={setDraft}
        setHost={setHost}
        reload={() => (void reload(), recheck())}
      />
      <Row
        id="remove"
        title={t('acp.removeFrom', { host: h.name })}
        desc={t('acp.removeHint')}
      >
        <button
          type="button"
          className="btn danger"
          disabled={isRemote} // serve refuses a paired device the command, so its removal too
          onClick={() => setDrop(true)}
        >
          {t('common.remove')}
        </button>
      </Row>
      {drop && (
        <ConfirmDialog
          text={t('acp.removeAsk', { agent: acpName(a), host: h.name })}
          act={() => put(null).then(recheck)}
          close={() => setDrop(false)}
        />
      )}
    </fieldset>
  )
}

// A host in the dialog: why it cannot take the agent (no), else a note on how it gets it.
type Place = { host: string; note?: string; no?: string }
function Hosts({ places, on, set }: { places: Place[]; on: string[]; set: (hosts: string[]) => void }) {
  return (
    <div className="vstack gap-1">
      <span className="muted">{t('agents.hosts')}</span>
      {places.map(({ host, note, no }) => (
        <label
          key={host}
          className="hrow gap-2"
        >
          <Checkbox
            checked={on.includes(host) && !no}
            disabled={!!no}
            onChange={(e) => set(e.target.checked ? [...on, host] : on.filter((x) => x !== host))}
          />
          <span className="mono">{host}</span>
          <small className="muted">{no ?? note}</small>
        </label>
      ))}
    </div>
  )
}
const free = (places: Place[]) => places.filter((x) => !x.no).map((x) => x.host)

type AddProps = {
  client: Client
  host: string // picked at first
  sts: Record<string, Known>
  added: (a: AcpId) => void
  close: () => void
}
// Why no agent over ACP goes to a host, whatever the agent.
const closed = (h: HostState, sts: AddProps['sts']) =>
  !h.connected
    ? t('agents.chip.offline')
    : !sts[h.name]?.st
      ? t('common.loading')
      : !sts[h.name]!.st!.acp
        ? t('acp.oldHost')
        : undefined

export function AddAgent(p: AddProps) {
  const [own, setOwn] = useState(false)
  return own ? (
    <OwnAgent
      {...p}
      back={() => setOwn(false)}
    />
  ) : (
    <Catalog
      {...p}
      own={() => setOwn(true)}
    />
  )
}

function Catalog({ client, host, sts, added, close, own }: AddProps & { own: () => void }) {
  const up = state.hosts.filter((h) => !closed(h, sts)).map((h) => h.name)
  const reads = useDomainValue('hosts', (s) => state.hosts.map((h) => s.by[h.name]?.reads.catalog))
  const load = () => up.forEach((h) => void readHost(client.call, h, 'catalog').catch(() => {}))
  useEffect(load, [up.join()])
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<AcpId | null>(null)
  // the hosts differ only in how they get an agent
  const list = [...new Map(reads.flatMap((r) => r?.v?.agents ?? []).map((x) => [x.id, x])).values()].sort((x, y) =>
    x.name.localeCompare(y.name),
  )
  const have = acpAll()
  const s = q.trim().toLowerCase()
  const hits = s ? list.filter((x) => `${x.name} ${x.id.slice(4)}`.toLowerCase().includes(s)) : list
  const groups: [string, CatalogAgent[]][] = s
    ? [['', hits]]
    : [
        [t('acp.groupOn'), list.filter((x) => have.includes(x.id))],
        [t('providers.groupFrequent'), FREQUENT.flatMap((a) => list.filter((x) => x.id === a && !have.includes(a)))],
        [t('acp.groupAll'), list.filter((x) => !have.includes(x.id) && !FREQUENT.includes(x.id))],
      ]
  const err = reads.find((r) => r?.err)?.err
  const row = (x: CatalogAgent) => {
    const opened = open === x.id
    return (
      <div key={x.id}>
        <button
          type="button"
          className={`row${opened ? ' on' : ''}`}
          aria-expanded={opened}
          onClick={() => setOpen(opened ? null : x.id)}
        >
          <span className={`row-chev${opened ? ' open' : ''}`}>
            <Icon
              name="chevronRight"
              size={12}
            />
          </span>
          <span className="prov-mark">{x.name.slice(0, 1).toUpperCase()}</span>
          <b>{x.name}</b>
          <span className="muted mono">{x.version}</span>
          <span className="grow" />
          {have.includes(x.id) && (
            <span className="prov-tick">
              <Icon
                name="check"
                size={12}
              />{' '}
              {t('acp.added')}
            </span>
          )}
        </button>
        {opened && (
          <FromCatalog
            x={x}
            {...{ client, host, sts, added, close }}
          />
        )}
      </div>
    )
  }
  return (
    <Dialog
      className="picker prov-modal"
      onClose={close}
    >
      <div className="dialog-head">
        <h3>{t('acp.add')}</h3>
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <input
        className="input"
        type="search"
        autoFocus
        placeholder={t('acp.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="pick-list">
        {!isRemote && (
          <button
            type="button"
            className="row"
            onClick={own}
          >
            <span className="row-chev">
              <Icon
                name="chevronRight"
                size={12}
              />
            </span>
            <span className="prov-mark">
              <Icon
                name="terminal"
                size={12}
              />
            </span>
            <b>{t('acp.own')}</b>
            <span className="muted">{t('acp.ownHint')}</span>
          </button>
        )}
        {groups
          .filter(([, xs]) => xs.length)
          .map(([g, xs]) => (
            <div key={g}>
              {g && <div className="pick-group">{g}</div>}
              {xs.map(row)}
            </div>
          ))}
        {!list.length && !err && <div className="muted">{t('common.loading')}</div>}
        {s && list.length > 0 && !hits.length && <div className="muted">{t('acp.noHits')}</div>}
      </div>
      {!list.length && err && (
        <Err
          e={err}
          retry={load}
        />
      )}
      <small className="muted">{t('providers.found', { n: hits.length, all: list.length })}</small>
    </Dialog>
  )
}

const BY: Record<NonNullable<CatalogAgent['by']>, MsgKey> = {
  npm: 'acp.by.npm',
  uv: 'acp.by.uv',
  archive: 'acp.by.archive',
}
function FromCatalog({ client, host, sts, added, close, x }: AddProps & { x: CatalogAgent }) {
  const places = state.hosts.map((h): Place => {
    const no = closed(h, sts),
      c = catalogOf(h.name, x.id)
    if (no) return { host: h.name, no }
    if (toolOn(sts[h.name]!.st!, x.id)) return { host: h.name, no: t('acp.added') }
    if (!c?.by) return { host: h.name, no: t(c ? 'acp.noBuild' : 'common.loading') }
    return { host: h.name, note: t(BY[c.by]) }
  })
  const avail = free(places)
  const [pick, setPick] = useState<string[]>(() => (avail.includes(host) ? [host] : avail.slice(0, 1)))
  const on = avail.filter((h) => pick.includes(h))
  return (
    <div className="prov-form">
      {x.description && <span>{x.description}</span>}
      {x.url && (
        <a
          href={x.url}
          target="_blank"
          rel="noreferrer"
        >
          {t('acp.page')}
        </a>
      )}
      <Hosts
        places={places}
        on={pick}
        set={setPick}
      />
      {on.some((h) => catalogOf(h, x.id)?.unverified) && <div className="banner warn">{t('acp.unverified')}</div>}
      <small className="muted">{t('acp.asks')}</small>
      <div>
        <button
          type="button"
          className="btn solid"
          disabled={!on.length}
          onClick={() => {
            for (const h of on) void install(client, h, x.id, undefined)
            added(x.id)
            close()
          }}
        >
          {t('install.button')}
        </button>
      </div>
    </div>
  )
}

function OwnAgent({ client, host, sts, added, close, back }: AddProps & { back: () => void }) {
  const [name, setName] = useState('')
  const [line, setLine] = useState('')
  const [pick, setPick] = useState<string[]>([host])
  const [fails, setFails] = useState<[host: string, why: string][]>([])
  const s = useSave()
  const places = state.hosts.map((h): Place => ({
    host: h.name,
    no: closed(h, sts),
  }))
  const on = free(places).filter((h) => pick.includes(h))
  const go = (keep: boolean) =>
    s.go(async () => {
      const own = { name: name.trim(), command: argvOf(line) }
      await Promise.all(on.map((h) => readSettings(client.call, h))) // the id is new, or theirs
      const id = ownId(own.name, own.command)
      setFails([])
      const got = await Promise.all(
        on.map((h) =>
          addOwn(client.call, h, id, own, keep).then(
            (why) => [h, why] as [string, string],
            (e: Error) => [h, e.message] as [string, string],
          ),
        ),
      )
      const bad = got.filter(([, why]) => why)
      setFails(bad)
      if (bad.length) setPick(bad.map(([h]) => h)) // the others have it
      if (got.length > bad.length) added(id)
      if (!bad.length) close()
    })
  return (
    <Dialog
      className="picker prov-modal"
      onClose={close}
    >
      <h3>{t('acp.own')}</h3>
      <form
        className="vstack gap-3"
        onSubmit={(e) => (e.preventDefault(), void go(false))}
      >
        <label className="field">
          <span>{t('acp.name')}</span>
          <input
            className="input"
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t('acp.command')}</span>
          <input
            className="input mono"
            required
            spellCheck={false}
            placeholder="/opt/agent/bin/agent acp"
            value={line}
            onChange={(e) => setLine(e.target.value)}
          />
        </label>
        <small className="muted">{t('acp.commandHint')}</small>
        <Hosts
          places={places}
          on={pick}
          set={setPick}
        />
        <small className="muted">{t('acp.asks')}</small>
        <Err e={s.err} />
        {fails.map(([h, why]) => (
          <Err
            key={h}
            e={`${h}: ${why}`}
          />
        ))}
        <div className="hrow gap-2">
          <button
            className="btn solid"
            disabled={s.busy || !on.length}
          >
            {t(s.busy ? 'acp.checking' : fails.length ? 'acp.again' : 'acp.checkAdd')}
          </button>
          {fails.length > 0 && (
            <button
              type="button"
              className="btn"
              disabled={s.busy || !on.length}
              onClick={() => void go(true)}
            >
              {t('acp.anyway')}
            </button>
          )}
          <button
            type="button"
            className="btn ghost"
            onClick={back}
          >
            {t('q.back')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
