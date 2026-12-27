/** @jsxImportSource react */
// Where a chat runs its commands: the chip in the composer's foot, a new chat's and an open one's, and its menu.
import { useState } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import {
  boxDown,
  boxesNow,
  boxFoot,
  boxOptions,
  boxPickName,
  pickOf,
  withBox,
  type BoxesNow,
  type BoxPick,
} from '../client/box.ts'
import { AGENT_NAME } from '../client/look.ts'
import { state } from '../client/store.ts'
import { msg, type Client, type HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, Session } from '../protocol.ts'
import { lab } from './models.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton, type MenuItems } from './ui/menu.tsx'

// The menu's rows. all: every host this client has; now: what each said of its containers as the menu opened.
export function boxItems(
  {
    source,
    all,
    now,
    pick,
    busy,
    form,
  }: {
    source: string
    all: HostState[]
    now: BoxesNow
    pick: BoxPick
    busy?: boolean
    form?: boolean // an automation's: no «Auto», its hosts are fixed
  },
  set: (p: BoxPick) => void,
): MenuItems {
  const others = isRemote ? [] : all.filter((h) => h.name !== source) // hostd takes no other host from a paired device
  const { auto, hosts, sandbox } = boxOptions({ source, others, now, pick })
  return [
    ...(auto && !form
      ? [
          {
            label: t('box.auto'),
            glyph: <Icon name="gauge" />,
            note: <span className="mi-wrap">{auto.note}</span>,
            checked: auto.on,
            disabled: auto.off || busy,
            act: () => set(auto.pick),
          },
        ]
      : []),
    ...hosts.map((x) => ({
      label: x.host,
      glyph: <Icon name="server" />,
      ...(x.host === source && !form && { aside: t('box.m.this') }),
      note: x.note,
      checked: x.on,
      disabled: x.off || busy,
      act: () => set(x.pick),
    })),
    null,
    {
      label: t('box.sandbox'),
      glyph: <Icon name="box" />,
      note: <span className="mi-wrap">{sandbox.note}</span>,
      toggle: sandbox.on,
      disabled: sandbox.off || busy || (isRemote && !!pick.to),
      act: () => set(sandbox.pick),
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
  err,
  form,
}: {
  call: Client['call']
  source: string // the chat's host
  agent: AgentKind
  pick: BoxPick
  set: (p: BoxPick) => void
  busy?: BoxPick // being chosen
  err?: string // why the last choice failed: the open menu may cover the strip
  // an automation's: its own words, and hosts, the others that it offers: none without the lab, then a sandbox alone
  form?: { hosts: HostState[] }
}) {
  const [now, setNow] = useState<BoxesNow>({})
  if (!form && !lab('boxes') && !pick.to && !pick.sandbox && !pick.auto) return null
  const can = AGENT_TRAITS[agent].longMcp,
    shown = can ? (busy ?? pick) : {}
  const { to, sandbox } = shown,
    name = boxPickName(shown, source)
  const down = boxDown(shown, state.hosts, now)
  return (
    <MenuButton
      className={`btn ghost sm perm-chip box-chip${down ? ' warn' : ''}`}
      title={
        can
          ? down
            ? t('box.chipDown', { host: boxPickName({ to }, source) })
            : `${t('box.chip')}: ${name}`
          : t('box.chipNo', { agent: AGENT_NAME[agent] })
      }
      disabled={!can}
      onOpen={() => void boxesNow(call, state.hosts, isRemote ? [source] : undefined, setNow)}
      items={() =>
        boxItems({ source, all: form?.hosts ?? state.hosts, now, pick: shown, busy: !!busy, form: !!form }, set)
      }
      head={{ title: t('box.chip'), note: form ? t('auto.f.boxHead') : t('box.m.head', { source }) }}
      foot={err ?? (form ? undefined : boxFoot(shown, source, now))}
    >
      {busy ? (
        <span
          className="spin"
          aria-hidden
        />
      ) : (
        <Icon
          name={shown.auto ? 'gauge' : sandbox ? 'box' : 'cpu'}
          size={12}
        />
      )}
      <span className="box-pre trunc">{t('box.on')}</span>
      <span className="box-name trunc">{name}</span>
      {' ▾'}
    </MenuButton>
  )
}

// An open chat's: the choice goes to its host at once. A failed one leaves the choice as it was, and the strip says why.
export function useChatBox(call: Client['call'], host: string, s: Session) {
  const [st, setSt] = useState<Record<string, { pick: BoxPick; err?: string } | undefined>>({}) // by chat
  const mine = st[s.id],
    pick = pickOf(s.box)
  const set = (next: BoxPick) => {
    const put = (x?: { pick: BoxPick; err?: string }) => setSt((was) => ({ ...was, [s.id]: x }))
    put({ pick: next })
    withBox(call, host, next, (box) => call(host, 'session.configure', { session: s.id, box })).then(
      () => put(),
      (e) => put({ pick: next, err: msg(e) }),
    )
  }
  const failed =
    mine?.err
    && t('box.failed', {
      host: boxPickName(mine.pick, host),
      error: mine.err,
      now: boxPickName(pick, host),
    })
  return {
    chip: (
      <BoxChip
        call={call}
        source={host}
        agent={s.agent}
        pick={pick}
        set={set}
        busy={mine && !mine.err ? mine.pick : undefined}
        err={failed}
      />
    ),
    strip: failed && mine && (
      <div
        className="strip-note warn wrap"
        role="alert"
      >
        {failed}{' '}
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
