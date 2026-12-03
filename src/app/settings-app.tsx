/** @jsxImportSource react */
// Settings › the app's own pages: General, Appearance, Notifications (with this device's push), Editor.
import { useEffect, useState } from 'react'

import { tipsOn } from '../client/look.ts'
import { msg, notify, notifyError } from '../client/store.ts'
import { locale, t } from '../i18n/index.ts'
import { MOD } from './keys.ts'
import { links } from './markdown.tsx'
import { hostBrowsing, setLinks } from './models.tsx'
import { prefs, setPrefs, ZOOMS } from './prefs.ts'
import { Row, Sec, Err, Field, type WsClient } from './settings-kit.tsx'
import { isRemote, tauri } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

// APP pages (this browser's prefs, every host).
const REPO = 'https://github.com/askrubberduck/duckdock'

// openFile: a file on serve's machine, in the user's editor.
// push: serve --remote's, its phrase then follows a language picked here (pushLang).
// checkUpdate: the tap asked now; a newer one shows in the status bar (its install), else a toast says this is newest.
export function GeneralPage({
  openFile,
  push,
  checkUpdate,
}: {
  openFile: (path: string) => void
  push?: WsClient['push']
  checkUpdate: WsClient['checkUpdate']
}) {
  const p = prefs(),
    l = hostBrowsing()
  return (
    <>
      <Row
        id="language"
        title={t('settings.app.language')}
      >
        <Seg
          name="lang"
          value={p.lang}
          onChange={(lang) => (setPrefs({ lang }), push && void pushLang(push).catch(() => {}))}
          options={[
            { value: 'auto', label: t('settings.app.langAuto') },
            { value: 'en', label: 'English' },
            { value: 'ru', label: 'Русский' },
          ]}
        />
      </Row>
      <Row
        id="links"
        title={t('settings.app.openLinks')}
        desc={t('settings.app.openLinksNote')}
      >
        <Seg
          name="openLinks"
          value={l.openLinks}
          onChange={(openLinks) => setLinks({ openLinks })}
          options={[
            { value: 'ask', label: t('settings.app.linksAsk') },
            { value: 'system', label: t('settings.app.linksSystem') },
            { value: 'host', label: t('settings.app.linksHost') },
          ]}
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
          options={[
            { value: 'ask', label: t('settings.app.linksAsk') },
            { value: 'system', label: t('settings.app.linksSystem') },
            { value: 'host', label: t('settings.app.linksHost') },
          ]}
        />
      </Row>
      <Row
        id="hostBrowser"
        title={t('settings.app.hostBrowser')}
        desc={t('settings.app.hostBrowserNote')}
      >
        {l.browsers.length ? (
          <Seg
            name="hostBrowser"
            value={l.browsers.some((b) => b.id === l.hostBrowser) ? l.hostBrowser! : l.browsers[0]!.id}
            onChange={(hostBrowser) => setLinks({ hostBrowser })}
            options={l.browsers.map((b) => ({ value: b.id, label: b.name }))}
          />
        ) : (
          <small className="dim">{t('settings.app.noHostBrowser')}</small>
        )}
      </Row>
      <Row
        id="browserProfile"
        title={t('settings.app.browserProfile')}
        desc={t('settings.app.browserProfileNote')}
      >
        <Seg
          name="browserProfile"
          value={l.browserProfile}
          onChange={(browserProfile) => setLinks({ browserProfile })}
          options={[
            { value: 'once', label: t('settings.app.profileOnce') },
            { value: 'host', label: t('settings.app.profileHost') },
            { value: 'shared', label: t('settings.app.profileShared') },
          ]}
        />
      </Row>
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
        id="tips"
        title={t('settings.app.tips')}
        desc={t('settings.app.tipsHint')}
      >
        <Switch
          name="tips"
          aria-label={t('settings.app.tips')}
          checked={tipsOn(p.tips)}
          onChange={(e) => setPrefs({ tips: e.target.checked })}
        />
      </Row>
      {!isRemote && ( // the Mac's editor
        <Sec
          id="editor"
          title={t('settings.app.openWith')}
        >
          <Seg
            name="editor"
            value={p.editor}
            onChange={(editor) => setPrefs({ editor })}
            options={[
              { value: 'code', label: 'VS Code' },
              { value: 'zed', label: 'Zed' },
              { value: 'custom', label: t('settings.app.customCommand') },
            ]}
          />
          {p.editor === 'custom' && (
            <Field
              label={t('common.command')}
              value={p.editorTemplate}
              set={(editorTemplate) => setPrefs({ editorTemplate })}
              name="editorTemplate"
              className="mono"
              hint={t('settings.app.commandHint')}
            />
          )}
        </Sec>
      )}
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
          <div className="field-block">
            <span>
              <b>duckdock</b> <span className="mono dim">{l.version ?? '…'}</span>
            </span>
            {!isRemote && ( // the Mac's own update (selfUpdate.check)
              <button
                className="sm"
                onClick={() =>
                  void checkUpdate().then(
                    (u) =>
                      notify(
                        u
                          ? t('sbar.updateTip', { version: u.latest })
                          : t('selfUpdate.none', { version: l.version ?? '' }),
                        u ? 'info' : 'ok',
                      ),
                    (e) => notifyError(e),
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
              {REPO.replace('https://', '')}
            </button>
          </div>
        </div>
        {l.prefsFile
          && !isRemote && ( // the Mac's editor
            <div className="row-actions">
              <button
                className="sm"
                onClick={() => openFile(l.prefsFile!)}
              >
                <Icon
                  name="file"
                  size={12}
                />
                {t('settings.openFile')}
              </button>
              <span
                className="dim small mono"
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

// Web Push to this device (DD-53; serve --remote, push.ts): the browser's subscription, told to the panel. Needs the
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
  const j = sub.toJSON()
  await api.subscribe({ endpoint: j.endpoint!, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, lang: locale() })
}

// The push phrase's language is the subscription's: told again, the same endpoint, when the app's changes.
export async function pushLang(
  api: Pick<WsClient['push'], 'subscribe'>,
  reg = globalThis.navigator?.serviceWorker?.getRegistration('/'),
) {
  const j = (await (await reg)?.pushManager.getSubscription())?.toJSON()
  if (j?.endpoint)
    await api.subscribe({ endpoint: j.endpoint, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, lang: locale() })
}

async function pushOff(api: WsClient['push']) {
  await (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription())?.unsubscribe()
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
      <p className="dim">{can ? t('settings.app.pushNote') : t('settings.app.pushInstall')}</p>
      <Err e={err} />
    </Sec>
  )
}

// The switch of a lab with a settings page, moved here from Labs: still prefs.json's, which the TUI's /labs shares.
export function LabRow({ lab }: { lab: 'board' | 'artifacts' }) {
  const on = hostBrowsing().labs
  return (
    <Row
      id={lab}
      title={t(`labs.${lab}`)}
      desc={t(hostBrowsing().dockCopy ? 'settings.dockCopy' : `labs.${lab}.note`)}
    >
      <Switch
        name={lab}
        aria-label={t(`labs.${lab}`)}
        checked={on.includes(lab)}
        disabled={hostBrowsing().dockCopy}
        onChange={(e) => setLinks({ labs: e.target.checked ? [...on, lab] : on.filter((x) => x !== lab) })}
      />
    </Row>
  )
}

export function NotificationsPage({ push }: { push?: WsClient['push'] }) {
  const p = prefs()
  return (
    <>
      {push && <PushSec api={push} />}
      <p className="dim">{t('settings.app.notificationsNote')}</p>
      {(
        [
          ['approval', t('settings.app.notifyApproval')],
          ['turn', t('settings.app.notifyTurn')],
          ['error', t('settings.app.notifyError')],
          ['script', t('settings.app.notifyScript')],
          ['board', t('settings.app.notifyBoard')],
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
            onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })}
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
          desc={t('settings.app.chatWidthHint')}
        >
          <Seg
            name="chatWidth"
            value={p.chatWidth}
            onChange={(chatWidth) => setPrefs({ chatWidth })}
            options={(['narrow', 'medium', 'full'] as const).map((w) => ({ value: w, label: t(`bar.width.${w}`) }))}
          />
        </Row>
        {tauri && (
          <Row
            id="zoom"
            title={t('settings.app.zoom')}
            desc={t('settings.app.zoomHint', { mod: MOD })}
          >
            <Seg
              name="zoom"
              value={String(p.zoom)}
              onChange={(v) => setPrefs({ zoom: Number(v) })}
              options={ZOOMS.map((z) => ({ value: String(z), label: `${z} %` }))}
            />
          </Row>
        )}
        <Row
          id="subagents"
          title={t('settings.app.subagents')}
          desc={t('settings.app.subagentsHint')}
        >
          <Seg
            name="subagents"
            value={p.subagents === false ? 'off' : 'on'}
            onChange={(v) => setPrefs({ subagents: v === 'on' })}
            options={[
              { value: 'on', label: t('settings.app.subagentsShow') },
              { value: 'off', label: t('settings.app.subagentsHide') },
            ]}
          />
        </Row>
      </Sec>
      {!isRemote && (
        <Sec
          id="terminal"
          title={t('settings.app.terminal')}
        >
          <Row
            id="fontSize"
            title={t('settings.app.fontSize')}
            desc={t('settings.app.fontSizeHint')}
          >
            <Seg
              name="fontSize"
              value={String(p.fontSize)}
              onChange={(v) => setPrefs({ fontSize: Number(v) })}
              options={['11', '12', '13', '14', '16'].map((v) => ({ value: v, label: v }))}
            />
          </Row>
          <Row
            id="fontFamily"
            title={t('settings.app.fontFamily')}
            desc={t('settings.app.fontFamilyHint')}
          >
            <Seg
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
          <label className="field">
            <span>{t('settings.app.scrollback')}</span>
            <input
              name="scrollback"
              type="number"
              min={100}
              step={1000}
              value={p.scrollback}
              onChange={(e) => e.target.valueAsNumber > 0 && setPrefs({ scrollback: e.target.valueAsNumber })}
            />
          </label>
        </Sec>
      )}
    </>
  )
}
