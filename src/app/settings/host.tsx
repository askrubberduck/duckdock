/** @jsxImportSource react */
// Settings › a host's pages: Git, and the host's tabs: Overview, SSH (Connection).
import { useEffect, useState } from 'react'

import { loginAuth } from '../../client/agents/native.ts'
import { archivedHost, ownOr } from '../../client/archive/rule.ts'
import { newerOf, updateAll } from '../../client/installs/installs.ts'
import { groupList, kitSource } from '../../client/kits/look.ts'
import { setHostGroup, useGroups, useHostGroups } from '../../client/kits/reads.ts'
import { cpWord, daysWord, hostToolLook, restartText } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import {
  readGroups,
  readKits,
  readSettings,
  useHostLoad,
  useSettings,
  useViewReads,
  loadUpdates,
} from '../../client/scope.ts'
import { ownSummary, type OwnPage } from '../../client/settings/own.ts'
import { lacking } from '../../client/settings/rules-edit.ts'
import { connectedHosts } from '../../client/store.ts'
import { systemFacts } from '../../client/system.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import {
  CHECKPOINT_EVERY,
  RETENTION_DAYS,
  type DockSettings,
  type ToolStatus,
  isForgeCli,
  SCM_TOOLS,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { checkState, checkLabel, CheckList, useCheck } from '../hosts/hostform-check.tsx'
import { cmdOf, formErrors, formOf, HostForm } from '../hosts/hostform.tsx'
import { PrepAdded } from '../hosts/prep-host.tsx'
import { prefs, setPrefs } from '../prefs.ts'
import { isRemote } from '../tauri.ts'
import { HostLoad } from '../ui/host-load.tsx'
import { Icon } from '../ui/icons.tsx'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { Seg } from '../ui/menu.tsx'
import { ConfirmDialog, IconButton, Switch, Loading } from '../ui/ui.tsx'
import { Version } from '../ui/version.tsx'
import { AutoUpdateRow } from './auto-update.tsx'
import {
  useLoad,
  useSave,
  Sec,
  Mark,
  Err,
  Dirty,
  AutoField,
  ChipFold,
  DaysField,
  Over,
  Row,
  UnitField,
  useStatus,
} from './kit.tsx'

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

// What each host has of its own on a page with host rows, as the hosts domain last read its settings, so an offline host
// keeps its line. Read as the page opens (page), after all hosts' settings change (reread), and as the window comes back
// into focus (another client may have changed them: hostd sends no settings change). A host's own save reads by itself.
export function useOwnSummaries(client: Pick<Client, 'call'>, hosts: HostState[], page: OwnPage | null) {
  const { known, read } = useViewReads(
    client.call,
    'settings',
    hosts.map((h) => h.name),
  )
  const up = connectedHosts(hosts).join(' ')
  const reread = () =>
    up
      .split(' ')
      .filter(Boolean)
      .forEach((h) => void read(h).catch(() => {}))
  useEffect(() => {
    if (!page) return
    reread()
    addEventListener('focus', reread)
    return () => removeEventListener('focus', reread)
  }, [page, up])
  const of = (h: HostState) => {
    const v = known[h.name]
    return v && page ? ownSummary(page, v) : null
  }
  return { of, reread }
}

// What hostd dropped from the saved host settings at start (settings.get's warning), over each host page.
export function HostWarning({ client, h }: { client: Client; h: HostState }) {
  const { v, warning } = useHostSettings(client, h),
    lack = lacking(v?.app?.env, v?.sharedMissing)
  return (
    <>
      {warning && <div className="banner warn">{warning}</div>}
      {!!lack.length && (
        <div className="banner warn">
          {t('settings.repo.secretMissing', {
            names: v!.sharedMissing!.join(', '),
            vars: lack.join(', '),
            host: h.name,
          })}
        </div>
      )}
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
  const commonPrefix = (!app && v?.app?.branchPrefix) || 'duckdock/'
  const prefix = (
    <AutoField
      label=""
      aria-label={t('settings.project.branchPrefix')}
      value={own?.branchPrefix ?? ''}
      placeholder={commonPrefix}
      className="mono"
      name="branchPrefix"
      save={(x) => s.go(() => set({ branchPrefix: x || null }))}
    />
  )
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
          <Row
            id="branchPrefix"
            title={t('settings.project.branchPrefix')}
            desc={t(app ? 'settings.git.hint' : 'settings.project.branchPrefixHint')}
          >
            {app ? (
              prefix
            ) : (
              <Over
                own={!!own?.branchPrefix}
                label={t('settings.project.branchPrefix')}
                inherited={commonPrefix}
                onOwn={() => void s.go(() => set({ branchPrefix: commonPrefix }))}
                onInherit={() => void s.go(() => set({ branchPrefix: null }))}
              >
                {prefix}
              </Over>
            )}
          </Row>
        )}
      </Sec>
      {app && v && (
        <Row
          id="autoArchive"
          title={t('settings.project.autoArchive')}
          desc={t('settings.project.autoArchiveHint')}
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
                <span className="muted">{f.label}</span>
                {f.lines ? (
                  f.lines.map((l, j) => (
                    <b
                      key={j}
                      className="mono"
                    >
                      {l}
                    </b>
                  ))
                ) : (
                  <b className="mono">{f.value}</b>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Sec>
  )
}

// The host tab's system tools: the agents have their own page, the kit's tools install through Prepare the server.
const HOST_TOOLS = [...SCM_TOOLS, 'tmux', 'chrome', 'adb'] as const

// A host's tabs: its overview (system, hostd, tools, danger), its ssh (ConnectionPage) and its environment (EnvTab).
export type HostTab = 'overview' | 'ssh' | 'env'
// The tab that holds a deep link's section; else the overview.
export const hostTabOf = (sec?: string): HostTab => (sec === 'env' ? 'env' : 'overview')

// The host's group (HostSettings.group): one of the source's groups, main while it names none.
function GroupSec({ client, h }: { client: Pick<Client, 'call'>; h: HostState }) {
  const src = kitSource() ?? ''
  const groups = useGroups(src),
    id = useHostGroups(src)[h.name]
  const s = useSave()
  useEffect(() => void (src && readGroups(client.call, src).catch(() => {})), [src])
  useEffect(() => void readKits(client.call, h.name).catch(() => {}), [h.name])
  if (!groups || !id) return null
  return (
    <Sec
      id="group"
      title={t('groups.col.group')}
      head={
        <>
          <span className="grow" />
          <Seg
            name="host-group"
            label={t('groups.col.group')}
            value={id}
            onChange={(id) => void s.go(() => setHostGroup(client.call, h.name, id))}
            options={groupList(groups).map((x) => ({ value: x.id, label: x.name, disabled: !h.connected || s.busy }))}
          />
        </>
      }
    >
      <Err e={s.err} />
      <p className="muted">{t('groups.hostHint')}</p>
    </Sec>
  )
}

export function OverviewTab({
  client,
  h,
  install,
  remove,
  disable,
  toAgents,
  toArchive,
}: {
  client: WsClient
  h: HostState
  install: (t: Updatable, up?: { via?: ToolStatus['via'] }) => void
  remove: () => void
  disable: () => void
  toAgents: () => void
  toArchive?: () => void // its cleanup and checkpoints, on the Archive page; none: Archive can not edit them here
}) {
  const host = h.name
  const [st, stErr, recheck] = useStatus(client, host, h.connected)
  const [ask, setAsk] = useState<'remove' | 'disable' | null>(null)
  const [restart, setRestart] = useState(false)
  const [prep, setPrep] = useState(false)
  useEffect(() => void (h.connected && loadUpdates(client, host)), [host, h.connected])
  const rs = useSave()
  const { v, setHost } = useHostSettings(client, h)
  const newer = h.connected ? newerOf(host) : undefined
  return (
    <>
      <GroupSec
        client={client}
        h={h}
      />
      <SystemSec h={h} />
      {host !== 'local' && (
        <Sec
          id="prep"
          title={t('prep.secTitle')}
          head={
            <>
              <span className="grow" />
              <button
                className="btn sm solid"
                onClick={() => setPrep(true)}
              >
                {t('prep.open')}
              </button>
            </>
          }
        >
          <p className="muted">{t('prep.secNote')}</p>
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
        <div className="hrow gap-2">
          <span className="grow">
            <span className="mono">{h.version ?? '?'}</span>
            <br />
            <small className="muted">{t('settings.adv.restartHint')}</small>
          </span>
          <button
            className="btn"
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
      <Sec
        id="tools"
        title={t('settings.adv.tools')}
        head={
          <>
            <span className="grow" />
            {!!newer?.list.length && (
              <button
                className="btn sm solid"
                title={newer.tip}
                onClick={() => void updateAll(client, host)}
              >
                {t('autoUpdate.all', { n: newer.list.length })}
              </button>
            )}
            <button
              className="btn sm ghost"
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
        <AutoUpdateRow
          own={v?.host.autoUpdate}
          inherited={v?.app?.autoUpdate}
          over={{ own: t('env.own'), inherit: t('autoUpdate.asGroup') }}
          disabled={!h.connected || !v}
          save={(autoUpdate) => setHost({ autoUpdate })}
        />
        <Err
          e={h.connected ? stErr : ''}
          retry={recheck}
        />
        <Loading on={!st && !stErr && h.connected} />
        {!h.connected && !st && <p className="muted">{t('settings.host.noData')}</p>}
        {st && (
          <List
            label={t('settings.adv.tools')}
            cols="minmax(80px, 0.7fr) minmax(240px, 2fr) minmax(160px, 1.6fr)"
            head={[t('settings.adv.toolCol'), t('agents.info.version'), t('kits.col.state')]}
          >
            {HOST_TOOLS.filter((x) => x in st.tools)
              .map((tool) => ({ tool, x: st.tools[tool] }))
              .map(({ tool, x }) => (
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
                    // a down host's tools as last read: its version alone, no ring that would install (agents/hosts.tsx HostVersion)
                    h.connected ? (
                      <Version
                        key="v"
                        host={h.name}
                        tool={tool}
                        x={x}
                        install={install}
                      />
                    ) : x?.version ? (
                      <span
                        key="v"
                        className="mono"
                        title={x.version}
                      >
                        {x.version}
                      </span>
                    ) : (
                      '—'
                    ),
                    <ListStatus
                      key="state"
                      {...hostToolLook(h, x, isForgeCli(tool) ? { auth: loginAuth(st, tool), cli: tool } : undefined)}
                    />,
                  ]}
                />
              ))}
          </List>
        )}
      </Sec>
      {toArchive ? (
        <Row
          id="keep"
          title={t('archive.keepHost')}
        >
          <button
            type="button"
            className="link"
            onClick={toArchive}
          >
            {t('settings.adv.toArchive')}
          </button>
        </Row>
      ) : (
        // a paired device (no Archive page) or a locked dock.json: the host's own history and checkpoints here
        <section className="section">
          <HostKeep
            client={client}
            h={h}
          />
        </section>
      )}
      {!isRemote && ( // the Mac's hosts: none turned off or removed from a paired device
        <Sec
          id="danger"
          title={t('settings.danger')}
          className="danger-zone"
        >
          <div className="hrow gap-2">
            <span className="grow">
              {t(host === 'local' ? 'settings.disableLocalNote' : 'settings.disableHostNote')}
            </span>
            <button
              className="btn danger"
              onClick={() => (host === 'local' ? setAsk('disable') : disable())}
            >
              {t('settings.hosts.disable')}
            </button>
          </div>
          {host !== 'local' && (
            <div className="hrow gap-2">
              <span className="grow">{t('settings.removeHostNote')}</span>
              <button
                className="btn danger"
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

// A host's cleanup and checkpoints, each its own or every host's (Over), folded with a chip for each value of its own:
// agent session files (dock.json's archive.hosts[host].clean, shown with saveDock only), chat history and checkpoints
// (its host settings; null: every host's). Archive's row, or the host's Overview where Archive can not edit it.
export function HostKeep({
  client,
  h,
  dock,
  saveDock,
}: {
  client: Pick<Client, 'call'>
  h: HostState
  dock?: DockSettings
  saveDock?: (patch: unknown) => Promise<unknown>
}) {
  const { v, setHost } = useHostSettings(client, h)
  const s = useSave()
  const app = dock ?? v?.app,
    a = dock?.archive
  const own = a?.hosts?.[h.name]?.clean
  const keep = ownOr(v?.host, app, 'retentionDays'),
    cp = ownOr(v?.host, app, 'checkpoints')
  const keepV = keep.value ?? RETENTION_DAYS
  const setClean = (clean: number | 'off' | null) =>
    s.go(() => saveDock!({ archive: { hosts: { [h.name]: { clean } } } }))
  const put = (p: unknown) => s.go(() => setHost(p))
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
      <fieldset
        className="host-page"
        disabled={!h.connected || !v}
      >
        <Err e={s.err} />
        {saveDock && (
          <Row
            id="clean"
            title={t('archive.clean')}
            desc={[
              t('archive.cleanHint'),
              !a?.on ? t('archive.cleanOff') : !archivedHost(a, h.name) && t('archive.cleanHostOff'),
            ]
              .filter(Boolean)
              .join(' ')}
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
                label={t('archive.clean')}
                save={setClean}
              />
            </Over>
          </Row>
        )}
        <Row
          id="retention"
          title={t('archive.history')}
          desc={t('archive.historyHint')}
        >
          <Over
            own={keep.own}
            inherited={daysWord(app?.retentionDays ?? RETENTION_DAYS)}
            onOwn={() => void put({ retentionDays: keepV })}
            onInherit={() => void put({ retentionDays: null })}
          >
            <DaysField
              value={keepV}
              min={30}
              label={t('archive.history')}
              save={(x) => put({ retentionDays: x })}
            />
          </Over>
        </Row>
        <Row
          id="checkpoints"
          title={t('archive.checkpoints')}
          desc={t('archive.checkpointsHint')}
        >
          <Over
            own={cp.own}
            inherited={cpWord(app?.checkpoints)}
            // the whole table: a host's replaces every host's, and off is on: false (null would fall back to theirs)
            onOwn={() => void put({ checkpoints: { on: !!cp.value?.on, every: cp.value?.every ?? CHECKPOINT_EVERY } })}
            onInherit={() => void put({ checkpoints: null })}
          >
            <CheckpointsField
              value={cp.value}
              save={(c) => put({ checkpoints: c })}
            />
          </Over>
        </Row>
      </fieldset>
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
      (e) => notify(e),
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
              className="btn sm"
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
                className="btn sm"
                disabled={running || bad}
                onClick={runCheck}
              >
                {checkLabel(running)}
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
              trust={(key) => client.trustSsh(dirty ? { raw } : { alias: host }, key).then(runCheck, notify)}
            />
          ) : (
            <small className="muted">{t('host.check.idle')}</small>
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
