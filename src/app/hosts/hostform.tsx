/** @jsxImportSource react */
// The host form (Add host › New host, Settings › host › Connection). The form's
// one value is the Host block's text (lib/sshconfig.ts): a field rewrites its own line, the raw editor all of them,
// and lines without a field (options, comments) stay where they are.
import { Fragment, useRef, useState, type ReactNode } from 'react'

import { t } from '../../i18n/index.ts'
import { aliasOf, blockError, DEFAULT_BIN, extra, kv, validAlias, validKeyFile } from '../../lib/sshconfig.ts'
import type { SshAlias, SshKey } from '../../serve/wire.ts'
import type { WsClient } from '../app-types.ts'
import { copy } from '../tauri.ts'
import { Term } from '../term/term.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { IconButton, Switch } from '../ui/ui.tsx'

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
