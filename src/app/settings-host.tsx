/** @jsxImportSource react */
// Settings › a host's pages: Environment (with its secrets), Git, and the host's tabs: Overview, SSH (Connection), Behaviour.
import { useEffect, useRef, useState } from 'react'

import { archivedHost, ownOr } from '../client/archive-rule.ts'
import { cpWord, daysWord, hostToolLook, restartText } from '../client/look.ts'
import { readSettings, useHostLoad, usePageRead, useSettings, loadUpdates } from '../client/scope.ts'
import { notify, notifyError } from '../client/store.ts'
import { systemFacts } from '../client/system.ts'
import type { Client, HostState } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import {
  CHECKPOINT_EVERY,
  RETENTION_DAYS,
  STYLE_DEFAULT,
  STYLES,
  type DockSettings,
  type ToolStatus,
} from '../protocol.ts'
import { checkState, CheckList, cmdOf, formErrors, formOf, HostForm, useCheck } from './hostform.tsx'
import { lab } from './models.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { PrepAdded } from './prep-host.tsx'
import { chip } from './settings-host-factory.tsx'
import {
  useLoad,
  useSave,
  Sec,
  Mark,
  withRef,
  Err,
  rowsOf,
  objOf,
  patch,
  KV,
  empty,
  Dirty,
  type Rows,
  Loading,
  AutoField,
  ChipFold,
  DaysField,
  Over,
  Row,
  UnitField,
  useStatus,
  type WsClient,
} from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { HostLoad } from './ui/host-load.tsx'
import { Icon } from './ui/icons.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, IconButton, Switch } from './ui/ui.tsx'
import { Version } from './ui/version.tsx'

function Secrets({ client, host }: { client: Client; host: string }) {
  const { v: list, err, reload } = usePageRead(client.call, host, 'secrets')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [del, setDel] = useState<string | null>(null)
  const valueField = useRef<HTMLInputElement>(null)
  const s = useSave()
  const set = (n: string, v: string) => s.go(() => client.call(host, 'secret.set', { name: n, value: v }).then(reload))
  // One form adds and replaces (secret.set upserts): a known name turns Save into Replace; a row's Replace fills it in.
  const known = !!list?.some((x) => x.name === name.trim())
  return (
    <Sec
      id="secrets"
      title={t('settings.tab.secrets')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <p className="dim">{withRef(t('settings.secrets.intro', { host, ref: '\0' }))}</p>
      <form
        className="secret-add"
        onSubmit={(e) => {
          e.preventDefault()
          void set(name.trim(), value).then((ok) => ok && (setName(''), setValue('')))
        }}
      >
        <input
          className="mono"
          name="secret-name"
          placeholder={t('settings.kvName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          spellCheck={false}
        />
        <input
          ref={valueField}
          type="password"
          name="secret-value"
          autoComplete="new-password"
          placeholder={t(known ? 'settings.secrets.newValue' : 'settings.secrets.value')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          required
        />
        <button
          className="primary"
          disabled={s.busy}
        >
          {t(known ? 'settings.secrets.replace' : 'settings.secrets.save')}
        </button>
      </form>
      <Err
        e={s.err || err}
        retry={!s.err && err ? reload : undefined}
      />
      {list && !list.length && <div className="dim">{t('settings.secrets.none')}</div>}
      {list?.map((x) => (
        <div
          key={x.name}
          className="secret-row"
        >
          <span className="mono">{x.name}</span>
          {x.from === 'vault' && <span className="badge accent">{t('vault.fromVault')}</span>}
          <span className="dim small grow">
            {t('settings.secrets.updated', { date: new Date(x.updatedAt).toLocaleString(locale()) })}
          </span>
          <button onClick={() => (setName(x.name), setValue(''), valueField.current?.focus())}>
            {t('settings.secrets.replace')}
          </button>
          {x.from !== 'vault' && <button onClick={() => setDel(x.name)}>{t('common.remove')}</button>}
        </div>
      ))}
      {del && (
        <ConfirmDialog
          text={t('confirm.removeSecret', { name: del })}
          close={() => setDel(null)}
          act={() => s.go(() => client.call(host, 'secret.delete', { name: del }).then(reload))}
        />
      )}
    </Sec>
  )
}

// HOST pages. A disconnected host shows its last known values; its form controls are disabled.
export function useHostSettings(client: Pick<Client, 'call'>, h: HostState) {
  const { v, err } = useSettings(client.call, h.name)
  const reload = () =>
    readSettings(client.call, h.name).then(
      () => {},
      () => {},
    )
  const setHost = (p: unknown) => client.call(h.name, 'settings.setHost', { patch: p }).then(reload)
  return { v, hs: v?.host, warning: v?.warning, err, setHost, reload, loading: !v && !err }
}

// What hostd dropped from the saved host settings at start (settings.get's warning), over each host page.
export function HostWarning({ client, h }: { client: Client; h: HostState }) {
  const { warning } = useHostSettings(client, h)
  return warning ? <div className="banner warn">{warning}</div> : null
}

export function EnvPage({ client, h }: { client: Client; h: HostState }) {
  const host = h.name
  const { hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const [draft, setDraft] = useState<Rows | null>(null)
  const save = useSave()
  const rows = draft ?? rowsOf(hs?.env)
  const p = patch(hs?.env, objOf(rows))
  return (
    <>
      <Sec
        id="env"
        title={t('settings.env.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={save} />
          </>
        }
      >
        <p className="dim">{withRef(t('settings.env.intro', { host, ref: '\0' }))}</p>
        <Err
          e={err}
          retry={reload}
        />
        <Loading on={loading} />
        {hs && (
          <KV
            rows={rows}
            set={setDraft}
            err={save.err}
            at="host.env"
          />
        )}
        <small className="dim">{t('settings.env.agentsNote')}</small>
      </Sec>
      <Secrets
        client={client}
        host={host}
      />
      <Dirty
        on={!empty(p)}
        s={save}
        discard={() => setDraft(null)}
        save={() => save.go(() => setHost({ env: p })).then((ok) => ok && setDraft(null))}
      />
    </>
  )
}

// app: writes a patch to the app layer (All hosts), which the page then edits, read from dock (dock.json), not the
// host's copy (a host a push missed has the old one); else the host's layer.
export function GitPage({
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
  const { v: got, err, setHost, reload, loading } = useHostSettings(client, h)
  const s = useSave()
  const v = got && app && dock ? { ...got, app: dock } : got
  const set = (p: unknown) => (app ? app(p).then(reload) : setHost(p)),
    own = app ? v?.app : v?.host
  // Commit signing: read-only, the host's git config decides.
  const [sign, signErr] = useLoad(() => client.call(h.name, 'git.signing', {}), [h.name, h.connected])
  const how =
    sign
    && [t('settings.git.signingKey', { format: SIGN_FORMAT[sign.format] ?? sign.format }), sign.key]
      .filter(Boolean)
      .join(' ')
  return (
    <>
      <Sec
        id="git"
        title={t('settings.git.title')}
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
        {v && (
          <>
            <AutoField
              label={t('settings.project.branchPrefix')}
              value={own?.branchPrefix ?? ''}
              placeholder={(!app && v.app?.branchPrefix) || 'duckdock/'}
              className="mono"
              name="branchPrefix"
              hint={t('settings.git.hint')}
              save={(x) => s.go(() => set({ branchPrefix: x || null }))}
            />
            {chip(v.from?.branchPrefix ?? 'default')}
          </>
        )}
      </Sec>
      {app && v && (
        <Row
          id="autoArchive"
          title={t('settings.project.autoArchive')}
          desc={t('settings.project.autoArchiveHint')}
          mark={chip(v.from?.autoArchiveOnMerge ?? 'default')}
        >
          <Switch
            name="autoArchiveOnMerge"
            aria-label={t('settings.project.autoArchive')}
            checked={!!v.app?.autoArchiveOnMerge}
            onChange={(e) => void s.go(() => set({ autoArchiveOnMerge: e.target.checked || null }))}
          />
        </Row>
      )}
      {app && v && (
        <Row
          id="deleteBranch"
          title={t('settings.project.deleteBranch')}
          desc={t('settings.project.deleteBranchHint')}
          mark={chip(v.from?.deleteBranchOnArchive ?? 'default')}
        >
          <Switch
            name="deleteBranchOnArchive"
            aria-label={t('settings.project.deleteBranch')}
            checked={!!v.app?.deleteBranchOnArchive}
            onChange={(e) => void s.go(() => set({ deleteBranchOnArchive: e.target.checked || null }))}
          />
        </Row>
      )}
      {app && v && (
        <Row
          id="pushUpstream"
          title={t('settings.project.pushUpstream')}
          desc={t('settings.project.pushUpstreamHint')}
          mark={chip(v.from?.pushUpstream ?? 'default')}
        >
          <Switch
            name="pushUpstream"
            aria-label={t('settings.project.pushUpstream')}
            checked={v.app?.pushUpstream ?? true}
            onChange={(e) => void s.go(() => set({ pushUpstream: e.target.checked ? null : false }))}
          />
        </Row>
      )}
      {(sign || signErr) && (
        <Sec
          id="signing"
          title={sign?.on ? t('settings.git.signingOn', { how: how! }) : t('settings.git.signingOff')}
          note={t('settings.git.signingHint')}
          className="row"
        >
          <Err e={h.connected ? signErr : ''} />
        </Sec>
      )}
    </>
  )
}

const SIGN_FORMAT: Record<string, string> = { ssh: 'SSH', openpgp: 'GPG', x509: 'X.509' }

// The machine, refreshed every 5 s while the page is open.
function SystemSec({ h }: { h: HostState }) {
  const e = useHostLoad(h.name, 'system', h.connected)
  const hist = e?.load ?? [],
    err = e?.systemErr ?? ''
  const sys = e?.system ?? null
  return (
    <Sec
      id="system"
      title={t('settings.sys.title')}
    >
      <Err e={err} />
      <Loading on={!sys && !err && h.connected} />
      {sys && (
        <div className="sys-stack">
          <HostLoad hist={hist} />
          <div className="sys-grid">
            {systemFacts(sys).map((f) => (
              <div
                key={f.key}
                className="sys-tile"
              >
                <span className="dim small">{f.label}</span>
                {f.lines ? (
                  f.lines.map((l, j) => (
                    <b
                      key={j}
                      className="mono small"
                    >
                      {l}
                    </b>
                  ))
                ) : (
                  <b className="mono small">{f.value}</b>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Sec>
  )
}

// The host's own plan mode, steer and writing style, over every host's (Settings › Agents, the app layer): unset follows it.
export function HostDefaults({ client, h }: { client: Client; h: HostState }) {
  const { v, hs, err, setHost } = useHostSettings(client, h)
  const planS = useSave(),
    streamS = useSave(),
    steerS = useSave(),
    styleS = useSave(),
    feedS = useSave()
  const eff = v?.effective
  const onOff = [
    { value: 'on', label: t('tui.on') },
    { value: 'off', label: t('tui.off') },
  ]
  const bool = (k: 'plan' | 'stream' | 'steer') => (x: string | null) =>
    setHost({ [k]: x === null ? null : x === 'on' })
  // A value of its own over every host's (Over). now: the value in force, the host's own when set (effective); unset
  // shows it as text, and own writes it, so a click alone changes nothing.
  const own = (
    k: 'plan' | 'stream' | 'steer' | 'style',
    s: ReturnType<typeof useSave>,
    now: string,
    options: { value: string; label: string; title?: string }[],
    put: (x: string | null) => Promise<unknown>,
  ) => (
    <>
      <Row
        id={`host-${k}`}
        title={t(`settings.${k}`)}
        desc={t('settings.hostOver')}
        mark={<Mark s={s} />}
      >
        <Over
          own={hs?.[k] !== undefined}
          inherited={options.find((o) => o.value === now)?.label ?? now}
          onOwn={() => void s.go(() => put(now))}
          onInherit={() => void s.go(() => put(null))}
        >
          <Seg
            name={`host-${k}`}
            label={t(`settings.${k}`)}
            value={now}
            onChange={(x) => s.go(() => put(x))}
            options={options}
          />
        </Over>
      </Row>
      <Err e={s.err} />
    </>
  )
  return (
    <fieldset
      className="host-page"
      disabled={!h.connected || !hs}
    >
      <Err e={err} />
      {own('plan', planS, eff?.plan ? 'on' : 'off', onOff, bool('plan'))}
      {own('stream', streamS, eff?.stream ? 'on' : 'off', onOff, bool('stream'))}
      {own(
        'steer',
        steerS,
        eff?.steer ? 'steer' : 'queue',
        (['steer', 'queue'] as const).map((value) => ({ value, label: t(`settings.steer.${value}`) })),
        (x) => setHost({ steer: x === null ? null : x === 'steer' }),
      )}
      {own(
        'style',
        styleS,
        eff?.style ?? STYLE_DEFAULT,
        STYLES.map((x) => ({ value: x, label: t(`settings.style.${x}`), title: t(`settings.style.${x}Hint`) })),
        (x) => setHost({ style: x }),
      )}
      <Row
        id="host-feed"
        title={t('settings.feed')}
        desc={t(lab('board') ? 'settings.host.feedHint' : 'settings.host.feedLabsOff')}
        mark={<Mark s={feedS} />}
      >
        <Seg
          name="host-feed"
          label={t('settings.feed')}
          value={hs?.feed === false ? 'off' : hs?.feed === 'local' ? 'local' : 'on'}
          onChange={(v) => feedS.go(() => setHost({ feed: v === 'on' ? null : v === 'local' ? 'local' : false }))}
          options={[
            { value: 'on', label: t('tui.on'), disabled: !lab('board') },
            { value: 'local', label: t('settings.host.feedLocal'), disabled: !lab('board') },
            { value: 'off', label: t('tui.off'), disabled: !lab('board') },
          ]}
        />
      </Row>
      <Err e={feedS.err} />
    </fieldset>
  )
}

// The host tab's system tools: the agents have their own page, the kit's tools install through Prepare the server.
const HOST_TOOLS = ['git', 'gh', 'tmux'] as const

// A host's tabs: its overview (system, hostd, tools, danger), its ssh (ConnectionPage) and its behaviour (EnvTab).
export type HostTab = 'overview' | 'ssh' | 'env'
// The tab that holds a deep link's section; else the overview.
const ENV_SECS: readonly string[] = [
  'host-plan',
  'host-stream',
  'host-style',
  'host-feed',
  'shell',
  'clean',
  'retention',
  'checkpoints',
]
export const hostTabOf = (sec?: string): HostTab => (sec && ENV_SECS.includes(sec) ? 'env' : 'overview')

export function OverviewTab({
  client,
  h,
  install,
  remove,
  disable,
  browse,
  toAgents,
}: {
  client: WsClient
  h: HostState
  browse: () => Promise<unknown> // a bare browser through this host (serve's url.open with no url)
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  remove: () => void
  disable: () => void
  toAgents: () => void
}) {
  const host = h.name
  const [st, stErr, recheck] = useStatus(client, host, h.connected)
  const [ask, setAsk] = useState<'remove' | 'disable' | null>(null)
  const [restart, setRestart] = useState(false)
  const [prep, setPrep] = useState(false)
  useEffect(() => void (h.connected && loadUpdates(client, host)), [host, h.connected])
  const rs = useSave(),
    bs = useSave()
  return (
    <>
      <SystemSec h={h} />
      {host !== 'local' && (
        <Sec
          id="prep"
          title={t('prep.secTitle')}
          head={
            <>
              <span className="grow" />
              <button
                className="sm primary"
                onClick={() => setPrep(true)}
              >
                {t('prep.open')}
              </button>
            </>
          }
        >
          <p className="dim">{t('prep.secNote')}</p>
        </Sec>
      )}
      {prep && (
        <PrepAdded
          client={client}
          alias={host}
          close={() => setPrep(false)}
          toAgents={toAgents}
        />
      )}
      <Sec
        id="hostd"
        title="hostd"
        head={
          <>
            <span className="grow" />
            <Mark s={rs} />
          </>
        }
      >
        <Err e={rs.err} />
        <div className="danger-row">
          <span className="grow">
            <span className="mono">{h.version ?? '?'}</span>
            <br />
            <small className="dim">{t('settings.adv.restartHint')}</small>
          </span>
          <button
            disabled={!h.connected || rs.busy}
            onClick={() => setRestart(true)}
          >
            {t('menu.restartHostd')}
          </button>
        </div>
        {restart && (
          <ConfirmDialog
            text={restartText(h)}
            label={t('confirm.restartBtn')}
            act={() => rs.go(() => client.call(host, 'host.shutdown', { force: true }))}
            close={() => setRestart(false)}
          />
        )}
      </Sec>
      {host !== 'local'
        && !isRemote && ( // a browser on the Mac
          <Sec
            id="browser"
            title={t('settings.app.hostBrowser')}
            head={
              <>
                <span className="grow" />
                <Mark s={bs} />
              </>
            }
          >
            <Err e={bs.err} />
            <div className="danger-row">
              <span className="grow dim small">{t('settings.adv.browserNote')}</span>
              <button
                disabled={!h.connected || bs.busy}
                onClick={() => void bs.go(browse)}
              >
                {t('menu.hostBrowser')}
              </button>
            </div>
          </Sec>
        )}
      <Sec
        id="tools"
        title={t('settings.adv.tools')}
        head={
          <>
            <span className="grow" />
            <button
              className="sm ghost"
              onClick={toAgents}
            >
              {t('settings.adv.toAgents')}
            </button>
            <IconButton
              icon="refresh"
              label={t('common.refresh')}
              disabled={!h.connected}
              onClick={recheck}
            />
          </>
        }
      >
        <Err
          e={h.connected ? stErr : ''}
          retry={recheck}
        />
        <Loading on={!st && !stErr && h.connected} />
        {!h.connected && !st && <p className="dim">{t('settings.host.noData')}</p>}
        {st && (
          <List
            label={t('settings.adv.tools')}
            cols="minmax(100px, 1fr) minmax(120px, 1fr) minmax(160px, 2.5fr)"
            head={[t('settings.adv.toolCol'), t('agents.info.version'), t('kits.col.state')]}
          >
            {HOST_TOOLS.map((tool) => ({ tool, x: st.tools[tool] })).map(({ tool, x }) => (
              <ListRow
                key={tool}
                id={tool}
                name={tool}
                cells={[
                  <span
                    key="tool"
                    className="mono"
                    title={x?.path}
                  >
                    {tool}
                  </span>,
                  // a down host's tools as last read: its version alone, no ring that would install (agents.tsx HostVersion)
                  h.connected ? (
                    <Version
                      key="v"
                      host={h.name}
                      tool={tool}
                      x={x}
                      install={install}
                    />
                  ) : (
                    <span
                      key="v"
                      className="mono"
                      title={x?.version ?? undefined}
                    >
                      {x?.version ?? '—'}
                    </span>
                  ),
                  <ListStatus
                    key="state"
                    {...hostToolLook(h, x, tool === 'gh' ? st.gh : undefined)}
                  />,
                ]}
              />
            ))}
          </List>
        )}
      </Sec>
      {!isRemote && ( // the Mac's hosts: none turned off or removed from a paired device
        <Sec
          id="danger"
          title={t('settings.danger')}
          className="danger-zone"
        >
          <div className="danger-row">
            <span className="grow">
              {t(host === 'local' ? 'settings.disableLocalNote' : 'settings.disableHostNote')}
            </span>
            <button
              className="danger"
              onClick={() => (host === 'local' ? setAsk('disable') : disable())}
            >
              {t('settings.hosts.disable')}
            </button>
          </div>
          {host !== 'local' && (
            <div className="danger-row">
              <span className="grow">{t('settings.removeHostNote')}</span>
              <button
                className="danger"
                onClick={() => setAsk('remove')}
              >
                {t('settings.hosts.remove')}
              </button>
            </div>
          )}
          {ask && (
            <ConfirmDialog
              text={ask === 'remove' ? t('confirm.removeHost', { name: host }) : t('confirm.disableLocal')}
              label={ask === 'remove' ? undefined : t('settings.hosts.disable')}
              act={ask === 'remove' ? remove : disable}
              close={() => setAsk(null)}
            />
          )}
        </Sec>
      )}
    </>
  )
}

// The host's behaviour: its chats' defaults over every host's, its scripts' shell, and its cleanup and checkpoints
// over every host's (HostKeep). dock, saveDock: dock.json, for the archive's cleanup (absent in a remote app).
export function EnvTab({
  client,
  h,
  dock,
  saveDock,
}: {
  client: Client
  h: HostState
  dock?: DockSettings
  saveDock?: (patch: unknown) => Promise<unknown>
}) {
  const { v, hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const s = useSave()
  if (!h.connected && !v) return <p className="dim">{t('settings.host.noData')}</p>
  return (
    <>
      <HostDefaults
        client={client}
        h={h}
      />
      <Sec
        id="shell"
        title={t('settings.adv.shell')}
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
          <AutoField
            label={t('settings.adv.shellLabel')}
            value={hs.shell ?? ''}
            placeholder="$SHELL"
            className="mono"
            name="shell"
            hint={t('settings.adv.shellHint')}
            save={(v) => s.go(() => setHost({ shell: v || null }))}
          />
        )}
      </Sec>
      <HostKeep
        client={client}
        h={h}
        dock={dock}
        saveDock={saveDock}
      />
    </>
  )
}

// A host's cleanup and checkpoints, each its own or every host's (Over): agent session files (dock.json's
// archive.hosts[host].clean, shown with saveDock only), chat history and checkpoints (its host settings; null: every
// host's). fold: the archive row's folded block, with a chip for each value of its own.
export function HostKeep({
  client,
  h,
  dock,
  saveDock,
  fold,
}: {
  client: Pick<Client, 'call'>
  h: HostState
  dock?: DockSettings
  saveDock?: (patch: unknown) => Promise<unknown>
  fold?: boolean
}) {
  const { v, setHost } = useHostSettings(client, h)
  const s = useSave()
  const app = dock ?? v?.app,
    a = dock?.archive
  const own = a?.hosts?.[h.name]?.clean
  const keep = ownOr(v?.host, app, 'retentionDays'),
    cp = ownOr(v?.host, app, 'checkpoints')
  const keepV = keep.value ?? RETENTION_DAYS
  const [at, setAt] = useState('') // the row saved last: its mark, unfolded (folded: the fold's head)
  const setClean = (clean: number | 'off' | null) => (
    setAt('clean'),
    s.go(() => saveDock!({ archive: { hosts: { [h.name]: { clean } } } }))
  )
  const put = (row: string, p: unknown) => (setAt(row), s.go(() => setHost(p)))
  const mark = (row: string) => (!fold && at === row ? <Mark s={s} /> : undefined)
  const rows = (
    <>
      <Err e={s.err} />
      {saveDock && (
        <Row
          id="clean"
          title={t('archive.cleanOne')}
          desc={[
            t('archive.cleanHint'),
            !a?.on ? t('archive.cleanOff') : !archivedHost(a, h.name) && t('archive.cleanHostOff'),
          ]
            .filter(Boolean)
            .join(' ')}
          mark={mark('clean')}
        >
          <Over
            own={own !== undefined}
            inherited={daysWord(a?.clean)}
            onOwn={() => void setClean(a?.clean ?? 'off')}
            onInherit={() => void setClean(null)}
          >
            <DaysField
              value={own ?? 'off'}
              min={1}
              label={t('archive.cleanOne')}
              save={setClean}
            />
          </Over>
        </Row>
      )}
      <Row
        id="retention"
        title={t('archive.historyOne')}
        desc={t('archive.historyHint')}
        mark={mark('retention')}
      >
        <Over
          own={keep.own}
          inherited={daysWord(app?.retentionDays ?? RETENTION_DAYS)}
          onOwn={() => void put('retention', { retentionDays: keepV })}
          onInherit={() => void put('retention', { retentionDays: null })}
        >
          <DaysField
            value={keepV}
            min={30}
            label={t('archive.historyOne')}
            save={(x) => put('retention', { retentionDays: x })}
          />
        </Over>
      </Row>
      <Row
        id="checkpoints"
        title={t('archive.checkpoints')}
        desc={t('archive.checkpointsHint')}
        mark={mark('checkpoints')}
      >
        <Over
          own={cp.own}
          inherited={cpWord(app?.checkpoints)}
          // the whole table: a host's replaces every host's, and off is on: false (null would fall back to theirs)
          onOwn={() =>
            void put('checkpoints', { checkpoints: { on: !!cp.value?.on, every: cp.value?.every ?? CHECKPOINT_EVERY } })
          }
          onInherit={() => void put('checkpoints', { checkpoints: null })}
        >
          <CheckpointsField
            value={cp.value}
            save={(c) => put('checkpoints', { checkpoints: c })}
          />
        </Over>
      </Row>
    </>
  )
  if (!fold) return <fieldset disabled={!h.connected || !v}>{rows}</fieldset>
  const chips = [
    own !== undefined && t('archive.chipClean', { v: daysWord(own) }),
    keep.own && t('archive.chipHistory', { v: daysWord(keepV) }),
    cp.own && t('archive.chipCp', { v: cpWord(cp.value) }),
  ].filter((x): x is string => !!x)
  return (
    <ChipFold
      title={t('archive.keepHost')}
      chips={chips}
      empty={t('archive.keepAsAll')}
      mark={<Mark s={s} />}
    >
      <fieldset disabled={!h.connected || !v}>{rows}</fieldset>
    </ChipFold>
  )
}

// Checkpoints' every (while on) and their switch; save: a patch of the table.
export function CheckpointsField({
  value,
  save,
}: {
  value: { on?: boolean; every?: number } | undefined
  save: (c: { on?: boolean; every?: number | null }) => unknown
}) {
  return (
    <>
      {value?.on && (
        <UnitField
          unit={t('archive.unitMin')}
          label={t('archive.checkpoints')}
          min={1}
          value={String(value.every ?? CHECKPOINT_EVERY)}
          save={(x) => x && save({ every: Number(x) })}
        />
      )}
      <Switch
        name="checkpoints"
        aria-label={t('archive.checkpoints')}
        checked={!!value?.on}
        onChange={(e) => void save({ on: e.target.checked })}
      />
    </>
  )
}

// The Expert switch, remembered.
export function useExpert() {
  const [on, setOn] = useState(!!prefs().hostExpert)
  return [on, (x: boolean) => (setOn(x), setPrefs({ hostExpert: x }))] as const
}

// The host's ssh setup: its block in duckdock's ssh_config, editable while the host is offline (no hostd involved). An
// alias only in ~/.ssh/config shows read-only until copied in. Saving reconnects the host with it.
export function ConnectionPage({ client, host }: { client: WsClient; host: string }) {
  const [got, err, reload] = useLoad(() => client.sshHost(host), [host])
  const [aliases] = useLoad(() => client.sshAliases(), [])
  const [keys] = useLoad(() => client.sshKeys(), [])
  const [draft, setDraft] = useState<string | null>(null)
  const [expert, setExpert] = useExpert()
  const [check, startCheck, resetCheck] = useCheck()
  const s = useSave()
  const raw = draft ?? got?.raw ?? '',
    ro = !!got && !got.own
  const dirty = !ro && draft !== null && draft !== got?.raw,
    bad = !!got && Object.keys(formErrors(raw, { alias: host })).length > 0
  const running = !!check && checkState(check) === 'run'
  const save = (r: string, done: string) =>
    s
      .go(() => client.setSshHost(host, r).then(reload))
      .then((ok) => ok && (setDraft((d) => (d === r ? null : d)), notify(done, 'ok'))) // edits made while it saved stay a draft
  const runCheck = () => {
    startCheck(
      (step, signal) => client.checkSsh(dirty ? { raw } : { alias: host }, step, signal),
      (e) => notifyError(e),
    )
  }
  return (
    <>
      <Err
        e={err}
        retry={reload}
      />
      {got
        && (ro ? (
          <div
            className="banner"
            role="note"
          >
            <Icon name="info" />
            <span className="grow">{t('host.ro')}</span>
            <button
              className="sm"
              disabled={s.busy}
              onClick={() => void save(raw, t('host.adopted', { host }))}
            >
              <Icon
                name="copy"
                size={12}
              />
              {t('host.adopt')}
            </button>
          </div>
        ) : (
          <div className="s-file">
            <Icon
              name="file"
              size={12}
            />
            {t('host.file', { host })}
          </div>
        ))}
      {got && (
        <HostForm
          raw={raw}
          set={(r) => (setDraft(r), resetCheck())}
          aliases={aliases ?? []}
          keys={keys ?? []}
          alias={host}
          readOnly={ro}
          expert={expert}
          setExpert={setExpert}
          wrap={(id, title, body, head) => (
            <Sec
              key={id}
              id={id}
              title={title}
              head={head}
            >
              {body}
            </Sec>
          )}
        />
      )}
      {got && (
        <Sec
          id="check"
          title={t('host.check.title')}
          head={
            <>
              <span className="grow" />
              <button
                className="sm"
                disabled={running || bad}
                onClick={runCheck}
              >
                {running ? (
                  <>
                    <span className="spin" />
                    {t('host.checking')}
                  </>
                ) : (
                  <>
                    <Icon
                      name="refresh"
                      size={12}
                    />
                    {t('host.check')}
                  </>
                )}
              </button>
            </>
          }
        >
          {check ? (
            <CheckList
              c={check}
              alias={host}
              term={ro ? `ssh ${host}` : cmdOf(raw)}
              identity={formOf(raw).key}
              trust={(key) => client.trustSsh(dirty ? { raw } : { alias: host }, key).then(runCheck, notifyError)}
            />
          ) : (
            <small className="dim">{t('host.check.idle')}</small>
          )}
        </Sec>
      )}
      <Dirty
        on={dirty}
        s={s}
        discard={() => setDraft(null)}
        save={() => void save(raw, t('host.saved', { host }))}
        label={t('host.saveReconnect')}
        blocked={bad ? t('host.fixToSave') : undefined}
      />
    </>
  )
}
