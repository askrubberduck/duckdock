import { AGENT_TRAITS } from '../../agents.ts'
import { allows, deviceRow, policyNote } from '../../client/agent-login.ts'
import { bytes } from '../../client/archive-rule.ts'
import { lendLook } from '../../client/borrow.ts'
import { hostBrowse } from '../../client/browse.ts'
import { loginLog } from '../../client/held.ts'
import { membersOf } from '../../client/hub.ts'
import { installKey, installOf, newerOf, updateAll, versionLook } from '../../client/installs.ts'
import { groupList, groupName } from '../../client/kit-look.ts'
import { AGENT_NAME, autoUpdateWord, daysWord, fmtTime, programWord, termLabel } from '../../client/look.ts'
import { canLogout, loginAuth, LOGINS, loginName } from '../../client/native.ts'
import { notify, run } from '../../client/notices.ts'
import { cpuText, procNames, procRows } from '../../client/procs.ts'
import { fixRoot, type RootFix } from '../../client/rules-edit.ts'
import { buildName, engineLook, sandboxCount, sandboxName, sandboxWord } from '../../client/sandbox.ts'
import { peekUpdates } from '../../client/scope.ts'
import { ago, dockHub, hubOf, state } from '../../client/store.ts'
import { loadRows, systemRows } from '../../client/system.ts'
import { type Client, type SelfUpdate } from '../../client/types.ts'
import { byHand, offer, unwait, wait } from '../../client/update-offer.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  RETENTION_DAYS,
  VERSION,
  secretRef,
  type HostSettings,
  type HostTerm,
  type Tool,
  isForgeCli,
  sandboxLimits,
  lendLimits,
  BROWSER_IDS,
  BROWSER_NAMES,
  SCREEN_AGENTS,
} from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { type FactorySettingsHook } from '../hooks/use-factory-settings.ts'
import { type HostInfo, type Procs } from '../hooks/use-host-info.ts'
import { width } from '../keys.ts'
import { C } from '../views.tsx'
import { hostLoadLines } from './host-load.ts'
import { grouped, type Item, type Run, type SetPop } from './pop.ts'

const KEEP = [90, 180, 365]
// The help and host popups' first rows: this client's and the host's hostd's full versions.
export function verItems({ host }: { host?: string }): Item[] {
  const v = host && state.hosts.find((h) => h.name === host)?.version
  return [
    { left: `duckdock ${VERSION}`, right: '', fg: C.dim, keep: true },
    ...(host ? [{ left: `hostd ${v || '?'}`, right: host, fg: C.dim, keep: true }] : []),
  ]
}
// Their duckdock rows, below the rows they open on: a newer one's update (not by brew: what to run, by hand) and its
// wait for the chats to go quiet, else a check now.
export type Ver = { update?: SelfUpdate | null }
export type VerActs = Pick<Away, 'selfUpdate'> & { check: () => Promise<unknown> }
export function updateItems({ update }: Ver, { selfUpdate, check }: VerActs): Item[] {
  if (!update)
    return [{ id: 'update/check', left: t('tui.selfUpdate.check'), right: '⏎', keep: true, run: () => run(check()) }]
  const { latest, brew } = update
  const row = {
    id: 'update',
    left: t('tui.selfUpdate.row', { version: latest }),
    right: '⏎',
    run: () => (brew ? run(selfUpdate(latest, brew)) : notify(byHand(latest))),
  }
  if (!brew) return [row]
  // The update box's wait (client/update-offer.ts): once no chat works, or called off.
  return [
    row,
    offer.waiting === latest
      ? { id: 'update/wait', left: t('tui.selfUpdate.unwaitRow', { version: latest }), right: '⏎', run: unwait }
      : {
          id: 'update/wait',
          left: t('tui.selfUpdate.waitRow', { version: latest }),
          right: '⏎',
          run: () => wait(latest),
        },
  ]
}
// The host popup's hub row: this host the hub (its members, ⏎ stops it), a member (its hub), else ⏎ makes it one: a
// first ⏎ names the members, a second sets it up (setHub: client/hub.ts moveHub).
function hubItems(
  { host, mcp, hubArm }: { host: string } & Pick<HostInfo, 'mcp' | 'hubArm'>,
  {
    run,
    setHub,
    setHubArm,
  }: { run: Run; setHub: (hub: string | null) => Promise<unknown> } & Pick<HostInfo, 'setHubArm'>,
): Item[] {
  const me = state.hosts.find((h) => h.name === host)
  // A first ⏎ arms the row (keep: the popup stays), a second one acts.
  const two = (left: string, right: string, armed: string, act: () => unknown): Item =>
    hubArm
      ? { id: 'hub', left: armed, right: '⏎', run: act }
      : { id: 'hub', left, right, keep: true, run: () => setHubArm(true) }
  if (me?.hub?.length) {
    const ms = (mcp?.host === host && mcp.members) || me.hub.map((name) => ({ name, connected: false }))
    const mark = (m: { connected: boolean; error?: string }) => (m.connected ? '●' : m.error ? '✕' : '○')
    const since = mcp?.host === host && mcp.since ? ` · ${t('tui.hub.since', { at: fmtTime(mcp.since) })}` : ''
    const left = t('tui.hub.this', { members: ms.map((m) => `${m.name} ${mark(m)}`).join(' ') }) + since
    const wait = { left: t('settings.dockWaits', { hub: host }), right: '', fg: C.warn, keep: true }
    return [
      ...(me.dockWait ? [wait] : []),
      two(left, `⏎ ${t('tui.hub.stop')}`, `${left} · ${t('tui.hub.stop')}?`, () => run(setHub(null))),
    ]
  }
  const hub = hubOf(host)
  if (hub) return [{ left: t('tui.hub.member', { hub }), right: '', keep: true }]
  const old = dockHub()
  const what = [membersOf(state.hosts, host).join(', '), ...(old ? [`(${t('tui.hub.stops', { hub: old })})`] : [])]
  return [two(t('tui.hub.make'), '⏎', `${t('tui.hub.make')}: ${what.join(' ')}?`, () => run(setHub(host)))]
}
// The host popup's MCP row (⏎ lists them below it): its own servers, the app's it runs beside them, and its hub's.
function mcpItems(
  { host, mcp, mcpOpen }: { host: string } & Pick<HostInfo, 'mcp' | 'mcpOpen'>,
  { setMcpOpen }: Pick<HostInfo, 'setMcpOpen'>,
): Item[] {
  if (mcp?.host !== host) return []
  const hub = hubOf(host)
  const app = Object.entries(mcp.app ?? {}).filter(([n]) => !Object.hasOwn(mcp.own ?? {}, n)) // a host's of the name wins
  const own = Object.keys(mcp.own ?? {}),
    theirs = Object.keys(mcp.fromHub ?? {})
  const names = [
    ...(own.length ? [own.join(', ')] : []),
    ...(app.length ? [t('tui.mcp.fromApp', { names: app.map(([n]) => n).join(', ') })] : []),
    ...(hub && theirs.length ? [t('tui.mcp.fromHub', { names: theirs.join(', '), hub })] : []),
  ]
  const line = ([n, d]: [string, NonNullable<HostSettings['mcp']>[string]]) => {
    const lack = mcp.missing?.[n]
    return {
      left: `  ${n.padEnd(10)} ${[d.command, ...(d.args ?? [])].join(' ')}  ${d.repos.join(' ')}`,
      right: lack ? t('mcp.missing', { names: lack.join(', '), host }) : '',
      fg: lack ? C.err : C.dim,
      keep: true,
    }
  }
  return [
    {
      id: 'mcp',
      left: t('tui.mcp.row', { names: names.join(' · ') || t('tui.mcp.none') }),
      right: `⏎ ${t('tui.mcp.list')}`,
      keep: true,
      run: () => setMcpOpen(!mcpOpen),
    },
    ...(mcpOpen
      ? [
          // A member's own servers under "This host's", or how to add one (the hub's follow).
          ...(hub
            ? [
                {
                  left: `  ${own.length ? t('mcp.own') : t('mcp.noneHub', { host })}`,
                  right: '',
                  fg: C.dim,
                  keep: true,
                },
              ]
            : []),
          ...Object.entries(mcp.own ?? {}).map(line),
          ...app.map(line),
          ...Object.entries(hub ? (mcp.fromHub ?? {}) : {}).map(line),
          { left: `  ${t('tui.mcp.editHint', { host: hub ?? host })}`, right: '', fg: C.dim, keep: true },
        ]
      : []),
  ]
}

// The host popup's own terminals, in the home folder: a new one, then each with its state.
const termItems = (terms: HostTerm[], openTerm: (n?: number) => unknown): Item[] => [
  { id: 'term/new', left: t('dock.newTerm'), right: '⏎', run: () => openTerm() },
  ...terms.map((x) => ({
    id: `term/${x.n}`,
    left: `  ${termLabel(terms, x)}`,
    right: programWord(x.status) || (x.busy ? t('dock.busy') : t('dock.ago', { ago: ago(Date.now() - x.at) })),
    run: () => openTerm(x.n),
  })),
]
// The host popup's sandboxes: on or off, their engine (⏎ installs gVisor), the internet, the limits (the app edits them
// and the engine), each one (⏎ deletes it).
function sandboxItems(
  { host, sandbox }: { host: string } & Partial<Pick<HostInfo, 'sandbox'>>,
  { call, run, reread, install }: { call: Client['call']; run: Run } & Pick<HostInfo, 'reread'> & Pick<Away, 'install'>,
): Item[] {
  if (sandbox?.host !== host) return []
  const { c, list, err } = sandbox,
    l = sandboxLimits(c)
  const onOff = (id: string, label: string, on: boolean, patch: object): Item => ({
    id,
    left: `${label}: ${t(on ? 'tui.on' : 'tui.off')}`,
    right: '↻',
    keep: true,
    run: () => void run(call(host, 'settings.setHost', { patch: { sandbox: patch } }).then(() => reread(host))),
  })
  const head = onOff('sandbox', t('sandbox.on'), !!c?.on, { on: c?.on ? null : true })
  if (!c?.on) return [head]
  const look = list && engineLook(list, c),
    op = look?.install ? installOf(installKey(host, 'gvisor')) : undefined
  const line = (left: string, fg: string): Item => ({ left: `  ${left}`, right: '', fg, keep: true })
  return [
    head,
    ...(err ? [line(err, C.err)] : !look ? [line(t('common.loading'), C.dim)] : []),
    ...(look
      ? [
          line(look.text, look.role === 'ok' ? C.ok : look.role === 'err' ? C.err : C.warn),
          ...(look.hint ? [line(look.hint, C.dim)] : []),
        ]
      : []),
    ...(look?.install
      ? [
          op && op.code === undefined
            ? line(op.queued ? t('install.queued') : t('install.installing'), C.dim)
            : {
                id: 'sandbox/gvisor',
                left: `  ${t('sandbox.install')}`,
                right: '⏎',
                keep: true,
                run: () => (op?.sudo ? op.term() : run(install(host, 'gvisor'))),
              },
        ]
      : []),
    onOff('sandbox/network', `  ${t('sandbox.network')}`, l.network, { network: l.network ? false : null }),
    line(
      `${t('sandbox.memory')} ${l.memory} ${t('sandbox.gb')} · ${t('sandbox.cpus')} ${l.cpus} · ${t('sandbox.max')} ${l.max}`,
      C.dim,
    ),
    ...(list?.boxes.length ? [line(sandboxCount(list), C.dim)] : []),
    ...(list?.builds ?? []).map((b) =>
      line(
        `${buildName(
          b,
          state.hosts.find((x) => x.name === host),
        )} · ${t('sandbox.building')}`,
        C.dim,
      ),
    ),
    ...(list?.boxes ?? []).map((b) => ({
      id: `sandbox/${b.workspace}`,
      left: `  ${sandboxName(
        b,
        state.hosts.find((x) => x.name === host),
      )} · ${sandboxWord(b.state)}`,
      right: `⏎ ${t('sandbox.drop')}`,
      keep: true,
      run: () => void run(call(host, 'sandbox.drop', { workspace: b.workspace })),
    })),
  ]
}
// What the host runs for other hosts: on or off, and each project's container (⏎ stops a running one, else deletes it).
// The app edits the hosts that it lets in and the limits.
function lendItems(
  { host, lend }: { host: string } & Partial<Pick<HostInfo, 'lend'>>,
  { call, run, reread }: { call: Client['call']; run: Run } & Pick<HostInfo, 'reread'>,
): Item[] {
  if (lend?.host !== host) return []
  const { s, err } = lend,
    c = s?.lend
  const line = (left: string, fg: string): Item => ({ left: `  ${left}`, right: '', fg, keep: true })
  if (!s) return [err ? line(err, C.err) : line(t('common.loading'), C.dim)]
  const act = (p: Promise<unknown>) => void run(p.then(() => Promise.all([reread(host), lend.read()])))
  const l = lendLimits(c)
  return [
    {
      id: 'lend',
      left: `${t('lend.on')}: ${t(c?.on ? 'tui.on' : 'tui.off')}`,
      right: '↻',
      keep: true,
      run: () => act(call(host, 'settings.setHost', { patch: { lend: { on: c?.on ? null : true } } })),
    },
    ...(s.engine && s.engine.state !== 'ready'
      ? [line(t('sandbox.docker', { error: s.engine.error ?? '' }), C.err)]
      : []),
    ...(c?.on
      ? [
          line(`${t('lend.sources')}: ${(c.from ?? []).map((x) => x.name).join(', ') || t('borrow.none')}`, C.dim),
          line(
            `${t('lend.memory')} ${l.memory} ${t('sandbox.gb')} · ${t('lend.cpus')} ${l.cpus} · ${t('lend.max')} ${l.max}`,
            C.dim,
          ),
        ]
      : []),
    ...s.boxes.map((b) => ({
      id: `lend/${b.machine}/${b.name}`,
      left: `  ${b.project} · ${b.from} · ${lendLook(b).word}`,
      right: `⏎ ${t(b.state === 'run' ? 'lend.stop' : 'common.remove')}`,
      keep: true,
      run: () => act(call(host, b.state === 'run' ? 'lend.stop' : 'lend.drop', { machine: b.machine, name: b.name })),
    })),
  ]
}
// The host popup's screen: each row turns to its next value (Settings › Screen in the app).
function screenItems(
  { host, screen }: { host: string } & Partial<Pick<HostInfo, 'screen'>>,
  { call, run, reread }: { call: Client['call']; run: Run } & Pick<HostInfo, 'reread'>,
): Item[] {
  if (screen?.host !== host) return []
  const { agents, browser = '', idle } = screen.c
  const row = <V extends string | number>(
    id: string,
    label: string,
    vs: readonly V[],
    v: NoInfer<V>,
    word: (v: V) => string,
  ) => ({
    id: `screen/${id}`,
    left: `${label}: ${word(v)}`,
    right: '↻',
    keep: true,
    run: () => {
      const next = vs[(vs.indexOf(v) + 1) % vs.length]!
      void run(call(host, 'settings.setHost', { patch: { screen: { [id]: next || null } } }).then(() => reread(host)))
    },
  })
  return [
    row('agents', t('screen.set.agents'), SCREEN_AGENTS, agents, (v) => t(`screen.agents.${v}`)),
    row('browser', t('screen.set.browser'), ['', ...BROWSER_IDS] as const, browser, (v) =>
      v ? BROWSER_NAMES[v] : t('screen.set.browserAny'),
    ),
    // the app sets any other number
    row(
      'idle',
      t('screen.set.idle'),
      [10, 30, 60, 240] as readonly number[],
      idle,
      (v) => `${v} ${t('screen.set.min')}`,
    ),
  ]
}
// The host popup's resources row: duckdock vs overall cpu and memory; ⏎ lists the unified load rows and processes
// below it, a row a process or a group (⏎ folds it), and the view's row (⏎ turns tree / by chat).
function procItems(
  { host, procs, sys }: { host: string; procs: Procs; sys: HostInfo['sys'] },
  { setProcs }: { setProcs: HostInfo['setProcs'] },
): Item[] {
  const p = procs.host === host ? procs.p : undefined
  // open: the process sample its rows below render; closed: host.system's, which keeps polling
  const load = procs.open && p ? p.load : (sys?.host === host && sys.s) || p?.load
  const rows = load ? loadRows(load) : null
  const cpu = rows?.[0],
    mem = rows?.[1]
  const head: Item = {
    id: 'procs',
    left:
      cpu && mem
        ? `${t('procs.title')}: CPU ${cpu.ownText} ${cpu.allText}${cpu.level === 'err' ? ' HOT' : ''} · MEM ${mem.ownText} ${mem.allText}${mem.level === 'err' ? ' HOT' : ''}`
        : t('procs.title'),
    right: `⏎ ${t('tui.mcp.list')}`,
    keep: true,
    run: () => setProcs((x) => ({ ...x, open: !x.open })),
  }
  if (!procs.open) return [head]
  if (procs.host === host && procs.err) return [head, { left: `  ${procs.err}`, right: '', fg: C.err, keep: true }]
  if (!p) return [head, { left: `  ${t('common.loading')}`, right: '', fg: C.dim, keep: true }]
  const names = procNames(state.hosts.find((x) => x.name === host))
  const view: Item = {
    id: 'procs/view',
    left: `  ${[t('procs.tree'), t('procs.chats')].map((x, i) => ((i === 0) === (procs.view === 'tree') ? `[${x}]` : x)).join(' ')}`,
    right: '↻',
    keep: true,
    run: () => setProcs((x) => ({ ...x, view: x.view === 'tree' ? 'chats' : 'tree' })),
  }
  const fold = (k: string) =>
    setProcs((x) => ({
      ...x,
      closed: x.closed.has(k) ? new Set([...x.closed].filter((y) => y !== k)) : new Set([...x.closed, k]),
    }))
  return [
    head,
    ...hostLoadLines([p.load]).map((x) => ({ left: x.left, right: '', keep: true, lines: [x.cells] })),
    view,
    ...procRows(p, procs.view, 'mem', procs.closed, names).map((r) => ({
      left: `  ${'  '.repeat(r.depth)}${r.kids ? (r.open ? '▾' : '▸') : ' '} ${r.label}`,
      right: `${cpuText(r.cpu).padStart(7)} ${bytes(r.rss).padStart(10)}`,
      fg: C.dim,
      keep: true,
      ...(r.kids && { id: `procs/${r.key}`, run: () => fold(r.key) }),
    })),
  ]
}

// A root hostd whose agents would not start in bypass (rootBlocked): the warning, then ⏎ auto or ⏎ bypass anyway.
function rootItems(
  { host, blocked }: { host: string } & Partial<Pick<HostInfo, 'blocked'>>,
  { call, run, reread }: { call: Client['call']; run: Run; reread?: HostInfo['reread'] },
): Item[] {
  if (!state.hosts.find((h) => h.name === host)?.root || blocked?.host !== host || !blocked.agents.length) return []
  const fix = (how: RootFix) => () => run(fixRoot(call, host, how).then(() => reread?.(host)))
  return [
    { left: t('host.root.banner'), right: '', fg: C.warn, keep: true },
    { id: 'root/auto', left: `  ${t('host.root.toAuto')}`, right: '⏎', run: fix('auto') },
    {
      id: 'root/bypass',
      left: `  ${t('host.root.bypass')}`,
      right: t('host.root.bypassNote'),
      fg: C.err,
      run: fix('bypass'),
    },
  ]
}
// The host popup's sign-in rows, one per tool its status found: signed in, log out (red, the account beside it); else
// log in (codex by device code too, remote). Before the status: log in each; a missing tool has its install row.
function authItems(
  { host, missing }: { host: string } & Pick<HostInfo, 'missing'>,
  { run, login, logout, signing }: { run: Run } & Pick<Away, 'login' | 'logout' | 'signing'>,
): Item[] {
  const st = missing?.host === host ? missing.st : null
  const rows = LOGINS.flatMap((kind): Item[] => {
    if (st && !st.tools[kind]) return []
    // a sign-in hostd runs, its popup hidden: ⏎ shows it again
    const on = signing.get(`${host}/${kind}`)
    if (on)
      return [
        {
          id: `auth/${kind}`,
          left: t('tui.signinGoing', { agent: loginName(kind) }),
          right: on.code ?? '',
          fg: C.accentText,
          run: on.show,
        },
      ]
    const a = loginAuth(st, kind)
    // what the agent's config allows here (AgentAuth.policy), after its rows; a sign-in it forbids has none
    const note = !isForgeCli(kind) && policyNote(kind, a)
    const why = note ? [{ left: `  ${note}`, right: '', fg: C.dim, keep: true }] : []
    if (a?.auth === 'ok' && canLogout(kind)) {
      const info = new Map(a.info)
      return [
        {
          id: `auth/${kind}`,
          left: t('tui.logoutRow', { agent: loginName(kind) }),
          right: info.get('email') ?? info.get('account') ?? a.detail,
          fg: C.err,
          run: () => run(logout(host, kind)),
        },
        ...why,
      ]
    }
    if (a?.auth === 'ok') return why
    if (!allows(a, 'login')) return why
    return [
      {
        id: `auth/${kind}`,
        left: t('tui.loginRow', { agent: loginName(kind) }),
        right: '',
        run: () => run(login(host, kind)),
      },
      ...(!isForgeCli(kind) && deviceRow(host, kind)
        ? [
            {
              id: `device/${kind}`,
              left: t('tui.deviceRow', { agent: loginName(kind) }),
              right: '',
              run: () => run(login(host, kind, true)),
            },
          ]
        : []),
      ...why,
    ]
  })
  // hostd's warnings on the agents (a key beside a subscription, a secrets.json that does not read), as the app's
  // banners: after the sign-in rows, each once
  const warned = new Set(LOGINS.flatMap((k) => loginAuth(st, k)?.warning ?? []))
  return [...rows, ...[...warned].map((w) => ({ left: `  ${w}`, right: '', fg: C.warn, keep: true }))]
}
// The host popup's sign-in choice, per agent that takes an API key (AGENT_TRAITS key): its CLI login or the key; ⏎
// switches. The key's first use asks for it (a host secret, the agent env's ${secret:…} its chats read); back to the
// login keeps it saved. Then a row to replace a saved key.
function signinItems(
  { host, signin, missing }: { host: string } & Pick<HostInfo, 'signin' | 'missing'>,
  { call, run, setPop, loadSignin }: { call: Client['call']; run: Run; setPop: SetPop } & Pick<HostInfo, 'loadSignin'>,
): Item[] {
  if (signin?.host !== host) return []
  const st = missing?.host === host ? missing.st : null
  const ask = (text: string, save: (v: string) => Promise<unknown>) =>
    setPop((m) => ({ k: 'rename', text, q: '', up: m ?? undefined, save }))
  return AGENTS.flatMap((a): Item[] => {
    const key = AGENT_TRAITS[a].key
    if (!key || (st && !st.tools[a]) || !allows(st?.agents[a], 'key')) return []
    const use = (on: boolean) =>
      call(host, 'settings.setHost', {
        patch: { agents: { [a]: { env: { [key.env]: on ? secretRef(key.secret) : null } } } },
      })
    const setKey = (v: string) =>
      !v.trim()
        ? Promise.reject(new Error(t('tui.keyEmpty')))
        : call(host, 'secret.set', { name: key.secret, value: v.trim() })
            .then(() => use(true))
            .then(() => loadSignin(host))
    const used = signin.env[a]?.[key.env] === secretRef(key.secret),
      saved = signin.secrets.includes(key.secret),
      keyOnly = !allows(st?.agents[a], 'login') // the config forbids the CLI login: the key stays
    return [
      {
        id: `signin/${a}`,
        left: t('tui.signinRow', { agent: AGENT_NAME[a] }),
        right: t(used ? 'agents.api' : 'agents.cli'),
        keep: true,
        run: () =>
          used && keyOnly
            ? undefined
            : used || saved
              ? run(use(!used).then(() => loadSignin(host)))
              : ask(t('tui.keyPrompt', { agent: AGENT_NAME[a], env: key.env }), setKey),
      },
      ...(saved
        ? [
            {
              id: `key/${a}`,
              left: `  ${t('tui.keyReplace', { env: key.env })}`,
              right: used ? '' : t('tui.keyUnused'),
              fg: C.dim,
              run: () => ask(t('tui.keyPrompt', { agent: AGENT_NAME[a], env: key.env }), setKey),
            },
          ]
        : []),
    ]
  })
}
function installRow(
  host: string,
  tool: Tool,
  x: { version?: string | null } | null | undefined,
  go: () => unknown,
): Item {
  // The app's Version (client/installs.ts versionLook): ↓ a newer one or missing, a spinner and the target while it
  // runs, a red ! with the error once it failed (enter: its log).
  const v = versionLook(host, tool, x)
  const cur = v.current ?? '—'
  if (v.state === 'run')
    return {
      id: `install/${tool}`,
      left: tool,
      right: '',
      keep: true,
      lines: [
        [
          [`${tool}  `, C.text],
          'spin',
          v.run!.queued
            ? [` ${t('tui.queued', { tool })}`, C.dim]
            : v.run!.terminal
              ? [` ${t('tui.terminal', { tool })}`, C.dim]
              : [` ${v.run!.up ? (v.next ?? '') : t('tui.installing', { tool })}`, C.ok],
        ],
      ],
    }
  if (v.state === 'fail')
    return {
      id: `install/${tool}`,
      left: tool,
      right: t('install.showLog'),
      run: v.run!.show,
      lines: [
        [
          [`${tool}  ${cur} `, C.text],
          ['!', C.err],
          [`  ${v.error ?? ''}`, C.err],
        ],
      ],
    }
  if (v.state === 'done')
    return {
      id: `install/${tool}`,
      left: tool,
      right: '',
      keep: true,
      lines: [
        [
          [`${tool}  ${cur} `, C.text],
          ['✓', C.ok],
        ],
      ],
    }
  return {
    id: `install/${tool}`,
    left: tool,
    right: '',
    keep: true,
    run: go,
    lines: [
      [
        [`${tool}  ${cur} `, C.text],
        ['↓', C.ok],
        [` ${v.state === 'v2' ? 'v2' : (v.next ?? '')}${v.channel ? ` · ${t(`channel.${v.channel}`)}` : ''}`, C.dim],
      ],
    ],
  }
}
// Update all, while there is a newer tool or agent, and the host's rule for updates by hostd itself: what the human
// types is the setting's own text, hostd's schema refuses another.
function autoUpdateItems(
  { host, autoUpdate }: { host: string } & Partial<Pick<HostInfo, 'autoUpdate'>>,
  { call, run, setPop, reread }: { call: Client['call']; run: Run; setPop: SetPop } & Pick<HostInfo, 'reread'>,
): Item[] {
  const n = newerOf(host).list.length
  const own = autoUpdate?.own,
    save = (q: string) =>
      call(host, 'settings.setHost', { patch: { autoUpdate: q.trim() || null } }).then(() => reread(host))
  return [
    ...(n
      ? [
          {
            id: 'updateAll',
            left: t('autoUpdate.all', { n }),
            right: '⏎',
            keep: true,
            run: () => run(updateAll({ call }, host)),
          },
        ]
      : []),
    ...(autoUpdate?.host === host
      ? [
          {
            id: 'autoUpdate',
            left: `${t('autoUpdate.title')}: ${autoUpdateWord(own ?? autoUpdate.app ?? 'off')}${own ? '' : ` (${t('autoUpdate.asGroup')})`}`,
            right: '⏎',
            run: () =>
              setPop((m) => ({ k: 'rename', text: t('autoUpdate.prompt'), q: own ?? '', up: m ?? undefined, save })),
          },
        ]
      : []),
  ]
}

// The host popup's rows, by group: the host (versions, the machine's facts, its load, a browser through a remote host,
// a root hostd's fix), its agents' sign-in, its own settings (group, history, hub, MCP servers, the factory's with its
// lab on), then installs and updates. Each row that runs has an id: the popup opens on one, and the facts load above it.
export function hostItems(
  {
    host,
    sys,
    keep,
    group,
    blocked,
    missing,
    signin,
    lab,
    mcp,
    mcpOpen,
    hubArm,
    update,
    procs,
    terms,
    sandbox,
    lend,
    autoUpdate,
    screen,
  }: { host: string; lab?: boolean; procs?: Procs } & Pick<Ver, 'update'>
    & Pick<HostInfo, 'sys' | 'keep' | 'missing' | 'signin' | 'mcp' | 'mcpOpen' | 'hubArm'>
    & Partial<Pick<HostInfo, 'blocked' | 'group' | 'terms' | 'sandbox' | 'lend' | 'autoUpdate' | 'screen'>>,
  {
    call,
    run,
    setPop,
    loadSignin,
    login,
    logout,
    install,
    signing,
    reread,
    setGroup,
    openFacSettings,
    setHub,
    setHubArm,
    setMcpOpen,
    selfUpdate,
    check,
    setProcs,
    openTerm,
  }: {
    call: Client['call']
    openTerm?: (n?: number) => unknown // its terminal n, else a new one
    setPop: SetPop
    loadSignin: HostInfo['loadSignin']
    setProcs?: HostInfo['setProcs']
    run: Run
    reread: HostInfo['reread']
    setGroup?: HostInfo['setGroup']
    setHub: (hub: string | null) => Promise<unknown>
  } & Pick<Away, 'login' | 'logout' | 'install' | 'signing'>
    & VerActs
    & Pick<FactorySettingsHook, 'openFacSettings'>
    & Pick<HostInfo, 'setHubArm' | 'setMcpOpen'>,
): Item[] {
  const facts: [string, string][] =
    sys?.host !== host ? [[t('common.loading'), '']] : sys.err ? [[sys.err, '']] : systemRows(sys.s!)
  const pad = Math.max(...facts.map(([k]) => width(k)))
  return grouped([
    [
      t('agents.col.host'),
      [
        ...verItems({ host }),
        ...facts.map(([k, v]) => ({
          left: `${k.padEnd(pad)}  ${v}`,
          right: '',
          fg: sys?.err ? C.err : C.dim,
          keep: true,
        })),
        ...(procs && setProcs ? procItems({ host, procs, sys }, { setProcs }) : []),
        ...(host !== 'local'
          ? [
              {
                id: 'browser',
                left: t('tui.browserRow'),
                right: '',
                run: () => run(hostBrowse(host, undefined, undefined, loginLog)),
              },
            ]
          : []),
        ...rootItems({ host, blocked }, { call, run, reread }),
      ],
    ],
    [t('dock.terms'), openTerm ? termItems(terms ?? [], openTerm) : []],
    [
      t('settings.page.agents'),
      [
        ...authItems({ host, missing }, { run, login, logout, signing }),
        ...signinItems({ host, signin, missing }, { call, run, setPop, loadSignin }),
      ],
    ],
    [
      t('menu.hostSettings'),
      [
        // its group: the next one of the source's on each enter
        ...(group?.host === host && setGroup
          ? [
              {
                id: 'group',
                left: `${t('groups.col.group')}: ${groupName(group.groups, group.id)}`,
                right: '↻',
                keep: true,
                run: () => {
                  const l = groupList(group.groups),
                    i = l.findIndex((x) => x.id === group.id)
                  void run(setGroup(host, l[(i + 1) % l.length]!.id))
                },
              },
            ]
          : []),
        ...(keep?.host === host
          ? [
              {
                id: 'keep',
                left: `${t('settings.adv.keep')}: ${
                  keep.own === 'off'
                    ? t('tui.off')
                    : keep.own === undefined
                      ? `${daysWord(keep.app ?? RETENTION_DAYS)} (${t('settings.asAllHosts')})`
                      : t('settings.adv.keepDays', { n: keep.own })
                }`,
                right: '↻',
                keep: true,
                // the default (off), then each of KEEP longer than the host's own, then back (the app sets any other)
                run: () => {
                  const cur = keep.own
                  const own = cur === undefined ? KEEP[0] : cur === 'off' ? undefined : KEEP.find((d) => d > cur)
                  void run(
                    call(host, 'settings.setHost', { patch: { retentionDays: own ?? null } }).then(() => reread(host)),
                  )
                },
              },
            ]
          : []),
        ...hubItems({ host, mcp, hubArm }, { run, setHub, setHubArm }),
        ...mcpItems({ host, mcp, mcpOpen }, { setMcpOpen }),
        ...(lab
          ? [{ id: 'factory', left: t('factorySettings.open'), right: '', run: () => openFacSettings(host) }]
          : []),
      ],
    ],
    [t('sandbox.title'), sandboxItems({ host, sandbox }, { call, run, reread, install })],
    [t('lend.title'), lendItems({ host, lend }, { call, run, reread })],
    [t('settings.page.screen'), screenItems({ host, screen }, { call, run, reread })],
    [
      t('tui.group.updates'),
      [
        ...(missing?.host === host ? (missing.tools as Tool[]) : []).map((tool) =>
          installRow(host, tool, missing!.st.tools[tool], () => run(install(host, tool))),
        ),
        ...(missing?.host === host ? (Object.entries(peekUpdates(host)?.latest ?? {}) as [Tool, string][]) : [])
          .filter(([tool]) => missing!.st.tools[tool] && !missing!.tools.includes(tool)) // a v1 one: its install row above
          .map(([tool]) =>
            installRow(host, tool, missing!.st.tools[tool], () =>
              run(install(host, tool, { via: missing!.st.tools[tool]!.via })),
            ),
          ),
        ...autoUpdateItems({ host, autoUpdate }, { call, run, setPop, reread }),
        ...updateItems({ update }, { selfUpdate, check }),
      ],
    ],
  ])
}
