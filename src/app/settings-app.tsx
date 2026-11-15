/** @jsxImportSource react */
// Settings › the app's own pages: General, Appearance, Notifications (with this device's push), Editor.
import { useEffect, useState } from 'react'

import { msg } from '../client/store.ts'
import { locale, t } from '../i18n/index.ts'
import { links } from './markdown.tsx'
import { hostBrowsing, setLinks } from './models.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Sec, Err, Field, type WsClient } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

// APP pages (this browser's prefs, every host).
const REPO = 'https://github.com/askrubberduck/duckdock'

// openFile: a file on serve's machine, in the user's editor.
// push: serve --remote's, its phrase then follows a language picked here (pushLang).
export function GeneralPage({ openFile, push }: { openFile: (path: string) => void; push?: WsClient['push'] }) {
  const p = prefs(),
    l = hostBrowsing()
  return (
    <>
      <Sec
        id="language"
        title={t('settings.app.language')}
        className="row"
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
      </Sec>
      <Sec
        id="links"
        title={t('settings.app.openLinks')}
        note={t('settings.app.openLinksNote')}
        className="row"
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
      </Sec>
      <Sec
        id="hostBrowser"
        title={t('settings.app.hostBrowser')}
        note={t('settings.app.hostBrowserNote')}
        className="row"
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
      </Sec>
      <Sec
        id="browserProfile"
        title={t('settings.app.browserProfile')}
        note={t('settings.app.browserProfileNote')}
        className="row"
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
      </Sec>
      <Sec
        id="chat"
        title={t('settings.app.showCost')}
        note={t('settings.app.showCostHint')}
        className="row"
      >
        <Switch
          name="showCost"
          aria-label={t('settings.app.showCost')}
          checked={p.showCost}
          onChange={(e) => setPrefs({ showCost: e.target.checked })}
        />
      </Sec>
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
            <button
              className="link"
              onClick={() => links.open(REPO, 'local')}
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
        <Sec
          key={k}
          id={`notify-${k}`}
          title={label}
          className="row"
        >
          <Switch
            name={`notify-${k}`}
            aria-label={label}
            checked={p.notify[k]}
            onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })}
          />
        </Sec>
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
        id="theme"
        title={t('settings.app.theme')}
        className="row"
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
      </Sec>
      <Sec
        id="chatWidth"
        title={t('settings.app.chatWidth')}
        className="row"
      >
        <Seg
          name="chatWidth"
          value={p.chatWidth}
          onChange={(chatWidth) => setPrefs({ chatWidth })}
          options={(['narrow', 'medium', 'full'] as const).map((w) => ({ value: w, label: t(`bar.width.${w}`) }))}
        />
      </Sec>
      {!isRemote && (
        <Sec
          id="terminal"
          title={t('settings.app.terminal')}
        >
          <div className="field">
            <span>{t('settings.app.fontSize')}</span>
            <Seg
              name="fontSize"
              value={String(p.fontSize)}
              onChange={(v) => setPrefs({ fontSize: Number(v) })}
              options={['11', '12', '13', '14', '16'].map((v) => ({ value: v, label: v }))}
            />
          </div>
          <div className="field">
            <span>{t('settings.app.fontFamily')}</span>
            <Seg
              name="fontFamily"
              value={p.fontFamily}
              onChange={(fontFamily) => setPrefs({ fontFamily })}
              options={fonts.map(([value, label]) => ({ value, label }))}
            />
          </div>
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

export function EditorPage() {
  const p = prefs()
  return (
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
  )
}
