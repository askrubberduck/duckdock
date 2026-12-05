import { AGENT_TRAITS } from '../../agents.ts'
import { allows, deviceRow, policyNote } from '../../client/agent-login.ts'
import { hostBrowse } from '../../client/browse.ts'
import { loginLog } from '../../client/held.ts'
import { membersOf } from '../../client/hub.ts'
import { versionLook } from '../../client/installs.ts'
import { groupList, groupName } from '../../client/kit-look.ts'
import { AGENT_NAME, daysWord, fmtTime } from '../../client/look.ts'
import { canLogout, loginAuth, LOGINS, loginName } from '../../client/native.ts'
import { cpuText, memText, procNames, procRows } from '../../client/procs.ts'
import { fixRoot, type RootFix } from '../../client/rules-edit.ts'
import { peekUpdates } from '../../client/scope.ts'
import { dockHub, hubOf, notify, state } from '../../client/store.ts'
import { loadRows, systemRows } from '../../client/system.ts'
import { type Client, type SelfUpdate } from '../../client/types.ts'
import { byHand, offer, unwait, wait } from '../../client/update-offer.ts'
import { t } from '../../i18n/index.ts'
import { type Installable } from '../../install-cmd.ts'
import {
  AGENTS,
  ARTIFACT_COPY,
  ARTIFACT_DIR,
  COMMENT_WAKE,
  RETENTION_DAYS,
  VERSION,
  STYLE_DEFAULT,
  STYLES,
  secretRef,
  type HostSettings,
} from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { type FactorySettingsHook } from '../hooks/use-factory-settings.ts'
import { type HostInfo, type Procs } from '../hooks/use-host-info.ts'
import { width } from '../keys.ts'
import { run } from '../nav.ts'
import { C } from '../views.tsx'
import { hostLoadLines } from './host-load.ts'
import { type Item, type Run, type SetPop } from './pop.ts'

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
  if (!update) return [{ left: t('tui.selfUpdate.check'), right: '⏎', keep: true, run: () => run(check()) }]
  const { latest, brew } = update
  const row = {
    left: t('tui.selfUpdate.row', { version: latest }),
    right: '⏎',
    run: () => (brew ? run(selfUpdate(latest, brew)) : notify(byHand(latest))),
  }
  if (!brew) return [row]
  // The update box's wait (client/update-offer.ts): once no chat works, or called off.
  return [
    row,
    offer.waiting === latest
      ? { left: t('tui.selfUpdate.unwaitRow', { version: latest }), right: '⏎', run: unwait }
      : { left: t('tui.selfUpdate.waitRow', { version: latest }), right: '⏎', run: () => wait(latest) },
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
    hubArm ? { left: armed, right: '⏎', run: act } : { left, right, keep: true, run: () => setHubArm(true) }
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
      right: `${cpuText(r.cpu).padStart(7)} ${memText(r.rss).padStart(10)}`,
      fg: C.dim,
      keep: true,
      ...(r.kids && { run: () => fold(r.key) }),
    })),
  ]
}

// A root hostd whose agents would not start in bypass (rootBlocked): the warning, then ⏎ auto or ⏎ bypass anyway.
function rootItems(
  { host, blocked }: { host: string } & Partial<Pick<HostInfo, 'blocked'>>,
  { call, run, setBlocked }: { call: Client['call']; run: Run; setBlocked?: HostInfo['setBlocked'] },
): Item[] {
  if (!state.hosts.find((h) => h.name === host)?.root || blocked?.host !== host || !blocked.agents.length) return []
  const fix = (how: RootFix) => () => run(fixRoot(call, host, how).then(() => setBlocked?.({ host, agents: [] })))
  return [
    { left: t('host.root.banner'), right: '', fg: C.warn, keep: true },
    { left: `  ${t('host.root.toAuto')}`, right: '⏎', run: fix('auto') },
    { left: `  ${t('host.root.bypass')}`, right: t('host.root.bypassNote'), fg: C.err, run: fix('bypass') },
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
          left: t('tui.signinGoing', { agent: loginName(kind) }),
          right: on.code ?? '',
          fg: C.accentText,
          run: on.show,
        },
      ]
    const a = loginAuth(st, kind)
    // what the agent's config allows here (AgentAuth.policy), after its rows; a sign-in it forbids has none
    const note = kind !== 'gh' && policyNote(kind, a)
    const why = note ? [{ left: `  ${note}`, right: '', fg: C.dim, keep: true }] : []
    if (a?.auth === 'ok' && canLogout(kind)) {
      const info = new Map(a.info)
      return [
        {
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
      { left: t('tui.loginRow', { agent: loginName(kind) }), right: '', run: () => run(login(host, kind)) },
      ...(kind !== 'gh' && deviceRow(host, kind)
        ? [{ left: t('tui.deviceRow', { agent: loginName(kind) }), right: '', run: () => run(login(host, kind, true)) }]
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
  tool: Installable,
  x: { version?: string | null } | null | undefined,
  go: () => unknown,
): Item {
  // The app's Version (client/installs.ts versionLook): ↑ a newer one, ↓ missing, a spinner and the target while it
  // runs, a red ! with the error once it failed (enter: its log).
  const v = versionLook(host, tool, x)
  const cur = v.current ?? '—'
  if (v.state === 'run')
    return {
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
  const arrow = v.state === 'missing' ? '↓' : '↑'
  return {
    left: tool,
    right: '',
    keep: true,
    run: go,
    lines: [
      [
        [`${tool}  ${cur} `, C.text],
        [arrow, C.ok],
        [` ${v.state === 'v2' ? 'v2' : (v.next ?? '')}`, C.dim],
      ],
    ],
  }
}
// Every project's artifact values (dock.json).
const artItems = (
  app: NonNullable<HostInfo['dock']>,
  { run, saveDock }: { run: Run; saveDock: FactorySettingsHook['saveDock'] },
): Item[] => {
  const copy = app.artifactCopy ?? ARTIFACT_COPY,
    wake = app.commentWake ?? COMMENT_WAKE,
    next = wake === 'always' ? 'idle' : 'always'
  const row = (title: string, word: string) => `${title}: ${word} (${t('accounts.scope')})`
  return [
    {
      left: row(t('settings.project.artifactCopy'), t(copy ? 'tui.on' : 'tui.off')),
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ artifactCopy: !copy === ARTIFACT_COPY ? null : !copy })),
    },
    {
      left: row(t('settings.project.artifactDir'), app.artifactDir ?? ARTIFACT_DIR),
      right: '',
      keep: true,
      run: () => notify(t('settings.project.artifactDirHint')),
    },
    {
      left: row(
        t('settings.project.commentWake'),
        t(wake === 'idle' ? 'settings.project.wakeIdle' : 'settings.project.wakeAlways'),
      ),
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ commentWake: next === COMMENT_WAKE ? null : next })),
    },
  ]
}
// Every host's chats (dock.json): the answer style, each in turn, and the human's send mid-turn.
const chatItems = (
  app: NonNullable<HostInfo['dock']>,
  { run, saveDock }: { run: Run; saveDock: FactorySettingsHook['saveDock'] },
): Item[] => {
  const style = app.style ?? STYLE_DEFAULT,
    next = STYLES[(STYLES.indexOf(style) + 1) % STYLES.length]!
  return [
    {
      left: `${t('settings.style')}: ${t(`settings.style.${style}`)} (${t('accounts.scope')})`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ style: next === STYLE_DEFAULT ? null : next })),
    },
    {
      left: `${t('settings.steer')}: ${t(`settings.steer.${app.steer ? 'steer' : 'queue'}`)} (${t('accounts.scope')})`,
      right: '↻',
      keep: true,
      run: () => void run(saveDock({ steer: !app.steer || null })),
    },
  ]
}
// The host popup's rows: a browser through a remote host, its sign-in rows, install what is missing, update what is old,
// its hub and MCP servers, its factory settings (the factory's lab on), then the machine's facts.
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
    groupSteps,
    dock,
    arts,
  }: { host: string; lab?: boolean; procs?: Procs; groupSteps?: boolean; arts?: boolean } & Pick<Ver, 'update'>
    & Pick<HostInfo, 'sys' | 'keep' | 'missing' | 'signin' | 'mcp' | 'mcpOpen' | 'hubArm'>
    & Partial<Pick<HostInfo, 'blocked' | 'dock' | 'group'>>,
  {
    call,
    run,
    setPop,
    loadSignin,
    login,
    logout,
    install,
    signing,
    setKeep,
    setGroup,
    setBlocked,
    openFacSettings,
    setHub,
    setHubArm,
    setMcpOpen,
    selfUpdate,
    check,
    setProcs,
    saveDock,
  }: {
    call: Client['call']
    setPop: SetPop
    loadSignin: HostInfo['loadSignin']
    setProcs?: HostInfo['setProcs']
    saveDock?: FactorySettingsHook['saveDock']
    run: Run
    setKeep: HostInfo['setKeep']
    setGroup?: HostInfo['setGroup']
    setBlocked?: HostInfo['setBlocked']
    setHub: (hub: string | null) => Promise<unknown>
  } & Pick<Away, 'login' | 'logout' | 'install' | 'signing'>
    & VerActs
    & Pick<FactorySettingsHook, 'openFacSettings'>
    & Pick<HostInfo, 'setHubArm' | 'setMcpOpen'>,
): Item[] {
  const facts: [string, string][] =
    sys?.host !== host ? [[t('common.loading'), '']] : sys.err ? [[sys.err, '']] : systemRows(sys.s!)
  const pad = Math.max(...facts.map(([k]) => width(k)))
  return [
    ...verItems({ host }),
    ...(host !== 'local'
      ? [{ left: t('tui.browserRow'), right: '', run: () => run(hostBrowse(host, undefined, undefined, loginLog)) }]
      : []),
    ...rootItems({ host, blocked }, { call, run, setBlocked }),
    ...authItems({ host, missing }, { run, login, logout, signing }),
    ...signinItems({ host, signin, missing }, { call, run, setPop, loadSignin }),
    ...(dock && saveDock ? chatItems(dock, { run, saveDock }) : []),
    // every host's (dock.json): this client's chats fold steps
    ...(groupSteps !== undefined && saveDock
      ? [
          {
            left: `${t('settings.groupSteps')}: ${t(groupSteps ? 'settings.switchOn' : 'settings.switchOff')} (${t('accounts.scope')})`,
            right: '↻',
            keep: true,
            run: () => void run(saveDock({ groupSteps: groupSteps ? false : null })),
          },
        ]
      : []),
    // every project's artifacts (dock.json), the Labs' artifacts on; a project's own are in its trust popup
    ...(arts && dock && saveDock ? artItems(dock, { run, saveDock }) : []),
    // its group: the next one of the source's on each enter
    ...(group?.host === host && setGroup
      ? [
          {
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
                call(host, 'settings.setHost', { patch: { retentionDays: own ?? null } }).then(() =>
                  setKeep({ ...keep, own }),
                ),
              )
            },
          },
        ]
      : []),
    ...hubItems({ host, mcp, hubArm }, { run, setHub, setHubArm }),
    ...mcpItems({ host, mcp, mcpOpen }, { setMcpOpen }),
    ...(procs && setProcs ? procItems({ host, procs, sys }, { setProcs }) : []),
    ...(lab ? [{ left: t('factorySettings.open'), right: '', run: () => openFacSettings(host) }] : []),
    ...(missing?.host === host ? (missing.tools as Installable[]) : []).map((tool) =>
      installRow(host, tool, missing!.st.tools[tool], () => run(install(host, tool))),
    ),
    ...(missing?.host === host ? (Object.entries(peekUpdates(host)?.latest ?? {}) as [Installable, string][]) : [])
      .filter(([tool]) => missing!.st.tools[tool] && !missing!.tools.includes(tool)) // a v1 one: its install row above
      .map(([tool]) =>
        installRow(host, tool, missing!.st.tools[tool], () =>
          run(install(host, tool, { via: missing!.st.tools[tool]!.via })),
        ),
      ),
    ...updateItems({ update }, { selfUpdate, check }),
    ...facts.map(([k, v]) => ({
      left: `${k.padEnd(pad)}  ${v}`,
      right: '',
      fg: sys?.err ? C.err : C.dim,
      keep: true,
    })),
  ]
}
