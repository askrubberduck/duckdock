/** @jsxImportSource react */
import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { useSlowTick } from '../client/clock.ts'
import { AGENT_NAME } from '../client/look.ts'
import {
  creditsText,
  limitScale,
  paceText,
  primaryWindows,
  railWindows,
  resetText,
  spentText,
  usageNote,
  windowLabel,
} from '../client/models.ts'
import { loadUsage, useDomainValue, useUp } from '../client/scope.ts'
import { span } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import { AGENTS, type AgentKind, type AgentUsage, type UsageWindow } from '../protocol.ts'
import { AgentGlyph } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'

export function LimitBar({ w, now, label }: { w: UsageWindow | null; now: number; label?: string }) {
  const { used, mark, state } = w ? limitScale(w, now) : { used: null, mark: null, state: null }
  const over = state === 'ahead' && used !== null && mark !== null ? used - mark : 0
  return (
    <span
      className={`lim-bar${state === 'done' ? ' done' : used === null ? ' none' : ''}`}
      role={label && used !== null ? 'meter' : undefined}
      aria-label={label && used !== null ? label : undefined}
      aria-valuemin={label && used !== null ? 0 : undefined}
      aria-valuemax={label && used !== null ? 100 : undefined}
      aria-valuenow={label && used !== null ? used : undefined}
      aria-hidden={!label || used === null || undefined}
    >
      {used !== null && <i style={{ width: `${over > 0 ? mark : used}%` }} />}
      {over > 0 && (
        <i
          className="ahead"
          style={{ left: `${mark}%`, width: `${over}%` }}
        />
      )}
      {mark !== null && (
        <i
          className="mark"
          style={{ left: `${mark}%` }}
          title={t('usage.passedShare', { n: Math.round(mark) })}
        />
      )}
    </span>
  )
}

function resetShort(at: number, now: number) {
  const d = at - now
  return d < 0
    ? t('usage.resetsPast')
    : d < 86_400_000
      ? span(d)
      : new Date(at).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

function LimitRow({ w, now, short }: { w: UsageWindow; now: number; short?: boolean }) {
  const { used, mark, state } = limitScale(w, now)
  const label = windowLabel(w.label, short)
  const ahead = used !== null && mark !== null ? Math.round(used - mark) : 0
  const pace =
    state === 'done'
      ? t('usage.exhausted')
      : state === 'ahead'
        ? ahead > 0
          ? `+${ahead}%`
          : t('usage.ahead')
        : used !== null && mark !== null
          ? t('ctx.inPace')
          : ''
  return (
    <div className="pace-row">
      <div className="pace-head">
        <span
          className="pace-who"
          title={paceText(w, now)}
        >
          <span className="pace-win muted">{label}</span>
          <span className="pace-pct mono">{w.usedPercent === null ? '—' : `${w.usedPercent}%`}</span>
          <span className={state === 'done' ? 'err' : state === 'ahead' ? 'warn' : 'muted'}>{pace}</span>
        </span>
        {w.resetsAt !== null && (
          <span
            className="meta limit-reset"
            title={resetText(w.resetsAt, now)}
          >
            {resetShort(w.resetsAt, now)}
          </span>
        )}
      </div>
      <LimitBar
        w={w}
        now={now}
        label={label}
      />
    </div>
  )
}

export function LimitId({
  agent,
  account,
  title,
}: {
  agent: AgentKind
  account?: AgentUsage['account']
  title?: string
}) {
  const who = account?.name ?? account?.email
  return (
    <div className="limit-id">
      <AgentGlyph
        agent={agent}
        size={12}
      />
      <strong className="limit-id-name">{AGENT_NAME[agent]}</strong>
      {who && <span className="muted trunc limit-id-who">{who}</span>}
      <span
        className="meta"
        title={title}
      >
        {account?.kind === 'apiKey' ? t('ctx.perToken') : account?.plan}
      </span>
    </div>
  )
}

export function ProviderUsage({
  u,
  now,
  primary,
  spent = u?.spent,
}: {
  u: AgentUsage | null
  now: number
  primary?: boolean
  spent?: AgentUsage['spent']
}) {
  if (!u) return <span className="meta">{t('common.loading')}</span>
  if (u.account?.kind === 'apiKey') {
    if (!spent) return <span className="meta">{t('usage.spendUnavailable')}</span>
    const s = spentText(spent)
    return (
      <div className="ctx-row">
        <span className="muted">{s.foot}</span>
        <strong className="mono">{s.month}</strong>
      </div>
    )
  }
  if (!u.windows.length && !u.credits) return <span className="meta">{usageNote(u)}</span>
  const windows = primary ? primaryWindows(u.windows) : u.windows
  return (
    <div className="pace-list">
      {windows.map((w) => (
        <LimitRow
          key={w.label}
          w={w}
          now={now}
          short={primary}
        />
      ))}
      {u.credits && (
        <div className="ctx-row meta">
          <span>{t('usage.credits')}</span>
          <span>{creditsText(u.credits)}</span>
        </div>
      )}
    </div>
  )
}

export function RailLimits({ host, call, open }: { host: string; call: Client['call']; open: () => void }) {
  const up = useUp(host)
  const usage = useDomainValue('hosts', (s) => s.by[host]?.usage)
  const [at, setAt] = useState<DOMRect | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  useSlowTick(up)
  const read = useCallback(() => {
    if (up) for (const agent of AGENTS) void loadUsage(call, host, agent)
  }, [call, host, up])
  useEffect(read, [read])
  const now = Date.now()
  const rows = AGENTS.flatMap((agent) => {
    const u = usage?.[agent]
    const cells = u ? railWindows(u.windows) : []
    return cells.some(Boolean) ? [{ agent, cells }] : []
  })
  const close = () => setAt(null)
  const show = () => {
    if (at || !button.current) return
    setAt(button.current.getBoundingClientRect())
    read()
  }
  if (!rows.length && !AGENTS.some((agent) => usage?.[agent]?.account?.kind === 'apiKey')) return null
  return (
    <div
      className="rail-limits"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') show()
      }}
      onPointerLeave={() => {
        if (!button.current?.matches(':focus-visible')) close()
      }}
    >
      <button
        ref={button}
        type="button"
        className="limits-bar"
        aria-label={t('usage.tab.accounts')}
        aria-describedby={at ? id : undefined}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) show()
        }}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && at) {
            e.stopPropagation()
            close()
          }
        }}
        onClick={() => {
          close()
          open()
        }}
      >
        {rows.length
          ? rows.map(({ agent, cells }) => (
              <span
                key={agent}
                className="lim-item"
                aria-hidden="true"
              >
                <span className="lim-ag">
                  <AgentGlyph
                    agent={agent}
                    size={12}
                  />
                </span>
                <span className="lim-bars">
                  {cells.map((w, i) => (
                    <LimitBar
                      key={w?.label ?? i}
                      w={w}
                      now={now}
                    />
                  ))}
                </span>
              </span>
            ))
          : t('ctx.limitsShort')}
      </button>
      {at && (
        <Popover
          id={id}
          role="tooltip"
          className="limits-tip"
          anchor={at}
          side="up"
          focus={false}
          close={close}
        >
          <div className="ctx-row">
            <strong>{t('ctx.limitsShort')}</strong>
            <span className="meta">{host}</span>
          </div>
          {up ? (
            AGENTS.map((agent) => {
              const u = usage?.[agent] ?? null
              return (
                <div
                  className="limits-tip-provider"
                  key={agent}
                >
                  <LimitId
                    agent={agent}
                    account={u?.account}
                  />
                  <ProviderUsage
                    u={u}
                    now={now}
                    primary
                  />
                </div>
              )
            })
          ) : (
            <span className="meta">{t('accounts.offline', { hosts: host })}</span>
          )}
        </Popover>
      )}
    </div>
  )
}
