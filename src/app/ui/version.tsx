/** @jsxImportSource react */
// A tool's version on a host (client/installs/installs.ts versionLook): the number and a ring that acts. The ring's arrow, down
// everywhere, updates or installs, a running arc opens the log, red with "!" retries (stopped at sudo: opens a
// terminal); the target and the error are in its tip. While an update goes, its target shows at once, green italic;
// a success shows a check for a while. One queued behind another op of its host says so in its tip.
import { useEffect, useState } from 'react'

import { newerOf, toolName, updateAll, versionLook } from '../../client/installs/installs.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import { type AcpId, isAcpId, type Tool, type ToolStatus } from '../../protocol.ts'

const GLYPH = {
  down: 'M8 5.2v5.4M5.7 8.4 8 10.7l2.3-2.3',
  bang: 'M8 4.9v3.7M8 10.9v.2',
  check: 'M4.6 8.3l2.2 2.2 4.6-4.8',
}
const Ring = ({ glyph, spin }: { glyph: keyof typeof GLYPH; spin?: boolean }) => (
  <svg
    viewBox="0 0 16 16"
    width="18"
    height="18"
    aria-hidden
  >
    <circle
      cx="8"
      cy="8"
      r="6.6"
      className="trk"
    />
    {spin && (
      <circle
        cx="8"
        cy="8"
        r="6.6"
        className="arc"
        pathLength="100"
        strokeDasharray="26 100"
      />
    )}
    <path d={GLYPH[glyph]} />
  </svg>
)

// The same mark, shown only: duckdock's own update (panes/toasts.tsx).
export const UpdateMark = () => (
  <span className="ver">
    <Ring glyph="down" />
  </span>
)

// The ring as a button: a version's, and a host's that updates all of it (HostUpdate).
const RingButton = ({
  tip,
  glyph,
  run,
  busy,
}: {
  tip: string
  glyph: keyof typeof GLYPH
  run: () => void
  busy?: boolean
}) => (
  <button
    type="button"
    className="ring"
    title={tip}
    aria-label={tip}
    aria-busy={busy || undefined}
    onClick={run}
  >
    <Ring
      glyph={glyph}
      spin={busy}
    />
  </button>
)

// A connected host's newer tools and agents, updated all at once; none newer: nothing. done: after the click.
export function HostUpdate({ h, call, done }: { h?: HostState; call: Client['call']; done?: () => void }) {
  const newer = h?.connected ? newerOf(h.name) : undefined
  return newer?.list.length ? (
    <span className="ver">
      <RingButton
        tip={newer.tip}
        glyph="down"
        run={() => (done?.(), void updateAll({ call }, h!.name))}
      />
    </span>
  ) : null
}

export function Version({
  host,
  tool,
  x,
  install,
  short = (v) => v,
}: {
  host: string
  tool: Tool | AcpId
  x: ToolStatus | null | undefined
  install: (t: Updatable, up?: { via?: ToolStatus['via'] }) => void
  short?: (v: string) => string // the number as the list shows it; the tip keeps it whole
}) {
  const v = versionLook(host, tool, x)
  const [, tick] = useState(0)
  useEffect(() => {
    if (v.left === undefined) return
    const id = setTimeout(() => tick((n) => n + 1), v.left)
    return () => clearTimeout(id)
  }, [v.left !== undefined])
  const chan = v.channel && t(`channel.${v.channel}`)
  const num = (s: string | undefined, cls = '') => (
    <span
      className={`num ${cls}`}
      title={s && chan ? t('install.versionChannel', { version: s, channel: chan }) : s}
    >
      {s ? short(s) : '—'}
    </span>
  )
  const ring = (tip: string, glyph: keyof typeof GLYPH, run: () => void, busy?: boolean) => (
    <RingButton {...{ tip, glyph, run, busy }} />
  )
  const w = { tool: toolName(tool), host, version: v.next ?? '' }
  return (
    <>
      <span className={`ver ${v.state}`}>
        {v.state === 'run' && v.run!.up ? num(v.next, 'pending') : num(v.current)}
        {v.state === 'avail'
          && ring(
            chan ? t('install.updateTipChannel', { ...w, channel: chan }) : t('install.updateTip', w),
            'down',
            () => install(tool, { via: x!.via }),
          )}
        {v.state === 'v2' && ring(t('install.upgradeTip', w), 'down', () => install(tool))}
        {v.state === 'missing' && ring(t('install.tip', w), 'down', () => install(tool))}
        {v.state === 'run'
          && ring(
            v.run!.queued
              ? t('install.queued')
              : v.run!.terminal
                ? t('install.terminal')
                : v.run!.up
                  ? t('install.runTip', { ...w, from: v.current ?? '' })
                  : t('install.runInstallTip', w),
            'down',
            v.run!.show,
            true,
          )}
        {v.state === 'fail'
          && (v.run!.sudo // a retry stops at the password again: the terminal can ask for it
            ? ring(v.error!, 'bang', v.run!.term)
            : ring(t('install.failTip', { error: v.error! }), 'bang', () => void v.run!.retry()))}
        {v.state === 'done' && (
          <span
            className="ok-ring"
            role="img"
            aria-label={t('install.done')}
            title={t('install.done')}
          >
            <Ring glyph="check" />
          </span>
        )}
      </span>
      {isAcpId(tool) && x?.version && !x.via && <span className="ver-chan muted trunc">{t('acp.byHand')}</span>}
      {chan && <span className="ver-chan muted trunc">{chan}</span>}
    </>
  )
}
