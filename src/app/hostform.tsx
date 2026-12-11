/** @jsxImportSource react */
// The host form (Add host › New host, Settings › host › Connection) and CheckList, Check connection's steps. The form's
// one value is the Host block's text (client/sshconfig.ts): a field rewrites its own line, the raw editor all of them,
// and lines without a field (options, comments) stay where they are.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import type { Admin, CheckStep, Step } from '../client/deploy.ts'
import type { RootFix } from '../client/rules-edit.ts'
import { aliasOf, blockError, DEFAULT_BIN, extra, kv, validAlias, validKeyFile } from '../client/sshconfig.ts'
import { t } from '../i18n/index.ts'
import type { SshAlias, SshKey } from '../serve/wire.ts'
import type { WsClient } from './app-types.ts'
import { copy } from './tauri.ts'
import { Term } from './term.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { IconButton, Switch } from './ui/ui.tsx'

// ssh_config(5)'s keywords: any other keyword marks its line in the raw editor.
const KEYWORDS = [
  'AddKeysToAgent',
  'AddressFamily',
  'BatchMode',
  'BindAddress',
  'BindInterface',
  'CanonicalDomains',
  'CanonicalizeFallbackLocal',
  'CanonicalizeHostname',
  'CanonicalizeMaxDots',
  'CanonicalizePermittedCNAMEs',
  'CASignatureAlgorithms',
  'CertificateFile',
  'ChannelTimeout',
  'CheckHostIP',
  'Ciphers',
  'ClearAllForwardings',
  'Compression',
  'ConnectionAttempts',
  'ConnectTimeout',
  'ControlMaster',
  'ControlPath',
  'ControlPersist',
  'DynamicForward',
  'EnableEscapeCommandline',
  'EnableSSHKeysign',
  'EscapeChar',
  'ExitOnForwardFailure',
  'FingerprintHash',
  'ForkAfterAuthentication',
  'ForwardAgent',
  'ForwardX11',
  'ForwardX11Timeout',
  'ForwardX11Trusted',
  'GatewayPorts',
  'GlobalKnownHostsFile',
  'GSSAPIAuthentication',
  'GSSAPIDelegateCredentials',
  'HashKnownHosts',
  'HostbasedAcceptedAlgorithms',
  'HostbasedAuthentication',
  'HostKeyAlgorithms',
  'HostKeyAlias',
  'HostName',
  'IdentitiesOnly',
  'IdentityAgent',
  'IdentityFile',
  'IgnoreUnknown',
  'Include',
  'IPQoS',
  'KbdInteractiveAuthentication',
  'KbdInteractiveDevices',
  'KexAlgorithms',
  'KnownHostsCommand',
  'LocalCommand',
  'LocalForward',
  'LogLevel',
  'LogVerbose',
  'MACs',
  'NoHostAuthenticationForLocalhost',
  'NumberOfPasswordPrompts',
  'ObscureKeystrokeTiming',
  'PasswordAuthentication',
  'PermitLocalCommand',
  'PermitRemoteOpen',
  'PKCS11Provider',
  'Port',
  'PreferredAuthentications',
  'ProxyCommand',
  'ProxyJump',
  'ProxyUseFdpass',
  'PubkeyAcceptedAlgorithms',
  'PubkeyAuthentication',
  'RefuseConnection',
  'RekeyLimit',
  'RemoteCommand',
  'RemoteForward',
  'RequestTTY',
  'RequiredRSASize',
  'RevokedHostKeys',
  'SecurityKeyProvider',
  'SendEnv',
  'ServerAliveCountMax',
  'ServerAliveInterval',
  'SessionType',
  'SetEnv',
  'StdinNull',
  'StreamLocalBindMask',
  'StreamLocalBindUnlink',
  'StrictHostKeyChecking',
  'SyslogFacility',
  'Tag',
  'TCPKeepAlive',
  'Tunnel',
  'TunnelDevice',
  'UpdateHostKeys',
  'User',
  'UserKnownHostsFile',
  'VerifyHostKeyDNS',
  'VersionAddendum',
  'VisualHostKey',
  'WarnWeakCrypto',
  'XAuthLocation',
]
const KW = new Set(KEYWORDS.map((k) => k.toLowerCase()))

// The fields' keywords, in the order a new line goes in; any other option is edited in the raw block (Expert).
const ORDER = ['host', 'hostname', 'user', 'port', 'identityfile', 'identitiesonly', 'identityagent', 'proxyjump']
const NAME: Record<string, string> = {
  host: 'Host',
  hostname: 'HostName',
  user: 'User',
  port: 'Port',
  identityfile: 'IdentityFile',
  identitiesonly: 'IdentitiesOnly',
  identityagent: 'IdentityAgent',
  proxyjump: 'ProxyJump',
}

// The form's ssh-agent choice is this value; another IdentityAgent (a socket, none) is the user's, left alone.
const AGENT = 'SSH_AUTH_SOCK'
export function formOf(raw: string) {
  const v = (k: string) =>
    raw
      .split('\n')
      .map(kv)
      .find((x) => x?.key === k)?.value ?? '' // the first: ssh's
  return {
    name: aliasOf(raw),
    host: v('hostname'),
    user: v('user'),
    port: v('port'),
    key: v('identityfile'),
    agent: v('identityagent') === AGENT,
    jump: v('proxyjump'),
    bin: extra(raw, 'bin') ?? '',
  }
}
// raw with keyword k's (first) line set to value, as the field edits it: empty removes it, a new one goes after the fields
// before it in ORDER. A line's indent and trailing comment stay; a value with a space or # is quoted, as ssh reads it.
export function put(raw: string, k: string, value: string) {
  const ls = raw.split('\n'),
    at = ls.findIndex((l) => kv(l)?.key === k),
    line = `${NAME[k]} ${/[\s#]/.test(value) ? `"${value}"` : value}`
  const comment = at >= 0 && kv(ls[at]!)!.comment
  if (at >= 0)
    value || k === 'host'
      ? (ls[at] = /^\s*/.exec(ls[at]!)![0] + line + (comment ? ` ${comment}` : ''))
      : ls.splice(at, 1)
  else if (value) {
    let after = -1
    ls.forEach((l, n) => {
      const i = ORDER.indexOf(kv(l)?.key ?? '')
      if (i >= 0 && i < ORDER.indexOf(k)) after = n
    })
    ls.splice(after + 1, 0, k === 'host' ? line : `  ${line}`)
  }
  return ls.join('\n')
}
const setBin = (raw: string, bin: string) => {
  const ls = raw.split('\n'),
    at = ls.findIndex((l) => /^\s*#duckdock\s+bin=/.test(l))
  if (at >= 0) bin ? (ls[at] = `  #duckdock bin=${bin}`) : ls.splice(at, 1)
  else if (bin) ls.push(`  #duckdock bin=${bin}`)
  return ls.join('\n')
}
// The first line that is no block duckdock saves: its own check, then a keyword ssh doesn't know. alias: the page's own
// (no Name field): the Host line's errors show here, and it can't change.
function rawError(raw: string, alias?: string) {
  const b = blockError(raw),
    ls = raw.split('\n')
  const u = ls.findIndex((l) => {
    const x = kv(l)
    return !!x && !KW.has(x.key) && x.key !== 'host'
  })
  if (b && (u < 0 || b.line <= u + 1)) {
    if (alias === undefined && (b.code === 'alias' || b.code === 'pattern')) return null // the Name field's
    return { line: b.line, msg: t(`host.raw.${b.code}`, { key: b.key ?? '' }) }
  }
  if (alias !== undefined && aliasOf(raw) !== alias)
    return { line: ls.findIndex((l) => kv(l)?.key === 'host') + 1, msg: t('host.raw.rename', { alias }) }
  return u < 0 ? null : { line: u + 1, msg: t('host.raw.unknown', { key: ls[u]!.trim().split(/[\s=]/)[0]! }) }
}
type Errs = Partial<Record<'name' | 'host' | 'port' | 'raw', string>>
// taken: a name already an alias (Add host's New host). alias: the host's own, for a form without a Name field.
export function formErrors(raw: string, o: { taken?: (alias: string) => boolean; alias?: string } = {}): Errs {
  const f = formOf(raw),
    e: Errs = {},
    r = rawError(raw, o.alias)
  if (o.alias === undefined) {
    // with an alias, no Name field: the raw line says it
    if (!f.name) e.name = t('host.err.name')
    else if (!validAlias(f.name) || /[\s*?!,]/.test(f.name)) e.name = t('host.err.nameBad')
    else if (o.taken?.(f.name)) e.name = t('host.err.nameTaken', { name: f.name })
  }
  if (!f.host) e.host = t('host.err.host')
  else if (/\s/.test(f.host)) e.host = t('host.err.hostSpace')
  if (f.port && !(/^\d+$/.test(f.port) && +f.port >= 1 && +f.port <= 65535)) e.port = t('host.err.port')
  if (r) e.raw = t('host.raw.line', { n: r.line, msg: r.msg })
  return e
}
const cmdParts = (raw: string) => {
  const f = formOf(raw)
  return {
    flags: [...(f.jump ? [['-J', f.jump]] : []), ...(!f.agent && f.key ? [['-i', f.key]] : [])],
    dest: `${f.user ? `${f.user}@` : ''}${f.host || '<host>'}`,
    port: f.port && f.port !== '22' ? f.port : '',
  }
}
// The ssh command the form amounts to, for a terminal (duckdock's ssh_config is no file a plain `ssh` reads).
export const cmdOf = (raw: string) => {
  const c = cmdParts(raw)
  return ['ssh', ...c.flags.flat(), c.dest, ...(c.port ? ['-p', c.port] : [])].join(' ')
}

// Add host's new key: raw with its path and IdentitiesOnly (ssh offers that key alone); the file name's error, a name
// that a key in ~/.ssh has too.
export const withKey = (raw: string, path: string) => put(put(raw, 'identityfile', path), 'identitiesonly', 'yes')
export const keyFileError = (name: string, keys: SshKey[]) =>
  !validKeyFile(name)
    ? t('host.err.keyFile')
    : keys.some((k) => k.path === `~/.ssh/${name}`)
      ? t('host.err.keyTaken', { name })
      : ''
// fixed: the key is made, its name stays.
export function KeyFileField({
  name,
  err,
  fixed,
  set,
}: {
  name: string
  err: string
  fixed?: boolean
  set: (name: string) => void
}) {
  return (
    <div className="vstack gap-1">
      <label
        className="xs muted"
        htmlFor="hf-kf"
      >
        {t('host.f.keyFile')}
      </label>
      <div className="combo">
        <span
          className="mono"
          aria-hidden="true"
        >
          ~/.ssh/
        </span>
        <input
          id="hf-kf"
          className="mono grow"
          value={name}
          readOnly={fixed}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!err || undefined}
          aria-describedby={err ? 'hf-kf-e' : undefined}
          onChange={(e) => set(e.target.value.trim())}
        />
      </div>
      {err ? (
        <span
          className="xs err"
          id="hf-kf-e"
        >
          {err}
        </span>
      ) : (
        <span className="xs muted">{t('host.f.keyFileHelp')}</span>
      )}
    </div>
  )
}
// The new key's one password login, in a terminal on this machine: exit 0 (the key is in authorized_keys) calls done.
export function KeyLogin({ client, argv, done }: { client: WsClient; argv: string[]; done: () => void }) {
  const [n, setN] = useState(0),
    [failed, setFailed] = useState(false)
  return (
    <div className="vstack">
      <div className="output dlg-term">
        <Term
          key={n}
          client={client}
          host="local"
          argv={argv}
          active
          onExit={(code) => (code === 0 ? done() : setFailed(true))}
        />
      </div>
      {failed ? (
        <div className="spread">
          <span className="xs err">{t('host.key.passFail')}</span>
          <button
            className="btn sm"
            onClick={() => (setFailed(false), setN(n + 1))}
          >
            {t('host.key.retry')}
          </button>
        </div>
      ) : (
        <span className="xs muted">{t('host.key.passNote')}</span>
      )}
    </div>
  )
}

type Wrap = (id: string, title: string, body: ReactNode, head?: ReactNode) => ReactNode
// isNew: a Name field and names already taken refused. wrap: each group in a section of its own (the settings page);
// without, one form (the dialog). setExpert: the Expert switch in its section's head (the dialog has it in its footer).
// keys: ~/.ssh's private keys for the key menu, after the known aliases' own. fresh: the menu's new key (Add host's;
// the dialog puts its path in IdentityFile). after: the dialog's own fields, before the command.
export function HostForm({
  raw,
  set,
  aliases,
  keys: found = [],
  alias,
  readOnly,
  expert,
  setExpert,
  wrap,
  fresh,
  after,
}: {
  raw: string
  set: (raw: string) => void
  aliases: SshAlias[]
  keys?: SshKey[]
  alias?: string
  readOnly?: boolean
  expert: boolean
  setExpert?: (on: boolean) => void
  wrap?: Wrap
  fresh?: { on: boolean; path: string; set: (on: boolean) => void }
  after?: ReactNode
}) {
  const isNew = alias === undefined,
    f = formOf(raw),
    errs = formErrors(raw, isNew ? { taken: (n) => aliases.some((a) => a.alias === n) } : { alias })
  const [touched, setTouched] = useState(() => new Set<string>())
  const touch = (...ks: string[]) => setTouched((s) => new Set([...s, ...ks]))
  const key = (k: string) => (
    set(put(f.agent ? put(raw, 'identityagent', '') : raw, 'identityfile', k)),
    fresh?.on && fresh.set(false)
  )
  const isFresh = !!fresh?.on
  const inAgent = new Set(found.filter((k) => k.agent).map((k) => k.path))
  const keys = [
    ...new Set([...aliases.map((a) => a.identity).filter((k): k is string => !!k), ...found.map((k) => k.path)]),
  ]

  const fld = (
    id: 'name' | 'host' | 'user' | 'port',
    k: string,
    value: string,
    ph: string,
    o: { req?: boolean; help?: ReactNode } = {},
  ) => {
    const e = touched.has(id) ? errs[id as keyof Errs] : undefined
    return (
      <div className="vstack gap-1">
        <label
          className="xs muted"
          htmlFor={`hf-${id}`}
        >
          <span>
            {t(`host.f.${id}`)}
            {o.req && !readOnly && <span className="faint"> {t('host.f.required')}</span>}
          </span>
        </label>
        <input
          id={`hf-${id}`}
          className="input mono w-full"
          value={value}
          placeholder={ph}
          readOnly={readOnly}
          spellCheck={false}
          autoComplete="off"
          inputMode={id === 'port' ? 'numeric' : undefined}
          aria-invalid={!!e || undefined}
          aria-describedby={e ? `hf-${id}-e` : undefined}
          onBlur={() => touch(id)}
          onChange={(ev) => (touch(id), set(put(raw, k, ev.target.value.trim())))}
        />
        {e ? (
          <span
            className="xs err"
            id={`hf-${id}-e`}
          >
            {e}
          </span>
        ) : (
          o.help && <span className="xs muted">{o.help}</span>
        )}
      </div>
    )
  }
  const addr = (
    <div className="hf-grid addr">
      {fld('host', 'hostname', f.host, t('host.f.hostPh'), { req: true })}
      {fld('user', 'user', f.user, t('host.f.userPh'))}
      {fld('port', 'port', f.port, '22')}
    </div>
  )
  const ident = (
    <div className="vstack gap-1">
      <label
        className="xs muted"
        htmlFor="hf-key"
      >
        {t('host.f.key')}
      </label>
      <div className="combo">
        <input
          id="hf-key"
          className={f.agent ? 'grow' : 'mono grow'}
          value={f.agent ? '' : f.key}
          placeholder={f.agent ? t('host.f.agentPh') : '~/.ssh/id_ed25519'}
          readOnly={readOnly || f.agent || isFresh}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => key(e.target.value.trim())}
        />
        <MenuButton
          className="combo-btn"
          label={t('host.f.keyPick')}
          disabled={readOnly}
          items={() => [
            ...keys.map((k) => ({
              label: k,
              hint: inAgent.has(k) ? t('host.f.inAgent') : undefined,
              checked: !f.agent && !isFresh && f.key === k,
              act: () => key(k),
            })),
            ...(keys.length ? [null] : []),
            {
              label: t('host.f.agent'),
              checked: f.agent,
              act: () => (
                set(
                  f.agent ? put(raw, 'identityagent', '') : put(put(raw, 'identityfile', ''), 'identityagent', AGENT),
                ),
                isFresh && fresh!.set(false)
              ),
            },
            ...(fresh
              ? [
                  null,
                  {
                    label: t('host.f.fresh'),
                    hint: fresh.path,
                    checked: isFresh,
                    act: () => fresh.set(!isFresh),
                  },
                ]
              : []),
          ]}
        >
          <Icon
            name="chevronDown"
            size={12}
          />
        </MenuButton>
      </div>
      <span className="xs muted">
        {t(f.agent ? 'host.f.agentHelp' : isFresh ? 'host.f.freshHelp' : 'host.f.keyHelp')}
      </span>
    </div>
  )
  const jump = (
    <div className="vstack gap-1">
      <label
        className="xs muted"
        htmlFor="hf-jump"
      >
        {t('host.f.jump')}
      </label>
      <input
        id="hf-jump"
        className="input mono w-full"
        list="hf-aliases"
        value={f.jump}
        placeholder={t('host.f.jumpPh')}
        readOnly={readOnly}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => set(put(raw, 'proxyjump', e.target.value.trim()))}
      />
      <span className="xs muted">{t('host.f.jumpHelp')}</span>
    </div>
  )
  const c = cmdParts(raw)
  const cmd = (
    <div className="output">
      <div className="output-head">
        <span>{t('host.f.command')}</span>
        <IconButton
          icon="copy"
          label={t('host.copyCmd')}
          onClick={() => copy(cmdOf(raw))}
        />
      </div>
      <pre>
        <span className="muted">$ </span>ssh{' '}
        {c.flags.map(([fl, v]) => (
          <Fragment key={fl}>
            <span className="muted">{fl}</span> {v}{' '}
          </Fragment>
        ))}
        {c.dest}
        {c.port && (
          <>
            {' '}
            <span className="muted">-p</span> {c.port}
          </>
        )}
      </pre>
    </div>
  )
  const ex = expert && (
    <div className="section">
      <div className="vstack gap-1">
        <div className="hrow gap-2 items-baseline">
          <b>{t('host.ex.block')}</b>
          <span className="xs muted">{t('host.ex.blockNote')}</span>
        </div>
        <RawEditor
          raw={raw}
          bad={errs.raw ? rawError(raw, isNew ? undefined : alias)?.line : undefined}
          readOnly={readOnly}
          label={t('host.ex.blockLabel', { name: f.name || '?' })}
          set={(r) => (set(r), touch(...Object.keys(formErrors(r, isNew ? {} : { alias }))))}
        />
        {errs.raw && (
          <div
            className="hrow gap-2 items-start err"
            id="hf-raw-e"
          >
            <Icon
              name="alert"
              size={13}
            />
            <span>{errs.raw}</span>
          </div>
        )}
      </div>
      <div className="vstack gap-1">
        <label
          className="xs muted"
          htmlFor="hf-bin"
        >
          {t('host.ex.bin')}
        </label>
        <input
          id="hf-bin"
          className="input mono w-full"
          value={f.bin}
          placeholder={DEFAULT_BIN}
          readOnly={readOnly}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => set(setBin(raw, e.target.value.trim()))}
        />
        <span className="xs muted">{t('host.ex.binHelp')}</span>
      </div>
    </div>
  )
  const lists = (
    <>
      <datalist id="hf-aliases">
        {aliases.map((a) => (
          <option
            key={a.alias}
            value={a.alias}
          >
            {a.user && a.hostname ? `${a.user}@${a.hostname}` : undefined}
          </option>
        ))}
      </datalist>
    </>
  )
  if (wrap)
    return (
      <>
        {wrap('addr', t('host.sec.address'), addr)}
        {wrap('auth', t('host.sec.auth'), ident)}
        {wrap(
          'route',
          t('host.sec.route'),
          <>
            {jump}
            {cmd}
          </>,
        )}
        {wrap(
          'expert',
          t('host.sec.expert'),
          ex || null,
          <>
            <span className="muted grow">{t('host.ex.secNote')}</span>
            <Switch
              checked={expert}
              aria-label={t('host.sec.expert')}
              onChange={(e) => setExpert?.(e.target.checked)}
            />
          </>,
        )}
        {lists}
      </>
    )
  return (
    <>
      {isNew
        && fld('name', 'host', f.name, 'server-1', {
          req: true,
          help: (
            <>
              {t('host.f.nameHelp')}{' '}
              <span className="mono">ssh -F ~/.config/duckdock/ssh_config {f.name || 'server-1'}</span>
            </>
          ),
        })}
      {addr}
      <div className="hf-grid route">
        {ident}
        {jump}
      </div>
      {after}
      {cmd}
      {ex}
      {lists}
    </>
  )
}

// A textarea over its own highlighting (keywords, Host, comments; the bad line marked), with line numbers.
function RawEditor({
  raw,
  bad,
  readOnly,
  label,
  set,
}: {
  raw: string
  bad?: number
  readOnly?: boolean
  label: string
  set: (raw: string) => void
}) {
  const hl = useRef<HTMLPreElement>(null)
  const lines = raw.split('\n')
  const paint = (l: string) => {
    const m = /^(\s*)(\S+)(.*)$/.exec(l)
    if (!m) return l || ' '
    if (m[2]!.startsWith('#')) return <span className="c">{l}</span>
    return (
      <>
        {m[1]}
        <span className={m[2]!.toLowerCase() === 'host' ? 'h' : 'k'}>{m[2]}</span>
        {m[3]}
      </>
    )
  }
  return (
    <div className="editor">
      <div
        className="gutter"
        aria-hidden="true"
      >
        {lines.map((_, i) => (
          <div
            key={i}
            className={i + 1 === bad ? 'bad' : undefined}
          >
            {i + 1}
          </div>
        ))}
      </div>
      <div className="ed-wrap">
        <pre
          ref={hl}
          className="hl-layer"
          aria-hidden="true"
        >
          {lines.map((l, i) => (
            <div
              key={i}
              className={i + 1 === bad ? 'x' : undefined}
            >
              {paint(l)}
            </div>
          ))}
        </pre>
        <textarea
          className="textarea raw"
          rows={Math.max(lines.length, 6)}
          value={raw}
          wrap="off"
          spellCheck={false}
          readOnly={readOnly}
          aria-label={label}
          aria-invalid={!!bad || undefined}
          aria-describedby={bad ? 'hf-raw-e' : undefined}
          onScroll={(e) =>
            void (hl.current && (hl.current.style.transform = `translateX(${-e.currentTarget.scrollLeft}px)`))
          }
          onChange={(e) => set(e.target.value)}
        />
      </div>
    </div>
  )
}

export type Checks = Partial<Record<Step, CheckStep>>
// A check's state; reset (an edit), a newer check or the form gone cancels a running one (signal: serve kills its ssh).
export function useCheck() {
  const [c, setC] = useState<Checks | null>(null)
  const run = useRef(0),
    ac = useRef<AbortController | null>(null)
  const stop = () => (run.current++, ac.current?.abort(), (ac.current = null))
  useEffect(() => () => void stop(), [])
  const reset = () => (stop(), setC(null))
  const start = (
    go: (onStep: (s: CheckStep) => void, signal: AbortSignal) => Promise<unknown>,
    fail: (e: unknown) => void,
  ) => {
    stop()
    const n = run.current,
      a = (ac.current = new AbortController())
    setC({})
    go((x) => n === run.current && setC((c) => c && { ...c, [x.step]: x }), a.signal).catch(
      (e) => n === run.current && (setC(null), fail(e)),
    )
  }
  return [c, start, reset] as const
}
const STEPS: Step[] = ['resolve', 'connect', 'platform', 'hostd', 'logout', 'admin']
export const checkState = (c: Checks) =>
  STEPS.some((s) => c[s]?.state === 'fail') ? 'fail' : c.admin?.state === 'ok' ? 'ok' : 'run'
export const ADMIN_TEXT: Record<Admin, Parameters<typeof t>[0]> = {
  root: 'host.admin.root',
  nopass: 'host.admin.nopass',
  pass: 'host.admin.pass',
  none: 'host.admin.none',
}
const LINGER = 'loginctl enable-linger'
// The check's admin rights (deploy.ts Admin); none: a warning, preparing the server needs them.
const noAdmin = (c: Checks) => c.admin?.state === 'ok' && c.admin.admin === 'none'
// The check logged in as root (its connect step's uid 0): claude's bypass will not start there (rootBlocked).
export const rootLogin = (c: Checks) => c.connect?.state === 'ok' && !!c.connect.root
const ms = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`)
const TONE = { warn: 'warn', ok: 'ok', fail: 'err', run: 'accent', skip: 'faint', pending: 'faint' }
const glyph = {
  warn: () => <Icon name="alert" />,
  ok: () => <Icon name="check" />,
  fail: () => <Icon name="x" />,
  run: () => (
    <span
      className="spin"
      role="img"
      aria-label={t('host.checking')}
    />
  ),
  skip: () => <Icon name="minus" />,
  pending: () => <Icon name="circle" />,
}

export const checkLabel = (running: boolean) =>
  running ? (
    <>
      <span className="spin" />
      {t('host.checking')}
    </>
  ) : (
    <>
      <Icon
        name="refresh"
        size={12}
      />
      {t('host.check')}
    </>
  )

// Check connection's four steps as they come in; a failure opens under its step with what to do and ssh's own words.
// term: the command that reaches the host from a terminal; identity: the key a Permission denied asks to add; trust:
// adds an unknown host key the check showed to known_hosts and checks again. A root login warns under its step; fix:
// the pick of what to do (Add host's, written once the host is added), else the warning alone. login: a new key's
// password login (Add host's terminal), shown for a failed connect in place of its fix: the step waits on it.
export function CheckList({
  c,
  alias,
  term,
  identity,
  dialog,
  trust,
  fix,
  login,
}: {
  c: Checks
  alias: string
  term: string
  identity?: string
  dialog?: boolean
  trust?: (key: string) => Promise<unknown>
  fix?: { pick: RootPick; set: (p: RootPick) => void }
  login?: ReactNode
}) {
  const root = rootLogin(c)
  const waits = !!login && c.connect?.state === 'fail'
  const failed = STEPS.findIndex((s) => c[s]?.state === 'fail'),
    st = checkState(c)
  const result = (s: Step, x: CheckStep) =>
    x.state === 'fail'
      ? (x.why ?? '')
      : x.state !== 'ok'
        ? ''
        : s === 'resolve'
          ? `ssh -G ${alias}`
          : s === 'connect'
            ? `${c.resolve?.detail ?? ''}${root ? ` · ${t('host.root.login')}` : ''}`
            : s === 'platform'
              ? t('host.check.supported', { platform: x.detail ?? '' })
              : s === 'admin'
                ? t(ADMIN_TEXT[x.admin ?? 'none'])
                : s === 'logout'
                  ? t(x.stops ? 'host.logout.stops' : 'host.logout.stays')
                  : x.detail || t('host.check.missing')
  return (
    <div
      className="vstack gap-1"
      aria-live="polite"
    >
      <div className="spread">
        {dialog ? <b>{t('host.check.title')}</b> : <span />}
        {st === 'ok' ? (
          <span className="xs ok">
            {dialog ? t(c.hostd?.detail ? 'host.check.readyNothing' : 'host.check.readyDeploy') : t('host.check.ready')}
          </span>
        ) : waits ? (
          <span className="xs muted">{t('host.key.waitHead')}</span>
        ) : st === 'fail' ? (
          <span className="xs err">{t('host.check.failed', { n: failed + 1 })}</span>
        ) : (
          <span className="xs muted">{t('host.checking')}</span>
        )}
      </div>
      <div>
        {STEPS.map((s, i) => {
          const x = c[s],
            warn = (s === 'connect' && root) || (s === 'admin' && noAdmin(c)) || (s === 'logout' && !!x?.stops),
            wait = s === 'connect' && waits,
            state = warn ? 'warn' : wait ? 'run' : (x?.state ?? (failed >= 0 && i > failed ? 'skip' : 'pending')),
            r = wait ? t('host.key.wait') : x ? result(s, x) : state === 'skip' ? t('host.check.skipped') : ''
          return (
            <Fragment key={s}>
              <div
                className="line-row"
                data-st={state}
              >
                <span className={`hrow gap-2 trunc${state === 'pending' || state === 'skip' ? ' muted' : ''}`}>
                  <span className="meta">{i + 1}</span>
                  <span className={`hrow ${TONE[state]}`}>{glyph[state]()}</span>
                  <span className="flex-none">{t(`host.step.${s}`)}</span>
                  <span
                    className={`meta trunc${state === 'fail' ? ' err' : state === 'warn' ? ' warn' : ''}`}
                    title={r}
                  >
                    {r}
                  </span>
                </span>
                <span className="meta">{x?.ms !== undefined && !wait ? ms(x.ms) : state === 'run' ? '…' : ''}</span>
              </div>
              {warn && s === 'connect' && <RootWarn fix={fix} />}
              {warn && s === 'logout' && (
                <div className="banner warn">
                  <div className="vstack grow">
                    <span>{t('host.logout.hint')}</span>
                    <Cmd text={LINGER} />
                  </div>
                </div>
              )}
              {warn && s === 'admin' && (
                <div className="banner warn">
                  <span>{t('host.admin.noneHint')}</span>
                </div>
              )}
              {wait && login}
              {x?.state === 'fail' && !wait && (
                <Fix
                  x={x}
                  term={term}
                  identity={identity}
                  trust={trust}
                />
              )}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}

// A command to run in a terminal, with its copy button
function Cmd({ text }: { text: string }) {
  return (
    <div className="hrow gap-2">
      <code className="trunc grow">$ {text}</code>
      <IconButton
        icon="copy"
        label={t('host.copyCmd')}
        onClick={() => copy(text)}
      />
    </div>
  )
}

// Add host's three ways out of a root login: another user (nothing written), claude asks (auto), bypass anyway.
export type RootPick = 'user' | RootFix
const ROOT_PICKS: RootPick[] = ['user', 'auto', 'bypass']
function RootWarn({ fix }: { fix?: { pick: RootPick; set: (p: RootPick) => void } }) {
  return (
    <div className="banner warn">
      <div className="vstack grow">
        <span>
          {t('host.root.hint')}
          {fix && ` ${t('host.root.pick')}`}
        </span>
        {fix && (
          <div
            className="vstack"
            role="radiogroup"
            aria-label={t('host.root.pick')}
          >
            {ROOT_PICKS.map((p) => (
              <label
                key={p}
                className={fix.pick === p ? 'card check on' : 'card check'}
              >
                <span className="hrow gap-2">
                  <input
                    type="radio"
                    name="root-pick"
                    checked={fix.pick === p}
                    onChange={() => fix.set(p)}
                  />
                  <b>{t(`host.root.${p}`)}</b>
                </span>
                <span className={p === 'bypass' && fix.pick === p ? 'xs err' : 'xs muted'}>
                  {t(`host.root.${p}Note`)}
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Fix({
  x,
  term,
  identity,
  trust,
}: {
  x: CheckStep
  term: string
  identity?: string
  trust?: (key: string) => Promise<unknown>
}) {
  const [trusting, setTrusting] = useState(false)
  const w = x.why ?? ''
  const key = trust && x.key
  const [hint, cmd] = key
    ? [t('host.hint.newkey')]
    : /Permission denied/i.test(w)
      ? [t('host.hint.auth'), `ssh-add ${identity || '~/.ssh/id_ed25519'}`]
      : /Host key verification failed|host key/i.test(w)
        ? [t('host.hint.hostkey'), term]
        : /Could not resolve/i.test(w)
          ? [t('host.hint.resolve')]
          : /timed out|refused|No route|unreachable|no answer/i.test(w)
            ? [t('host.hint.down')]
            : /unsupported platform/.test(w)
              ? [t('host.hint.platform')]
              : []
  return (
    <div className="banner err">
      <div className="vstack grow">
        {hint && <span>{hint}</span>}
        {key && trust && (
          <div className="hrow gap-2">
            <code
              className="trunc grow"
              title={key}
            >
              {key}
            </code>
            <button
              className="btn sm"
              disabled={trusting}
              onClick={() => (setTrusting(true), void trust(key).finally(() => setTrusting(false)))}
            >
              {t('host.trust')}
            </button>
          </div>
        )}
        {cmd && <Cmd text={cmd} />}
        {x.detail && (
          <details className="output">
            <summary className="output-head">{t('modal.details')}</summary>
            <pre>{x.detail}</pre>
          </details>
        )}
      </div>
    </div>
  )
}
