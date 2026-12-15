/** @jsxImportSource react */
// A tablet's status bar (hosts, each opens its card), the host card, the toasts and the update's offer.
import type { Dispatch, HTMLAttributes, ReactNode, SetStateAction } from 'react'

import { checkTitle } from '../../client/children.ts'
import { dropInstall, installing, installOf, SELF, type Install } from '../../client/installs.ts'
import { workState } from '../../client/look.ts'
import { dismiss, hold, noticeActs, notify } from '../../client/notices.ts'
import { useDomainValue } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { SelfUpdate } from '../../client/types.ts'
import { byHand, HAND_CMD, hide, notesUrl, offerOf, unwait, wait } from '../../client/update-offer.ts'
import { t, tn } from '../../i18n/index.ts'
import { markCounts } from '../items/host.tsx'
import { Link } from '../markdown.tsx'
import { hostSt, MarkGlyph } from '../marks.tsx'
import { shown as shownNotices } from '../notices.ts'
import { copy, isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import type { Anchor } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'
import { HostCard, type HostCardActions } from './host-card.tsx'
// card: the host card open, its host and the chip it opened from
export type FooterModel = {
  curHost: string
  behind: boolean
  update?: SelfUpdate | null
  card: { host: string; at: Anchor } | null
}
export type FooterActions = {
  setCard: Dispatch<SetStateAction<{ host: string; at: Anchor } | null>>
  hostCard: HostCardActions
  selfUpdate: (latest: string, brew: 'cask' | 'formula') => void
}

export const statusBar = (
  { curHost, behind, update, card }: FooterModel,
  { setCard, hostCard, selfUpdate }: FooterActions,
) => (
  <>
    <footer
      className="statusbar"
      inert={behind}
    >
      {state.hosts.map((h) => {
        const { dot, word } = hostSt(h)
        return (
          <button
            key={h.name}
            className={`btn ghost sbtn${h.name === curHost ? ' cur' : ''}${h.name === card?.host ? ' open' : ''}`}
            title={[word, h.error].filter(Boolean).join(' · ')}
            aria-haspopup="dialog"
            aria-expanded={h.name === card?.host}
            data-host={h.name}
            onClick={(e) => {
              const at = e.currentTarget.getBoundingClientRect()
              setCard((c) => (c?.host === h.name ? null : { host: h.name, at }))
            }}
          >
            <span
              className={`dot ${dot}`}
              role="img"
              aria-label={word}
            />
            <span className="mono">{h.name}</span>
            {h.connected ? (
              markCounts(h).map(({ m, n }) => (
                <span
                  key={m}
                  className="hstack gap-1"
                >
                  <MarkGlyph m={m} />
                  {n}
                </span>
              ))
            ) : (
              <span
                className="muted"
                aria-hidden // the dot names it
              >
                {word}
              </span>
            )}
          </button>
        )
      })}
      <span className="grow" />
      {update && (
        // Not by brew, or a paired device (its brew is another machine's): what to run, by hand.
        <button
          className="btn ghost sbtn update"
          title={t('sbar.updateTip', { version: update.latest })}
          onClick={() =>
            update.brew && !isRemote ? selfUpdate(update.latest, update.brew) : notify(byHand(update.latest))
          }
        >
          {installing(SELF) ? (
            <span
              className="spin"
              aria-hidden
            />
          ) : (
            <Icon
              name="arrowDown"
              size={12}
            />
          )}
          {t('sbar.update', { version: update.latest })}
        </button>
      )}
    </footer>
    {card && state.hosts.some((h) => h.name === card.host) && (
      <HostCard
        h={state.hosts.find((h) => h.name === card.host)!}
        at={card.at}
        close={() => setCard(null)}
        acts={hostCard}
      />
    )}
  </>
)

// The newer duckdock's offer, bottom right (client/update-offer.ts): install now, or once the chats go quiet (the wait
// lists them); not by brew or a paired device: what to do, by hand. × hides this version; selfUpdate takes it too.
type UpdateToastModel = { update?: SelfUpdate | null; current?: string }
type UpdateToastActions = Pick<FooterActions, 'selfUpdate'>
export function updateToast({ update, current }: UpdateToastModel, { selfUpdate }: UpdateToastActions) {
  const run = installOf(SELF)
  if (run) return selfRun(run, current)
  const o = offerOf(update, isRemote)
  if (!o) return null
  const { latest, chats } = o
  const now = o.k === 'hand' ? null : () => selfUpdate(latest, o.brew)
  return (
    <Toast
      className="uptoast"
      role="status"
      icon={<Icon name={o.k === 'wait' ? 'history' : 'arrowDown'} />}
      close={o.k !== 'wait' ? () => hide(latest) : undefined}
      closeLabel={t('selfUpdate.hide')}
    >
      <div className="vstack gap-1 grow">
        <span>{t(o.k === 'wait' ? 'selfUpdate.toastWait' : 'selfUpdate.toastTitle', { version: latest })}</span>
        {o.k === 'wait' ? (
          <div className="vstack gap-1 muted">
            {chats.map((c) => (
              <span
                key={`${c.host}/${c.session.id}`}
                className="trunc"
              >
                {checkTitle(c.session)} <span className="muted">· {workState(c.session)}</span>
              </span>
            ))}
          </div>
        ) : (
          <span className="muted">
            {o.k === 'hand' ? (
              isRemote ? (
                t('selfUpdate.toastRemote')
              ) : (
                byHand(latest)
              )
            ) : o.k === 'busy' ? (
              <>
                <b>{tn('selfUpdate.toastBusy', chats.length)}</b> {t('selfUpdate.toastAsk')}
              </>
            ) : (
              t('selfUpdate.toastSub', { current: current?.split('+')[0] ?? '' })
            )}{' '}
            <Link
              href={notesUrl(latest)}
              kind="app"
            >
              {t('selfUpdate.notes')}
            </Link>
          </span>
        )}
        {o.k === 'hand' && !isRemote && (
          <div className="hrow gap-2">
            <button
              className="btn"
              onClick={() => void copy(HAND_CMD)}
            >
              {t('chat.copy')}
            </button>
          </div>
        )}
        {now && (
          <div className="hrow gap-2">
            {o.k === 'wait' ? (
              <>
                <button
                  className="btn"
                  onClick={now}
                >
                  {t('selfUpdate.now')}
                </button>
                <button
                  className="btn ghost"
                  onClick={unwait}
                >
                  {t('selfUpdate.unwait')}
                </button>
              </>
            ) : o.k === 'busy' ? (
              <>
                <button
                  className="btn solid"
                  onClick={() => wait(latest)}
                >
                  {t('selfUpdate.whenQuiet')}
                </button>
                <button
                  className="btn"
                  onClick={now}
                >
                  {t('selfUpdate.now')}
                </button>
              </>
            ) : (
              <button
                className="btn solid"
                onClick={now}
              >
                {t('selfUpdate.update')}
              </button>
            )}
          </div>
        )}
      </div>
    </Toast>
  )
}

// The hidden update (client/installs.ts SELF) in the offer's place: its progress, or its failure with Retry, the
// log and the terminal tab; × drops the failure.
function selfRun(x: Install, current?: string) {
  const v = x.version ?? '',
    code = x.code,
    failed = code !== undefined
  return (
    <Toast
      className="uptoast"
      role={failed ? 'alert' : 'status'}
      icon={
        failed ? (
          <Icon name="alert" />
        ) : (
          <span
            className="spin"
            aria-hidden
          />
        )
      }
      close={failed ? () => dropInstall(SELF) : undefined}
    >
      <div className="vstack gap-1 grow">
        <span>{failed ? t('selfUpdate.failed', { code }) : t('selfUpdate.running', { version: v })}</span>
        <span className="muted">
          {failed ? t('selfUpdate.failNote', { version: current?.split('+')[0] ?? '' }) : t('selfUpdate.runNote')}
        </span>
        {failed && (
          <div className="hrow gap-2">
            <button
              className="btn solid"
              onClick={() => void x.retry()}
            >
              {t('install.retry')}
            </button>
            <button
              className="btn"
              onClick={x.show}
            >
              {t('install.showLog')}
            </button>
            <button
              className="btn ghost"
              title={t('install.termTip')}
              onClick={x.term}
            >
              {t('install.openTerm')}
            </button>
          </div>
        )}
      </div>
    </Toast>
  )
}

// A toast's frame: its icon, what it says, its close. The notices, the update's offer and its run.
export function Toast({
  className,
  icon,
  role,
  close,
  closeLabel = t('toast.dismiss'),
  children,
  ...hover
}: {
  className: string
  icon: ReactNode
  role?: 'alert' | 'status'
  close?: () => void
  closeLabel?: string
  children: ReactNode
} & Pick<HTMLAttributes<HTMLDivElement>, 'onMouseEnter' | 'onMouseLeave'>) {
  return (
    <div
      className={className}
      role={role}
      {...hover}
    >
      {icon}
      {children}
      {close && (
        <IconButton
          icon="x"
          className="danger"
          label={closeLabel}
          onClick={close}
        />
      )}
    </div>
  )
}

// The notices domain's live toasts, the newest three.
export function Toasts() {
  const list = useDomainValue('notices', (s) => s.list)
  return (
    <div
      className="toasts"
      role="status"
      aria-live="polite"
    >
      {shownNotices(list).map((x) => (
        <Toast
          key={x.id}
          className={`toast ${x.level}`}
          icon={<Icon name={x.level === 'error' ? 'alert' : x.level === 'ok' ? 'check' : 'info'} />}
          role={x.level === 'error' ? 'alert' : undefined}
          close={() => dismiss(x.id)}
          onMouseEnter={() => hold(x.id, true)}
          onMouseLeave={() => hold(x.id, false)}
        >
          <span className="grow">
            {x.text}
            {x.count > 1 && <span className="badge">×{x.count}</span>}
          </span>
          {x.act !== undefined && (
            <button
              className="btn sm"
              onClick={() => (dismiss(x.id), noticeActs.get(x.id)?.())}
            >
              {x.act}
            </button>
          )}
        </Toast>
      ))}
    </div>
  )
}
