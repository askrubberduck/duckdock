/** @jsxImportSource react */
// Prepare server (Add host after its check; Settings › host › Advanced): the parts on the left, the chosen part in the
// middle, what will be done on the right; then the run with its terminal. One terminal session does the system parts
// (host-prep.sh: packages, a user, sudo, Tailscale; sudo asks its password once). Then the host is added, the setup
// kit is put, approved by "Prepare and add", and assigned to this host alone. With Tailscale the HostName moves to the
// tailnet name once this machine reaches the host by it.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { uploaded } from '../client/attach.ts'
import {
  cutMarks,
  cutRows,
  feed,
  markRow,
  noLink,
  plan,
  retryRows,
  type Row,
  type Session,
  session,
  type St,
  stOf,
  tsName,
} from '../client/prep-run.ts'
import { fixRoot, type RootFix } from '../client/rules-edit.ts'
import { msg, timer } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'
import { t, tn } from '../i18n/index.ts'
import { kitOn } from '../protocol.ts'
import { CheckList, type Checks, formOf, put } from './hostform.tsx'
import { KitImport } from './kit-new.tsx'
import { links } from './markdown.tsx'
import { PARTS, type Parts, partScreen, usePrepParts } from './prep-parts.tsx'
import { useLoad } from './settings-kit.tsx'
import { Term } from './term.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

type WsClient = ReturnType<typeof createWsClient>
const MARKS: Record<string, 'prep.mark.pkg' | 'prep.mark.user' | 'prep.mark.sudo' | 'prep.mark.tailscale'> = {
  pkg: 'prep.mark.pkg',
  user: 'prep.mark.user',
  sudo: 'prep.mark.sudo',
  tailscale: 'prep.mark.tailscale',
}

// Settings › host › Advanced: the host is added already. A check first (its admin rights and login), then the window.
export function PrepAdded({
  client,
  alias,
  close,
  toAgents,
}: {
  client: WsClient
  alias: string
  close: () => void
  toAgents: () => void
}) {
  const [c, setC] = useState<Checks>({})
  const [st, setSt] = useState<'run' | 'ok' | 'fail'>('run')
  const [n, setN] = useState(0) // Check: a new run of the check
  const [key] = useLoad(() => client.sshHost(alias).then((h) => formOf(h.raw).key || undefined), [])
  useEffect(() => {
    const ac = new AbortController()
    setC({})
    setSt('run')
    client
      .checkSsh({ alias }, (x) => setC((c) => ({ ...c, [x.step]: x })), ac.signal)
      .then(
        (ok) => setSt(ok ? 'ok' : 'fail'),
        () => setSt('fail'),
      )
    return () => ac.abort()
  }, [n])
  if (st !== 'ok')
    return (
      <Dialog
        className="add-host"
        onClose={close}
      >
        <div className="dlg-body">
          <CheckList
            c={c}
            alias={alias}
            term={`ssh ${alias}`}
            dialog
          />
        </div>
        <div className="actions">
          <span className="grow" />
          <button onClick={close}>{t('settings.close')}</button>
          {st === 'fail' && (
            <button
              className="primary"
              onClick={() => setN((x) => x + 1)}
            >
              {t('host.check')}
            </button>
          )}
        </div>
      </Dialog>
    )
  return (
    <PrepHost
      client={client}
      alias={alias}
      target={{ alias }}
      base={async () => (await client.sshHost(alias)).raw}
      check={c}
      login={c.resolve?.user ?? ''}
      identity={key ?? undefined}
      close={close}
      toHost={close} // its page is under the window
      toAgents={() => (close(), toAgents())}
    />
  )
}

// what the run reads of the parts
type RunParts = Pick<
  Parts,
  | 'P'
  | 'sys'
  | 'sysParts'
  | 'sysPkg'
  | 'rootStays'
  | 'created'
  | 'uname'
  | 'wkey'
  | 'keyFile'
  | 'madeKey'
  | 'workKey'
  | 'sudo'
  | 'server'
  | 'authKey'
  | 'claude'
  | 'items'
  | 'needSudo'
  | 'kitName'
  | 'mine'
  | 'saveKit'
  | 'src'
>

// The run: the system parts in one terminal session, then the host added, the kits, and the HostName moved to the
// tailnet name. The rows and the session's state change only through client/prep-run.ts.
function usePrepRun(
  client: WsClient,
  o: {
    alias: string
    target: { alias?: string; raw?: string }
    base: () => Promise<string>
    identity?: string
    add?: (o: { user?: string; key?: string; root?: RootFix }) => Promise<void>
  },
  p: RunParts,
) {
  const { alias, add, identity } = o
  const [rows, setRows] = useState<Row[] | null>(null) // the run's; null: not started
  const [term, setTerm] = useState<{ argv: string[]; n: number } | null>(null) // n: a new session on a retry
  const [err, setErr] = useState('')
  const [ended, setEnded] = useState(false)
  const exited = useRef<(code: number) => void>(() => {})
  // the terminal session's own state: its marks, prompt, link and open line. The ref takes each chunk at once; a render
  // comes only when a field that the window shows changes (the open line alone changes on each progress chunk).
  const live = useRef(session())
  const [sess, setSess] = useState(live.current)
  const keep = (s: Session) => {
    const was = live.current
    live.current = s
    if (s.marks !== was.marks || s.ask !== was.ask || s.link !== was.link || s.linkAt !== was.linkAt) setSess(s)
  }
  const mark = (k: string, st: St, why?: string) => {
    if (st === 'ok') done.current.add(k)
    const now = Date.now()
    setRows((rs) => markRow(rs, k, st, now, why))
  }
  const done = useRef(new Set<string>()) // the steps done: a retry goes past them
  const call = client.call.bind(client)

  // the window closed or Stop: the run stops before its next step
  const alive = useRef(true)
  useEffect(() => () => void (alive.current = false), [])
  const stopped = useRef(false),
    skipTs = useRef(false) // Continue without Tailscale: its login is cut, the run goes on
  const keys = useRef<((d: string) => void) | null>(null) // the terminal's input
  const [routeErr, setRouteErr] = useState('')
  const [written, setWritten] = useState<{ raw: string; own: boolean } | null>(null) // the Host block as the run left it
  const step = async (k: string, fn: () => Promise<unknown>) => {
    if (done.current.has(k)) return
    if (!alive.current || stopped.current) throw new Error(t('prep.stopped'))
    mark(k, 'run')
    try {
      await fn()
      mark(k, 'ok')
    } catch (e) {
      mark(k, 'fail', msg(e))
      throw e
    }
  }
  // The tailnet name, if this machine reaches the host by it: the HostName moves there. A miss keeps the address.
  const route = async () => {
    let to = ''
    done.current.delete('route') // a retry of hn needs the name again
    try {
      await step('route', async () => {
        const n = (await client.tailnetName(alias)).name
        if (!n) throw new Error(t('prep.run.noTailnet'))
        const raw = put(await o.base(), 'hostname', n)
        if (!(await client.checkSsh({ raw }, () => {}))) throw new Error(t('prep.run.noRoute', { name: n }))
        to = raw
      })
    } catch (e) {
      if (stopped.current) throw e
      setRouteErr(msg(e))
      mark('hn', 'skip')
    }
    if (to) await step('hn', () => client.setSshHost(alias, to))
  }
  // again: a retry after a failed step, past the steps done
  const run = async (again = false) => {
    stopped.current = false
    skipTs.current = false
    newSession()
    if (again) setRows((rs) => retryRows(rs, done.current))
    else
      ((done.current = new Set()),
        setRows(
          plan({
            sys: p.sys,
            ts: p.P('tailscale'),
            add: !!add,
            rootStays: p.rootStays,
            kit: p.P('kit') ? p.kitName : null,
            mine: p.mine,
          }),
        ))
    setErr('')
    setEnded(false)
    const { created, wkey, keyFile, madeKey, workKey, items, needSudo, src } = p
    try {
      if (p.sys)
        await step('sys', async () => {
          // a new key for the work user, made on this machine once: a retry or a new run finds it made
          if (created && wkey === 'new' && madeKey.current?.file !== keyFile)
            madeKey.current = { file: keyFile, path: (await client.newSshKey(keyFile)).path }
          const key = created && wkey === 'new' ? madeKey.current!.path : workKey
          const { argv } = await client.prepArgv(o.target, {
            steps: skipTs.current ? p.sysParts.filter((x) => x !== 'tailscale') : p.sysParts,
            ...(created && { user: p.uname, key }),
            ...(p.P('sudo') && { sudo: p.sudo }),
            ...(p.P('tailscale') && {
              tsHostname: tsName(alias),
              ...(p.server.trim() && { loginServer: p.server.trim() }),
            }),
            ...(p.P('tailscale') && p.authKey.trim() && { authKey: p.authKey.trim() }),
            ...(p.sysPkg && { kit: { items: [...items], sudo: needSudo } }),
          })
          const code = await new Promise<number>((res) => ((exited.current = res), setTerm({ argv, n: Date.now() })))
          keep(noLink(live.current))
          // Tailscale runs last in the script: cut there, the steps before it are done
          if (code !== 0 && skipTs.current && !stopped.current) return mark('ts', 'skip')
          if (code !== 0) throw new Error(t('prep.run.sysFail', { code }))
        })
      if (add)
        await step('add', () =>
          add({
            ...(created && { user: p.uname, ...(workKey !== identity && { key: workKey }) }),
            ...(p.rootStays && { root: p.claude }),
          }),
        )
      else if (p.rootStays) await step('root', () => fixRoot(call, alias, p.claude))
      if (p.P('kit'))
        await step('kit', async () => {
          const f = await client.setupKit({ items: [...items], sudo: needSudo }, p.kitName)
          const up = await uploaded(call, src, { files: [{ name: 'kit', data: f.data }] })
          const k = await call(src, 'kit.put', {
            token: up.files![0]!.token,
            from: 'pack',
            hosts: [alias],
            own: !p.saveKit,
          })
          const r = await call(src, 'kit.review', { name: k.name })
          await call(src, 'kit.approve', { name: k.name, exec: r.to.exec })
        })
      for (const m of p.P('kit') ? p.mine : [])
        await step(`mine:${m}`, async () => {
          const k = (await call(src, 'kit.list', {})).kits.find((x) => x.name === m)
          if (!kitOn(k?.hosts, alias))
            await call(src, 'kit.assign', { name: m, hosts: [...(Array.isArray(k?.hosts) ? k.hosts : []), alias] })
        })
      if (p.P('tailscale') && skipTs.current) (mark('route', 'skip'), mark('hn', 'skip'))
      else if (p.P('tailscale')) await route()
    } catch (e) {
      setErr(stopped.current ? t('prep.stopped') : msg(e))
      setRows(cutRows)
      keep(cutMarks(live.current))
      setEnded(true)
      return
    }
    await finish()
    setEnded(true)
  }
  const finish = () => client.sshHost(alias).then(setWritten, () => setWritten(null))
  const reroute = async () => {
    stopped.current = false
    setRouteErr('')
    setEnded(false)
    try {
      await route()
      await finish()
    } catch (e) {
      setErr(msg(e))
    }
    setEnded(true)
  }
  const stop = () => ((stopped.current = true), keys.current?.('\x03'))
  const noTs = () => ((skipTs.current = true), keep(noLink(live.current)), keys.current?.('\x03'))

  // Step marks, a login link and a password prompt from the terminal's output (client/prep-run.ts)
  const onText = (s: string) => {
    const r = feed(live.current, s, Date.now())
    keep(r.s)
    for (const st of r.ts) mark('ts', st)
  }
  const newSession = () => keep(session())
  // After a failed run: back to the parts, the run's state gone (a step done stays done on the host).
  const again = () => (newSession(), setRows(null), setRouteErr(''), setTerm(null), setErr(''), setEnded(false))
  return { rows, term, err, ended, sess, routeErr, written, exited, keys, run, reroute, stop, noTs, again, onText }
}

// alias: the host's name; target: as the check's; base: the Host block that a HostName or User change rewrites. add:
// Add host's add, with the new user if the run made one; none: the host is added already.
export function PrepHost({
  client,
  alias,
  target,
  base,
  check,
  login,
  identity,
  add,
  close,
  back,
  toHost,
  toAgents,
  claude: claude0 = 'auto',
}: {
  client: WsClient
  alias: string
  target: { alias?: string; raw?: string }
  base: () => Promise<string>
  check: Checks
  login: string
  identity?: string
  // add: Add host's, with the work user the run made and its key (when not the login's), and a root login's pick
  add?: (o: { user?: string; key?: string; root?: RootFix }) => Promise<void>
  claude?: RootFix // a root login's pick so far (the check's)
  close: () => void
  back?: () => void
  toHost: () => void // the host's page in Settings
  toAgents: () => void // Settings › Agents, to sign in there
}) {
  const p = usePrepParts({ client, alias, check, login, identity, add: !!add, claude0 })
  const { rows, term, err, ended, sess, routeErr, written, exited, keys, run, reroute, stop, noTs, again, onText } =
    usePrepRun(
      client,
      { alias, target, base, identity, add },
      {
        P: p.P,
        sys: p.sys,
        sysParts: p.sysParts,
        sysPkg: p.sysPkg,
        rootStays: p.rootStays,
        created: p.created,
        uname: p.uname,
        wkey: p.wkey,
        keyFile: p.keyFile,
        madeKey: p.madeKey,
        workKey: p.workKey,
        sudo: p.sudo,
        server: p.server,
        authKey: p.authKey,
        claude: p.claude,
        items: p.items,
        needSudo: p.needSudo,
        kitName: p.kitName,
        mine: p.mine,
        saveKit: p.saveKit,
        src: p.src,
      },
    )
  const next = p.next
  // the check's ssh -G target: user@hostname
  const who = check.resolve?.hostname ? `${check.resolve.user ?? login}@${check.resolve.hostname}` : `${login}@${alias}`

  const glyph: Record<St, ReactNode> = { q: '○', run: <span className="spin" />, ok: '✓', fail: '✕', skip: '−' }
  const LI: Record<St, string> = { q: '', run: 'now', ok: 'ok', fail: 'bad', skip: 'warn' }
  const running = !!rows && !ended
  return (
    <Dialog
      className="add-host prep"
      aria-labelledby="prep-t"
      onClose={close}
    >
      <div className="dlg-head">
        <h3 id="prep-t">
          {rows ? t('prep.runTitle', { host: alias }) : add ? t('prep.addTitle') : t('prep.title')}
          <span className="grow" />
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </h3>
        <div className="dlg-row">
          <span className="dlg-src">
            {t('prep.src', { src: [who, check.platform?.detail].filter(Boolean).join(' · ') })}
          </span>
        </div>
      </div>
      <div className="prep-grid">
        <nav
          className="settings-nav"
          aria-label={t('prep.title')}
        >
          {rows ? (
            <>
              <div className="nav-group">{t('prep.runSteps')}</div>
              <div className="steps run-steps">
                {rows.map((r) => (
                  <div key={r.k}>
                    <div className={`step ${r.st === 'q' ? 'pending' : r.st}`}>
                      <span className="gl">{glyph[r.st]}</span>
                      <span
                        className="t trunc"
                        title={r.why ?? r.label}
                      >
                        {r.label}
                      </span>
                      <span className="ms">{r.ms !== undefined && timer(r.ms, false)}</span>
                    </div>
                    {r.k === 'sys'
                      && Object.entries(sess.marks).map(([k, st]) => (
                        <div
                          key={k}
                          className={`step sub ${st}`}
                        >
                          <span className="gl">{glyph[st]}</span>
                          <span className="t trunc">{MARKS[k] ? t(MARKS[k]) : k}</span>
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <button
                className="ghost nav-item"
                disabled
              >
                <span className="grow">{t('prep.check')}</span>
                <span className="ok">✓</span>
              </button>
              <div className="nav-group">{t('prep.parts')}</div>
              {PARTS.map((x) => (
                <div
                  key={x}
                  className={`part${p.P(x) ? '' : ' off'}`}
                >
                  <input
                    type="checkbox"
                    checked={p.P(x)}
                    aria-label={t(`prep.part.${x}`)}
                    onChange={(e) => p.setPart(x, e.target.checked)}
                  />
                  <button
                    className={`ghost nav-item${p.cur === x ? ' on' : ''}`}
                    disabled={!p.P(x)}
                    aria-current={p.cur === x ? 'step' : undefined}
                    onClick={() => p.setCur(x)}
                  >
                    {t(`prep.part.${x}`)}
                  </button>
                </div>
              ))}
              <p className="help pad">{t('prep.partsNote')}</p>
            </>
          )}
        </nav>
        <div className="prep-main">
          {rows ? (
            <>
              {!ended && <h4>{t('prep.runHead')}</h4>}
              {sess.ask && !ended && <div className="banner">{t('prep.passAsk', { prompt: sess.ask.trim() })}</div>}
              {sess.link && stOf(rows, 'sys') === 'run' && (
                <div className="fix warn">
                  <span className="hint">{t('prep.ts.linkHint')}</span>
                  {sess.linkAt !== null && (
                    <span className="hint">
                      {t('prep.ts.waits')} <Elapsed from={sess.linkAt} />
                    </span>
                  )}
                  <div className="cmd">
                    <code className="trunc">{sess.link}</code>
                    <button
                      className="sm"
                      onClick={() => links.host(sess.link, undefined)} // no duckdock host yet: browser or copy
                    >
                      {t('prep.ts.open')}
                    </button>
                  </div>
                  <div className="row-actions">
                    <button
                      className="sm ghost"
                      onClick={noTs}
                    >
                      {t('prep.ts.skip')}
                    </button>
                  </div>
                </div>
              )}
              {ended && !err && (
                <>
                  <div className="check">
                    <div className="check-head">
                      <b>{t(add ? 'prep.added' : 'prep.prepared')}</b>
                      <span className="grow" />
                      <span className="check-done ok">{t('prep.inList', { host: alias })}</span>
                    </div>
                  </div>
                  {written && (
                    <div className="hf">
                      <span className="lbl">
                        {t('prep.written', { file: written.own ? '~/.config/duckdock/ssh_config' : '~/.ssh/config' })}
                      </span>
                      <pre className="log">{written.raw}</pre>
                    </div>
                  )}
                </>
              )}
              {routeErr && ended && (
                <div className="banner warn">
                  <span className="grow">{routeErr}</span>
                  <button
                    className="sm"
                    onClick={() => void reroute()}
                  >
                    {t('prep.recheck')}
                  </button>
                </div>
              )}
              {err && <div className="banner warn">{err}</div>}
              {term && (
                <div className="dlg-term tall">
                  <Term
                    key={term.n}
                    client={client}
                    host="local"
                    argv={term.argv}
                    keys={keys}
                    active
                    onText={onText}
                    onExit={(code) => exited.current(code)}
                  />
                </div>
              )}
            </>
          ) : p.cur ? (
            partScreen(p, p.cur)
          ) : (
            <p className="help">{t('prep.none')}</p>
          )}
          {p.noAdmin && !rows && <div className="banner warn">{t('prep.noAdmin')}</div>}
        </div>
        <aside className="prep-side">
          <div className="sec">{t(!rows ? 'prep.what' : ended ? 'prep.whatDone' : 'prep.whatNow')}</div>
          <ul className="plan">
            {p.what.map(([w, k]) => {
              const st = rows ? stOf(rows, k) : 'q'
              return (
                <li
                  key={w}
                  className={LI[st] || undefined}
                >
                  <span className="g">{st === 'run' ? '●' : glyph[st]}</span>
                  <span>{w}</span>
                </li>
              )
            })}
          </ul>
          <div className="plan-foot">
            {rows ? (
              t('prep.foot.steps', { n: rows.filter((r) => r.st === 'ok').length, m: rows.length })
            ) : (
              <>
                {tn('prep.foot.items', (p.P('kit') ? p.kit.items.length : 0) + p.parts.size - (p.P('kit') ? 1 : 0))}
                {' · '}
                {p.passwords ? tn('prep.foot.passwords', p.passwords) : t('prep.foot.noPasswords')}
              </>
            )}
          </div>
          {p.P('kit') && p.preview && !rows && (
            <div className="toml">
              <span className="lbl">kit.toml</span>
              <pre className="log">{p.preview.toml}</pre>
              <span className="lbl">install.sh</span>
              <pre className="log">{p.preview.install ?? t('prep.kit.noScripts')}</pre>
              <small className="help">{t('prep.kit.assigned', { host: alias })}</small>
              <small className="help">{t('prep.kit.approveNote')}</small>
            </div>
          )}
        </aside>
      </div>
      <div className="actions">
        {!rows && back && (
          <button
            className="ghost"
            onClick={back}
          >
            {t('prep.back')}
          </button>
        )}
        {running && <span className="help">{t('prep.stopNote')}</span>}
        <span className="grow" />
        {!rows && next && <button onClick={() => p.setCur(next)}>{t('prep.next')}</button>}
        {running && (
          <button
            className="ghost"
            onClick={stop}
          >
            {t('prep.stop')}
          </button>
        )}
        {ended && err && (
          <button
            className="ghost"
            onClick={again}
          >
            {t('prep.again')}
          </button>
        )}
        {ended && err && <button onClick={() => void run(true)}>{t('prep.retry')}</button>}
        {ended && !err && <button onClick={toAgents}>{t('prep.toAgents')}</button>}
        {ended && !err ? (
          <button
            className="primary"
            onClick={toHost}
          >
            {t('prep.toHost')}
          </button>
        ) : rows ? (
          <button
            className="primary"
            disabled={running}
            onClick={close}
          >
            {running ? (
              <>
                <span className="spin" />
                {t('prep.running')}
              </>
            ) : (
              t('settings.close')
            )}
          </button>
        ) : (
          <button
            className="primary"
            disabled={p.bad}
            onClick={() => void run()}
          >
            {t(add ? 'prep.go' : 'prep.goAdded')}
          </button>
        )}
      </div>
      {p.file && (
        <KitImport
          client={client}
          src={p.src}
          file={p.file}
          close={() => p.setFile(null)}
          done={(name) => (p.setMine((s) => new Set([...s, name])), p.reloadLib())}
        />
      )}
    </Dialog>
  )
}
