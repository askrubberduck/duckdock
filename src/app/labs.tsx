/** @jsxImportSource react */
// The Labs dialog: features in testing.
import { labLocked, LABS_LISTED, toggled } from '../client/labs.ts'
import { t } from '../i18n/index.ts'
import { hostBrowsing, setLinks } from './models.tsx'
import { Dialog, Switch } from './ui/ui.tsx'

// Each switch saves at once, into the prefs file the TUI shares.
export function Labs({ close }: { close: () => void }) {
  const { labs: on, dockCopy } = hostBrowsing()
  return (
    <Dialog
      className="labs"
      onClose={close}
    >
      <h3>{t('labs.title')}</h3>
      <p className="muted">{t('labs.note')}</p>
      <div className="labs-list">
        {LABS_LISTED.map((id) => (
          <div
            key={id}
            className="line-row lab-row"
          >
            <div className="grow">
              <b>{t(`labs.${id}`)}</b> <span className="lab-tag">{t('settings.experimental')}</span>
              <small className="muted">{t(labLocked(id, dockCopy) ? 'settings.dockCopy' : `labs.${id}.note`)}</small>
            </div>
            <Switch
              name={`lab-${id}`}
              aria-label={t(`labs.${id}`)}
              checked={on.includes(id)}
              disabled={labLocked(id, dockCopy)}
              onChange={() => setLinks({ labs: toggled(on, id) })}
            />
          </div>
        ))}
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn solid"
          onClick={close}
        >
          {t('labs.done')} <kbd>esc</kbd>
        </button>
      </div>
    </Dialog>
  )
}
