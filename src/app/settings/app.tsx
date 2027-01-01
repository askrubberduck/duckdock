/** @jsxImportSource react */
// Settings › the app's own pages: General, Appearance, Notifications (with this device's push), Editor.
import { useEffect, useState } from 'react'

import { type Feedback, FEEDBACK } from '../../client/feedback.ts'
import { langLabel, linksLabel, profileLabel } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { msg } from '../../client/store.ts'
import { locale, t } from '../../i18n/index.ts'
import { BROWSER_PROFILES, OPEN_LINKS, PREF_LANGS } from '../../lib/client-choices.ts'
import { isBeta, SHARED_LABS, toggled } from '../../lib/labs.ts'
import { REPO } from '../../lib/product.ts'
import type { WsClient } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import { MOD } from '../keys.ts'
import { prefs, setPrefs, ZOOMS } from '../prefs.ts'
import { hostBrowsing, setLinks } from '../shared-prefs.ts'
import { isRemote, tauri } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Seg, Select } from '../ui/menu.tsx'
import { Switch } from '../ui/ui.tsx'
import { Row, Sec, Err } from './kit.tsx'

// APP pages, for every host: this browser's prefs; General's language and links: serve's prefs file, shared with
// the TUI (shared-prefs.ts).

// openFile: a file on serve's machine, in the user's editor.
// push: serve --remote's, its phrase then follows a language picked here (pushAgain).
// checkUpdate: the tap asked now; a toast says a newer one is out, or that this is the newest.
export function GeneralPage({
  openFile,
  push,
  checkUpdate,
  feedback,
}: {
  openFile: (path: string) => void
  push?: WsClient['push']
  checkUpdate: WsClient['checkUpdate']
  feedback: (kind: Feedback) => void
}) {
  const p = prefs(),
    l = hostBrowsing()
  return (
    <>
      <Row
        id="language"
        title={t('settings.app.language')}
      >
        <Select
          label={t('settings.app.language')}
          name="lang"
          value={l.lang}
          onChange={(lang) => (setLinks({ lang }), push && void pushAgain(push).catch(() => {}))}
          options={PREF_LANGS.map((value) => ({ value, label: langLabel(value) }))}
        />
      </Row>
      <Sec
        id="browsing"
        title={t('settings.app.browsing')}
      >
        <Row
          id="links"
          title={t('settings.app.openLinks')}
          desc={t('settings.app.openLinksNote')}
        >
          <Seg
            name="openLinks"
            value={l.openLinks}
            onChange={(openLinks) => setLinks({ openLinks })}
            options={OPEN_LINKS.map((value) => ({ value, label: linksLabel(value) }))}
          />
        </Row>
        <Row
          id="gitLinks"
          title={t('settings.app.openGitLinks')}
          desc={t('settings.app.openGitLinksNote')}
        >
          <Seg
            name="openGitLinks"
            value={l.openGitLinks}
            onChange={(openGitLinks) => setLinks({ openGitLinks })}
            options={OPEN_LINKS.map((value) => ({ value, label: linksLabel(value) }))}
          />
        </Row>
        <Row
          id="hostBrowser"
          title={t('settings.app.hostBrowser')}
          desc={t('settings.app.hostBrowserNote')}
        >
          {l.browsers.length ? (
            <Select
              label={t('settings.app.hostBrowser')}
              name="hostBrowser"
              value={l.browsers.some((b) => b.id === l.hostBrowser) ? l.hostBrowser! : l.browsers[0]!.id}
              onChange={(hostBrowser) => setLinks({ hostBrowser })}
              options={l.browsers.map((b) => ({ value: b.id, label: b.name }))}
            />
          ) : (
            <small className="muted">{t('settings.app.noHostBrowser')}</small>
          )}
        </Row>
        <Row
          id="browserProfile"
          title={t('settings.app.browserProfile')}
          desc={t('settings.app.browserProfileNote')}
        >
          <Select
            label={t('settings.app.browserProfile')}
            name="browserProfile"
            value={l.browserProfile}
            onChange={(browserProfile) => setLinks({ browserProfile })}
            options={BROWSER_PROFILES.map((value) => ({ value, label: profileLabel(value) }))}
          />
        </Row>
      </Sec>
      <Sec
        id="reading"
        title={t('settings.app.reading')}
      >
        <Row
          id="chat"
          title={t('settings.app.showCost')}
          desc={t('settings.app.showCostHint')}
        >
          <Switch
            name="showCost"
            aria-label={t('settings.app.showCost')}
            checked={p.showCost}
            onChange={(e) => setPrefs({ showCost: e.target.checked })}
          />
        </Row>
        <Row
          id="lineNumbers"
          title={t('settings.app.lineNumbers')}
          desc={t('settings.app.lineNumbersHint')}
        >
          <Switch
            name="lineNumbers"
            aria-label={t('settings.app.lineNumbers')}
            checked={p.lineNumbers}
            onChange={(e) => setPrefs({ lineNumbers: e.target.checked })}
          />
        </Row>
        <Row
          id="htmlFull"
          title={t('settings.app.htmlFull')}
          desc={t('settings.app.htmlFullHint')}
        >
          <Switch
            name="htmlFull"
            aria-label={t('settings.app.htmlFull')}
            checked={p.htmlFull}
            onChange={(e) => setPrefs({ htmlFull: e.target.checked })}
          />
        </Row>
      </Sec>
      {!isRemote && ( // the Mac's editor
        <Sec
          id="editing"
          title={t('settings.app.editing')}
        >
          <Row
            id="editor"
            title={t('settings.app.openWith')}
          >
            <Select
              label={t('settings.app.openWith')}
              name="editor"
              value={p.editor}
              onChange={(editor) => setPrefs({ editor })}
              options={[
                { value: 'code', label: 'VS Code' },
                { value: 'zed', label: 'Zed' },
                { value: 'custom', label: t('settings.app.customCommand') },
              ]}
            />
          </Row>
          {p.editor === 'custom' && (
            <Row
              id="editorTemplate"
              title={t('common.command')}
              desc={t('settings.app.commandHint')}
            >
              <input
                className="input mono"
                name="editorTemplate"
                aria-label={t('common.command')}
                value={p.editorTemplate}
                spellCheck={false}
                onChange={(e) => setPrefs({ editorTemplate: e.target.value })}
              />
            </Row>
          )}
        </Sec>
      )}
      <Sec
        id="about"
        title={t('settings.about')}
      >
        <div className="about">
          <span
            className="logo"
            role="img"
            aria-label="duckdock"
          />
          <div className="vstack gap-1">
            <span>
              <b>duckdock</b> <span className="muted">by askrubberduck</span>{' '}
              <span className="mono muted">{l.version ?? '…'}</span>
            </span>
            {!isRemote && ( // the Mac's own update (selfUpdate.check)
              <button
                className="btn sm"
                onClick={() =>
                  void checkUpdate().then(
                    (u) =>
                      notify(
                        u
                          ? t('sbar.updateTip', { version: u.latest })
                          : t('selfUpdate.none', { version: l.version ?? '' }),
                        u ? 'info' : 'ok',
                      ),
                    (e) => notify(e),
                  )
                }
              >
                {t('cmd.checkUpdate')}
              </button>
            )}
            <button
              className="link"
              onClick={() => links.app(REPO)}
            >
              {REPO.replace('https://', '')}{' '}
              <Icon
                name="arrowUpRight"
                size={12}
              />
            </button>
            {FEEDBACK.map((kind) => (
              <button
                key={kind}
                className="link"
                onClick={() => feedback(kind)}
              >
                {t(`feedback.${kind}`)}{' '}
                <Icon
                  name="arrowUpRight"
                  size={12}
                />
              </button>
            ))}
          </div>
        </div>
        {l.prefsFile
          && !isRemote && ( // the Mac's editor
            <div className="hrow gap-2">
              <button
                className="btn sm"
                onClick={() => openFile(l.prefsFile!)}
              >
                <Icon
                  name="file"
                  size={12}
                />
                {t('settings.openFile')}
              </button>
              <span
                className="muted mono"
                title={t('settings.openFileTip')}
              >
                {l.prefsFile}
              </span>
            </div>
          )}
      </Sec>
    </>
  )
}

const asSub = (j: PushSubscriptionJSON) => {
  const { approval, turn, error } = prefs().notify
  return {
    endpoint: j.endpoint!,
    p256dh: j.keys!.p256dh!,
    auth: j.keys!.auth!,
    lang: locale(),
    notify: { approval, turn, error },
  }
}
// Web Push to this device (DD-53; serve --remote, serve/remote/push.ts): the browser's subscription, told to the panel. Needs the
// service worker and a push manager: on iOS only in the app added to the Home Screen.
async function pushOn(api: WsClient['push']) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('settings.app.pushDenied'))
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const { key } = await api.key()
  const sub =
    (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
    }))
  await api.subscribe(asSub(sub.toJSON()))
}

// The push phrase's language and the kinds it comes for are the subscription's: told again, the same endpoint, when
// the app's change.
export async function pushAgain(
  api: Pick<WsClient['push'], 'subscribe'>,
  reg = globalThis.navigator?.serviceWorker?.getRegistration('/'),
) {
  const j = (await (await reg)?.pushManager.getSubscription())?.toJSON()
  if (j?.endpoint) await api.subscribe(asSub(j))
}

export const unsubscribed = async () =>
  (await (await navigator.serviceWorker?.getRegistration('/'))?.pushManager?.getSubscription())?.unsubscribe()
async function pushOff(api: WsClient['push']) {
  await unsubscribed()
  await api.unsubscribe()
}

function PushSec({ api }: { api: WsClient['push'] }) {
  const can = 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis
  const [on, setOn] = useState(false),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(
    () =>
      void (
        can
        && navigator.serviceWorker
          .getRegistration('/')
          .then((r) => r?.pushManager.getSubscription())
          .then(
            (x) => setOn(!!x),
            () => {},
          )
      ),
    [],
  )
  const set = (v: boolean) => (
    setBusy(true),
    setErr(''),
    (v ? pushOn(api) : pushOff(api))
      .then(
        () => setOn(v),
        (e) => setErr(msg(e)),
      )
      .finally(() => setBusy(false))
  )
  return (
    <Sec
      id="push"
      title={t('settings.app.push')}
      head={
        <>
          <span className="grow" />
          <Switch
            name="push"
            aria-label={t('settings.app.push')}
            checked={on}
            disabled={!can || busy}
            onChange={(e) => void set(e.target.checked)}
          />
        </>
      }
    >
      <p className="muted">{can ? t('settings.app.pushNote') : t('settings.app.pushInstall')}</p>
      <Err e={err} />
    </Sec>
  )
}

// A lab's switch, on its page: prefs.json's, which the TUI's /prefs shares.
export function LabRow({ lab }: { lab: (typeof SHARED_LABS)[number] | 'boxes' }) {
  const { labs: on, dockCopy } = hostBrowsing()
  const copy = dockCopy && SHARED_LABS.some((x) => x === lab)
  return (
    <Row
      id={lab}
      title={
        <span className="hrow gap-2">
          <span>{t(`labs.${lab}`)}</span>
          {isBeta(lab) && <span className="lab-tag beta">{t('settings.beta')}</span>}
        </span>
      }
      desc={t(copy ? 'settings.dockCopy' : `labs.${lab}.note`)}
    >
      <Switch
        name={lab}
        aria-label={t(`labs.${lab}`)}
        checked={on.includes(lab)}
        disabled={copy}
        onChange={() => setLinks({ labs: toggled(on, lab) })}
      />
    </Row>
  )
}

export function NotificationsPage({ push }: { push?: WsClient['push'] }) {
  const p = prefs()
  return (
    <>
      {push && <PushSec api={push} />}
      <p className="muted">{t(push ? 'settings.app.notificationsPushNote' : 'settings.app.notificationsNote')}</p>
      {(
        [
          ['approval', t('settings.app.notifyApproval')],
          ['turn', t('settings.app.notifyTurn')],
          ['error', t('settings.app.notify')],
          ...(!push
            ? ([
                ['script', t('settings.app.notifyScript')],
                ['board', t('settings.app.notifyBoard')],
                ['auto', t('settings.app.notifyAuto')],
              ] as const)
            : []),
        ] as const
      ).map(([k, label]) => (
        <Row
          key={k}
          id={`notify-${k}`}
          title={label}
        >
          <Switch
            name={`notify-${k}`}
            aria-label={label}
            checked={p.notify[k]}
            onChange={(e) => {
              setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })
              if (push) void pushAgain(push).catch(() => {})
            }}
          />
        </Row>
      ))}
    </>
  )
}

export function AppearancePage() {
  const p = prefs()
  const fonts = [
    ['ui-monospace, Menlo, Consolas, monospace', t('settings.app.themeSystem')],
    ['Menlo, Monaco, monospace', 'Menlo'],
    ['"JetBrains Mono", monospace', 'JetBrains Mono'],
    ['"Courier New", monospace', 'Courier'],
  ] as const
  return (
    <>
      <Sec
        id="window"
        title={t('settings.app.window')}
        note={t('settings.app.thisDevice')}
      >
        <Row
          id="theme"
          title={t('settings.app.theme')}
          desc={t('settings.app.themeHint')}
        >
          <Seg
            name="theme"
            value={p.theme}
            onChange={(theme) => setPrefs({ theme })}
            options={[
              { value: 'system', label: t('settings.app.themeSystem') },
              { value: 'light', label: t('settings.app.themeLight') },
              { value: 'dark', label: t('settings.app.themeDark') },
            ]}
          />
        </Row>
        <Row
          id="chatWidth"
          title={t('settings.app.chatWidth')}
        >
          <Seg
            name="chatWidth"
            value={p.chatWidth}
            onChange={(chatWidth) => setPrefs({ chatWidth })}
            options={(['narrow', 'medium', 'full'] as const).map((w) => ({ value: w, label: t(`bar.width.${w}`) }))}
          />
        </Row>
        <Row
          id="dockLimits"
          title={t('settings.app.dockLimits')}
          desc={t('settings.app.dockLimitsHint')}
        >
          <Seg
            name="dockLimits"
            value={p.dockLimits}
            onChange={(dockLimits) => setPrefs({ dockLimits })}
            options={[
              { value: 'host', label: t('settings.app.dockLimitsHost') },
              { value: 'all', label: t('settings.app.dockLimitsAll') },
            ]}
          />
        </Row>
        {tauri && (
          <Row
            id="zoom"
            title={t('settings.app.zoom')}
            desc={t('settings.app.zoomHint', { mod: MOD })}
          >
            <Select
              label={t('settings.app.zoom')}
              name="zoom"
              value={String(p.zoom)}
              onChange={(v) => setPrefs({ zoom: Number(v) })}
              options={ZOOMS.map((z) => ({ value: String(z), label: `${z} %` }))}
            />
          </Row>
        )}
      </Sec>
      {!isRemote && (
        <Sec
          id="terminal"
          title={t('settings.app.terminal')}
        >
          <Row
            id="fontSize"
            title={t('settings.app.fontSize')}
            desc={t('settings.app.fontSizeHint', { mod: MOD })}
          >
            <Select
              label={t('settings.app.fontSize')}
              name="fontSize"
              value={String(p.fontSize)}
              onChange={(v) => setPrefs({ fontSize: Number(v) })}
              options={['11', '12', '13', '14', '16'].map((v) => ({ value: v, label: v }))}
            />
          </Row>
          <Row
            id="fontFamily"
            title={t('settings.app.fontFamily')}
          >
            <Select
              label={t('settings.app.fontFamily')}
              name="fontFamily"
              value={p.fontFamily}
              onChange={(fontFamily) => setPrefs({ fontFamily })}
              options={fonts.map(([value, label]) => ({ value, label }))}
            />
          </Row>
          <pre
            className="term-preview"
            style={{ fontFamily: p.fontFamily, fontSize: p.fontSize }}
          >
            {'$ git status\nOn branch main  0O 1lI {}[]'}
          </pre>
          <Row
            id="scrollback"
            title={t('settings.app.scrollback')}
            desc={t('settings.app.scrollbackHint')}
          >
            <input
              className="input"
              name="scrollback"
              type="number"
              aria-label={t('settings.app.scrollback')}
              min={100}
              step={1000}
              value={p.scrollback}
              onChange={(e) => e.target.valueAsNumber > 0 && setPrefs({ scrollback: e.target.valueAsNumber })}
            />
          </Row>
        </Sec>
      )}
    </>
  )
}
