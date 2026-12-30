/** @jsxImportSource react */
// Check connection: its steps, their state, and the list that shows them.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import type { Admin, CheckStep, Step } from '../../client/hosts/deploy.ts'
import type { RootFix } from '../../client/settings/rules-edit.ts'
import { t } from '../../i18n/index.ts'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'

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
// The check's admin rights (client/hosts/deploy.ts Admin); none: a warning, preparing the server needs them.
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
                className={fix.pick === p ? 'card on' : 'card'}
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
