/** @jsxImportSource react */
// What an opened task shows: what was checked, what the foreman decided, its way and its cost, and its changes.
import { lazy, Suspense } from 'react'

import { detailsOf } from '../../client/factory/page.ts'
import type { ScreenTok } from '../../client/factory/screen.ts'
import { fmtTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { loadDiff, useChanges } from '../files/changes.tsx'
import { Icon } from '../ui/icons.tsx'
import { Loading } from '../ui/ui.tsx'
import { Did } from './did.tsx'

export function Details({ client, x, changed }: { client: WsClient; x: ScreenTok; changed: () => void }) {
  const d = detailsOf(x)
  return (
    <dl
      className="fp-det"
      data-details={x.i.key}
    >
      {d.brief && (
        <>
          <dt>{t('factory.page.brief')}</dt>
          <dd className="fp-brief">{d.brief}</dd>
        </>
      )}
      {(d.checked.length > 0 || d.notes) && (
        <>
          <dt>{t('factory.page.checked')}</dt>
          <dd>
            {d.checked.map((c) => (
              <div
                key={c.text}
                className="fp-check"
              >
                <span
                  className={c.ok === null ? 'muted' : c.ok ? 'ok' : 'err'}
                  title={c.ok === null ? t('factory.page.unchecked') : undefined}
                >
                  <Icon name={c.ok === null ? 'minus' : c.ok ? 'check' : 'x'} />
                </span>
                <span>
                  {c.text}
                  {c.proof && <span className="fp-proof">{c.proof}</span>}
                </span>
              </div>
            ))}
            {d.notes && <p className="muted">{d.notes}</p>}
          </dd>
        </>
      )}
      {d.did.length > 0 && (
        <>
          <dt>{t('factory.page.decided')}</dt>
          <dd>
            {d.did.map((y) => (
              <Did
                key={y.d.id}
                client={client}
                host={x.p.host}
                d={y.d}
                changed={changed}
              />
            ))}
          </dd>
        </>
      )}
      <dt>{t('factory.page.steps')}</dt>
      <dd>
        {d.steps.map((s, n) => (
          <div
            key={n}
            className="fp-step"
          >
            <time>{fmtTime(s.ts)}</time>
            <span className={s.bad ? 'err' : undefined}>{s.text}</span>
          </div>
        ))}
      </dd>
      <dt>{t('factory.page.spent')}</dt>
      <dd>{d.cost}</dd>
    </dl>
  )
}

// The task's branch against its base, read-only.
const ChangesView = lazy(loadDiff)
export function TaskDiff({ client, host, ws }: { client: WsClient; host: string; ws: WorkspaceId }) {
  const c = useChanges({
    client,
    at: { host, ws },
    on: true,
    branch: null,
    tick: 0,
    bases: [],
    confirm: () => {},
    canRevert: false,
  })
  return (
    <Suspense fallback={<Loading />}>
      <ChangesView
        c={c}
        menu={{ dots: () => null, items: () => [] }}
      />
    </Suspense>
  )
}
