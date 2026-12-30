/** @jsxImportSource react */
// What a project opens of the internet to its sandboxes: its rows in the project's settings, and under a command the
// sites that were shut to it.
import { type ReactNode, useState } from 'react'

import { boxNet, boxProjects, openSite } from '../client/box/box.ts'
import { state } from '../client/store.ts'
import { msg } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { BOX_NET, BOX_NETS, type BoxNet, isSite, PACKAGES } from '../protocol.ts'
import type { FileAt } from './screen/viewer.tsx'
import { Err, Row, useLoad } from './settings/kit.tsx'
import { Seg } from './ui/menu.tsx'

export function BoxNetRows({
  net,
  under,
  setNet,
  sites,
  setSites,
  tag,
  sitesTag,
}: {
  net: BoxNet | '' // this layer's own; none: under's
  under?: BoxNet
  setNet: (v: BoxNet | '') => void
  sites: string[]
  setSites: (l: string[]) => void
  tag: ReactNode
  sitesTag: ReactNode
}) {
  const [text, setText] = useState(''),
    [bad, setBad] = useState(false)
  const below = under ?? BOX_NET,
    now = net || below
  const add = () => {
    const x = text.trim().toLowerCase()
    if (!x) return
    setBad(!isSite(x))
    if (!isSite(x)) return
    if (!sites.includes(x)) setSites([...sites, x])
    setText('')
  }
  return (
    <>
      <Row
        id="sandboxNet"
        title={t('settings.project.boxNet')}
        tag={tag}
        desc={t(`settings.project.boxNetHint.${now}`)}
      >
        <Seg
          label={t('settings.project.boxNet')}
          value={now}
          options={BOX_NETS.map((value) => ({ value, label: t(`settings.project.boxNet.${value}`) }))}
          onChange={(v) => setNet(v === below ? '' : v)}
        />
      </Row>
      {now === 'packages' && (
        <Row
          id="sandboxSites"
          title={t('settings.project.boxSites')}
          tag={sitesTag}
          desc={t('settings.project.boxSitesHint')}
          wide
        >
          <div className="box-sites">
            {sites.map((x) => (
              <div
                key={x}
                className="hstack"
              >
                <code className="grow">{x}</code>
                <button
                  type="button"
                  className="btn sm"
                  aria-label={`${t('common.remove')}: ${x}`}
                  onClick={() => setSites(sites.filter((y) => y !== x))}
                >
                  {t('common.remove')}
                </button>
              </div>
            ))}
            <div className="hstack">
              <input
                className="input mono grow"
                aria-label={t('settings.project.boxSites')}
                aria-invalid={bad}
                placeholder="cdn.playwright.dev"
                value={text}
                onChange={(e) => (setText(e.target.value), setBad(false))}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())}
              />
              <button
                type="button"
                className="btn sm"
                onClick={add}
              >
                {t('archive.add')}
              </button>
            </div>
            <Err e={bad ? t('settings.project.boxSitesBad') : ''} />
            <details>
              <summary className="xs muted">{t('settings.project.boxRegs')}</summary>
              <p className="xs muted">{PACKAGES.join(', ')}</p>
            </details>
          </div>
        </Row>
      )}
    </>
  )
}

// Only the human opens a site: the agent has no such tool.
export function ShutSites({ at: { call, host, ws }, sites }: { at: FileAt; sites: string[] }) {
  const projects = boxProjects(
    state.hosts.find((h) => h.name === host),
    ws,
  )
  const [box, err, reload] = useLoad(
    async () => (projects.length ? boxNet(call, host, projects) : null),
    [host, projects.join()],
  )
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState('')
  const put = (site: string, open: boolean) => {
    setBusy(true)
    Promise.all(projects.map((p) => openSite(call, host, p, site, open)))
      .then(reload)
      .then(
        () => setFailed(''),
        (e: unknown) => setFailed(msg(e)),
      )
      .finally(() => setBusy(false))
  }
  return (
    <div className="box-sites">
      {sites.map((x) => {
        const known = PACKAGES.includes(x),
          open = box?.network === 'all' || known || !!box?.sites.includes(x)
        return (
          <div
            key={x}
            className="hstack"
          >
            <span className="grow">
              <code>{x}</code>{' '}
              <span className="muted">
                {t(box?.network === 'none' ? 'box.site.none' : open ? 'box.site.open' : 'box.site.shut')}
              </span>
            </span>
            {box?.network === 'packages' && isSite(x) && !known && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => put(x, !open)}
              >
                {t(open ? 'box.site.close' : 'box.site.allow')}
              </button>
            )}
          </div>
        )
      })}
      <Err e={failed || err} />
    </div>
  )
}
