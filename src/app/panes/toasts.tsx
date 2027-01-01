/** @jsxImportSource react */
// The toasts and the update's offer.
import type { HTMLAttributes, ReactNode } from 'react'

import { checkTitle } from '../../client/chat/children.ts'
import { dropInstall, installOf, SELF, type Install } from '../../client/installs/installs.ts'
import { byHand, HAND_CMD, hide, notesUrl, offerOf, unwait, wait } from '../../client/installs/update-offer.ts'
import { workState } from '../../client/look.ts'
import { dismiss, hold, noticeActs } from '../../client/notices.ts'
import { useDomainValue } from '../../client/scope.ts'
import type { SelfUpdate } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { Link, links } from '../chat/markdown.tsx'
import { shown as shownNotices } from '../notices.ts'
import { copy, isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'
import { UpdateMark } from '../ui/version.tsx'

// The newer duckdock's offer, bottom right (client/installs/update-offer.ts): install now, or once the chats go quiet (the wait
// lists them); not by brew or a paired device: what to do, by hand. × hides this version; selfUpdate takes it too.
type UpdateToastModel = { update?: SelfUpdate | null; current?: string }
type UpdateToastActions = { selfUpdate: (latest: string, brew: 'cask' | 'formula') => void }
export function updateToast({ update, current }: UpdateToastModel, { selfUpdate }: UpdateToastActions) {
  const run = installOf(SELF)
  if (run) return selfRun(run, current)
  const o = offerOf(update, isRemote)
  if (!o) return null
  const { latest, chats } = o
  const dmg = o.k === 'hand' && o.dmg
  const now = o.k === 'hand' ? null : () => selfUpdate(latest, o.brew)
  return (
    <Toast
      className="uptoast"
      role="status"
      icon={o.k === 'wait' ? <Icon name="history" /> : <UpdateMark />}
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
                byHand(o)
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
              onClick={() => (dmg ? links.app(dmg) : void copy(HAND_CMD))}
            >
              {t(dmg ? 'selfUpdate.download' : 'chat.copy')}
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

// The hidden update (client/installs/installs.ts SELF) in the offer's place: its progress, or its failure with Retry, the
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
