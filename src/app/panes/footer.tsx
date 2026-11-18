/** @jsxImportSource react */
// The status bar (hosts, the phone's tabs) and the toasts.
import type { Dispatch, SetStateAction } from 'react'

import { dismiss, noticeActs, notify, state } from '../../client/store.ts'
import type { SelfUpdate } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryCounts } from '../factory.tsx'
import { markCounts } from '../items/host.tsx'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { lab } from '../models.tsx'
import { notices, shown as shownNotices } from '../notices.ts'
import { PhoneTabs, type PhoneTab } from '../phone.tsx'
import { hostSt, MarkGlyph } from '../side.tsx'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import type { Anchor, MenuItems } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'
export type FooterModel = {
  facN: FactoryCounts
  phone: boolean
  curHost: string
  behind: boolean
  phoneTab: PhoneTab
  update?: SelfUpdate | null
}
export type FooterActions = {
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  cmd: (id: string) => Cmd
  statusItems: () => MenuItems
  goTab: (x: PhoneTab) => void
  selfUpdate: (latest: string, brew: 'cask' | 'formula') => void
}

export const statusBar = (
  { facN, phone, curHost, behind, phoneTab, update }: FooterModel,
  { setCtx, cmd, statusItems, goTab, selfUpdate }: FooterActions,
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
            className={`ghost sbtn${h.name === curHost ? ' cur' : ''}`}
            title={[word, h.error].filter(Boolean).join(' · ')}
            onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: statusItems() })}
          >
            <span className={`dot ${dot}`} />
            <span className="mono">{h.name}</span>
            {h.connected ? (
              markCounts(h).map(({ m, n }) => (
                <span
                  key={m}
                  className="sb-mark"
                >
                  <MarkGlyph m={m} />
                  {n}
                </span>
              ))
            ) : (
              <span className="dim">{word}</span>
            )}
          </button>
        )
      })}
      <span className="grow" />
      {update && (
        // Not by brew, or a paired device (its brew is another machine's): what to run, by hand.
        <button
          className="ghost sbtn update"
          title={t('sbar.updateTip', { version: update.latest })}
          onClick={() =>
            update.brew && !isRemote
              ? selfUpdate(update.latest, update.brew)
              : notify(t('selfUpdate.byHand', { version: update.latest }))
          }
        >
          <Icon
            name="arrowDown"
            size={12}
          />
          {t('sbar.update', { version: update.latest })}
        </button>
      )}
      <span
        className="hints dim"
        aria-label={t('cmd.keys')}
      >
        <button
          className="ghost sbtn"
          onClick={cmd('keys').run}
        >
          <kbd>{kbd('/')}</kbd>
          {t('sbar.keys')}
        </button>
        <button
          className="ghost sbtn"
          onClick={cmd('palette').run}
        >
          <kbd>{kbd('k')}</kbd>
          {t('sbar.commands')}
        </button>
      </span>
    </footer>
    {phone && (
      <PhoneTabs
        on={phoneTab}
        go={goTab}
        needs={facN.needs}
        factory={lab('factory')}
      />
    )}
  </>
)

export const toasts = () => (
  <>
    <div
      className="toasts"
      role="status"
      aria-live="polite"
    >
      {shownNotices(notices()).map((x) => (
        <div
          key={x.id}
          className={`toast ${x.level}`}
          role={x.level === 'error' ? 'alert' : undefined}
        >
          <Icon name={x.level === 'error' ? 'alert' : x.level === 'ok' ? 'check' : 'info'} />
          <span className="grow">
            {x.text}
            {x.count > 1 && <span className="badge">×{x.count}</span>}
          </span>
          {noticeActs.has(x.id) && (
            <button
              className="sm"
              onClick={() => (dismiss(x.id), noticeActs.get(x.id)!.run())}
            >
              {noticeActs.get(x.id)!.label}
            </button>
          )}
          <IconButton
            icon="x"
            className="rm"
            label={t('toast.dismiss')}
            onClick={() => dismiss(x.id)}
          />
        </div>
      ))}
    </div>
  </>
)
