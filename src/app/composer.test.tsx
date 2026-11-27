/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { t } from '../i18n/index.ts'
import { ChipText } from './chip-text.tsx'
import { Composer } from './composer.tsx'

const field = (value: string) =>
  renderToStaticMarkup(
    <ChipText
      value={value}
      onChange={() => {}}
      tags={[]}
      chip={() => null}
      input={{ current: null }}
      placeholder="What to do?"
      rows={1}
    />,
  )

// The empty state's .empty (max-width, auto margins) shifted the empty field right in a wide composer.
test('the empty field marks itself with data-empty, never the class empty', () => {
  expect(field('')).toContain('data-empty=""')
  expect(field('')).not.toMatch(/class="[^"]*\bempty\b/)
  expect(field('x')).not.toContain('data-empty')
})

test('attach lives in the + menu: no paperclip button of its own', () => {
  const html = renderToStaticMarkup(
    <Composer
      slash={{ popup: null, onKey: () => false } as never}
      att={{ atts: [], tags: [], add() {}, onPaste() {}, byTag() {}, over: false } as never}
      quotes={{ tags: [], byTag() {} } as never}
      input={{ current: null }}
      text=""
      setText={() => {}}
      send={() => {}}
      sendOff={false}
      rows={1}
      placeholder="What to do?"
      chips={null}
      model={undefined}
    />,
  )
  expect(html).not.toContain(`aria-label="${t('attach.add')}"`)
  expect(html).toContain(`aria-label="${t('composer.add')}"`)
})

test('sending shows a disabled spinner button (even over stop) and marks the composer box', () => {
  const html = renderToStaticMarkup(
    <Composer
      slash={{ popup: null, onKey: () => false } as never}
      att={{ atts: [], tags: [], add() {}, onPaste() {}, byTag() {}, over: false } as never}
      quotes={{ tags: [], byTag() {} } as never}
      input={{ current: null }}
      text=""
      setText={() => {}}
      send={() => {}}
      sendOff={false}
      sending
      sentPulse
      stop={<button aria-label="Stop">stop</button>}
      rows={1}
      placeholder="What to do?"
      chips={null}
      model={undefined}
    />,
  )
  expect(html).toContain('class="box sending sent"')
  expect(html).toContain('aria-busy="true"')
  expect(html).toContain(`aria-label="${t('chat.sending')}"`)
  expect(html).toContain('class="spin"')
  expect(html).not.toContain('aria-label="Stop"')
})
