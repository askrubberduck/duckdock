import { workState } from '../../client/look.ts'
import { checkTitle } from '../../client/store.ts'
import { type SelfUpdate } from '../../client/types.ts'
import { byHand, HAND_CMD, hide, offerOf, unwait, wait } from '../../client/update-offer.ts'
import { t, tn } from '../../i18n/index.ts'
import { type Away } from '../hooks/use-away.ts'
import { cut } from '../keys.ts'
import { C, Click } from '../views.tsx'

const W = 44
// The newer duckdock's offer (client/update-offer.ts), bottom right over the main view, as the app's: install now, or
// once the chats go quiet (the wait lists them); not by brew: what to run, by hand. × hides this version. No keys (the
// composer has them): its buttons are clicks, and the ? menu has its rows (items/host.ts updateItems).
export function updateBox(
  { update }: { update: SelfUpdate | null },
  { selfUpdate, copyOut }: Pick<Away, 'selfUpdate'> & { copyOut: (s: string) => void },
) {
  const o = offerOf(update, false)
  if (!o) return null
  const { latest, chats } = o
  const now = o.k === 'hand' ? null : () => void selfUpdate(latest, o.brew)
  const waiting = o.k === 'wait'
  const btn = (label: string, click: () => void, kind: 'pri' | 'sec' | 'dim' = 'sec') => (
    <Click
      key={label}
      click={click}
      marginRight={2}
      backgroundColor={kind === 'pri' ? C.accent : kind === 'sec' ? C.userBg : undefined}
    >
      <text
        fg={kind === 'pri' ? C.accentText : kind === 'sec' ? C.text : C.dim}
        wrapMode="none"
      >
        {` ${label} `}
      </text>
    </Click>
  )
  const x = btn('×', () => hide(latest), 'dim')
  const text =
    o.k === 'wait'
      ? t('tui.selfUpdate.waiting')
      : o.k === 'hand'
        ? byHand(latest)
        : o.k === 'busy'
          ? `${t('selfUpdate.toastNew')} ${tn('selfUpdate.toastBusy', chats.length)}`
          : t('selfUpdate.toastNew')
  const buttons = !now
    ? [btn(t('tui.selfUpdate.copy'), () => copyOut(HAND_CMD)), x]
    : o.k === 'wait'
      ? [btn(t('tui.selfUpdate.now'), now), btn(t('tui.selfUpdate.unwait'), unwait, 'dim')]
      : o.k === 'busy'
        ? [btn(t('tui.selfUpdate.whenQuiet'), () => wait(latest), 'pri'), btn(t('tui.selfUpdate.now'), now), x]
        : [btn(t('tui.selfUpdate.update'), now, 'pri'), x]
  return (
    <box
      position="absolute"
      right={1}
      bottom={0}
      width={W}
      border
      borderColor={waiting ? C.warn : C.accent}
      title={` ${waiting ? t('tui.selfUpdate.waitTitle', { version: latest }) : `duckdock ${latest}`} `}
      titleColor={waiting ? C.warn : C.accent}
      backgroundColor={C.bg}
      flexDirection="column"
      paddingX={1}
    >
      <text fg={C.text}>{text}</text>
      {waiting
        && chats.map((c) => (
          <text
            key={`${c.host}/${c.session.id}`}
            fg={C.text}
            wrapMode="none"
          >
            <span fg={C.warn}>{' ● '}</span>
            {cut(`${checkTitle(c.session)} · ${workState(c.session)}`, W - 7)}
          </text>
        ))}
      <box
        flexDirection="row"
        height={1}
      >
        {buttons}
      </box>
    </box>
  )
}
