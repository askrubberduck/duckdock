import { EmbeddedTerminalRenderable } from '@opentui/core'
import { extend } from '@opentui/react'

import { termLabel } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import { SCROLLBACK } from '../../lib/term-control.ts'
import { type PaneAt, paneId, type TermPane } from '../hooks/use-term-pane.ts'
import { width } from '../keys.ts'
import { C } from '../views.tsx'

extend({ vt: EmbeddedTerminalRenderable })
declare module '@opentui/react' {
  interface OpenTUIComponents {
    vt: typeof EmbeddedTerminalRenderable
  }
}

// The terminal pane (use-term-pane.ts): the workspace's terminals, the one shown, the keys that leave it.
export function termView(at: PaneAt, m: TermPane) {
  const { by, room, size } = m
  const names = (m.list ?? []).map((x) => ({ n: x.n, label: termLabel(m.list!, x) }))
  const n = at.space ? at.space.at : at.n // its place among all
  const all = at.native
    ? [{ n: undefined, label: t('tab.native', { id: at.native.id }) }]
    : at.space
      ? at.space.names.map((label, i) => ({ n: i, label }))
      : names.some((x) => x.n === at.n)
        ? names
        : [...names, { n: at.n, label: t('tab.shell', { id: at.n }) }]
  // the first ones go until the one shown fits
  const shown = all.findIndex((x) => x.n === n)
  let from = 0
  const line = () => all.slice(from, shown + 1).map((x) => x.label)
  while (from < shown && width(`… │ ${line().join(' │ ')} ${at.host}`) > room.cols) from++
  const tabs = all.slice(from)
  const hint = t(
    at.space ? 'tui.spaceHint' : !at.native ? 'tui.termHint' : m.over ? 'tui.nativeOver' : 'tui.nativeHint',
  )
  const rule = <text fg={C.faint}>{'─'.repeat(room.cols)}</text>
  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={C.bg}
    >
      <box
        flexDirection="row"
        justifyContent="space-between"
        height={1}
        flexShrink={0}
      >
        <text
          wrapMode="none"
          flexShrink={1}
        >
          {tabs.map((x, i) => (
            <span
              key={x.n ?? 'native'}
              fg={x.n === n ? C.accent : C.dim}
            >
              {i ? ' │ ' : from ? '… │ ' : ''}
              {x.label}
            </span>
          ))}
        </text>
        <text
          fg={C.dim}
          flexShrink={0}
        >
          {at.host}
        </text>
      </box>
      {rule}
      <box
        width={room.cols}
        height={room.rows}
        overflow="hidden"
      >
        <vt
          key={paneId(at)}
          ref={m.ref}
          cols={size.cols}
          rows={size.rows}
          width={size.cols}
          height={size.rows}
          maxScrollback={SCROLLBACK}
          onData={m.onData}
        />
      </box>
      {rule}
      <text
        fg={C.dim}
        wrapMode="none"
      >
        {by ? `${t('term.theirs', { by, size: `${size.cols} × ${size.rows}` })} · ${hint}` : hint}
      </text>
    </box>
  )
}
