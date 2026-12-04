/** @jsxImportSource react */
// Settings › Kits: the kit library on its source (kit.list, again on its kits notification) and each connected host's
// kits (kit.status, again on that host's). A kit opens to its parts and its hosts: all, chosen ones, or none
// (kit.assign); a conflict there takes the kit's file or keeps the host's (kit.resolve); another kit's file is no
// conflict, one line by that kit. Import puts a .ddkit in the library on no host; serve's kit-sync places what the
// library assigns.
import { type ReactNode, useRef, useState } from 'react'

import { kitProjects } from '../client/kit-chat.ts'
import {
  freshAsk,
  kitAsk,
  kitHostLook,
  kitRole,
  kitRuns,
  kitRow,
  kitScriptLook,
  kitSource,
  moveBanner,
  kitToolLook,
  kitToolSplit,
  kitToolsLine,
  kitWord,
} from '../client/kit-look.ts'
import { kitActs, useKitLog, useKitReads } from '../client/kit-reads.ts'
import type { Stuck } from '../client/kit-sync.ts'
import { AGENT_NAME } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import { type HostKit, type KitConflict, kitOn, type KitTool, type LibraryKit, type Session } from '../protocol.ts'
import { KitApprove, KitLog } from './kit-approve.tsx'
import { KitAsk } from './kit-ask.tsx'
import { KitChat } from './kit-chat.tsx'
import { exportKit, KitEdit, KitImport } from './kit-new.tsx'
import { Err, Field, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { LogView } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty } from './ui/ui.tsx'

const short = (v: string) => v.slice(0, 4)

// agent: a chat that makes a kit: opened once started, a project added on the source.
// term: a kit tool's install in a terminal there (none on a phone: no terminal there).
export function KitsPage({
  client,
  toHub,
  term,
  agent,
  settings,
}: {
  client: Pick<WsClient, 'call' | 'on' | 'setupKit'>
  toHub: () => void
  term?: (host: string, kit: string, tool: string, argv: string[]) => void
  agent?: { open: (host: string, s: Session) => void; addProject: (host: string) => void }
  settings?: Pick<Parameters<typeof KitChat>[0], 'toModels' | 'toAgent'>
}) {
  const [ask, setAsk] = useState<string | null>(null) // the kit whose approval is open
  const [log, setLog] = useState<{ host: string; name: string } | null>(null)
  const [fresh, setFresh] = useState<ReturnType<typeof freshAsk> | null>(null) // its confirm open
  const { lib, libErr, have, moves } = useKitReads(client, true)
  const [stop, setStop] = useState<Stuck | null>(null) // Stop the move's confirm open
  const acts = kitActs(client.call)
  const [open, setOpen] = useState<string | null>(null)
  // A kit's open host row, by kit; till the human picks one, its first host with a conflict.
  const [hostOpen, setHostOpen] = useState<Record<string, string | undefined>>({})
  const [drop, setDrop] = useState<string | null>(null)
  const [unplace, setUnplace] = useState<{ kit: string; host: string } | null>(null)
  const s = useSave()
  const file = useRef<HTMLInputElement>(null)
  const src = kitSource() ?? '' // '': not known yet (a hub out of view)
  const srcOn = state.hosts.some((h) => h.name === src && h.connected)
  const [dir, setDir] = useState<string | null>(null) // the folder's draft; null: the library's
  const ds = useSave()
  const banner = moveBanner(lib, src, moves),
    stuck = isRemote ? null : moves.stuck // not a phone's to settle (REMOTE_DENIED)
  const loadLib = acts.reread
  // a .ddkit read here, then the import dialog (KitImport) puts it
  const importKit = async (f: File) =>
    setImporting({ name: f.name, data: new Uint8Array(await f.arrayBuffer()).toBase64() })
  const [importing, setImporting] = useState<{ name: string; data: string } | null>(null)
  const [asking, setAsking] = useState(false) // Create with an agent open
  const [making, setMaking] = useState(false)
  const [editing, setEditing] = useState<LibraryKit | null>(null)
  const opened = (name: string) => (setOpen(name), void loadLib())
  const assign = (name: string, hosts: LibraryKit['hosts']) => s.go(() => acts.assign(name, hosts))
  const resolve = (host: string, name: string, c: KitConflict, take: 'take' | 'keep') =>
    s.go(() => acts.resolve(host, name, c, take))

  const rerun = (host: string, name: string, script: boolean) => s.go(() => acts.rerun(host, name, script))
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
          <Field
            label={t('kits.dir')}
            value={dir ?? lib.dir}
            set={setDir}
            name="kitsDir"
            className="mono"
            hint={t('kits.dirHint')}
          />
          <button
            disabled={!srcOn || ds.busy || (dir ?? lib.dir).trim() === lib.dir}
            onClick={() => void ds.go(() => acts.setDir((dir ?? lib.dir).trim())).then((ok) => ok && setDir(null))}
          >
            {t('common.save')}
          </button>
        </section>
      )}
      <Err e={ds.err} />
      <Err e={libErr && t('kits.sourceOff', { host: src, error: libErr })} />
      {banner.text && (
        <div
          className="banner warn"
          role="status"
        >
          <span className="grow">{banner.text}</span>
          {stuck && <button onClick={() => setStop(stuck)}>{t('kits.stop')}</button>}
          {!isRemote
            && banner.fresh.map((h) => (
              <button
                key={h}
                onClick={() => setFresh(freshAsk(lib, src, h))}
              >
                {t('kits.fresh', { host: h })}
              </button>
            ))}
        </div>
      )}
      <Sec
        id="kits"
        title={t('kits.title')}
        head={
          <>
            <span className="grow" />
            <button onClick={() => file.current?.click()}>{t('kits.import')}</button>
            {agent && (
              <button
                disabled={!lib || !!lib.pending || !kitProjects(src)}
                onClick={() => setAsking(true)}
              >
                {t('kits.agent')}
              </button>
            )}
            <button
              className="primary"
              onClick={() => setMaking(true)}
            >
              {t('kits.new')}
            </button>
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
            cols="minmax(160px, 1.4fr) minmax(152px, 1.2fr) 60px minmax(88px, 1fr)"
            act="112px"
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
                      {k.hosts === null
                        ? '—'
                        : k.hosts === 'all'
                          ? t('kits.all')
                          : k.own
                            ? t('kits.own', { host: k.hosts.join(', ') })
                            : k.hosts.join(', ')}
                    </span>,
                  ]}
                  action={
                    row.state === 'approve' ? (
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
                        <div className="banner warn">{t('kits.waits', { name: k.name, v: short(k.version) })}</div>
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
                        {!!k.tools?.plugin?.length && (
                          <span className="badge">{t('kits.plugins', { n: k.tools.plugin.length })}</span>
                        )}
                        {!!k.secrets.length && (
                          <span className="badge">{t('kits.secrets', { names: k.secrets.join(', ') })}</span>
                        )}
                        <span className="dim small">{k.agents.join(', ')}</span>
                      </div>
                      {k.tools && <p className="dim small mono">{kitToolsLine(k.tools)}</p>}
                      {!!k.parts.instructions && <p className="dim small">{t('kits.instructionsHint')}</p>}
                      {!!k.exec && <p className="dim small">{t('kits.execHint')}</p>}
                      <div className="ls-acts">
                        <b>{t('kits.col.hosts')}</b>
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
                      </div>
                      <List
                        label={t('kits.col.hosts')}
                        className="kit-host-list"
                        cols="minmax(100px, 1fr) 48px minmax(120px, 2fr)"
                        act="168px"
                        head={[t('agents.col.host'), t('kits.col.version'), t('kits.col.state')]}
                        open={
                          k.name in hostOpen
                            ? hostOpen[k.name]
                            : looks.find(
                                ({ host, l }) =>
                                  l.k === 'asks' || (l.k === 'conflicts' && kitOf(host, k.name)?.conflicts.length),
                              )?.host
                        }
                        setOpen={(x) => setHostOpen((o) => ({ ...o, [k.name]: x }))}
                      >
                        {looks.map(({ h, l }) => {
                          const mine = kitOf(h.name, k.name)
                          const on = kitOn(k.hosts, h.name)
                          // An off-line host reads off line, the kit there or not (kitRow still counts it as not here).
                          const shown: typeof l = h.connected ? l : { k: 'off' }
                          const pick = Array.isArray(k.hosts)
                          // The slot, first match: a password, a failed run, placing it here, a run's time. Conflicts: the
                          // row opens on a click, its body has them.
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
                            ) : l.k === 'failed' || l.k === 'unknown' ? (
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
                            ) : pick && !on ? (
                              <button
                                className="sm"
                                onClick={() => void assign(k.name, [...list, h.name])}
                              >
                                {t('kits.place', { host: h.name })}
                              </button>
                            ) : shown.k === 'running' && shown.from !== undefined ? (
                              <span className="dim small mono">
                                <Elapsed from={shown.from} />
                              </span>
                            ) : undefined
                          const q = mine && kitAsk(mine)
                          const conflicts = mine?.conflicts ?? []
                          const logs = !!mine && (!!mine.tools.length || !!mine.script)
                          const skipped = !!mine?.skipped.length
                          const body = (!!conflicts.length
                            || logs
                            || skipped
                            || !!mine?.shared.length
                            || (pick && on)) && (
                            <>
                              {q && (
                                <KitAsk
                                  q={q}
                                  send={(text) => s.go(() => acts.answer(h.name, k.name, q.tool, q.ask.at, text))}
                                  term={term && q.argv ? () => term(h.name, k.name, q.name, q.argv!) : undefined}
                                />
                              )}
                              {mine && (
                                <HostTools
                                  mine={mine}
                                  tail={
                                    kitRuns(mine) && (
                                      <LogTail
                                        client={client}
                                        host={h.name}
                                        name={k.name}
                                      />
                                    )
                                  }
                                />
                              )}
                              {/* off line: hostd cannot take a resolve, so its buttons wait */}
                              {conflicts.map((c) => (
                                <div
                                  key={c.path}
                                  className="kit-conflict"
                                  data-conflict={c.path}
                                >
                                  <span className="mono small">{c.path}</span>
                                  <span className="dim small">{t(`kits.why.${c.reason}`)}</span>
                                  <div className="ls-acts">
                                    <button
                                      className="sm"
                                      disabled={c.reason === 'link' || !h.connected}
                                      onClick={() => void resolve(h.name, k.name, c, 'keep')}
                                    >
                                      {t('kits.keep')}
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
                                <p className="dim small">
                                  {t('kits.skipped', { agents: mine!.skipped.map((a) => AGENT_NAME[a]).join(', ') })}
                                </p>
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
                      <div className="ls-acts">
                        {!k.missing && <button onClick={() => setEditing(k)}>{t('kits.edit')}</button>}
                        {!k.missing && (
                          <button onClick={() => void s.go(() => exportKit(client, src, k))}>{t('kits.export')}</button>
                        )}
                        <span className="grow" />
                        <button
                          className="danger"
                          onClick={() => setDrop(k.name)}
                        >
                          {t('kits.removeGo')}
                        </button>
                      </div>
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
          live={kitRuns(kitOf(log.host, log.name))}
          rev={`${state.hosts.find((h) => h.name === log.host)?.connected} ${kitOf(log.host, log.name)?.script?.at}`}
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
      {(making || editing) && (
        <KitEdit
          client={client}
          src={src}
          kit={editing}
          lib={lib?.kits ?? []}
          close={() => (setMaking(false), setEditing(null))}
          done={opened}
        />
      )}
      {asking && agent && settings && (
        <KitChat
          call={client.call}
          src={src}
          close={() => setAsking(false)}
          done={(x) => agent.open(src, x)}
          addProject={() => agent.addProject(src)}
          {...settings}
        />
      )}
      {stop && (
        <ConfirmDialog
          text={t(stop.dead ? 'kits.stopAskDead' : 'kits.stopAsk', { from: stop.host, to: stop.to })}
          label={t('kits.stop')}
          close={() => setStop(null)}
          act={() => s.go(() => acts.stop(stop))}
        />
      )}
      {fresh && (
        <ConfirmDialog
          text={fresh.text}
          label={t('kits.fresh', { host: fresh.host })}
          close={() => setFresh(null)}
          act={() => s.go(() => acts.fresh(fresh.host, fresh.seen))}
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
          act={() => s.go(() => acts.remove(drop))}
        />
      )}
    </>
  )
}

const TAIL = 4096 // characters of the log an open row reads
// The last lines of a running kit's log in its host's open row.
function LogTail({ client, host, name }: { client: Pick<WsClient, 'call'>; host: string; name: string }) {
  const { text } = useKitLog(client.call, host, name, true, '', TAIL)
  return text ? (
    <LogView
      text={text}
      rows={6}
    />
  ) : null
}

// A host's kit tools in its open row: what needs the human or still runs first, each with a failure's cause; install.sh,
// with a run's last lines (tail); the files another kit puts; then the installed ones folded into one line.
function HostTools({ mine, tail }: { mine: HostKit; tail: ReactNode }) {
  const split = kitToolSplit(mine.tools),
    sh = kitScriptLook(mine.script)
  const time = (l: { time?: string; from?: number }) => (
    <span className="dim small mono">{l.from !== undefined ? <Elapsed from={l.from} /> : l.time}</span>
  )
  const row = (x: KitTool) => {
    const tl = kitToolLook(x)
    return (
      <div key={`${x.kind}:${x.agent ?? ''}:${x.name}`}>
        <div className="kit-tool">
          <span className="mono small">
            {x.kind === 'plugin' && (
              <span className="badge">
                {t('ke.plugin')}
                {x.agent && ` · ${AGENT_NAME[x.agent]}`}
              </span>
            )}{' '}
            {x.name}
          </span>
          <ListStatus
            role={tl.role}
            word={tl.word}
          />
          {time(tl)}
        </div>
        {x.state === 'failed' && x.why && <div className="kit-why mono small">{x.why}</div>}
      </div>
    )
  }
  return (
    <>
      {split.open.map(row)}
      {sh && (
        <>
          <div className="kit-tool">
            <span className="mono small">{sh.name}</span>
            <ListStatus
              role={sh.role}
              word={sh.word}
            />
            {time(sh)}
          </div>
          {sh.why && <div className="kit-why mono small">{sh.why}</div>}
        </>
      )}
      {tail}
      {mine.shared.map((x) => (
        <p
          key={x.kit}
          className="dim small"
        >
          {tn('kits.shared', x.files, { kit: x.kit })}
        </p>
      ))}
      {split.installed && (
        <details className="kit-installed">
          <summary className="dim small">{split.installed}</summary>
          {split.ok.map(row)}
        </details>
      )}
    </>
  )
}
