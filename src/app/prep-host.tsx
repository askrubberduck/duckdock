/** @jsxImportSource react */
// Prepare server (Add host after its check; Settings › host › Advanced): the parts on the left, the chosen part in the
// middle, what will be done on the right; then the run with its terminal. One terminal session does the system parts
// (host-prep.sh: packages, a user, sudo, Tailscale; sudo asks its password once). Then the host is added, the setup
// kit is put, approved by "Prepare and add", and assigned to this host alone. With Tailscale the HostName moves to the
// tailnet name once this machine reaches the host by it.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { uploaded } from '../client/attach.ts'
import { kitSlug, kitSource } from '../client/kit-look.ts'
import { SETUP_GROUPS, type SetupId, setupKit } from '../client/setup-kit.ts'
import { msg } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { kitOn } from '../protocol.ts'
import { ADMIN_TEXT, CheckList, type Checks, formOf, put, rootLogin } from './hostform.tsx'
import { KitImport } from './kit-new.tsx'
import { useLoad } from './settings-kit.tsx'
import { Term } from './term.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

type WsClient = ReturnType<typeof createWsClient>
type Part = 'user' | 'sudo' | 'tailscale' | 'kit'
const PARTS: Part[] = ['user', 'sudo', 'tailscale', 'kit']
type St = 'q' | 'run' | 'ok' | 'fail' | 'skip'
type Row = { k: string; label: string; st: St; why?: string }
const GROUPS = Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][]
const DEFAULT: SetupId[] = ['claude', 'gh', 'tmux']
// The tailnet name host-prep.sh asks for: the alias in a hostname's letters.
const tsName = (alias: string) =>
  alias
    .replace(/[^A-Za-z0-9-]/g, '-')
    .replace(/^-+/, '')
    .slice(0, 63) || 'duckdock'
const MARK = /^@@duckdock (begin|end) (\w+)(?: (\d+))?\r?$/gm
const MARKS: Record<string, 'prep.mark.pkg' | 'prep.mark.user' | 'prep.mark.sudo' | 'prep.mark.tailscale'> = {
  pkg: 'prep.mark.pkg',
  user: 'prep.mark.user',
  sudo: 'prep.mark.sudo',
  tailscale: 'prep.mark.tailscale',
}
const URL_RE = /https:\/\/login\.tailscale\.com\/\S+|https:\/\/\S+\/register\/\S+/

// Settings › host › Advanced: the host is added already. A check first (its admin rights and login), then the window.
export function PrepAdded({ client, alias, close }: { client: WsClient; alias: string; close: () => void }) {
  const [c, setC] = useState<Checks>({})
  const [st, setSt] = useState<'run' | 'ok' | 'fail'>('run')
  const [key] = useLoad(() => client.sshHost(alias).then((h) => formOf(h.raw).key || undefined), [])
  useEffect(() => {
    const ac = new AbortController()
    client
      .checkSsh({ alias }, (x) => setC((c) => ({ ...c, [x.step]: x })), ac.signal)
      .then(
        (ok) => setSt(ok ? 'ok' : 'fail'),
        () => setSt('fail'),
      )
    return () => ac.abort()
  }, [])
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
      login={c.resolve?.detail?.split('@')[0] ?? ''}
      identity={key ?? undefined}
      close={close}
    />
  )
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
}: {
  client: WsClient
  alias: string
  target: { alias?: string; raw?: string }
  base: () => Promise<string>
  check: Checks
  login: string
  identity?: string
  add?: (user?: string) => Promise<void>
  close: () => void
  back?: () => void
}) {
  const root = rootLogin(check),
    admin = check.admin?.detail ?? 'none'
  const [parts, setParts] = useState(() => new Set<Part>(root ? ['user', 'sudo', 'kit'] : ['kit']))
  const [cur, setCur] = useState<Part | null>(root ? 'user' : 'kit')
  const [user, setUser] = useState<'create' | 'keep'>(root && add ? 'create' : 'keep')
  const [uname, setUname] = useState('duck')
  const [sudo, setSudo] = useState<'nopass' | 'pass' | 'keep'>(root ? 'nopass' : 'keep')
  const [server, setServer] = useState('')
  const [authKey, setAuthKey] = useState('')
  const [items, setItems] = useState(() => new Set<SetupId>(DEFAULT))
  const [kitName, setKitName] = useState(kitSlug(`${alias}-setup`))
  const [mine, setMine] = useState(() => new Set<string>())
  const [q, setQ] = useState('')
  const [file, setFile] = useState<{ name: string; data: string } | null>(null)
  const [preview, setPreview] = useState<{ toml: string; install: string | null } | null>(null)
  const [rows, setRows] = useState<Row[] | null>(null) // the run's; null: not started
  const [term, setTerm] = useState<string[] | null>(null)
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')
  const [ended, setEnded] = useState(false)
  const exited = useRef<(code: number) => void>(() => {})
  const src = kitSource() ?? 'local'
  const [lib, , reloadLib] = useLoad(() => client.call(src, 'kit.list', {}), [])
  const P = (p: Part) => parts.has(p)
  const created = P('user') && user === 'create' && !!add // a user made from Settings would go unused: Add host only
  const worker = created ? uname : login
  const needSudo = created || (P('sudo') && sudo !== 'keep')
  const kit = setupKit({ items: [...items], sudo: needSudo }, kitName)
  const unameBad = created && !/^[a-z_][a-z0-9_-]{0,31}$/.test(uname)
  // a name in the library already: kit.put would write over that kit and take it off its other hosts
  const kitTaken = P('kit') && !!lib?.kits.some((k) => k.name === kitName)
  const kitBad = P('kit') && (!kitName || kitSlug(kitName) !== kitName || kitTaken)
  const noAdmin = admin === 'none' && (P('user') || P('sudo') || P('tailscale'))
  // the user part keeps the login: nothing for the script to do
  const sysParts = (['user', 'sudo', 'tailscale'] as const).filter((p) => P(p) && (p !== 'user' || created))
  // no admin rights: the packages wait for the kit's own install, which says what to ask an admin for
  const sysPkg = P('kit') && admin !== 'none' && !!kit.manifest.tools?.pkg?.length
  const sys = sysParts.length > 0 || sysPkg
  const noKey = created && !identity

  useEffect(() => {
    if (!P('kit')) return
    let live = true
    client.setupKit({ items: [...items], sudo: needSudo }, kitName).then(
      (f) => live && setPreview(f),
      () => {},
    )
    return () => void (live = false)
  }, [[...items].join(), needSudo, kitName, P('kit')])

  const plan = (): Row[] =>
    [
      ...(sys ? [{ k: 'sys', label: t('prep.run.sys') }] : []),
      ...(add ? [{ k: 'add', label: t('prep.run.add') }] : []),
      ...(P('kit') ? [{ k: 'kit', label: t('prep.run.kit', { name: kitName }) }] : []),
      ...(P('kit') ? [...mine] : []).map((m) => ({ k: `mine:${m}`, label: t('prep.run.mine', { name: m }) })),
      ...(P('tailscale')
        ? [
            { k: 'route', label: t('prep.run.route') },
            { k: 'hn', label: t('prep.run.hostname') },
          ]
        : []),
    ].map((r) => ({ ...r, st: 'q' as St }))
  const mark = (k: string, st: St, why?: string) =>
    setRows((rs) => rs && rs.map((r) => (r.k === k ? { ...r, st, ...(why && { why }) } : r)))
  const call = client.call.bind(client)

  // the window closed: the run stops before its next step
  const alive = useRef(true)
  useEffect(() => () => void (alive.current = false), [])
  const run = async () => {
    setRows(plan())
    setErr('')
    const step = async (k: string, fn: () => Promise<unknown>) => {
      if (!alive.current) throw new Error('stopped')
      mark(k, 'run')
      try {
        await fn()
        mark(k, 'ok')
      } catch (e) {
        mark(k, 'fail', msg(e))
        throw e
      }
    }
    try {
      if (sys)
        await step('sys', async () => {
          const { argv } = await client.prepArgv(target, {
            steps: sysParts,
            ...(created && { user: uname, key: identity }),
            ...(P('sudo') && { sudo }),
            ...(P('tailscale') && { tsHostname: tsName(alias), ...(server.trim() && { loginServer: server.trim() }) }),
            ...(P('tailscale') && authKey.trim() && { authKey: authKey.trim() }),
            ...(sysPkg && { kit: { items: [...items], sudo: needSudo } }),
          })
          const code = await new Promise<number>((res) => ((exited.current = res), setTerm(argv)))
          if (code !== 0) throw new Error(t('prep.run.sysFail', { code }))
        })
      if (add) await step('add', () => add(created ? uname : undefined))
      if (P('kit'))
        await step('kit', async () => {
          const f = await client.setupKit({ items: [...items], sudo: needSudo }, kitName)
          const up = await uploaded(call, src, { files: [{ name: 'kit', data: f.data }] })
          const k = await call(src, 'kit.put', { token: up.files![0]!.token, from: 'pack', hosts: [alias] })
          const r = await call(src, 'kit.review', { name: k.name })
          await call(src, 'kit.approve', { name: k.name, exec: r.to.exec })
        })
      for (const m of P('kit') ? mine : [])
        await step(`mine:${m}`, async () => {
          const k = (await call(src, 'kit.list', {})).kits.find((x) => x.name === m)
          if (!kitOn(k?.hosts, alias))
            await call(src, 'kit.assign', { name: m, hosts: [...(Array.isArray(k?.hosts) ? k.hosts : []), alias] })
        })
      if (P('tailscale')) {
        let to = ''
        try {
          await step('route', async () => {
            const n = (await client.tailnetName(alias)).name
            if (!n) throw new Error(t('prep.run.noTailnet'))
            const raw = put(await base(), 'hostname', n)
            if (!(await client.checkSsh({ raw }, () => {}))) throw new Error(t('prep.run.noRoute', { name: n }))
            to = raw
          })
        } catch {
          mark('hn', 'skip')
        }
        if (to) await step('hn', () => client.setSshHost(alias, to))
      }
    } catch (e) {
      setErr(msg(e))
    }
    setEnded(true)
  }

  // Step marks and a Tailscale login link from the terminal's whole lines (a chunk may end mid-line: kept for the next).
  const buf = useRef('')
  const onText = (s: string) => {
    const text = (buf.current + s).slice(-4096),
      cut = text.lastIndexOf('\n') + 1
    buf.current = text.slice(cut)
    const lines = text.slice(0, cut)
    for (const m of lines.matchAll(MARK)) setStepMark(m[2]!, m[1] === 'begin' ? 'run' : m[3] === '0' ? 'ok' : 'fail')
    const u = URL_RE.exec(lines)?.[0]
    if (u) setLink(u)
  }
  // After a failed run: back to the parts, the run's state gone (a step done stays done on the host).
  const again = () => (
    setRows(null),
    setTerm(null),
    setMarks({}),
    setLink(''),
    setErr(''),
    setEnded(false),
    (buf.current = '')
  )
  const [marks, setMarks] = useState<Record<string, St>>({})
  const setStepMark = (k: string, st: St) => setMarks((m) => (m[k] === st ? m : { ...m, [k]: st }))

  const tog = <T,>(s: Set<T>, v: T) => {
    const n = new Set(s)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    return n
  }
  const setPart = (p: Part, on: boolean) => {
    setParts((s) => (on ? new Set([...s, p]) : new Set([...s].filter((x) => x !== p))))
    if (on) setCur(p)
    else if (cur === p) setCur(PARTS.find((x) => x !== p && parts.has(x)) ?? null)
  }

  const what = [
    ...(P('user') ? [created ? t('prep.do.userNew', { user: uname }) : t('prep.do.userKeep', { user: login })] : []),
    ...(P('sudo') ? [t(`prep.do.sudo.${sudo}`, { user: worker })] : []),
    ...(P('tailscale') ? [t(authKey.trim() ? 'prep.do.tsKey' : 'prep.do.tsLink')] : []),
    ...(add ? [t('prep.do.add')] : []),
    ...(P('kit') ? [t('prep.do.kit', { name: kitName, n: kit.items.length })] : []),
    ...(P('kit') ? [...mine] : []).map((m) => t('prep.do.mine', { name: m })),
    ...(P('tailscale') ? [t('prep.do.hostname')] : []),
  ]

  const radio = <V extends string>(name: string, cur: V, set: (v: V) => void, opts: [V, string, string][]) => (
    <div
      className="root-pick"
      role="radiogroup"
    >
      {opts.map(([o, b, d]) => (
        <label
          key={o}
          className={cur === o ? 'on' : undefined}
        >
          <input
            type="radio"
            name={name}
            checked={cur === o}
            onChange={() => set(o)}
          />
          <b>{b}</b>
          <span className="d">{d}</span>
        </label>
      ))}
    </div>
  )

  const hostdRow = (
    <label
      key="hostd"
      className="alias off"
    >
      <input
        type="checkbox"
        checked
        disabled
      />
      <span className="who">
        <span className="nm trunc">hostd</span>
        <span className="addr trunc">{t('prep.item.hostd')}</span>
      </span>
    </label>
  )
  const itemRow = (i: SetupId) => {
    const by = kit.why[i],
      na = i === 'antigravity' || (i === 'floorplan' && !items.has('claude'))
    const fixed = i === 'git' || (i === 'sudo' && needSudo) || !!by
    return (
      <label
        key={i}
        className={`alias${fixed || na ? ' off' : ''}`}
      >
        <input
          type="checkbox"
          checked={kit.items.includes(i) && !na}
          disabled={fixed || na}
          onChange={() => setItems((s) => tog(s, i))}
        />
        <span className="who">
          <span className="nm trunc">{i}</span>
          <span className="addr trunc">
            {i === 'floorplan' && na ? t('prep.kit.needsClaude') : t(`prep.item.${i}`)}
          </span>
        </span>
        <span className="tags">
          {by && <span className="badge">{t('prep.kit.for', { list: by.join(', ') })}</span>}
        </span>
      </label>
    )
  }

  const screens: Record<Part, () => ReactNode> = {
    user: () => (
      <>
        <h4>{t('prep.part.user')}</h4>
        {radio('u', user, setUser, [
          ...(add ? [['create', t('prep.user.create'), t('prep.user.createNote')] as ['create', string, string]] : []),
          ['keep', t('prep.user.keep'), t('prep.user.keepNote', { user: login })],
        ])}
        {created && (
          <div className="hf">
            <label htmlFor="prep-uname">{t('prep.user.name')}</label>
            <input
              id="prep-uname"
              className="mono"
              value={uname}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={unameBad || undefined}
              onChange={(e) => setUname(e.target.value.trim())}
            />
            <small className={unameBad ? 'err' : 'dim'}>
              {unameBad ? t('prep.user.nameBad') : t('prep.user.keyNote', { key: identity ?? '' })}
            </small>
          </div>
        )}
        {created && !identity && <div className="banner warn">{t('prep.user.noKey')}</div>}
      </>
    ),
    sudo: () => (
      <>
        <h4>{t('prep.sudo.title', { user: worker })}</h4>
        {radio('sd', sudo, setSudo, [
          ['nopass', t('prep.sudo.nopass'), t('prep.sudo.nopassNote')],
          ['pass', t('prep.sudo.pass'), t(created ? 'prep.sudo.passNoteNew' : 'prep.sudo.passNote', { user: worker })],
          // a new user in the sudo group with no password could never use sudo: keep is for the current one
          ...(created
            ? []
            : [
                [
                  'keep',
                  t('prep.sudo.keep'),
                  t('prep.sudo.keepNote', { found: t(ADMIN_TEXT[admin] ?? 'host.admin.none') }),
                ] as ['keep', string, string],
              ]),
        ])}
      </>
    ),
    tailscale: () => (
      <>
        <h4>{t('prep.part.tailscale')}</h4>
        <p className="help">{t('prep.ts.help')}</p>
        <div className="hf">
          <label htmlFor="prep-ls">
            {t('prep.ts.server')} <span className="req">{t('prep.optional')}</span>
          </label>
          <input
            id="prep-ls"
            className="mono"
            value={server}
            placeholder="https://headscale.example.com"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setServer(e.target.value)}
          />
          <small className="dim">{t('prep.ts.serverNote')}</small>
        </div>
        <div className="hf">
          <label htmlFor="prep-ak">
            {t('prep.ts.key')} <span className="req">{t('prep.optional')}</span>
          </label>
          <input
            id="prep-ak"
            type="password"
            className="mono"
            value={authKey}
            placeholder="tskey-auth-…"
            autoComplete="off"
            onChange={(e) => setAuthKey(e.target.value)}
          />
          <small className="dim">{t('prep.ts.keyNote')}</small>
        </div>
      </>
    ),
    kit: () => {
      const on = new Set(kit.items),
        ql = q.trim().toLowerCase()
      return (
        <>
          <h4>{t('prep.part.kit')}</h4>
          <p className="help">{t('prep.kit.help', { name: kitName })}</p>
          <div className="hf">
            <label htmlFor="prep-kn">{t('prep.kit.name')}</label>
            <input
              id="prep-kn"
              className="mono"
              value={kitName}
              spellCheck={false}
              aria-invalid={kitBad || undefined}
              onChange={(e) => setKitName(e.target.value.trim())}
            />
            <small className={kitBad ? 'err' : 'dim'}>
              {t(kitTaken ? 'prep.kit.nameTaken' : kitBad ? 'prep.kit.nameBad' : 'prep.kit.nameNote')}
            </small>
          </div>
          <div className="tools-bar">
            <div className="search-box">
              <input
                className="mono"
                value={q}
                placeholder={t('prep.kit.search')}
                aria-label={t('prep.kit.search')}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <label className="sm button">
              {t('prep.kit.import')}
              <input
                type="file"
                accept=".ddkit"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void f.arrayBuffer().then((b) => setFile({ name: f.name, data: new Uint8Array(b).toBase64() }))
                  e.target.value = ''
                }}
              />
            </label>
          </div>
          {GROUPS.map(([g, ids]) => {
            const shown = ids.filter((i) => !ql || i.includes(ql))
            if (!shown.length) return null
            return (
              <div
                key={g}
                className="grp"
              >
                <div className="grp-h">
                  {t(`prep.grp.${g}`)}
                  <span className="cnt">
                    {t('prep.kit.count', { n: ids.filter((i) => i === 'hostd' || on.has(i)).length, m: ids.length })}
                  </span>
                </div>
                <div className="alias-list">{shown.map((i) => (i === 'hostd' ? hostdRow : itemRow(i)))}</div>
              </div>
            )
          })}
          {!ql && (
            <div className="grp">
              <div className="grp-h">{t('prep.grp.mine')}</div>
              <div className="alias-list">
                {(lib?.kits ?? [])
                  .filter((k) => k.name !== kitName || kitTaken)
                  .map((k) => (
                    <label
                      key={k.name}
                      className="alias"
                    >
                      <input
                        type="checkbox"
                        checked={mine.has(k.name) || kitOn(k.hosts, alias)}
                        disabled={kitOn(k.hosts, alias)}
                        onChange={() => setMine((s) => tog(s, k.name))}
                      />
                      <span className="who">
                        <span className="nm trunc">{k.name}</span>
                        <span className="addr trunc">{k.title ?? k.description ?? ''}</span>
                      </span>
                    </label>
                  ))}
              </div>
            </div>
          )}
        </>
      )
    },
  }

  const glyph: Record<St, string> = { q: '○', run: '…', ok: '✓', fail: '✕', skip: '−' }
  const running = !!rows && !ended
  const bad = unameBad || kitBad || noAdmin || noKey || !parts.size
  return (
    <Dialog
      className="add-host prep"
      aria-labelledby="prep-t"
      onClose={close}
    >
      <div className="dlg-head">
        <h3 id="prep-t">
          {rows ? t('prep.runTitle', { host: alias }) : t('prep.title')}
          <span className="grow" />
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </h3>
        <div className="dlg-row">
          <span className="dlg-src">{t('prep.src', { login, host: alias })}</span>
        </div>
      </div>
      <div className="prep-grid">
        <nav
          className="settings-nav"
          aria-label={t('prep.title')}
        >
          {rows ? (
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
                  </div>
                  {r.k === 'sys'
                    && Object.entries(marks).map(([k, st]) => (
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
          ) : (
            <>
              <div className="nav-group">{t('prep.parts')}</div>
              {PARTS.map((p) => (
                <div
                  key={p}
                  className={`part${P(p) ? '' : ' off'}`}
                >
                  <input
                    type="checkbox"
                    checked={P(p)}
                    aria-label={t(`prep.part.${p}`)}
                    onChange={(e) => setPart(p, e.target.checked)}
                  />
                  <button
                    className={`nav-item${cur === p ? ' on' : ''}`}
                    disabled={!P(p)}
                    aria-current={cur === p ? 'step' : undefined}
                    onClick={() => setCur(p)}
                  >
                    {t(`prep.part.${p}`)}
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
              {link && !ended && (
                <div className="fix warn">
                  <span className="hint">{t('prep.ts.linkHint')}</span>
                  <div className="cmd">
                    <code className="trunc">{link}</code>
                    <button
                      className="sm"
                      onClick={() => void client.openUrl(link)}
                    >
                      {t('prep.ts.open')}
                    </button>
                  </div>
                </div>
              )}
              {ended && !err && <div className="banner">{t('prep.done', { host: alias })}</div>}
              {err && <div className="banner warn">{err}</div>}
              {term && (
                <div className="dlg-term tall">
                  <Term
                    client={client}
                    host="local"
                    argv={term}
                    active
                    onText={onText}
                    onExit={(code) => exited.current(code)}
                  />
                </div>
              )}
              {term && !ended && <span className="note">{t('prep.passNote')}</span>}
              {term && !ended && <span className="note">{t('prep.stopNote')}</span>}
            </>
          ) : cur ? (
            screens[cur]()
          ) : (
            <p className="help">{t('prep.none')}</p>
          )}
          {noAdmin && !rows && <div className="banner warn">{t('prep.noAdmin')}</div>}
        </div>
        <aside className="prep-side">
          <div className="sec">{t('prep.what')}</div>
          <ul className="plan">
            {what.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          {P('kit') && preview && (
            <div className="toml">
              <span className="lbl">kit.toml</span>
              <pre className="log">{preview.toml}</pre>
              {preview.install && (
                <>
                  <span className="lbl">install.sh</span>
                  <pre className="log">{preview.install}</pre>
                </>
              )}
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
        <span className="grow" />
        {ended && err && (
          <button
            className="ghost"
            onClick={again}
          >
            {t('prep.again')}
          </button>
        )}
        {rows ? (
          <button
            className="primary"
            disabled={running}
            onClick={close}
          >
            {running ? t('prep.running') : t('settings.close')}
          </button>
        ) : (
          <button
            className="primary"
            disabled={bad}
            onClick={() => void run()}
          >
            {t(add ? 'prep.go' : 'prep.goAdded')}
          </button>
        )}
      </div>
      {file && (
        <KitImport
          client={client}
          src={src}
          file={file}
          close={() => setFile(null)}
          done={(name) => (setMine((s) => new Set([...s, name])), reloadLib())}
        />
      )}
    </Dialog>
  )
}
