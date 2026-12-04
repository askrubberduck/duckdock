/** @jsxImportSource react */
// The keymap dialog.
import { Fragment } from 'react'

import { t } from '../i18n/index.ts'
import { ALT, kbd, MAC, MOD } from './keys.ts'
import { SLOT_KEY } from './models.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

// The keymap: the commands with a key, then the keys that are no command.
export function Keymap({
  cmds,
  close,
}: {
  cmds: { id: string; key?: string; bare?: string; label: string }[]
  close: () => void
}) {
  return (
    <Dialog
      className="keymap"
      onClose={close}
    >
      <h3>
        {t('keys.title')}
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </h3>
      <dl>
        {cmds
          .filter((c) => c.key || c.bare)
          .map((c) => (
            <Fragment key={c.id}>
              <dt>
                <kbd>{kbd(c.key) ?? c.bare}</kbd>
              </dt>
              <dd>{c.label}</dd>
            </Fragment>
          ))}
        {(
          [
            [`${MOD}1…9`, 'keys.ws'],
            [`${SLOT_KEY}1…8`, 'keys.slot'],
            [`${ALT}↑ ${ALT}↓`, 'keys.switch'],
            [`${MOD}${ALT}↓`, 'keys.nextApproval'],
            ['y n a', 'keys.approve'],
            ['esc', 'keys.back'],
            [`${MOD}F`, 'keys.settingsSearch'],
            [`${MOD}S`, 'keys.settingsSave'],
          ] as const
        ).map(([k, m]) => (
          <Fragment key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{t(m)}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="dim small">{t(MAC ? 'keys.noteMac' : 'keys.note')}</p>
    </Dialog>
  )
}
