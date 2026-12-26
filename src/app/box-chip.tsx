/** @jsxImportSource react */
// Where a chat runs its commands: the chip in the composer's foot, a new chat's and an open one's, and its menu.
import { useState } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { boxesNow, boxPickName, isBoxAt, withBox, type BoxesNow, type BoxPick } from '../client/box.ts'
import { AGENT_NAME } from '../client/look.ts'
import { scope } from '../client/scope.ts'
import { state } from '../client/store.ts'
import { msg, type Client, type HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, Session } from '../protocol.ts'
import { lab } from './models.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton, type MenuItems } from './ui/menu.tsx'

const GB = 2 ** 30
const spec = (host: string) => {
  const l = scope.read('hosts').by[host]?.load.at(-1)
  return l && t('box.m.spec', { cpus: l.cpus, free: Math.round(l.memAvailable / GB) })
}

// The menu's rows. all: every host this client has; now: what each said of its containers as the menu opened.
export function boxItems(
  { source, all, now, pick }: { source: string; all: HostState[]; now: BoxesNow; pick: BoxPick },
  set: (p: BoxPick) => void,
): MenuItems {
  const { to, sandbox } = pick
  const others = isRemote ? [] : all.filter((h) => h.name !== source) // hostd takes no other host from a paired device
  const at = to ? others.find((h) => isBoxAt(to, h.name, now)) : undefined
  const target = to ? at?.name : source,
    there = target === undefined ? undefined : now[target]
  const noBox =
    there?.engine.state === 'docker'
      ? t('box.m.noDocker', { host: target! })
      : there?.engine.state === 'gvisor'
        ? t('box.m.gvisor', { host: target! })
        : undefined
  return [
    {
      label: source,
      glyph: <Icon name="server" />,
      aside: t('box.m.this'),
      note: sandbox ? undefined : t('box.m.thisNote'),
      checked: !to,
      act: () => set({ sandbox }),
    },
    ...others.map((h) => {
      const l = now[h.name],
        me = now[source],
        on = h === at
      const ended = on && typeof to === 'object' && l && me && !l.from.some((x) => x.machine === me.machine)
      const off = !h.connected || l?.engine.state === 'docker'
      return {
        label: h.name,
        glyph: <Icon name="server" />,
        note: !h.connected
          ? t('box.m.off')
          : off
            ? t('box.m.noDocker', { host: h.name })
            : ended
              ? t('box.m.ended')
              : spec(h.name),
        checked: on,
        disabled: off,
        act: () => set({ to: h.name, sandbox }),
      }
    }),
    null,
    {
      label: t('box.sandbox'),
      glyph: <Icon name="box" />,
      note: (
        <span className="mi-wrap">
          {(!sandbox && noBox)
            || [t('box.m.sandboxNote'), there && t(there.limits.network ? 'box.m.netOn' : 'box.m.netOff')]
              .filter(Boolean)
              .join(' ')}
        </span>
      ),
      checked: !!sandbox,
      disabled: (!sandbox && !!noBox) || (isRemote && !!to),
      act: () => set({ to, sandbox: !sandbox }),
    },
  ]
}

export function BoxChip({
  call,
  source,
  agent,
  pick,
  set,
  busy,
}: {
  call: Client['call']
  source: string // the chat's host
  agent: AgentKind
  pick: BoxPick
  set: (p: BoxPick) => void
  busy?: BoxPick // being chosen
}) {
  const [now, setNow] = useState<BoxesNow>({})
  if (!lab('boxes') && !pick.to && !pick.sandbox) return null
  const can = AGENT_TRAITS[agent].longMcp,
    shown = can ? (busy ?? pick) : {}
  const { to, sandbox } = shown,
    name = boxPickName(shown, source)
  const down = !!to && state.hosts.some((h) => isBoxAt(to, h.name, now) && !h.connected)
  const host = boxPickName({ to }, source),
    days = Object.entries(now).find(([h]) => to && isBoxAt(to, h, now))?.[1]?.limits.keepDays,
    keep = days ? t('box.m.keep', { days }) : t('box.m.keepSome')
  return (
    <MenuButton
      className={`btn ghost sm perm-chip box-chip${down ? ' warn' : ''}`}
      title={
        can
          ? down
            ? t('box.chipDown', { host })
            : `${t('box.chip')}: ${name}`
          : t('box.chipNo', { agent: AGENT_NAME[agent] })
      }
      disabled={!can || !!busy}
      onOpen={() => void boxesNow(call, state.hosts, isRemote ? [source] : undefined, setNow)}
      items={() => boxItems({ source, all: state.hosts, now, pick }, set)}
      foot={
        !to
          ? t('box.m.foot')
          : sandbox
            ? t('box.m.footThereSandbox', { source, host, keep })
            : t('box.m.footThere', { source, host, keep })
      }
    >
      {busy ? (
        <span
          className="spin"
          aria-hidden
        />
      ) : (
        <Icon
          name={sandbox ? 'box' : 'server'}
          size={12}
        />
      )}
      <span className="box-name trunc">{name}</span>
      {' ▾'}
    </MenuButton>
  )
}

// An open chat's: the choice goes to its host at once. A failed one leaves the choice as it was, and the strip says why.
export function useChatBox(call: Client['call'], host: string, s: Session) {
  const [st, setSt] = useState<Record<string, { pick: BoxPick; err?: string } | undefined>>({}) // by chat
  const mine = st[s.id],
    pick: BoxPick = { to: s.box?.host, sandbox: s.box?.sandbox }
  const set = (next: BoxPick) => {
    const put = (x?: { pick: BoxPick; err?: string }) => setSt((was) => ({ ...was, [s.id]: x }))
    put({ pick: next })
    withBox(call, host, next, (box) => call(host, 'session.configure', { session: s.id, box })).then(
      () => put(),
      (e) => put({ pick: next, err: msg(e) }),
    )
  }
  return {
    chip: (
      <BoxChip
        call={call}
        source={host}
        agent={s.agent}
        pick={pick}
        set={set}
        busy={mine && !mine.err ? mine.pick : undefined}
      />
    ),
    strip: mine?.err && (
      <div
        className="strip-note warn wrap"
        role="alert"
      >
        {t('box.failed', {
          host: boxPickName(mine.pick, host),
          error: mine.err,
          now: boxPickName(pick, host),
        })}{' '}
        <button
          className="link"
          onClick={() => set(mine.pick)}
        >
          {t('install.retry')}
        </button>
      </div>
    ),
  }
}
