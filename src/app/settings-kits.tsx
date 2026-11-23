/** @jsxImportSource react */
// Settings › Kits: the kit library on its source (kit.list, again on its kits notification) and each connected host's
// kits (kit.status, again on that host's). A kit opens to its parts and its hosts: all, chosen ones, or none
// (kit.assign); a conflict there takes the kit's file or keeps the host's (kit.resolve). Import puts a .ddkit in the
// library on no host; serve's kit-sync places what the library assigns.
import { useEffect, useRef, useState } from 'react'

import { kitHostLook, kitRole, kitRow, kitSource, kitWord } from '../client/kit-look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { type HostKit, type KitConflict, kitOn, type LibraryKit, type Result } from '../protocol.ts'
import { KitApprove, KitLog } from './kit-approve.tsx'
import { KitEdit } from './kit-edit.tsx'
import { exportKit, KitImport, KitNew } from './kit-new.tsx'
import { Err, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty } from './ui/ui.tsx'

const short = (v: string) => v.slice(0, 4)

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
  // A kit's open host row, by kit; till the human picks one, its first host with a conflict.
  const [hostOpen, setHostOpen] = useState<Record<string, string | undefined>>({})
  const [drop, setDrop] = useState<string | null>(null)
  const [unplace, setUnplace] = useState<{ kit: string; host: string } | null>(null)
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
        {lib && !lib.kits.length && <Empty>{t('kits.none')}</Empty>}
        {!!lib?.kits.length && (
          <List
            label={t('kits.title')}
            className="kit-hosts"
            cols="minmax(160px, 1.4fr) minmax(150px, 1.2fr) 60px minmax(90px, 1fr)"
            act="110px"
            head={[t('kits.col.kit'), t('kits.col.state'), t('kits.col.version'), t('kits.col.hosts')]}
            open={open ?? undefined}
            setOpen={(x) => setOpen(x ?? null)}
          >
            {lib.kits.map((k) => {
              const looks = state.hosts.map((h) => ({ h, host: h.name, l: kitHostLook(k, h, kitOf(h.name, k.name)) }))
              const row = kitRow(k, looks)
              const list = Array.isArray(k.hosts) ? k.hosts : []
              return (
                <ListRow
                  key={k.name}
                  id={k.name}
                  name={k.title ?? k.name}
                  off={k.hosts === null}
                  cells={[
                    <span
                      key="name"
                      title={k.description}
                    >
                      {k.title ?? k.name}
                      {k.title && <small className="dim mono">{` ${k.name}.ddkit`}</small>}
                    </span>,
                    <ListStatus
                      key="st"
                      role={row.role}
                      word={row.word}
                      hollow={row.state === 'nowhere'}
                    />,
                    <span
                      key="v"
                      className="mono"
                    >
                      {k.missing ? '—' : short(k.version)}
                    </span>,
                    <span key="hosts">
                      {k.hosts === null ? '—' : k.hosts === 'all' ? t('kits.all') : k.hosts.join(', ')}
                    </span>,
                  ]}
                  action={
                    ro ? undefined : row.state === 'approve' ? (
                      <button
                        className="sm"
                        onClick={() => setAsk(k.name)}
                      >
                        {t('kits.approveRow')}
                      </button>
                    ) : row.state === 'conflict' ? (
                      <button
                        className="sm"
                        onClick={() => (setOpen(k.name), setHostOpen(({ [k.name]: _, ...o }) => o))}
                      >
                        {t('kits.resolveRow')}
                      </button>
                    ) : undefined
                  }
                  body={
                    <>
                      {row.state === 'approve' && (
                        <div className="banner warn">
                          {t('kits.waits', { name: k.name, v: short(k.version) })}
                          {ro && ` ${t('kits.approveElsewhere')}`}
                        </div>
                      )}
                      {k.description && <p className="dim small">{k.description}</p>}
                      <div className="kit-parts">
                        {!!k.parts.skills && <span className="badge">{t('kits.skills', { n: k.parts.skills })}</span>}
                        {!!k.parts.agents && <span className="badge">{t('kits.agents', { n: k.parts.agents })}</span>}
                        {!!k.parts.commands && (
                          <span className="badge">{t('kits.commands', { n: k.parts.commands })}</span>
                        )}
                        {!!k.parts.instructions && (
                          <span className="badge">{t('kits.instructions', { n: k.parts.instructions })}</span>
                        )}
                        {!!k.secrets.length && (
                          <span className="badge">{t('kits.secrets', { names: k.secrets.join(', ') })}</span>
                        )}
                        <span className="dim small">{k.agents.join(', ')}</span>
                      </div>
                      {!!k.parts.instructions && <p className="dim small">{t('kits.instructionsHint')}</p>}
                      {!!k.exec && <p className="dim small">{t('kits.execHint')}</p>}
                      <div className="ls-acts">
                        <b>{t('kits.col.hosts')}</b>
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
                      </div>
                      <List
                        label={t('kits.col.hosts')}
                        className="kit-host-list"
                        cols="minmax(100px, 1fr) 48px minmax(120px, 2fr)"
                        act="170px"
                        head={[t('agents.col.host'), t('kits.col.version'), t('kits.col.state')]}
                        open={
                          k.name in hostOpen
                            ? hostOpen[k.name]
                            : looks.find(({ host, l }) => l.k === 'conflicts' && kitOf(host, k.name)?.conflicts.length)
                                ?.host
                        }
                        setOpen={(x) => setHostOpen((o) => ({ ...o, [k.name]: x }))}
                      >
                        {looks.map(({ h, l }) => {
                          const mine = kitOf(h.name, k.name)
                          const on = kitOn(k.hosts, h.name)
                          // An off-line host reads off line, the kit there or not (kitRow still counts it as not here).
                          const shown: typeof l = h.connected ? l : { k: 'off' }
                          const pick = Array.isArray(k.hosts) && !ro
                          // The slot, first match: a password, a failed run, a conflict, else placing it here.
                          const action =
                            l.k === 'password' && term && mine ? (
                              <button
                                className="sm"
                                onClick={() => {
                                  const x = mine.tools.find((y) => y.state === 'password')!
                                  term(h.name, k.name, x.name, x.argv!)
                                }}
                              >
                                {t('install.openTerm')}
                              </button>
                            ) : !ro && (l.k === 'failed' || l.k === 'unknown') ? (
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
                            ) : !ro && l.k === 'conflicts' ? (
                              <button
                                className="sm"
                                onClick={() => setHostOpen((o) => ({ ...o, [k.name]: h.name }))}
                              >
                                {t('kits.resolveRow')}
                              </button>
                            ) : pick && !on ? (
                              <button
                                className="sm"
                                onClick={() => void assign(k.name, [...list, h.name])}
                              >
                                {t('kits.place', { host: h.name })}
                              </button>
                            ) : undefined
                          const conflicts = ro ? [] : (mine?.conflicts ?? [])
                          const logs = !ro && !!mine && (!!mine.tools.length || !!mine.script)
                          const skipped = !!mine?.skipped.length
                          const body = (!!conflicts.length || logs || skipped || (pick && on)) && (
                            <>
                              {/* off line: hostd cannot take a resolve, so its buttons wait */}
                              {conflicts.map((c) => (
                                <div
                                  key={c.path}
                                  className="kit-conflict"
                                  data-conflict={c.path}
                                >
                                  <span className="mono small">{c.path}</span>
                                  <span className="dim small">{t(`kits.why.${c.reason}`, { kit: c.other ?? '' })}</span>
                                  <div className="ls-acts">
                                    <button
                                      className="sm"
                                      disabled={c.reason === 'link' || !h.connected}
                                      onClick={() => void resolve(h.name, k.name, c, 'keep')}
                                    >
                                      {c.reason === 'kit'
                                        ? t('kits.keepOther', { kit: c.other ?? '' })
                                        : t('kits.keep')}
                                    </button>
                                    <button
                                      className="sm primary"
                                      disabled={c.reason === 'link' || !h.connected}
                                      onClick={() => void resolve(h.name, k.name, c, 'take')}
                                    >
                                      {c.kit ? t('kits.take', { kit: k.name }) : t('kits.takeGone')}
                                    </button>
                                  </div>
                                </div>
                              ))}
                              {skipped && (
                                <p className="dim small">{t('kits.skipped', { agents: mine!.skipped.join(', ') })}</p>
                              )}
                              <div className="ls-acts">
                                {logs && (
                                  <button
                                    className="sm ghost"
                                    onClick={() => setLog({ host: h.name, name: k.name })}
                                  >
                                    {t('kits.log')}
                                  </button>
                                )}
                                <span className="grow" />
                                {pick && on && (
                                  <button
                                    className="sm"
                                    onClick={() => setUnplace({ kit: k.name, host: h.name })}
                                  >
                                    {t('kits.unplace', { host: h.name })}
                                  </button>
                                )}
                              </div>
                            </>
                          )
                          return (
                            <ListRow
                              key={h.name}
                              id={h.name}
                              name={h.name}
                              cells={[
                                h.name,
                                <span
                                  key="v"
                                  className="mono"
                                >
                                  {mine ? short(mine.version) : '—'}
                                </span>,
                                <ListStatus
                                  key="st"
                                  role={kitRole(shown)}
                                  word={kitWord(shown)}
                                  hollow={shown.k === 'none' || shown.k === 'off'}
                                />,
                              ]}
                              action={action}
                              body={body || undefined}
                            />
                          )
                        })}
                      </List>
                      <p className="dim small">{t('kits.hostsHint')}</p>
                      {!ro && (
                        <div className="ls-acts">
                          {!k.missing && <button onClick={() => setEditing(k)}>{t('kits.edit')}</button>}
                          {!k.missing && (
                            <button onClick={() => void s.go(() => exportKit(client, src, k))}>
                              {t('kits.export')}
                            </button>
                          )}
                          <span className="grow" />
                          <button
                            className="danger"
                            onClick={() => setDrop(k.name)}
                          >
                            {t('kits.removeGo')}
                          </button>
                        </div>
                      )}
                    </>
                  }
                />
              )
            })}
          </List>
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
      {unplace && (
        <ConfirmDialog
          text={t('kits.unplaceAsk', { name: unplace.kit, host: unplace.host })}
          label={t('kits.unplaceGo')}
          close={() => setUnplace(null)}
          act={() => {
            // The kit's hosts as they are now: a placement since the click stays.
            const now = lib?.kits.find((k) => k.name === unplace.kit)?.hosts
            return assign(
              unplace.kit,
              (Array.isArray(now) ? now : []).filter((x) => x !== unplace.host),
            )
          }}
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
