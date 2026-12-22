/** @jsxImportSource react */
// The foreman's feed (the Factory screen's first view): a card per thing that waits for the human, one of them open
// with its answer form, and under them what the line did without the human.
import type { ReactNode } from 'react'

import { unattended } from '../client/factory-log.ts'
import { adviceLine, type Foreman } from '../client/foreman.ts'
import { fmtTime } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import type { FactoryProject } from './factory-parts.tsx'
import { Icon } from './ui/icons.tsx'

// title: what it is; q: what it asks; advice: the foreman's; open: its whole card, where it has one.
export type FeedCard = {
  k: string
  key: string
  pc?: string
  where?: string
  title?: string
  q: string
  advice: Foreman | null
  open?: () => void
}

export const feedView = ({
  cards,
  picked,
  pick,
  form,
  projects,
}: {
  cards: FeedCard[]
  picked?: string // the open card's k
  pick: (k: string) => void
  form: (k: string) => ReactNode // the open card's
  projects: FactoryProject[]
}) => {
  const alone = unattended(projects)
  return (
    <div
      className="fac-feed"
      data-feed
    >
      <h2 className="title">{cards.length ? t('factory.feed.waits', { n: cards.length }) : t('factory.feed.none')}</h2>
      {cards.map((c) => {
        const on = c.k === picked
        return (
          <article
            key={c.k}
            className="card"
            data-you={c.key}
            data-on={on || undefined}
          >
            <div className="spread">
              <span className="hstack gap-2">
                {c.pc && (
                  <i
                    className="pc"
                    style={{ ['--pc' as string]: c.pc }}
                  />
                )}
                {c.open ? (
                  <button
                    className="link mono"
                    onClick={c.open}
                  >
                    {c.key}
                  </button>
                ) : (
                  <b className="mono">{c.key}</b>
                )}
                {c.where && <span className="meta">{c.where}</span>}
              </span>
              {!on && <Icon name="chevronRight" />}
            </div>
            {on ? (
              <>
                <b>{c.title ?? c.q}</b>
                {form(c.k)}
              </>
            ) : (
              <button
                className="fac-feed-more"
                aria-expanded={false}
                onClick={() => pick(c.k)}
              >
                <b>{c.title ?? c.q}</b>
                {c.title && <span>{c.q}</span>}
                {c.advice && <span className="muted">{adviceLine(c.advice)}</span>}
              </button>
            )}
          </article>
        )
      })}
      {alone.length > 0 && (
        <section>
          <h3 className="title">{t('factory.feed.alone')}</h3>
          <ul className="fac-alone">
            {alone.map((l) => (
              <li key={l.id}>
                <span className="mono muted">{fmtTime(l.at)}</span>
                <span>
                  {l.key && <b className="mono">{l.key} </b>}
                  {l.segs.map(([text, role], n) => (
                    <span
                      key={n}
                      className={role === 'text' ? undefined : role}
                    >
                      {text}
                    </span>
                  ))}
                  {projects.length > 1 && <span className="muted"> · {l.p.name}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
