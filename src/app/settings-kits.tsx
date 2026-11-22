/** @jsxImportSource react */
// Settings › Kits: the kit library on its source (kit.list, again on its kits notification) and each connected host's
// kits (kit.status, again on that host's). A kit opens to its parts and its hosts: all, chosen ones, or none
// (kit.assign); a conflict there takes the kit's file or keeps the host's (kit.resolve). Import puts a .ddkit in the
// library on no host; serve's kit-sync places what the library assigns.
import { Fragment, useEffect, useRef, useState } from 'react'

import { kitSource, kitHostLook, type KitHostLook, kitWord } from '../client/kit-look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { type HostKit, type KitConflict, kitOn, type LibraryKit, type Result } from '../protocol.ts'
import { KitApprove, KitLog } from './kit-approve.tsx'
import { KitEdit } from './kit-edit.tsx'
import { exportKit, KitImport, KitNew } from './kit-new.tsx'
import { Err, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, Switch } from './ui/ui.tsx'

const short = (v: string) => v.slice(0, 4)

const lookClass = (l: KitHostLook) =>
  l.k === 'ok'
    ? 'ok'
    : ['conflicts', 'approve', 'password', 'unknown'].includes(l.k)
      ? 'warn'
      : l.k === 'secrets' || l.k === 'failed'
        ? 'err'
        : ''

// term: a kit tool's install in a terminal there (none on a phone: it neither approves nor installs).
export function KitsPage({
  client,
  toHub,
  term,
  readOnly: ro = false,
}: {
  client: Pick<WsClient, 'call' | 'on'>
  toHub: () => void
  term?: (host: string, kit: string, tool: string, argv: string[]) => void
  readOnly?: boolean // a phone: it reads, it changes nothing (serve --remote refuses the rest)
}) {
  const [ask, setAsk] = useState<string | null>(null) // the kit whose approval is open
  const [log, setLog] = useState<{ host: string; name: string } | null>(null)
  const [fresh, setFresh] = useState(false) // the fresh start's confirm open
  const [lib, setLib] = useState<Result<'kit.list'> | null>(null)
  const [libErr, setLibErr] = useState('')
  const [have, setHave] = useState<Record<string, HostKit[]>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [drop, setDrop] = useState<string | null>(null)
  const s = useSave()
  const file = useRef<HTMLInputElement>(null)
  const src = kitSource() ?? '' // '': not known yet (a hub out of view)
  const loadLib = () =>
    (src ? client.call(src, 'kit.list', {}) : Promise.reject(new Error(t('kits.sourceUnknown')))).then(
      (l) => (setLib(l), setLibErr('')),
      (e: Error) => setLibErr(e.message),
    )
  const loadHost = (host: string) =>
    client.call(host, 'kit.status', {}).then(
      (r) => setHave((m) => ({ ...m, [host]: r.kits })),
      () => {},
    )
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => void loadLib(), [src, live.includes(src)])
  useEffect(() => live.forEach((h) => void loadHost(h)), [live.join()])
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type !== 'kits') return
      if (u.library && u.host === src) void loadLib()
      if (!u.library) void loadHost(u.host)
    })
    return () => void off()
  }, [])

  // a .ddkit read here, then the import dialog (KitImport) puts it
  const importKit = async (f: File) =>
    setImporting({ name: f.name, data: new Uint8Array(await f.arrayBuffer()).toBase64() })
  const [importing, setImporting] = useState<{ name: string; data: string } | null>(null)
  const [making, setMaking] = useState(false)
  const [editing, setEditing] = useState<LibraryKit | null>(null)
  const opened = (name: string) => (setOpen(name), void loadLib())
  const assign = (name: string, hosts: LibraryKit['hosts']) =>
    s.go(() => client.call(src, 'kit.assign', { name, hosts }).then(loadLib))
  const resolve = (host: string, name: string, c: KitConflict, take: 'take' | 'keep') =>
    s.go(() =>
      client
        .call(host, 'kit.resolve', { name, path: c.path, take, disk: c.disk, kit: c.kit })
        .finally(() => loadHost(host)),
    )

  const rerun = (host: string, name: string, script: boolean) =>
    s.go(() => client.call(host, 'kit.rerun', { name, script }).finally(() => loadHost(host)))
  const kitOf = (host: string, name: string) => have[host]?.find((x) => x.name === name)
  return (
    <>
      <p className="dim">{t('kits.intro')}</p>
      <section className="card row">
        <header>
          <b>{src === 'local' ? t('kits.sourceLocal') : t('kits.sourceHub', { host: src || '…' })}</b>
          <span className="dim">{src === 'local' ? t('kits.sourceLocalHint') : t('kits.sourceHubHint')}</span>
        </header>
        <button
          className="ghost"
          onClick={toHub}
        >
          {t('settings.page.hub')}
        </button>
      </section>
      {lib && (
        <section className="card row">
          <header>
            <b>{t('kits.dir')}</b>
            <span className="dim mono">{lib.dir}</span>
            <span className="dim small">{t('kits.dirHint')}</span>
          </header>
        </section>
      )}
      <Err e={libErr && t('kits.sourceOff', { host: src, error: libErr })} />
      {lib?.pending && (
        <div
          className="banner warn"
          role="status"
        >
          <span className="grow">{t('kits.pending', { from: lib.pending, to: src })}</span>
          {!ro && <button onClick={() => setFresh(true)}>{t('kits.fresh', { host: src })}</button>}
        </div>
      )}
      <Sec
        id="kits"
        title={t('kits.title')}
        head={
          <>
            <span className="grow" />
            {!ro && <button onClick={() => file.current?.click()}>{t('kits.import')}</button>}
            {!ro && (
              <button
                className="primary"
                onClick={() => setMaking(true)}
              >
                {t('kits.new')}
              </button>
            )}
            <input
              ref={file}
              type="file"
              accept=".ddkit"
              hidden
              aria-label={t('kits.import')}
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void importKit(f)
              }}
            />
          </>
        }
      >
        <Err e={s.err} />
        {lib?.kits.some((k) => k.missing) && (
          <div className="banner err">
            <span className="grow">
              {t('kits.missing', {
                names: lib.kits
                  .filter((k) => k.missing)
                  .map((k) => k.name)
                  .join(', '),
              })}
            </span>
          </div>
        )}
        {lib?.kits
          .filter((k) => k.approve)
          .map((k) => (
            <div
              key={k.name}
              className="banner warn"
              role="status"
            >
              <span className="grow">{t('kits.waits', { name: k.name, v: short(k.version) })}</span>
              {!ro ? (
                <button onClick={() => setAsk(k.name)}>{t('kits.look')}</button>
              ) : (
                <span className="dim small">{t('kits.approveElsewhere')}</span>
              )}
            </div>
          ))}
        {lib && !lib.kits.length && <Empty>{t('kits.none')}</Empty>}
        {!!lib?.kits.length && (
          <table className="table kit-hosts">
            <thead>
              <tr>
                <th>{t('kits.col.kit')}</th>
                <th>{t('kits.col.version')}</th>
                <th>{t('kits.col.hosts')}</th>
                <th>{t('kits.col.state')}</th>
                <th>
                  <span className="sr-only">{t('kits.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lib.kits.map((k) => {
                const looks = state.hosts.map((h) => ({ h, l: kitHostLook(k, h, kitOf(h.name, k.name)) }))
                const on = looks.filter((x) => x.l.k !== 'none')
                const ok = on.filter((x) => x.l.k === 'ok').length
                const isOpen = open === k.name
                return (
                  <Fragment key={k.name}>
                    <tr
                      className={isOpen ? 'open' : k.hosts === null ? 'disabled' : ''}
                      data-kit={k.name}
                    >
                      <td>
                        <button
                          className="ghost"
                          aria-expanded={isOpen}
                          onClick={() => setOpen(isOpen ? null : k.name)}
                        >
                          <span
                            className="row-chev"
                            aria-hidden="true"
                          >
                            {isOpen ? '⌄' : '›'}
                          </span>
                          {k.title ? <b>{k.title}</b> : <b className="mono">{k.name}</b>}
                        </button>
                        {k.title && <div className="dim small mono">{`${k.name}.ddkit`}</div>}
                        {k.description && <div className="dim small">{k.description}</div>}
                      </td>
                      <td className="mono">
                        {k.missing ? <span className="badge err">{t('kits.fileGone')}</span> : short(k.version)}
                      </td>
                      <td>
                        {k.hosts === null
                          ? t('kits.hostsNone')
                          : k.hosts === 'all'
                            ? t('kits.hostsAll', { n: ok, of: on.length })
                            : k.hosts.join(', ')}
                      </td>
                      <td>
                        {!!ok && <span className="badge ok">{`${ok} ✓`}</span>}
                        {on
                          .filter((x) => x.l.k !== 'ok')
                          .map((x) => (
                            <span
                              key={x.h.name}
                              className={`badge ${lookClass(x.l)}`}
                            >
                              {`${x.h.name}: ${kitWord(x.l)}`}
                            </span>
                          ))}
                      </td>
                      <td>
                        <div
                          className="row-actions"
                          hidden={ro}
                        >
                          {!k.missing && (
                            <button
                              className="ghost sm"
                              onClick={() => setEditing(k)}
                            >
                              {t('kits.edit')}
                            </button>
                          )}
                          {!k.missing && (
                            <button
                              className="ghost sm"
                              onClick={() => void s.go(() => exportKit(client, src, k))}
                            >
                              {t('kits.export')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="x"
                            title={t('kits.remove')}
                            aria-label={`${t('kits.remove')} ${k.name}`}
                            onClick={() => setDrop(k.name)}
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="detail">
                        <td colSpan={5}>
                          <section className="card">
                            <header>
                              <b>{t('kits.parts')}</b>
                              <span className="dim small">{k.agents.join(', ')}</span>
                            </header>
                            <div className="kit-parts">
                              {!!k.parts.skills && (
                                <span className="badge">{t('kits.skills', { n: k.parts.skills })}</span>
                              )}
                              {!!k.parts.agents && (
                                <span className="badge">{t('kits.agents', { n: k.parts.agents })}</span>
                              )}
                              {!!k.parts.commands && (
                                <span className="badge">{t('kits.commands', { n: k.parts.commands })}</span>
                              )}
                              {!!k.parts.instructions && (
                                <span className="badge">{t('kits.instructions', { n: k.parts.instructions })}</span>
                              )}
                              {!!k.secrets.length && (
                                <span className="badge">{t('kits.secrets', { names: k.secrets.join(', ') })}</span>
                              )}
                            </div>
                            {!!k.parts.instructions && <p className="dim small">{t('kits.instructionsHint')}</p>}
                            {!!k.exec && <p className="dim small">{t('kits.execHint')}</p>}
                          </section>
                          <section className="card">
                            <header>
                              <b>{t('kits.col.hosts')}</b>
                              <span className="grow" />
                              {!ro && (
                                <Seg
                                  name={`kit-hosts-${k.name}`}
                                  value={k.hosts === null ? 'none' : k.hosts === 'all' ? 'all' : 'some'}
                                  onChange={(v) =>
                                    void assign(
                                      k.name,
                                      v === 'all'
                                        ? 'all'
                                        : v === 'none'
                                          ? null
                                          : state.hosts.filter((h) => kitOn(k.hosts, h.name)).map((h) => h.name),
                                    )
                                  }
                                  options={[
                                    { value: 'all', label: t('kits.all') },
                                    { value: 'some', label: t('kits.some') },
                                    { value: 'none', label: t('kits.nowhere') },
                                  ]}
                                />
                              )}
                            </header>
                            <table className="table kit-host-grid">
                              <thead>
                                <tr>
                                  <th className="col-on">{t('kits.col.on')}</th>
                                  <th>{t('kits.col.host')}</th>
                                  <th>{t('kits.col.version')}</th>
                                  <th>{t('kits.col.state')}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {looks.map(({ h, l }) => {
                                  const mine = kitOf(h.name, k.name)
                                  const list = Array.isArray(k.hosts) ? k.hosts : []
                                  return (
                                    <Fragment key={h.name}>
                                      <tr
                                        className={h.connected ? '' : 'off'}
                                        data-host={h.name}
                                      >
                                        <td>
                                          <Switch
                                            aria-label={t('kits.hostOn', { host: h.name })}
                                            checked={kitOn(k.hosts, h.name)}
                                            disabled={ro || k.hosts === 'all' || k.hosts === null}
                                            onChange={(e) =>
                                              void assign(
                                                k.name,
                                                e.target.checked ? [...list, h.name] : list.filter((x) => x !== h.name),
                                              )
                                            }
                                          />
                                        </td>
                                        <td>
                                          <span className={`dot ${h.connected ? 'ok' : 'hollow'}`} />{' '}
                                          <span className="mono">{h.name}</span>
                                        </td>
                                        <td className="mono">{mine ? short(mine.version) : ''}</td>
                                        <td>
                                          {l.k !== 'none' && (
                                            <span className={`badge ${lookClass(l)}`}>{kitWord(l)}</span>
                                          )}
                                          {l.k === 'password' && term && mine && (
                                            <button
                                              className="sm"
                                              onClick={() => {
                                                const x = mine.tools.find((y) => y.state === 'password')!
                                                term(h.name, k.name, x.name, x.argv!)
                                              }}
                                            >
                                              {t('install.openTerm')}
                                            </button>
                                          )}
                                          {!ro && (l.k === 'failed' || l.k === 'unknown') && (
                                            <button
                                              className="sm"
                                              onClick={() =>
                                                void rerun(
                                                  h.name,
                                                  k.name,
                                                  mine?.script?.state === 'failed' || mine?.script?.state === 'unknown',
                                                )
                                              }
                                            >
                                              {t('kits.rerun')}
                                            </button>
                                          )}
                                          {!ro && !!mine && (!!mine.tools.length || !!mine.script) && (
                                            <button
                                              className="sm ghost"
                                              onClick={() => setLog({ host: h.name, name: k.name })}
                                            >
                                              {t('kits.log')}
                                            </button>
                                          )}
                                          {!!mine?.skipped.length && (
                                            <span className="dim small">{` ${t('kits.skipped', { agents: mine.skipped.join(', ') })}`}</span>
                                          )}
                                        </td>
                                      </tr>
                                      {!ro
                                        && mine?.conflicts.map((c) => (
                                          <tr
                                            key={c.path}
                                            data-conflict={c.path}
                                          >
                                            <td />
                                            <td
                                              colSpan={2}
                                              className="mono small"
                                            >
                                              {c.path}
                                            </td>
                                            <td>
                                              <span className="dim small">
                                                {t(`kits.why.${c.reason}`, { kit: c.other ?? '' })}
                                              </span>{' '}
                                              <div className="row-actions">
                                                <button
                                                  className="sm"
                                                  disabled={c.reason === 'link'}
                                                  onClick={() => void resolve(h.name, k.name, c, 'keep')}
                                                >
                                                  {c.reason === 'kit'
                                                    ? t('kits.keepOther', { kit: c.other ?? '' })
                                                    : t('kits.keep')}
                                                </button>
                                                <button
                                                  className="sm primary"
                                                  disabled={c.reason === 'link'}
                                                  onClick={() => void resolve(h.name, k.name, c, 'take')}
                                                >
                                                  {c.kit ? t('kits.take', { kit: k.name }) : t('kits.takeGone')}
                                                </button>
                                              </div>
                                            </td>
                                          </tr>
                                        ))}
                                    </Fragment>
                                  )
                                })}
                              </tbody>
                            </table>
                            <p className="dim small">{t('kits.hostsHint')}</p>
                          </section>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </Sec>
      {ask && lib?.kits.find((k) => k.name === ask) && (
        <KitApprove
          client={client}
          kit={lib.kits.find((k) => k.name === ask)!}
          hosts={state.hosts.filter((h) => kitOn(lib.kits.find((k) => k.name === ask)!.hosts, h.name)).length}
          close={() => setAsk(null)}
          done={() => void loadLib()}
        />
      )}
      {log && (
        <KitLog
          client={client}
          host={log.host}
          name={log.name}
          close={() => setLog(null)}
          rerun={() => {
            const st = kitOf(log.host, log.name)?.script?.state
            void rerun(log.host, log.name, st === 'failed' || st === 'unknown')
          }}
        />
      )}
      {importing && (
        <KitImport
          client={client}
          src={src}
          file={importing}
          close={() => setImporting(null)}
          done={opened}
        />
      )}
      {making && (
        <KitNew
          client={client}
          src={src}
          taken={lib?.kits.map((k) => k.name) ?? []}
          close={() => setMaking(false)}
          done={opened}
        />
      )}
      {editing && (
        <KitEdit
          client={client}
          src={src}
          kit={editing}
          lib={lib?.kits ?? []}
          close={() => setEditing(null)}
          done={opened}
        />
      )}
      {fresh && (
        <ConfirmDialog
          text={t('kits.freshAsk', { from: lib?.pending ?? '', host: src })}
          label={t('kits.fresh', { host: src })}
          close={() => setFresh(false)}
          act={() => s.go(() => client.call(src, 'kit.pending', { from: null }).then(loadLib))}
        />
      )}
      {drop && (
        <ConfirmDialog
          text={t('kits.removeAsk', { name: drop })}
          label={t('kits.remove')}
          close={() => setDrop(null)}
          act={() => s.go(() => client.call(src, 'kit.remove', { name: drop }).then(loadLib))}
        />
      )}
    </>
  )
}
