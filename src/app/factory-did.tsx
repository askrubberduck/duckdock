/** @jsxImportSource react */
// What the foreman did without the human (ForemanDid), folded in its feed: by which setting, and the way back.
import { useState } from 'react'

import type { ScreenProject } from '../client/factory-screen.ts'
import { didText, undoDid } from '../client/foreman-did.ts'
import { t } from '../i18n/index.ts'
import type { ForemanDid } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { OwnWords } from './factory-foreman.tsx'
import { Chev } from './ui/icons.tsx'

export type DidRow = { p: Pick<ScreenProject, 'host' | 'id' | 'name'>; d: ForemanDid; pc?: string }

function DidCard({
  client,
  x: { p, d, pc },
  changed,
}: {
  client: WsClient
  x: DidRow
  changed: (host: string) => void
}) {
  const [open, setOpen] = useState(false), // the right answer's field
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    x = didText(d)
  const undo = async (text?: string) => {
    setBusy(true)
    setErr('')
    try {
      await undoDid(client.call, p.host, d, text)
      setOpen(false)
      changed(p.host)
    } catch (e) {
      setErr((e as Error).message)
      throw e
    } finally {
      setBusy(false)
    }
  }
  return (
    <article
      className="card"
      data-did={d.id}
    >
      <div className="spread">
        <span className="hstack gap-2">
          {pc && (
            <i
              className="pc"
              style={{ ['--pc' as string]: pc }}
            />
          )}
          <span className="meta">{p.name}</span>
          <span title={d.key}>{d.title}</span>
        </span>
        <span className="xs muted">{x.when}</span>
      </div>
      <div className="fac-q">
        <p>
          <b>{x.what}</b>
        </p>
        {x.quote && (
          <blockquote>
            <span className="xs muted">{x.quote.by}</span>
            <div>{x.quote.text}</div>
          </blockquote>
        )}
        <p className="xs muted">{x.rule}</p>
        {err && (
          <p
            className="err"
            role="alert"
          >
            {err}
          </p>
        )}
        {open ? (
          <OwnWords
            k={`did/${d.project}/${d.id}`}
            label={t('foreman.did.right')}
            ask={undo}
          />
        ) : (
          <div className="hrow gap-2">
            {x.undo && (
              <button
                className="btn sm"
                disabled={busy}
                onClick={() => (d.undo === 'answer' ? setOpen(true) : void undo().catch(() => {}))}
              >
                {x.undo}
              </button>
            )}
            {x.note && <span className="xs muted">{x.note}</span>}
          </div>
        )}
      </div>
    </article>
  )
}

export const DidWithout = ({
  client,
  rows,
  setUp,
  changed,
}: {
  client: WsClient
  rows: DidRow[]
  setUp: (p: DidRow['p']) => void // the project of the latest act
  changed: (host: string) => void
}) =>
  rows.length > 0 && (
    <details className="fac-did">
      <summary className="spread">
        <span>
          <Chev />
          {t('foreman.did.title', { n: rows.length })}
        </span>
        <button
          className="link"
          onClick={(e) => (e.preventDefault(), setUp(rows[0]!.p))}
        >
          {t('foreman.did.set')}
        </button>
      </summary>
      {rows.map((x) => (
        <DidCard
          key={`${x.p.host}/${x.d.id}`}
          client={client}
          x={x}
          changed={changed}
        />
      ))}
    </details>
  )
