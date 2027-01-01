/** @jsxImportSource react */
// The Factory page's one field: a ticket or a task goes to the factory, a question to the foreman.
import { useState } from 'react'

import { type Field, fieldFor, fieldHint, fieldOf, fieldVerb } from '../../client/factory/field.ts'
import { projectName, type ScreenProject } from '../../client/factory/screen.ts'
import { keptAnswer, useKeepAnswer } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'

const DRAFT = 'factory/ask'
export function Ask({
  first,
  projects,
  busy,
  mute,
  give,
  ask,
  setUp,
}: {
  first?: string // what it opens with, over the draft
  projects: readonly ScreenProject[] // those that a task may be for
  busy: boolean
  mute?: string // why the foreman answers nothing now
  give: (f: Exclude<Field, { is: 'question' }>, p: ScreenProject) => Promise<unknown>
  ask: (text: string) => Promise<unknown>
  setUp?: () => void // where a factory is set up, while no project here has one
}) {
  const [text, setText] = useState(() => first ?? keptAnswer(DRAFT)?.typed[0] ?? ''),
    [which, setWhich] = useState(false) // several projects fit: which one is it?
  useKeepAnswer(DRAFT, () => (text ? { i: 0, picked: [], typed: [text] } : null))
  const f = fieldOf(text),
    fit = f && f.is !== 'question' ? fieldFor(f, projects) : [],
    off = busy || !f || (f.is === 'question' ? !!mute : !fit.length)
  const sent = (p: Promise<unknown>) =>
    void p.then(
      () => (setText((x) => (x === text ? '' : x)), setWhich(false)), // what they typed meanwhile stays
      () => {},
    )
  const go = () => {
    if (off) return
    if (f.is === 'question') return sent(ask(text.trim()))
    if (fit.length > 1) return setWhich(true)
    sent(give(f, fit[0]!))
  }
  return (
    <>
      <form
        className="fp-ask"
        onSubmit={(e) => (e.preventDefault(), go())}
      >
        <input
          aria-label={t('factory.page.askFor')}
          aria-describedby="fp-hint"
          placeholder={t('factory.page.ask')}
          maxLength={4000}
          value={text}
          onChange={(e) => (setText(e.target.value), setWhich(false))}
        />
        <button
          className={`btn${off ? '' : ' solid'}`}
          disabled={off}
        >
          {fieldVerb(f)}
        </button>
      </form>
      <div
        className="fp-hint"
        id="fp-hint"
      >
        {which && f && f.is !== 'question' ? (
          <span
            className="hrow flex-wrap gap-2"
            role="group"
            aria-label={t('factory.page.which')}
          >
            {t('factory.page.which')}
            {fit.map((p) => (
              <button
                key={`${p.host}/${p.id}`}
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => sent(give(f, p))}
              >
                {projectName(projects, p)}
              </button>
            ))}
          </span>
        ) : f?.is === 'question' && mute ? (
          mute
        ) : f && f.is !== 'question' && !fit.length && setUp ? (
          <button
            type="button"
            className="link"
            onClick={setUp}
          >
            {t('factory.setUpLine')}
          </button>
        ) : (
          fieldHint(f)
        )}
      </div>
    </>
  )
}
