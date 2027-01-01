import { checkTitle } from '../../client/chat/children.ts'
import { spinFrame, useTick } from '../../client/clock.ts'
import { dropInstall, installOf, SELF, type Install } from '../../client/installs/installs.ts'
import { byHand, HAND_CMD, hide, notesUrl, offerOf, unwait, wait } from '../../client/installs/update-offer.ts'
import { workState } from '../../client/look.ts'
import { type SelfUpdate } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { VERSION } from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { cut } from '../keys.ts'
import { C, Click } from '../views.tsx'

const W = 44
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
// The newer duckdock's offer (client/installs/update-offer.ts), bottom right over the main view, as the app's: install now, or
// once the chats go quiet (the wait lists them); not by brew: what to run, by hand. × hides this version. No keys (the
// composer has them): its buttons are clicks, and the ? menu has its rows (items/host.ts updateItems).
export function updateBox(
  { update }: { update: SelfUpdate | null },
  {
    selfUpdate,
    copyOut,
    openLink,
  }: Pick<Away, 'selfUpdate'> & { copyOut: (s: string) => void; openLink: (u: string) => void },
) {
  const run = installOf(SELF)
  if (run) return selfRun(run)
  const o = offerOf(update, false)
  if (!o) return null
  const { latest, chats } = o
  const now = o.k === 'hand' ? null : () => void selfUpdate(latest, o.brew)
  const waiting = o.k === 'wait'
  const x = btn('×', () => hide(latest), 'dim')
  const text =
    o.k === 'wait'
      ? t('tui.selfUpdate.waiting')
      : o.k === 'hand'
        ? byHand(o)
        : o.k === 'busy'
          ? `${t('selfUpdate.toastNew')} ${tn('selfUpdate.toastBusy', chats.length)}`
          : t('selfUpdate.toastNew')
  const dmg = o.k === 'hand' && o.dmg
  const buttons = !now
    ? [
        dmg ? btn(t('selfUpdate.download'), () => openLink(dmg), 'pri') : btn(t('chat.copy'), () => copyOut(HAND_CMD)),
        x,
      ]
    : o.k === 'wait'
      ? [btn(t('selfUpdate.now'), now), btn(t('selfUpdate.unwait'), unwait, 'dim')]
      : o.k === 'busy'
        ? [btn(t('selfUpdate.whenQuiet'), () => wait(latest), 'pri'), btn(t('selfUpdate.now'), now), x]
        : [btn(t('selfUpdate.update'), now, 'pri'), x]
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
      {!waiting && (
        <Click click={() => openLink(notesUrl(latest))}>
          <text fg={C.dim}>{`${t('selfUpdate.notes')} ↗`}</text>
        </Click>
      )}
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

// The hidden update (client/installs/installs.ts SELF) in the offer's place: its spinner, or its failure with Retry, the log
// and this terminal; × drops the failure.
function selfRun(x: Install) {
  const code = x.code,
    failed = code !== undefined
  return (
    <box
      position="absolute"
      right={1}
      bottom={0}
      width={W}
      border
      borderColor={failed ? C.err : C.accent}
      title={` ${failed ? t('selfUpdate.failed', { code }) : t('tui.selfUpdate.waitTitle', { version: x.version ?? '' })} `}
      titleColor={failed ? C.err : C.accent}
      backgroundColor={C.bg}
      flexDirection="column"
      paddingX={1}
    >
      {failed ? (
        <text fg={C.text}>{t('selfUpdate.failNote', { version: VERSION.split('+')[0] ?? '' })}</text>
      ) : (
        <Spinning text={t('tui.selfUpdate.runNote')} />
      )}
      {failed && (
        <box
          flexDirection="row"
          height={1}
        >
          {[
            btn(t('install.retry'), () => void x.retry(), 'pri'),
            btn(t('install.showLog'), x.show),
            btn(t('install.openTerm'), x.term),
            btn('×', () => dropInstall(SELF), 'dim'),
          ]}
        </box>
      )}
    </box>
  )
}
function Spinning({ text }: { text: string }) {
  useTick(true)
  return (
    <text fg={C.text}>
      <span fg={C.ok}>{spinFrame()}</span>
      {` ${text}`}
    </text>
  )
}
