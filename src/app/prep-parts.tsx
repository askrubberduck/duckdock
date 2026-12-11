/** @jsxImportSource react */
// Prepare server's parts (prep-host.tsx): the picks of each part, what they make the run do, and each part's screen.
// The screens are render functions: the window calls them in its own render.
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'

import { prepPrompts, prepSteps } from '../client/host-prep.ts'
import { groupList, groupName, kitSource, kitToolsLine } from '../client/kit-look.ts'
import { useGroups, useKitLib } from '../client/kit-reads.ts'
import type { RootFix } from '../client/rules-edit.ts'
import { readGroups, readKitLib } from '../client/scope.ts'
import { inScript, SETUP_GROUPS, SETUP_ITEMS, type SetupId, setupKit } from '../client/setup-kit.ts'
import { t } from '../i18n/index.ts'
import { type GroupId, groupOf, type HostGroups, onGroup } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { ADMIN_TEXT, type Checks, rootLogin } from './hostform.tsx'
import { useLoad } from './settings-kit.tsx'
import { Seg, Select } from './ui/menu.tsx'

export type Part = 'user' | 'sudo' | 'tailscale' | 'pkg' | 'group'
export const PARTS: Part[] = ['user', 'sudo', 'tailscale', 'pkg', 'group']
// The system packages host-prep.sh installs (its pkg step: [tools] pkg, one name for each manager), by group; hostd is
// a row of its own: its deploy brings it.
const PKG_GROUPS = (Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][])
  .map(([g, ids]) => [g, ids.filter((i) => i === 'hostd' || (SETUP_ITEMS[i].by === 'pkg' && !inScript(i)))] as const)
  .filter(([, ids]) => ids.length)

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
  // no admin rights: no package installs, the human adds the part only with an admin
  const [parts, setParts] = useState(
    () =>
      new Set<Part>([
        ...(root ? (['user', 'sudo'] as const) : []),
        ...(admin !== 'none' ? ['pkg' as const] : []),
        'group',
      ]),
  )
  const [cur, setCur] = useState<Part | null>(root ? 'user' : 'group')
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
  const [pkgs, setPkgs] = useState(() => new Set<SetupId>(['tmux'])) // the system packages picked
  const [pkgOpen, setPkgOpen] = useState(() => new Set<string>(['req']))
  const [pick, setGroup] = useState<GroupId | null>(null) // the host's group; null: main
  const [mine, setMine] = useState(() => new Set<string>()) // library kits added to the group
  const [mineOpen, setMineOpen] = useState(true)
  const [file, setFile] = useState<{ name: string; data: string } | null>(null)
  const src = kitSource() ?? 'local'
  // the library, kept by the hosts domain (client/scope.ts); read as the wizard opens and after an import
  const reloadLib = () =>
    readKitLib(client.call, src).then(
      () => {},
      () => {},
    )
  useEffect(() => (void reloadLib(), void readGroups(client.call, src).catch(() => {})), [])
  const lib = useKitLib(src)
  const groups = useGroups(src)
  const group = groups && groupOf(groups, pick ?? undefined)
  const P = (p: Part) => parts.has(p)
  const created = P('user') && user === 'create' && add // a user made from Settings would go unused: Add host only
  const worker = created ? uname : login
  const unameBad = created && !/^[a-z_][a-z0-9_-]{0,31}$/.test(uname)
  const needSudo = created || (P('sudo') && sudo !== 'keep')
  // the packages as a kit computes them: the picks, what they pull in, git, and sudo when a part needs it
  const pkgKit = setupKit({ items: [...pkgs], sudo: needSudo }, 'setup')
  const sysPkg = P('pkg') && !!pkgKit.manifest.tools?.pkg?.length
  const noAdmin = admin === 'none' && (P('user') || P('sudo') || P('tailscale') || P('pkg'))
  // the user part keeps the login, sudo keep: nothing for the script to do
  const sysParts = prepSteps({
    steps: (['user', 'sudo', 'tailscale'] as const).filter((p) => P(p) && (p !== 'user' || created)),
    sudo,
  })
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
    ...(sysPkg ? [[t('prep.do.pkg', { n: pkgKit.manifest.tools!.pkg!.length }), 'sys']] : []),
    ...(add ? [[t('prep.do.add'), 'add']] : []),
    ...(P('group') && groups && group ? [[t('prep.do.group', { name: groupName(groups, group) }), 'group']] : []),
    ...(P('group') ? [...mine] : []).map((m) => [t('prep.do.mine', { name: m }), `mine:${m}`]),
    ...(P('tailscale') ? [[t('prep.do.hostname'), 'hn']] : []),
  ] as [string, string][]

  const bad = unameBad || noAdmin || noKey || keyFileBad || !parts.size || (P('group') && !group)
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
    server,
    setServer,
    authKey,
    setAuthKey,
    pkgs,
    setPkgs,
    pkgOpen,
    setPkgOpen,
    pkgKit,
    needSudo,
    sysPkg,
    groups,
    group,
    setGroup,
    mine,
    setMine,
    mineOpen,
    setMineOpen,
    file,
    setFile,
    src,
    lib,
    reloadLib,
    noAdmin,
    sysParts,
    sys,
    passwords,
    what,
    bad,
  }
}
export type Parts = ReturnType<typeof usePrepParts>

// what each part's screen reads of the parts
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

type PkgIn = Pick<Parts, 'pkgs' | 'setPkgs' | 'pkgOpen' | 'setPkgOpen' | 'pkgKit' | 'needSudo'>

type GroupIn = Pick<Parts, 'lib' | 'mine' | 'setMine' | 'setFile' | 'mineOpen' | 'setMineOpen' | 'setGroup'> & {
  groups: HostGroups
  group: GroupId
}

// A choice of cards, one radio each
const radio = <V extends string>(name: string, cur: V, set: (v: V) => void, opts: [V, string, string][]) => (
  <div
    className="vstack"
    role="radiogroup"
  >
    {opts.map(([o, b, d]) => (
      <label
        key={o}
        className={cur === o ? 'card check on' : 'card check'}
      >
        <span className="hrow gap-2">
          <input
            type="radio"
            name={name}
            checked={cur === o}
            onChange={() => set(o)}
          />
          <b>{b}</b>
        </span>
        <span className="xs muted">{d}</span>
      </label>
    ))}
  </div>
)
// A folding list (the kit's accordion): its head opens its rows
const ACC_HEAD = { gridTemplateColumns: 'minmax(0, 1fr) auto', textAlign: 'left' } as const
const acc = (name: string, count: string, shown: boolean, toggle: () => void, rows: ReactNode) => (
  <div className={shown ? 'acc-item open' : 'acc-item'}>
    <button
      type="button"
      className="acc-head w-full"
      style={ACC_HEAD}
      aria-expanded={shown}
      onClick={toggle}
    >
      <b>{name}</b>
      <span className="meta">{count}</span>
    </button>
    {shown && (
      <div className="acc-body">
        <div>{rows}</div>
      </div>
    )}
  </div>
)

const userScreen = (p: UserIn) => (
  <>
    <h3>{t('prep.part.user')}</h3>
    <span className="muted">{t('prep.user.who')}</span>
    <div
      className="vstack"
      role="radiogroup"
    >
      {p.add && (
        <label className={p.user === 'create' ? 'card check on' : 'card check'}>
          <span className="hrow gap-2">
            <input
              type="radio"
              name="u"
              checked={p.user === 'create'}
              onChange={() => p.setUser('create')}
            />
            <b>{t('prep.user.create')}</b>
          </span>
          <span className="xs muted">{t('prep.user.createNote')}</span>
          <input
            id="prep-uname"
            className="input mono"
            value={p.uname}
            aria-label={t('prep.user.name')}
            spellCheck={false}
            autoComplete="off"
            disabled={!p.created}
            aria-invalid={p.unameBad || undefined}
            onChange={(e) => p.setUname(e.target.value.trim())}
          />
        </label>
      )}
      <label className={p.user === 'keep' ? 'card check on' : 'card check'}>
        <span className="hrow gap-2">
          <input
            type="radio"
            name="u"
            checked={p.user === 'keep'}
            onChange={() => p.setUser('keep')}
          />
          <b>{t('prep.user.keep')}</b>
        </span>
        <span className="xs muted">{t('prep.user.keepNote', { user: p.login })}</span>
      </label>
    </div>
    {p.created && p.unameBad && <span className="xs err">{t('prep.user.nameBad')}</span>}
    {p.rootStays && (
      <div className="vstack">
        <span className="xs warn">{t('prep.user.rootHint')}</span>
        {radio('cm', p.claude, p.setClaude, [
          ['auto', t('host.root.auto'), t('host.root.autoNote')],
          ['bypass', t('host.root.bypass'), t('host.root.bypassNote')],
        ])}
      </div>
    )}
    {p.created && (
      <div className="vstack gap-1">
        <label
          className="xs muted"
          htmlFor="prep-wkey"
        >
          {t('prep.user.key')}
        </label>
        <Select
          id="prep-wkey"
          className="mono"
          label={t('prep.user.key')}
          value={p.wkey}
          onChange={p.setWkey}
          options={[
            { value: 'same', label: t('prep.user.keySame', { key: p.identity ?? '—' }) },
            ...(p.keyList ?? []).filter((k) => k.path !== p.identity).map((k) => ({ value: k.path, label: k.path })),
            { value: 'new', label: t('prep.user.keyNew', { path: `~/.ssh/${p.keyFile}` }) },
          ]}
        />
        <span className="xs muted">{t('prep.user.keyNote')}</span>
      </div>
    )}
    {p.created && p.wkey === 'new' && (
      <div className="vstack gap-1">
        <label
          className="xs muted"
          htmlFor="prep-wkf"
        >
          {t('prep.user.keyFile')}
        </label>
        <input
          id="prep-wkf"
          className="input mono"
          value={p.keyFile}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={p.keyFileBad || undefined}
          onChange={(e) => p.setWkeyFile(e.target.value.trim())}
        />
        <span className={p.keyFileBad ? 'xs err' : 'xs muted'}>
          {t(p.keyFileBad ? 'prep.user.keyFileBad' : 'prep.user.keyFileNote')}
        </span>
      </div>
    )}
    {p.noKey && <div className="banner warn">{t('prep.user.noKey')}</div>}
  </>
)
const sudoScreen = (p: SudoIn) => (
  <>
    <h3>{t('prep.sudo.title', { user: p.worker })}</h3>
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
    <h3>{t('prep.part.tailscale')}</h3>
    <p className="muted">{t('prep.ts.help')}</p>
    <div className="vstack gap-1">
      <label
        className="xs muted"
        htmlFor="prep-ls"
      >
        <span>
          {t('prep.ts.server')} <span className="faint">{t('prep.optional')}</span>
        </span>
      </label>
      <input
        id="prep-ls"
        className="input mono"
        value={p.server}
        placeholder="https://headscale.example.com"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => p.setServer(e.target.value)}
      />
      <span className="xs muted">{t('prep.ts.serverNote')}</span>
    </div>
    <div className="vstack gap-1">
      <label
        className="xs muted"
        htmlFor="prep-ak"
      >
        <span>
          {t('prep.ts.key')} <span className="faint">{t('prep.optional')}</span>
        </span>
      </label>
      <input
        id="prep-ak"
        type="password"
        className="input mono"
        value={p.authKey}
        placeholder="tskey-auth-…"
        autoComplete="off"
        onChange={(e) => p.setAuthKey(e.target.value)}
      />
      <span className="xs muted">{t('prep.ts.keyNote')}</span>
    </div>
  </>
)
// The system packages part: Required first (hostd by its deploy, git, sudo when a part needs it), then the packages of
// each group; one that another pulls in is ticked and fixed.
const pkgScreen = (p: PkgIn) => {
  const on = new Set<string>(p.pkgKit.items)
  const row = (i: SetupId | 'hostd') => {
    const req = i === 'hostd' || i === 'git' || (i === 'sudo' && p.needSudo)
    const by = i === 'hostd' ? undefined : p.pkgKit.why[i]
    return (
      <label
        key={i}
        className="line-row check"
      >
        <span className="hrow gap-2">
          <input
            className="cb"
            type="checkbox"
            checked={req || on.has(i)}
            disabled={req || !!by}
            onChange={() => i !== 'hostd' && p.setPkgs((s) => tog(s, i))}
          />
          <span>
            <b className="mono">{i}</b> <span className="xs muted">{t(`prep.item.${i}`)}</span>
          </span>
        </span>
        <span className="meta">
          {[
            req && t('prep.req'),
            by && t('prep.kit.for', { list: by.join(', ') }),
            t(i === 'hostd' ? 'prep.how.mac' : 'prep.how.system'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </label>
    )
  }
  return (
    <>
      <h3>{t('prep.part.pkg')}</h3>
      {PKG_GROUPS.map(([g, ids]) => (
        <Fragment key={g}>
          {acc(
            t(`prep.grp.${g}`),
            t('prep.kit.count', { n: ids.filter((i) => i === 'hostd' || on.has(i)).length, m: ids.length }),
            p.pkgOpen.has(g),
            () => p.setPkgOpen((s) => tog(s, g)),
            ids.map(row),
          )}
        </Fragment>
      ))}
    </>
  )
}

// The group part: the host's group, then the library's kits: the group's on, another one ticked goes into it.
const groupScreen = (p: GroupIn) => {
  const offered = p.lib?.kits ?? []
  const has = (k: (typeof offered)[number]) => onGroup(k.groups, p.group)
  const mineOn = (k: (typeof offered)[number]) => p.mine.has(k.name) || has(k)
  return (
    <>
      <h3>{t('groups.col.group')}</h3>
      <Seg
        name="prep-group"
        label={t('groups.col.group')}
        value={p.group}
        onChange={(id) => (p.setGroup(id), p.setMine(new Set()))}
        options={groupList(p.groups).map((x) => ({ value: x.id, label: x.name }))}
      />
      <p className="muted">{t('groups.hostHint')}</p>
      {acc(
        t('prep.grp.mine'),
        t('prep.kit.count', { n: offered.filter(mineOn).length, m: offered.length }),
        p.mineOpen,
        () => p.setMineOpen(!p.mineOpen),
        <>
          {offered.map((k) => (
            <label
              key={k.name}
              className="line-row check"
            >
              <span className="hrow gap-2 items-start">
                <input
                  className="cb"
                  type="checkbox"
                  checked={mineOn(k)}
                  disabled={has(k)}
                  onChange={() => p.setMine((s) => tog(s, k.name))}
                />
                <span className="vstack gap-1">
                  <b className="mono">{k.name}</b>
                  <span className="xs muted">{k.title ?? k.description ?? ''}</span>
                  {k.tools && <span className="meta trunc">{kitToolsLine(k.tools)}</span>}
                </span>
              </span>
            </label>
          ))}
          <div className="spread">
            <span className="xs muted">{t('prep.mine.note', { group: groupName(p.groups, p.group) })}</span>
            <button
              type="button"
              className="btn sm"
              onClick={(e) => e.currentTarget.parentElement?.querySelector('input')?.click()}
            >
              {t('prep.kit.import')}
            </button>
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
          </div>
        </>,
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
        : cur === 'pkg'
          ? pkgScreen({
              pkgs: p.pkgs,
              setPkgs: p.setPkgs,
              pkgOpen: p.pkgOpen,
              setPkgOpen: p.setPkgOpen,
              pkgKit: p.pkgKit,
              needSudo: p.needSudo,
            })
          : p.groups && p.group
            ? groupScreen({
                groups: p.groups,
                group: p.group,
                setGroup: p.setGroup,
                lib: p.lib,
                mine: p.mine,
                setMine: p.setMine,
                setFile: p.setFile,
                mineOpen: p.mineOpen,
                setMineOpen: p.setMineOpen,
              })
            : null
