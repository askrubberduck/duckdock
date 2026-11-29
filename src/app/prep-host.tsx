/** @jsxImportSource react */
// Prepare server (Add host after its check; Settings › host › Advanced): the parts on the left, the chosen part in the
// middle, what will be done on the right; then the run with its terminal. One terminal session does the system parts
// (host-prep.sh: packages, a user, sudo, Tailscale; sudo asks its password once). Then the host is added, the setup
// kit is put, approved by "Prepare and add", and assigned to this host alone. With Tailscale the HostName moves to the
// tailnet name once this machine reaches the host by it.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { uploaded } from '../client/attach.ts'
import { kitSlug, kitSource } from '../client/kit-look.ts'
import { fixRoot, type RootFix } from '../client/rules-edit.ts'
import { readKitLib, useDomainValue } from '../client/scope.ts'
import { SETUP_GROUPS, SETUP_ITEMS, type SetupId, setupKit } from '../client/setup-kit.ts'
import { msg, timer } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'
import { t, tn } from '../i18n/index.ts'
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
type Row = { k: string; label: string; st: St; why?: string; at?: number; ms?: number } // at: its start; ms: its time
const GROUPS = Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][]
const DEFAULT: SetupId[] = ['claude', 'gh', 'tmux']
// the items with a row of their own: a dep among them shows there, not as a + badge
const ROWS = new Set<string>(GROUPS.flatMap(([, ids]) => ids))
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
// A password prompt that waits on the terminal's last line: sudo's, passwd's (an external tool's text)
const PASS_RE = /(\[sudo\] password(?: for [^:\n]+)?|(?:New|Retype new|Current) password|Password):\s*$/i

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
      login={c.resolve?.detail?.split('@')[0] ?? ''}
      identity={key ?? undefined}
      close={close}
      toHost={close} // its page is under the window
      toAgents={() => (close(), toAgents())}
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
  const root = rootLogin(check),
    admin = check.admin?.detail ?? 'none'
  const [parts, setParts] = useState(() => new Set<Part>(root ? ['user', 'sudo', 'kit'] : ['kit']))
  const [cur, setCur] = useState<Part | null>(root ? 'user' : 'kit')
  const [user, setUser] = useState<'create' | 'keep'>(root && add ? 'create' : 'keep')
  const [uname, setUname] = useState('duck')
  const [wkey, setWkey] = useState<string>('same') // the work user's key: same (the login's), a path, or new
  const [wkeyFile, setWkeyFile] = useState<string | null>(null) // a new key's file name; null: follows the names
  const [claude, setClaude] = useState<RootFix>(claude0) // a root login that stays: how Claude runs there
  const [keyList] = useLoad(() => client.sshKeys(), [])
  const madeKey = useRef<{ file: string; path: string } | null>(null) // the new key this window made
  const [sudo, setSudo] = useState<'nopass' | 'pass' | 'keep'>(root ? 'nopass' : 'keep')
  const [server, setServer] = useState('')
  const [authKey, setAuthKey] = useState('')
  const [items, setItems] = useState(() => new Set<SetupId>(DEFAULT))
  const [kitName, setKitName] = useState(kitSlug(`${alias}-setup`))
  const [mine, setMine] = useState(() => new Set<string>())
  const [saveKit, setSaveKit] = useState(false) // the setup kit for other hosts too; off: this host's own
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(() => new Set<string>(['req', 'agents', 'dd', 'mine']))
  const [file, setFile] = useState<{ name: string; data: string } | null>(null)
  const [preview, setPreview] = useState<{ toml: string; install: string | null } | null>(null)
  const [rows, setRows] = useState<Row[] | null>(null) // the run's; null: not started
  const [term, setTerm] = useState<{ argv: string[]; n: number } | null>(null) // n: a new session on a retry
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')
  const [ended, setEnded] = useState(false)
  const exited = useRef<(code: number) => void>(() => {})
  const src = kitSource() ?? 'local'
  // the library, kept by the hosts domain (client/scope.ts); read as the wizard opens and after an import
  const reloadLib = () =>
    readKitLib(client.call, src).then(
      () => {},
      () => {},
    )
  useEffect(() => void reloadLib(), [])
  const lib = useDomainValue('hosts', (s) => s.by[src]?.kitLib ?? null)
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
  const keyFile = wkeyFile ?? `${alias}-${uname}_ed25519`
  const keyFileBad =
    created
    && wkey === 'new'
    && madeKey.current?.file !== keyFile // the one this window made is no clash
    && (!/^[A-Za-z0-9._-]+$/.test(keyFile) || !!keyList?.some((k) => k.path.endsWith(`/${keyFile}`)))
  // the key that goes into the new user's authorized_keys, and into the Host block when not the login's
  const workKey = wkey === 'same' ? identity : wkey === 'new' ? `~/.ssh/${keyFile}` : wkey
  const noKey = created && !workKey
  const rootStays = root && !created // a root login that stays: Claude's mode there
  // the terminal asks for passwords: sudo's of a login that has one, and a new user's own
  const passwords = (sys && admin === 'pass' ? 1 : 0) + (created && P('sudo') && sudo === 'pass' ? 1 : 0)
  const order = PARTS.filter(P),
    next = cur && order[order.indexOf(cur) + 1]
  // the check's ssh -G target without its port: user@hostname
  const who = check.resolve?.detail?.replace(/:\d+(?: via .+)?$/, '') ?? `${login}@${alias}`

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
      ...(P('tailscale') ? [{ k: 'ts', label: t('prep.mark.tailscale') }] : []),
      ...(add ? [{ k: 'add', label: t('prep.run.add') }] : []),
      ...(!add && rootStays ? [{ k: 'root', label: t('prep.run.root') }] : []),
      ...(P('kit') ? [{ k: 'kit', label: t('prep.run.kit', { name: kitName }) }] : []),
      ...(P('kit') ? [...mine] : []).map((m) => ({ k: `mine:${m}`, label: t('prep.run.mine', { name: m }) })),
      ...(P('tailscale')
        ? [
            { k: 'route', label: t('prep.run.route') },
            { k: 'hn', label: t('prep.run.hostname') },
          ]
        : []),
    ].map((r) => ({ ...r, st: 'q' as St }))
  const mark = (k: string, st: St, why?: string) => {
    if (st === 'ok') done.current.add(k)
    const now = Date.now()
    setRows(
      (rs) =>
        rs
        && rs.map((r) =>
          r.k !== k
            ? r
            : st === 'run'
              ? { ...r, st, at: now, ms: undefined, why: undefined }
              : { ...r, st, ...(why && { why }), ...(r.at && st !== 'skip' && { ms: now - r.at }) },
        ),
    )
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
        const raw = put(await base(), 'hostname', n)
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
    if (again) setRows((rs) => rs && rs.map((r) => (done.current.has(r.k) ? r : { ...r, st: 'q', why: undefined })))
    else ((done.current = new Set()), setRows(plan()))
    setErr('')
    setEnded(false)
    try {
      if (sys)
        await step('sys', async () => {
          // a new key for the work user, made on this machine once: a retry or a new run finds it made
          if (created && wkey === 'new' && madeKey.current?.file !== keyFile)
            madeKey.current = { file: keyFile, path: (await client.newSshKey(keyFile)).path }
          const key = created && wkey === 'new' ? madeKey.current!.path : workKey
          const { argv } = await client.prepArgv(target, {
            steps: skipTs.current ? sysParts.filter((p) => p !== 'tailscale') : sysParts,
            ...(created && { user: uname, key }),
            ...(P('sudo') && { sudo }),
            ...(P('tailscale') && { tsHostname: tsName(alias), ...(server.trim() && { loginServer: server.trim() }) }),
            ...(P('tailscale') && authKey.trim() && { authKey: authKey.trim() }),
            ...(sysPkg && { kit: { items: [...items], sudo: needSudo } }),
          })
          const code = await new Promise<number>((res) => ((exited.current = res), setTerm({ argv, n: Date.now() })))
          setLink('')
          // Tailscale runs last in the script: cut there, the steps before it are done
          if (code !== 0 && skipTs.current && !stopped.current) return mark('ts', 'skip')
          if (code !== 0) throw new Error(t('prep.run.sysFail', { code }))
        })
      if (add)
        await step('add', () =>
          add({
            ...(created && { user: uname, ...(workKey !== identity && { key: workKey }) }),
            ...(rootStays && { root: claude }),
          }),
        )
      else if (rootStays) await step('root', () => fixRoot(call, alias, claude))
      if (P('kit'))
        await step('kit', async () => {
          const f = await client.setupKit({ items: [...items], sudo: needSudo }, kitName)
          const up = await uploaded(call, src, { files: [{ name: 'kit', data: f.data }] })
          const k = await call(src, 'kit.put', {
            token: up.files![0]!.token,
            from: 'pack',
            hosts: [alias],
            own: !saveKit,
          })
          const r = await call(src, 'kit.review', { name: k.name })
          await call(src, 'kit.approve', { name: k.name, exec: r.to.exec })
        })
      for (const m of P('kit') ? mine : [])
        await step(`mine:${m}`, async () => {
          const k = (await call(src, 'kit.list', {})).kits.find((x) => x.name === m)
          if (!kitOn(k?.hosts, alias))
            await call(src, 'kit.assign', { name: m, hosts: [...(Array.isArray(k?.hosts) ? k.hosts : []), alias] })
        })
      if (P('tailscale') && skipTs.current) (mark('route', 'skip'), mark('hn', 'skip'))
      else if (P('tailscale')) await route()
    } catch (e) {
      setErr(stopped.current ? t('prep.stopped') : msg(e))
      // a step cut mid-way (a ^C in the script) sends no end mark
      setRows((rs) => rs && rs.map((r) => (r.st === 'run' ? { ...r, st: 'fail' } : r)))
      setMarks((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === 'run' ? 'fail' : v])))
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
  const noTs = () => ((skipTs.current = true), setLink(''), keys.current?.('\x03'))

  // Step marks and a Tailscale login link from the terminal's whole lines (a chunk may end mid-line: kept for the next).
  const buf = useRef('')
  const onText = (s: string) => {
    const text = (buf.current + s).slice(-4096),
      cut = text.lastIndexOf('\n') + 1
    buf.current = text.slice(cut)
    const lines = text.slice(0, cut)
    for (const m of lines.matchAll(MARK)) {
      const st: St = m[1] === 'begin' ? 'run' : m[3] === '0' ? 'ok' : 'fail'
      if (m[2] === 'tailscale') mark('ts', st)
      else setStepMark(m[2]!, st)
    }
    const u = URL_RE.exec(lines)?.[0]
    if (u) setLink(u)
    // a prompt waits on the open line; any line after it answered it
    const pw = PASS_RE.exec(buf.current)?.[1]
    if (pw || cut) setAsk(pw ?? '')
  }
  // After a failed run: back to the parts, the run's state gone (a step done stays done on the host).
  // a terminal session's own state: its marks, prompt, link and open line
  const newSession = () => (setMarks({}), setAsk(''), setLink(''), (buf.current = ''))
  const again = () => (newSession(), setRows(null), setRouteErr(''), setTerm(null), setErr(''), setEnded(false))
  const [marks, setMarks] = useState<Record<string, St>>({})
  const [ask, setAsk] = useState('') // the password prompt the terminal waits on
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

  // each line with the run's step that does it
  const what: [string, string][] = [
    ...(P('user')
      ? [[created ? t('prep.do.userNew', { user: uname }) : t('prep.do.userKeep', { user: login }), 'sys']]
      : []),
    ...(created
      ? [
          [
            wkey === 'new'
              ? t('prep.do.keyNew', { user: uname })
              : t('prep.do.keyAdd', { key: (workKey ?? '').replace(/^.*\//, '') }),
            'sys',
          ],
        ]
      : []),
    ...(rootStays ? [[t(`prep.do.root.${claude}`), add ? 'add' : 'root']] : []),
    ...(P('sudo') ? [[t(`prep.do.sudo.${sudo}`, { user: worker }), 'sys']] : []),
    ...(P('tailscale') ? [[t(authKey.trim() ? 'prep.do.tsKey' : 'prep.do.tsLink'), 'ts']] : []),
    ...(add ? [[t('prep.do.add'), 'add']] : []),
    ...(P('kit') ? [[t('prep.do.kit', { name: kitName, n: kit.items.length }), 'kit']] : []),
    ...(P('kit') && saveKit ? [[t('prep.do.save', { name: kitName }), 'kit']] : []),
    ...(P('kit') ? [...mine] : []).map((m) => [t('prep.do.mine', { name: m }), `mine:${m}`]),
    ...(P('tailscale') ? [[t('prep.do.hostname'), 'hn']] : []),
  ] as [string, string][]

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

  const howBadge = (how: string) => <span className="badge how">{how}</span>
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
        <span className="addr">{t('prep.item.hostd')}</span>
      </span>
      <span className="tags">
        <span className="badge">{t('prep.req')}</span>
        {howBadge(t('prep.how.mac'))}
      </span>
    </label>
  )
  const itemRow = (i: SetupId) => {
    const by = kit.why[i],
      x: { how: (typeof SETUP_ITEMS)[SetupId]['how']; deps?: readonly string[] } = SETUP_ITEMS[i],
      na = i === 'antigravity' || (i === 'floorplan' && !items.has('claude'))
    const req = i === 'git' || (i === 'sudo' && needSudo)
    const fixed = req || !!by
    const on = kit.items.includes(i) && !na
    return (
      <label
        key={i}
        className={`alias${fixed || na ? ' off' : ''}${na ? ' na' : ''}`}
      >
        <input
          type="checkbox"
          checked={on}
          disabled={fixed || na}
          onChange={() => setItems((s) => tog(s, i))}
        />
        <span className="who">
          <span className="nm trunc">{i}</span>
          <span className="addr">
            {i === 'floorplan' && na ? t('prep.kit.needsClaude') : t(`prep.item.${i}`)}
            {i === 'docker' && <span className="w"> {t('prep.item.dockerRisk')}</span>}
          </span>
        </span>
        <span className="tags">
          {req && <span className="badge">{t('prep.req')}</span>}
          {by && <span className="badge">{t('prep.kit.for', { list: by.join(', ') })}</span>}
          {on && x.deps?.some((d) => !ROWS.has(d)) && (
            <span className="badge">+ {x.deps.filter((d) => !ROWS.has(d)).join(', ')}</span>
          )}
          {howBadge(t(`prep.how.${x.how}`))}
        </span>
      </label>
    )
  }

  // a group of rows, folded unless open or a search is on
  const group = (id: string, name: string, n: number, m: number, children: ReactNode) => {
    const shown = open.has(id) || !!q.trim()
    return (
      <div
        key={id}
        className="grp"
      >
        <button
          type="button"
          className="grp-h"
          aria-expanded={shown}
          disabled={!!q.trim()} // a search opens every group
          onClick={() => setOpen((s) => tog(s, id))}
        >
          <span className="chev">›</span>
          {name}
          <span className="cnt">{t('prep.kit.count', { n, m })}</span>
        </button>
        {shown && <div className="alias-list">{children}</div>}
      </div>
    )
  }

  const screens: Record<Part, () => ReactNode> = {
    user: () => (
      <>
        <h4>{t('prep.part.user')}</h4>
        <span className="dim small">{t('prep.user.who')}</span>
        <div
          className="root-pick"
          role="radiogroup"
        >
          {add && (
            <label className={user === 'create' ? 'on' : undefined}>
              <input
                type="radio"
                name="u"
                checked={user === 'create'}
                onChange={() => setUser('create')}
              />
              <b>{t('prep.user.create')}</b>
              <span className="d">{t('prep.user.createNote')}</span>
              <span className="hf">
                <input
                  id="prep-uname"
                  className="mono"
                  value={uname}
                  aria-label={t('prep.user.name')}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={!created}
                  aria-invalid={unameBad || undefined}
                  onChange={(e) => setUname(e.target.value.trim())}
                />
              </span>
            </label>
          )}
          <label className={user === 'keep' ? 'on' : undefined}>
            <input
              type="radio"
              name="u"
              checked={user === 'keep'}
              onChange={() => setUser('keep')}
            />
            <b>{t('prep.user.keep')}</b>
            <span className="d">{t('prep.user.keepNote', { user: login })}</span>
          </label>
        </div>
        {created && unameBad && <small className="err">{t('prep.user.nameBad')}</small>}
        {rootStays && (
          <div className="fix warn">
            <span className="hint">{t('prep.user.rootHint')}</span>
            {radio('cm', claude, setClaude, [
              ['auto', t('host.root.auto'), t('host.root.autoNote')],
              ['bypass', t('host.root.bypass'), t('host.root.bypassNote')],
            ])}
          </div>
        )}
        {created && (
          <div className="hf">
            <label htmlFor="prep-wkey">{t('prep.user.key')}</label>
            <select
              id="prep-wkey"
              className="mono"
              value={wkey}
              onChange={(e) => setWkey(e.target.value)}
            >
              <option value="same">{t('prep.user.keySame', { key: identity ?? '—' })}</option>
              {(keyList ?? [])
                .filter((k) => k.path !== identity)
                .map((k) => (
                  <option
                    key={k.path}
                    value={k.path}
                  >
                    {k.path}
                  </option>
                ))}
              <option value="new">{t('prep.user.keyNew', { path: `~/.ssh/${keyFile}` })}</option>
            </select>
            <small className="dim">{t('prep.user.keyNote')}</small>
          </div>
        )}
        {created && wkey === 'new' && (
          <div className="hf">
            <label htmlFor="prep-wkf">{t('prep.user.keyFile')}</label>
            <input
              id="prep-wkf"
              className="mono"
              value={keyFile}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={keyFileBad || undefined}
              onChange={(e) => setWkeyFile(e.target.value.trim())}
            />
            <small className={keyFileBad ? 'err' : 'dim'}>
              {t(keyFileBad ? 'prep.user.keyFileBad' : 'prep.user.keyFileNote')}
            </small>
          </div>
        )}
        {noKey && <div className="banner warn">{t('prep.user.noKey')}</div>}
      </>
    ),
    sudo: () => (
      <>
        <h4>{t('prep.sudo.title', { user: worker })}</h4>
        {radio('sd', sudo, setSudo, [
          ['nopass', t('prep.sudo.nopass'), t('prep.sudo.nopassNote')],
          [
            'pass',
            t('prep.sudo.pass'),
            created ? t('prep.sudo.passNoteNew', { user: worker }) : t('prep.sudo.passNote'),
          ],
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
      // the library's kits, but another host's own
      const offered = (lib?.kits ?? []).filter((k) => !k.own || kitOn(k.hosts, alias))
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
              {t(kitTaken ? 'prep.kit.nameTaken' : kitBad ? 'prep.kit.nameBad' : 'prep.kit.nameHint')}
            </small>
          </div>
          <div className="hf">
            <label className="chk">
              <input
                type="checkbox"
                checked={saveKit}
                onChange={(e) => setSaveKit(e.target.checked)}
              />
              <span>{t('prep.kit.save')}</span>
            </label>
            <small className="dim">{t(saveKit ? 'prep.kit.saveOn' : 'prep.kit.saveOff')}</small>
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
            return group(
              g,
              t(`prep.grp.${g}`),
              ids.filter((i) => i === 'hostd' || on.has(i)).length,
              ids.length,
              shown.map((i) => (i === 'hostd' ? hostdRow : itemRow(i))),
            )
          })}
          {!ql
            && group(
              'mine',
              t('prep.grp.mine'),
              offered.filter((k) => mine.has(k.name) || kitOn(k.hosts, alias)).length,
              offered.length,
              <>
                {offered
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
                        <span className="addr">{k.title ?? k.description ?? ''}</span>
                      </span>
                      <span className="tags">{howBadge(t('prep.mine.badge'))}</span>
                    </label>
                  ))}
                <div className="alias-sub">
                  <small className="dim">{t('prep.mine.note')}</small>
                </div>
              </>,
            )}
        </>
      )
    },
  }

  const glyph: Record<St, ReactNode> = { q: '○', run: <span className="spin" />, ok: '✓', fail: '✕', skip: '−' }
  const LI: Record<St, string> = { q: '', run: 'now', ok: 'ok', fail: 'bad', skip: 'warn' }
  const stOf = (k: string): St => (!rows ? 'q' : (rows.find((r) => r.k === k)?.st ?? 'ok')) // no row: nothing to do
  const running = !!rows && !ended
  const bad = unameBad || kitBad || noAdmin || noKey || keyFileBad || !parts.size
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
                    className={`ghost nav-item${cur === p ? ' on' : ''}`}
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
              {!ended && <h4>{t('prep.runHead')}</h4>}
              {ask && !ended && <div className="banner">{t('prep.passAsk', { prompt: ask.trim() })}</div>}
              {link && stOf('sys') === 'run' && (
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
          ) : cur ? (
            screens[cur]()
          ) : (
            <p className="help">{t('prep.none')}</p>
          )}
          {noAdmin && !rows && <div className="banner warn">{t('prep.noAdmin')}</div>}
        </div>
        <aside className="prep-side">
          <div className="sec">{t(!rows ? 'prep.what' : ended ? 'prep.whatDone' : 'prep.whatNow')}</div>
          <ul className="plan">
            {what.map(([w, k]) => {
              const st = rows ? stOf(k) : 'q'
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
                {tn('prep.foot.items', (P('kit') ? kit.items.length : 0) + parts.size - (P('kit') ? 1 : 0))}
                {' · '}
                {tn('prep.foot.passwords', passwords)}
              </>
            )}
          </div>
          {P('kit') && preview && !rows && (
            <div className="toml">
              <span className="lbl">kit.toml</span>
              <pre className="log">{preview.toml}</pre>
              <span className="lbl">install.sh</span>
              <pre className="log">{preview.install ?? t('prep.kit.noScripts')}</pre>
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
        {!rows && next && <button onClick={() => setCur(next)}>{t('prep.next')}</button>}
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
