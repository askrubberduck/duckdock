/** @jsxImportSource react */
// Settings › Screen, a host's row: its Chrome and adb, HostSettings.screen, and the projects' Chrome profiles.
import { useState } from 'react'

import { bytes } from '../client/archive-rule.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import {
  BROWSER_IDS,
  BROWSER_NAMES,
  type BrowserId,
  type HostSettings,
  type ProjectId,
  SCREEN_AGENTS,
  screenSettings,
} from '../protocol.ts'
import { useHostSettings } from './settings-host.tsx'
import { Err, Mark, Row, Sec, UnitField, useLoad, useSave, useStatus } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow } from './ui/list.tsx'
import { Seg, Select } from './ui/menu.tsx'
import { asked, ConfirmDialog, Loading } from './ui/ui.tsx'
import { Version } from './ui/version.tsx'

export function ScreenPage({
  client,
  h,
  install,
}: {
  client: Pick<Client, 'call'>
  h: HostState
  install: (t: Installable) => void
}) {
  const { hs, err, reload, setHost, loading } = useHostSettings(client, h)
  const [st, stErr, recheck] = useStatus(client, h.name, h.connected)
  const s = useSave()
  const c = screenSettings(hs?.screen)
  const put = (p: { [K in keyof NonNullable<HostSettings['screen']>]?: unknown }) => s.go(() => setHost({ screen: p }))
  // a hostd before 0.14.0 knows no screen
  if (h.connected && st && !('chrome' in st.tools)) return <p className="muted">{t('screen.set.old')}</p>
  return (
    <>
      <Err
        e={err || (h.connected ? stErr : '')}
        retry={err ? reload : stErr ? recheck : undefined}
      />
      <Loading on={loading} />
      {(['chrome', 'adb'] as const).map((tool) => (
        <Row
          key={tool}
          id={`screen-${tool}`}
          title={tool === 'chrome' ? 'Chrome' : 'adb'}
          desc={t(`screen.set.${tool}`)}
        >
          {st && (
            <Version
              host={h.name}
              tool={tool}
              x={st.tools[tool]}
              short={(v) => /\d+(\.\d+)+/.exec(v)?.[0] ?? v}
              install={install}
            />
          )}
        </Row>
      ))}
      {hs && (
        <>
          <Row
            id="screen-agents"
            title={t('screen.set.agents')}
            desc={t('screen.set.agentsHint')}
          >
            <Seg
              name="screenAgents"
              label={t('screen.set.agents')}
              value={c.agents}
              onChange={(v) => void put({ agents: v === 'act' ? null : v })}
              options={SCREEN_AGENTS.map((value) => ({ value, label: t(`screen.agents.${value}`) }))}
            />
          </Row>
          <Row
            id="screen-browser"
            title={t('screen.set.browser')}
            desc={t('screen.set.browserHint')}
          >
            <Select<BrowserId | ''>
              name="screenBrowser"
              label={t('screen.set.browser')}
              value={c.browser ?? ''}
              onChange={(v) => void put({ browser: v || null })}
              options={[
                { value: '', label: t('screen.set.browserAny') },
                ...BROWSER_IDS.map((value) => ({ value, label: BROWSER_NAMES[value] })),
              ]}
            />
          </Row>
          <Row
            id="screen-idle"
            title={t('screen.set.idle')}
            desc={t('screen.set.idleHint')}
            mark={<Mark s={s} />}
          >
            <UnitField
              unit={t('screen.set.min')}
              label={t('screen.set.idle')}
              value={String(c.idle)}
              min={1}
              save={(x) => put({ idle: x ? Number(x) : null })}
            />
          </Row>
        </>
      )}
      <Err e={s.err} />
      {!isRemote && h.connected && st && (
        <Profiles
          client={client}
          h={h}
        />
      )}
    </>
  )
}

function Profiles({ client, h }: { client: Pick<Client, 'call'>; h: HostState }) {
  const [list, err, reload] = useLoad(() => client.call(h.name, 'screen.profiles', {}), [h.name])
  const [clear, setClear] = useState<ProjectId | null>(null)
  const s = useSave()
  const nameOf = (id: ProjectId) => h.projects.find((p) => p.id === id)?.name ?? id
  return (
    <Sec
      id="screen-profiles"
      title={t('screen.set.profiles')}
      note={t('screen.set.profilesNote')}
    >
      <Err
        e={err || s.err}
        retry={err ? reload : undefined}
      />
      <Loading on={!list && !err} />
      {list && !list.length && <p className="muted">{t('screen.set.profilesNone')}</p>}
      {!!list?.length && (
        <List
          label={t('screen.set.profiles')}
          cols="minmax(120px, 1fr) 80px"
          act="150px"
        >
          {list.map((x) => (
            <ListRow
              key={x.project}
              id={x.project}
              name={nameOf(x.project)}
              cells={[nameOf(x.project), bytes(x.bytes)]}
              action={
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={s.busy}
                  onClick={() => setClear(x.project)}
                >
                  {t('screen.clear')}
                </button>
              }
            />
          ))}
        </List>
      )}
      {clear && (
        <ConfirmDialog
          text={asked(t('screen.clearQ'), t('screen.clearNote'))}
          label={t('screen.clear')}
          close={() => setClear(null)}
          act={() => s.go(() => client.call(h.name, 'screen.clear', { project: clear }).then(reload))}
        />
      )}
    </Sec>
  )
}
