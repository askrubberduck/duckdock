/** @jsxImportSource react */
// Add host: an alias from ~/.ssh/config or a new host block, checked and deployed.
import { useEffect, useState } from 'react'

import { fixRoot, type RootFix } from '../client/rules-edit.ts'
import { aliasOf } from '../client/sshconfig.ts'
import { notify, msg } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { WsClient } from './app-types.ts'
import {
  checkState,
  CheckList,
  cmdOf,
  formErrors,
  formOf,
  checkLabel,
  HostForm,
  KeyFileField,
  keyFileError,
  KeyLogin,
  put,
  rootLogin,
  withKey,
  useCheck,
  type RootPick,
} from './hostform.tsx'
import { PrepHost } from './prep-host.tsx'
import { useExpert } from './settings-host.tsx'
import { useLoad } from './settings-kit.tsx'
import { LogView } from './term.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { Dialog, Empty, IconButton, Switch } from './ui/ui.tsx'

// deploy's errors lead with the ssh argv ("ssh -o … box uname -sm: ssh: Could not resolve …"): the reason only.
export const sshReason = (e: string) =>
  (e.startsWith('ssh ') && e.includes(': ') ? e.slice(e.indexOf(': ') + 2) : e).replace(/^ssh: /, '')

// Resolves once the host is connected: an add returns before its first connect (conn.ts addHost).
const UP_MS = 120_000
const whenUp = (client: WsClient, name: string) =>
  new Promise<void>((res, rej) => {
    const up = () => !!client.hosts().find((h) => h.name === name)?.connected
    if (up()) return res()
    const timer = setTimeout(() => (off(), rej(new Error(`${name}: no connection in ${UP_MS / 1000} s`))), UP_MS)
    const off = client.on(() => up() && (off(), clearTimeout(timer), res()))
  })
// Add host: an alias from ~/.ssh/config, or a New host whose block goes into duckdock's ssh_config. Check connection
// before; serve deploys on Add, its log under Details and a failure's reason above it.
// Add host. open: a host's page in Settings (its own, or Agents to sign in). Start again: a fresh form.
export function AddHost({
  client,
  close,
  open,
}: {
  client: WsClient
  close: () => void
  open: (host: string, tab: 'host' | 'agents') => void
}) {
  const [n, setN] = useState(0)
  return (
    <AddHostForm
      key={n}
      client={client}
      close={close}
      open={open}
      again={() => setN((x) => x + 1)}
    />
  )
}

function AddHostForm({
  client,
  close,
  open,
  again,
}: {
  client: WsClient
  close: () => void
  open: (host: string, tab: 'host' | 'agents') => void
  again: () => void
}) {
  const [list] = useLoad(() => client.sshAliases(), [])
  const [keys] = useLoad(() => client.sshKeys(), [])
  const [mode, setMode] = useState<'config' | 'new'>('config')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState('')
  const [raw, setRaw] = useState('Host ')
  const [expert, setExpert] = useExpert()
  const [check, startCheck, resetCheck] = useCheck()
  const [pick, setPick] = useState<RootPick>('auto') // a root login's way out (CheckList), written once the host is up
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState('')
  const [err, setErr] = useState('')
  // New host's new key: its file name (null: follows the Name field), the path made already, its login's argv
  const [fresh, setFresh] = useState(false)
  const [keyFile, setKeyFile] = useState<string | null>(null)
  const [made, setMade] = useState('')
  const [making, setMaking] = useState(false)
  const [login, setLogin] = useState<string[] | null>(null)
  const [toSsh, setToSsh] = useState(false)
  const [prep, setPrep] = useState(false)
  const [added, setAdded] = useState(false) // added without preparing: its own screen
  const isNew = mode === 'new',
    aliases = list ?? []
  const file = keyFile ?? `${aliasOf(raw) || 'server-1'}_ed25519`,
    keyPath = `~/.ssh/${file}`,
    fileErr = isNew && fresh && made !== keyPath ? keyFileError(file, keys ?? []) : ''
  const block = isNew && fresh ? withKey(raw, keyPath) : raw
  const ok = isNew
    ? !Object.keys(formErrors(block, { taken: (n) => aliases.some((a) => a.alias === n) })).length && !fileErr
    : !!sel
  const name = isNew ? aliasOf(raw) : sel,
    st = check && checkState(check)
  const picked = aliases.find((a) => a.alias === sel)
  const target = isNew ? { raw: block } : { alias: sel }
  const runCheck = async () => {
    setErr('')
    setLogin(null)
    if (isNew && fresh && made !== keyPath) {
      setMaking(true)
      try {
        setMade((await client.newSshKey(file)).path)
        setKeyFile(file) // made: its name no longer follows the Name field
      } catch (e) {
        return setErr(msg(e))
      } finally {
        setMaking(false)
      }
    }
    startCheck(
      (step, signal) => client.checkSsh(target, step, signal),
      (e) => setErr(msg(e)),
    )
  }
  // A new key the host refuses: the one password login that puts it there, then the check again.
  const denied =
    isNew
    && fresh
    && made === keyPath
    && check?.connect?.state === 'fail'
    && /Permission denied/i.test(check.connect.why ?? '')
  // denied alone: target and keyPath change only with an edit, and an edit resets the check (denied goes false first)
  useEffect(() => {
    if (!denied || login) return
    let live = true
    client.sshKeyLogin(target, keyPath).then(
      (r) => live && setLogin(r.argv),
      (e: unknown) => live && setErr(msg(e)),
    )
    return () => void (live = false)
  }, [denied])
  const edit = (r: string) => (setRaw(r), resetCheck(), setLogin(null))
  const add = () => {
    setBusy(true)
    setLog('')
    setErr('')
    client
      .addHost(
        name,
        (s) => setLog((l) => l + s + (s.endsWith('\n') ? '' : '\n')),
        isNew ? block : undefined,
        isNew && toSsh,
      )
      .then(
        () => {
          setBusy(false)
          setAdded(true)
          // a root login's pick, once the host is up; the host page shows it then
          if (root && pick !== 'user')
            void whenUp(client, name)
              .then(() => fixRoot(client.call, name, pick))
              .catch((e: unknown) => notify(t('host.root.fixFailed', { why: msg(e) }), 'error'))
        },
        (e) => (setBusy(false), setErr(msg(e))),
      )
  }
  const root = !!check && rootLogin(check)
  // Prepare server's add: user, the work user it made (the block's User then; a ~/.ssh/config alias gets a block of its
  // own in duckdock's file). A root login that stays gets the root pick, once the host is up.
  const addFor = async ({ user, key, root: how }: { user?: string; key?: string; root?: RootFix }) => {
    const raw = isNew ? block : user ? (await client.sshHost(sel)).raw : undefined
    const own = raw && user ? put(key ? put(raw, 'identityfile', key) : raw, 'user', user) : raw
    await client.addHost(name, (s) => setLog((l) => l + s + (s.endsWith('\n') ? '' : '\n')), own, isNew && toSsh)
    if (how) await whenUp(client, name).then(() => fixRoot(client.call, name, how))
    else await whenUp(client, name)
  }

  if (prep && check)
    return (
      <PrepHost
        client={client}
        alias={name}
        target={target}
        base={async () => (await client.sshHost(name)).raw}
        check={check}
        login={check.resolve?.user ?? ''}
        identity={isNew ? formOf(block).key || undefined : picked?.identity}
        add={addFor}
        claude={pick === 'user' ? undefined : pick}
        close={close}
        back={() => setPrep(false)}
        toHost={() => (close(), open(name, 'host'))}
        toAgents={() => (close(), open(name, 'agents'))}
      />
    )
  if (added)
    return (
      <Dialog
        className="add-host"
        aria-labelledby="add-host-t"
        onClose={close}
      >
        <div className="dlg-head">
          <div className="dialog-head">
            <h2
              id="add-host-t"
              className="title"
            >
              {t('host.title')}
            </h2>
            <IconButton
              icon="x"
              label={`${t('settings.close')} (esc)`}
              onClick={close}
            />
          </div>
        </div>
        <div className="dlg-body">
          <div className="check-panel">
            <div className="hrow gap-2">
              <b>{t('prep.added')}</b>
              <span className="grow" />
              <span className="check-done ok">{t('host.addedHostd')}</span>
            </div>
          </div>
          <p className="help">{t('host.addedNote')}</p>
        </div>
        <div className="actions">
          <span className="grow" />
          <button
            className="btn ghost"
            onClick={again}
          >
            {t('host.again')}
          </button>
          <button
            className="btn solid"
            onClick={() => (close(), open(name, 'host'))}
          >
            {t('prep.toHost')}
          </button>
        </div>
      </Dialog>
    )
  const ql = q.trim().toLowerCase(),
    shown = aliases.filter((a) => !ql || `${a.alias} ${a.user ?? ''}@${a.hostname ?? ''}`.toLowerCase().includes(ql))
  return (
    <Dialog
      className="add-host"
      aria-labelledby="add-host-t"
      aria-busy={busy}
    >
      <div className="dlg-head">
        <div className="dialog-head">
          <h2
            id="add-host-t"
            className="title"
          >
            {t('host.title')}
          </h2>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            disabled={busy}
            onClick={close}
          />
        </div>
        <div className="dlg-row">
          <Seg
            value={mode}
            label={t('host.source')}
            onChange={(m) => (setMode(m), resetCheck(), setErr(''))}
            options={[
              { value: 'config', label: t('host.fromConfig') },
              { value: 'new', label: t('host.new') },
            ]}
          />
          <span className="grow" />
          <span className="dlg-src">{t(isNew ? (toSsh ? 'host.writesUser' : 'host.writes') : 'host.reads')}</span>
        </div>
      </div>
      <div className="dlg-body">
        {isNew ? (
          <HostForm
            raw={block}
            set={edit}
            aliases={aliases}
            keys={keys ?? []}
            expert={expert}
            fresh={{
              on: fresh,
              path: keyPath,
              set: (on) => (
                setFresh(on),
                on
                  || setRaw((r) => {
                    const x = put(r, 'identitiesonly', '')
                    return formOf(x).key === keyPath ? put(x, 'identityfile', '') : x
                  }),
                resetCheck(),
                setLogin(null)
              ),
            }}
            after={
              <>
                {fresh && (
                  <KeyFileField
                    name={file}
                    err={fileErr}
                    fixed={made === keyPath}
                    set={(n) => (setKeyFile(n), resetCheck(), setLogin(null))}
                  />
                )}
                <div className="hf">
                  <label className="chk">
                    <input
                      className="cb"
                      type="checkbox"
                      checked={toSsh}
                      onChange={(e) => setToSsh(e.target.checked)}
                    />
                    <span>{t('host.toSsh')}</span>
                  </label>
                  <small className="muted">{t('host.toSshHelp', { name: name || 'server-1' })}</small>
                </div>
              </>
            }
          />
        ) : !list ? (
          <Empty>{t('common.loading')}</Empty>
        ) : !aliases.length ? (
          <div className="card dashed empty-box">
            <b>{t('host.noConfig')}</b>
            <span>{t('host.noConfigNote')}</span>
            <button
              className="btn sm"
              onClick={() => setMode('new')}
            >
              <Icon
                name="plus"
                size={12}
              />
              {t('host.new')}
            </button>
          </div>
        ) : (
          <>
            <div className="search-box">
              <Icon
                name="search"
                size={13}
              />
              <input
                className="input"
                autoFocus
                value={q}
                placeholder={t('host.filter')}
                aria-label={t('host.filter')}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => (setQ(e.target.value), setSel(''), resetCheck())}
              />
            </div>
            {shown.length ? (
              <div
                className="alias-list"
                role="listbox"
                aria-label={t('host.listLabel')}
              >
                {shown.map((a) => (
                  <button
                    key={a.alias}
                    className="alias"
                    role="option"
                    aria-selected={sel === a.alias}
                    disabled={a.added}
                    onClick={() => (setSel(a.alias), resetCheck(), setErr(''))}
                  >
                    <span
                      className="radio"
                      aria-hidden="true"
                    />
                    <span className="who">
                      <span className="nm trunc">{a.alias}</span>
                      <span className="addr trunc">
                        {a.user}@{a.hostname}:{a.port}
                      </span>
                    </span>
                    <span className="tags">
                      {a.added && <span className="badge">{t('host.added')}</span>}
                      {a.jump && (
                        <span
                          className="badge mono via"
                          title={`ProxyJump ${a.jump}`}
                        >
                          <Icon
                            name="server"
                            size={10}
                          />
                          {t('host.via', { host: a.jump })}
                        </span>
                      )}
                      {a.identity && (
                        <span
                          className="key"
                          title={`IdentityFile ${a.identity}`}
                          aria-label={`IdentityFile ${a.identity}`}
                        >
                          <Icon
                            name="key"
                            size={13}
                          />
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="card dashed empty-box">
                <b>{t('host.noMatch', { q: q.trim() })}</b>
                <span>{t('host.noMatchNote')}</span>
              </div>
            )}
            <p className="foot-note">{t('host.footNote')}</p>
          </>
        )}
        {check && (
          <CheckList
            c={check}
            alias={name}
            term={isNew ? cmdOf(block) : `ssh ${sel}`}
            identity={isNew ? formOf(block).key : picked?.identity}
            dialog
            fix={{ pick, set: setPick }}
            trust={(key) => client.trustSsh(target, key).then(runCheck, (e: unknown) => setErr(msg(e)))}
            login={
              login && (
                <KeyLogin
                  client={client}
                  argv={login}
                  done={() => void runCheck()}
                />
              )
            }
          />
        )}
        {err && <div className="banner warn">{t('modal.addHostFailed', { host: name, why: sshReason(err) })}</div>}
        {(log || (err && busy)) && (
          <details open={busy}>
            <summary className="muted">
              <Chev />
              {t('modal.details')}
            </summary>
            <LogView text={log + (err ? `${log ? '\n' : ''}\x1b[31m${err}\x1b[0m` : '')} />
          </details>
        )}
      </div>
      <div className="actions">
        {isNew && (
          <label className="expert-t">
            <Switch
              checked={expert}
              onChange={(e) => setExpert(e.target.checked)}
            />
            {t('host.expert')}
          </label>
        )}
        <span className="grow" />
        <button
          className="btn ghost"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          className="btn"
          disabled={!ok || st === 'run' || busy || making}
          onClick={() => void runCheck()}
        >
          {checkLabel(st === 'run')}
        </button>
        {st === 'ok' && (
          <button
            className="btn"
            disabled={busy || (root && pick === 'user')}
            onClick={() => setPrep(true)}
          >
            {t('prep.open')}
          </button>
        )}
        <button
          className="btn solid"
          // another user: the human changes User and checks again; this login would stay root
          disabled={!ok || st === 'run' || st === 'fail' || busy || (root && pick === 'user')}
          title={root && pick === 'user' ? t('host.root.userNote') : undefined}
          onClick={add}
        >
          {busy ? (
            <>
              <span className="spin" />
              {t('modal.deploying')}
            </>
          ) : (
            t(root && pick === 'bypass' ? 'host.root.addBypass' : 'host.addDeploy')
          )}
        </button>
      </div>
    </Dialog>
  )
}
