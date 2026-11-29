/** @jsxImportSource react */
// Prepare server's parts (prep-host.tsx): the picks of each part, what they make the run do, and each part's screen.
// The screens are render functions: the window calls them in its own render.
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { prepPrompts, prepSteps } from '../client/host-prep.ts'
import { kitSlug, kitSource, kitToolsLine } from '../client/kit-look.ts'
import type { RootFix } from '../client/rules-edit.ts'
import { readKitLib, useDomainValue } from '../client/scope.ts'
import { dropped, SETUP_GROUPS, SETUP_ITEMS, type SetupId, setupIn, setupKit } from '../client/setup-kit.ts'
import type { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { kitOn } from '../protocol.ts'
import { ADMIN_TEXT, type Checks, rootLogin } from './hostform.tsx'
import { useLoad } from './settings-kit.tsx'

type WsClient = ReturnType<typeof createWsClient>
export type Part = 'user' | 'sudo' | 'tailscale' | 'kit'
export const PARTS: Part[] = ['user', 'sudo', 'tailscale', 'kit']
const GROUPS = Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][]
const DEFAULT: SetupId[] = ['claude', 'gh', 'tmux']
// the items with a row of their own: a dep among them shows there, not as a + badge
const ROWS = new Set<string>(GROUPS.flatMap(([, ids]) => ids))

const tog = <T,>(s: Set<T>, v: T) => {
  const n = new Set(s)
  if (n.has(v)) n.delete(v)
  else n.add(v)
  return n
}

// The parts' picks and what follows from them. add: Add host's (the host is not added yet); claude0: a root login's
// pick so far (the check's).
export function usePrepParts({
  client,
  alias,
  check,
  login,
  identity,
  add,
  claude0,
}: {
  client: WsClient
  alias: string
  check: Checks
  login: string
  identity?: string
  add: boolean
  claude0: RootFix
}) {
  const root = rootLogin(check),
    admin = check.admin?.admin ?? 'none'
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
  const src = kitSource() ?? 'local'
  // the library, kept by the hosts domain (client/scope.ts); read as the wizard opens and after an import
  const reloadLib = () =>
    readKitLib(client.call, src).then(
      () => {},
      () => {},
    )
  useEffect(() => void reloadLib(), [])
  const lib = useDomainValue('hosts', (s) => s.by[src]?.reads.kitLib?.v ?? null)
  const P = (p: Part) => parts.has(p)
  const created = P('user') && user === 'create' && add // a user made from Settings would go unused: Add host only
  const worker = created ? uname : login
  const needSudo = created || (P('sudo') && sudo !== 'keep')
  const kit = setupKit({ items: [...items], sudo: needSudo }, kitName)
  const unameBad = created && !/^[a-z_][a-z0-9_-]{0,31}$/.test(uname)
  // a name in the library already: kit.put would write over that kit and take it off its other hosts
  const kitTaken = P('kit') && !!lib?.kits.some((k) => k.name === kitName)
  const kitBad = P('kit') && (!kitName || kitSlug(kitName) !== kitName || kitTaken)
  const noAdmin = admin === 'none' && (P('user') || P('sudo') || P('tailscale'))
  // the user part keeps the login, sudo keep: nothing for the script to do
  const sysParts = prepSteps({
    steps: (['user', 'sudo', 'tailscale'] as const).filter((p) => P(p) && (p !== 'user' || created)),
    sudo,
  })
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
  // the passwords that the terminal may ask (serve adds the step pkg for the kit's packages)
  const ask = prepPrompts(
    { steps: [...(sysPkg ? (['pkg'] as const) : []), ...sysParts], sudo, ...(created && { user: uname }) },
    login,
    root,
  )
  const passwords = (ask.sudo ? 1 : 0) + (ask.passwd ? 1 : 0)
  const order = PARTS.filter(P),
    next = cur && order[order.indexOf(cur) + 1]

  useEffect(() => {
    if (!P('kit')) return
    let live = true
    client.setupKit({ items: [...items], sudo: needSudo }, kitName).then(
      (f) => live && setPreview(f),
      () => {},
    )
    return () => void (live = false)
  }, [[...items].join(), needSudo, kitName, P('kit')])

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

  const bad = unameBad || kitBad || noAdmin || noKey || keyFileBad || !parts.size
  return {
    alias,
    login,
    identity,
    add,
    admin,
    parts,
    P,
    setPart,
    cur,
    setCur,
    next,
    user,
    setUser,
    uname,
    setUname,
    unameBad,
    created,
    worker,
    wkey,
    setWkey,
    keyList,
    keyFile,
    setWkeyFile,
    keyFileBad,
    madeKey,
    workKey,
    noKey,
    claude,
    setClaude,
    rootStays,
    sudo,
    setSudo,
    needSudo,
    server,
    setServer,
    authKey,
    setAuthKey,
    items,
    setItems,
    kit,
    kitName,
    setKitName,
    kitTaken,
    kitBad,
    saveKit,
    setSaveKit,
    mine,
    setMine,
    q,
    setQ,
    open,
    setOpen,
    file,
    setFile,
    preview,
    src,
    lib,
    reloadLib,
    noAdmin,
    sysParts,
    sysPkg,
    sys,
    passwords,
    what,
    bad,
  }
}
export type Parts = ReturnType<typeof usePrepParts>

// what each part's screen reads of the parts
type RowIn = Pick<Parts, 'items' | 'kit' | 'needSudo' | 'setItems'>

type GroupIn = Pick<Parts, 'open' | 'q' | 'setOpen'>

type UserIn = Pick<
  Parts,
  | 'add'
  | 'user'
  | 'setUser'
  | 'uname'
  | 'setUname'
  | 'unameBad'
  | 'created'
  | 'login'
  | 'rootStays'
  | 'claude'
  | 'setClaude'
  | 'wkey'
  | 'setWkey'
  | 'identity'
  | 'keyList'
  | 'keyFile'
  | 'setWkeyFile'
  | 'keyFileBad'
  | 'noKey'
>

type SudoIn = Pick<Parts, 'worker' | 'sudo' | 'setSudo' | 'created' | 'admin'>

type TsIn = Pick<Parts, 'server' | 'setServer' | 'authKey' | 'setAuthKey'>

type KitIn = Pick<
  Parts,
  | 'alias'
  | 'lib'
  | 'kit'
  | 'kitName'
  | 'setKitName'
  | 'kitBad'
  | 'kitTaken'
  | 'saveKit'
  | 'setSaveKit'
  | 'mine'
  | 'setMine'
  | 'setFile'
  | 'q'
  | 'setQ'
  | 'open'
  | 'setOpen'
  | 'items'
  | 'needSudo'
  | 'setItems'
>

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
const hostdRow = () => (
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
// from: the checked library kits that bring it
const itemRow = (p: RowIn, i: SetupId, from: string[] | undefined) => {
  const by = p.kit.why[i],
    x: { how: (typeof SETUP_ITEMS)[SetupId]['how']; deps?: readonly string[] } = SETUP_ITEMS[i],
    na = dropped(i, p.items)
  const req = i === 'git' || (i === 'sudo' && p.needSudo)
  const fixed = req || !!by
  const on = p.kit.items.includes(i) && !na
  return (
    <label
      key={i}
      className={`alias${fixed || na ? ' off' : ''}${na ? ' na' : ''}`}
    >
      <input
        type="checkbox"
        checked={on}
        disabled={fixed || na}
        onChange={() => p.setItems((s) => tog(s, i))}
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
        {from && <span className="badge">{t('prep.kit.from', { kit: from.join(', ') })}</span>}
        {on && x.deps?.some((d) => !ROWS.has(d)) && (
          <span className="badge">+ {x.deps.filter((d) => !ROWS.has(d)).join(', ')}</span>
        )}
        {howBadge(t(`prep.how.${x.how}`))}
      </span>
    </label>
  )
}

// a group of rows, folded unless open or a search is on
function Group({
  p,
  id,
  name,
  n,
  m,
  children,
}: {
  p: GroupIn
  id: string
  name: string
  n: number
  m: number
  children: ReactNode
}) {
  const shown = p.open.has(id) || !!p.q.trim()
  const body = useId()
  return (
    <div className="grp">
      <button
        type="button"
        className="grp-h"
        aria-expanded={shown}
        aria-controls={shown ? body : undefined}
        disabled={!!p.q.trim()} // a search opens every group
        onClick={() => p.setOpen((s) => tog(s, id))}
      >
        <span className="chev">›</span>
        {name}
        <span className="cnt">{t('prep.kit.count', { n, m })}</span>
      </button>
      {shown && (
        <div
          className="alias-list"
          id={body}
        >
          {children}
        </div>
      )}
    </div>
  )
}

const userScreen = (p: UserIn) => (
  <>
    <h4>{t('prep.part.user')}</h4>
    <span className="dim small">{t('prep.user.who')}</span>
    <div
      className="root-pick"
      role="radiogroup"
    >
      {p.add && (
        <label className={p.user === 'create' ? 'on' : undefined}>
          <input
            type="radio"
            name="u"
            checked={p.user === 'create'}
            onChange={() => p.setUser('create')}
          />
          <b>{t('prep.user.create')}</b>
          <span className="d">{t('prep.user.createNote')}</span>
          <span className="hf">
            <input
              id="prep-uname"
              className="mono"
              value={p.uname}
              aria-label={t('prep.user.name')}
              spellCheck={false}
              autoComplete="off"
              disabled={!p.created}
              aria-invalid={p.unameBad || undefined}
              onChange={(e) => p.setUname(e.target.value.trim())}
            />
          </span>
        </label>
      )}
      <label className={p.user === 'keep' ? 'on' : undefined}>
        <input
          type="radio"
          name="u"
          checked={p.user === 'keep'}
          onChange={() => p.setUser('keep')}
        />
        <b>{t('prep.user.keep')}</b>
        <span className="d">{t('prep.user.keepNote', { user: p.login })}</span>
      </label>
    </div>
    {p.created && p.unameBad && <small className="err">{t('prep.user.nameBad')}</small>}
    {p.rootStays && (
      <div className="fix warn">
        <span className="hint">{t('prep.user.rootHint')}</span>
        {radio('cm', p.claude, p.setClaude, [
          ['auto', t('host.root.auto'), t('host.root.autoNote')],
          ['bypass', t('host.root.bypass'), t('host.root.bypassNote')],
        ])}
      </div>
    )}
    {p.created && (
      <div className="hf">
        <label htmlFor="prep-wkey">{t('prep.user.key')}</label>
        <select
          id="prep-wkey"
          className="mono"
          value={p.wkey}
          onChange={(e) => p.setWkey(e.target.value)}
        >
          <option value="same">{t('prep.user.keySame', { key: p.identity ?? '—' })}</option>
          {(p.keyList ?? [])
            .filter((k) => k.path !== p.identity)
            .map((k) => (
              <option
                key={k.path}
                value={k.path}
              >
                {k.path}
              </option>
            ))}
          <option value="new">{t('prep.user.keyNew', { path: `~/.ssh/${p.keyFile}` })}</option>
        </select>
        <small className="dim">{t('prep.user.keyNote')}</small>
      </div>
    )}
    {p.created && p.wkey === 'new' && (
      <div className="hf">
        <label htmlFor="prep-wkf">{t('prep.user.keyFile')}</label>
        <input
          id="prep-wkf"
          className="mono"
          value={p.keyFile}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={p.keyFileBad || undefined}
          onChange={(e) => p.setWkeyFile(e.target.value.trim())}
        />
        <small className={p.keyFileBad ? 'err' : 'dim'}>
          {t(p.keyFileBad ? 'prep.user.keyFileBad' : 'prep.user.keyFileNote')}
        </small>
      </div>
    )}
    {p.noKey && <div className="banner warn">{t('prep.user.noKey')}</div>}
  </>
)
const sudoScreen = (p: SudoIn) => (
  <>
    <h4>{t('prep.sudo.title', { user: p.worker })}</h4>
    {radio('sd', p.sudo, p.setSudo, [
      ['nopass', t('prep.sudo.nopass'), t('prep.sudo.nopassNote')],
      [
        'pass',
        t('prep.sudo.pass'),
        p.created ? t('prep.sudo.passNoteNew', { user: p.worker }) : t('prep.sudo.passNote'),
      ],
      // a new user in the sudo group with no password could never use sudo: keep is for the current one
      ...(p.created
        ? []
        : [
            ['keep', t('prep.sudo.keep'), t('prep.sudo.keepNote', { found: t(ADMIN_TEXT[p.admin]) })] as [
              'keep',
              string,
              string,
            ],
          ]),
    ])}
  </>
)
const tsScreen = (p: TsIn) => (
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
        value={p.server}
        placeholder="https://headscale.example.com"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => p.setServer(e.target.value)}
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
        value={p.authKey}
        placeholder="tskey-auth-…"
        autoComplete="off"
        onChange={(e) => p.setAuthKey(e.target.value)}
      />
      <small className="dim">{t('prep.ts.keyNote')}</small>
    </div>
  </>
)
const kitScreen = (p: KitIn) => {
  // the library's kits, but another host's own: the group's rows and its counts
  const offered = (p.lib?.kits ?? []).filter((k) => !k.own || kitOn(k.hosts, p.alias))
  const mineOn = (k: (typeof offered)[number]) => p.mine.has(k.name) || kitOn(k.hosts, p.alias)
  const on = new Set(p.kit.items),
    ql = p.q.trim().toLowerCase()
  const from = new Map<SetupId, string[]>()
  for (const k of offered.filter(mineOn))
    for (const i of setupIn(k.tools)) from.set(i, [...(from.get(i) ?? []), k.name])
  return (
    <>
      <h4>{t('prep.part.kit')}</h4>
      <p className="help">{t('prep.kit.help', { name: p.kitName })}</p>
      <div className="hf">
        <label htmlFor="prep-kn">{t('prep.kit.name')}</label>
        <input
          id="prep-kn"
          className="mono"
          value={p.kitName}
          spellCheck={false}
          aria-invalid={p.kitBad || undefined}
          onChange={(e) => p.setKitName(e.target.value.trim())}
        />
        <small className={p.kitBad ? 'err' : 'dim'}>
          {t(p.kitTaken ? 'prep.kit.nameTaken' : p.kitBad ? 'prep.kit.nameBad' : 'prep.kit.nameHint')}
        </small>
      </div>
      <div className="hf">
        <label className="chk">
          <input
            type="checkbox"
            checked={p.saveKit}
            onChange={(e) => p.setSaveKit(e.target.checked)}
          />
          <span>{t('prep.kit.save')}</span>
        </label>
        <small className="dim">{t(p.saveKit ? 'prep.kit.saveOn' : 'prep.kit.saveOff')}</small>
      </div>
      <div className="tools-bar">
        <div className="search-box">
          <input
            className="mono"
            value={p.q}
            placeholder={t('prep.kit.search')}
            aria-label={t('prep.kit.search')}
            onChange={(e) => p.setQ(e.target.value)}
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
              if (f) void f.arrayBuffer().then((b) => p.setFile({ name: f.name, data: new Uint8Array(b).toBase64() }))
              e.target.value = ''
            }}
          />
        </label>
      </div>
      {GROUPS.map(([g, ids]) => {
        const shown = ids.filter((i) => !ql || i.includes(ql))
        if (!shown.length) return null
        return (
          <Group
            key={g}
            p={p}
            id={g}
            name={t(`prep.grp.${g}`)}
            n={ids.filter((i) => i === 'hostd' || on.has(i)).length}
            m={ids.length}
          >
            {shown.map((i) => (i === 'hostd' ? hostdRow() : itemRow(p, i, from.get(i))))}
          </Group>
        )
      })}
      {!ql && (
        <Group
          p={p}
          id="mine"
          name={t('prep.grp.mine')}
          n={offered.filter(mineOn).length}
          m={offered.length}
        >
          {offered.map((k) => (
            <label
              key={k.name}
              className="alias"
            >
              <input
                type="checkbox"
                checked={mineOn(k)}
                disabled={kitOn(k.hosts, p.alias)}
                onChange={() => p.setMine((s) => tog(s, k.name))}
              />
              <span className="who">
                <span className="nm trunc">{k.name}</span>
                <span className="addr">{k.title ?? k.description ?? ''}</span>
                {k.tools && <span className="addr trunc">{kitToolsLine(k.tools)}</span>}
              </span>
              <span className="tags">{howBadge(t('prep.mine.badge'))}</span>
            </label>
          ))}
          <div className="alias-sub">
            <small className="dim">{t('prep.mine.note')}</small>
          </div>
        </Group>
      )}
    </>
  )
}

// The chosen part's screen, given only what it reads
export const partScreen = (p: Parts, cur: Part) =>
  cur === 'user'
    ? userScreen({
        add: p.add,
        user: p.user,
        setUser: p.setUser,
        uname: p.uname,
        setUname: p.setUname,
        unameBad: p.unameBad,
        created: p.created,
        login: p.login,
        rootStays: p.rootStays,
        claude: p.claude,
        setClaude: p.setClaude,
        wkey: p.wkey,
        setWkey: p.setWkey,
        identity: p.identity,
        keyList: p.keyList,
        keyFile: p.keyFile,
        setWkeyFile: p.setWkeyFile,
        keyFileBad: p.keyFileBad,
        noKey: p.noKey,
      })
    : cur === 'sudo'
      ? sudoScreen({ worker: p.worker, sudo: p.sudo, setSudo: p.setSudo, created: p.created, admin: p.admin })
      : cur === 'tailscale'
        ? tsScreen({ server: p.server, setServer: p.setServer, authKey: p.authKey, setAuthKey: p.setAuthKey })
        : kitScreen({
            alias: p.alias,
            lib: p.lib,
            kit: p.kit,
            kitName: p.kitName,
            setKitName: p.setKitName,
            kitBad: p.kitBad,
            kitTaken: p.kitTaken,
            saveKit: p.saveKit,
            setSaveKit: p.setSaveKit,
            mine: p.mine,
            setMine: p.setMine,
            setFile: p.setFile,
            q: p.q,
            setQ: p.setQ,
            open: p.open,
            setOpen: p.setOpen,
            items: p.items,
            needSudo: p.needSudo,
            setItems: p.setItems,
          })
