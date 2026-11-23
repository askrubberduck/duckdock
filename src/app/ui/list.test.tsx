/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { List, ListRow } from './list.tsx'

// One row open, its body under it; a row without a body has no chevron; the action slot is in every row of a list
// with act, empty or not; an off row is marked.
test('List: the open row shows its body; no body, no chevron; the slot in every row', () => {
  const out = renderToStaticMarkup(
    <List
      cols="1fr 80px"
      act="96px"
      head={['host', 'state']}
      label="Hosts"
      open="a"
      setOpen={() => {}}
    >
      <ListRow
        id="a"
        name="a"
        cells={['a', 'ok']}
        body={<p>body a</p>}
      />
      <ListRow
        id="b"
        name="b"
        cells={['b', 'off']}
        body={<p>body b</p>}
        action={<button>Sign in</button>}
        off
      />
      <ListRow
        id="c"
        name="c"
        cells={['c', 'ok']}
      />
    </List>,
  )
  const rows = out.split('role="listitem"').slice(1)
  expect(out).toContain('style="--cols:16px 1fr 80px 96px"')
  expect(rows[0]).toContain('aria-expanded="true"')
  expect(rows[0]).toContain('body a')
  expect(out).not.toContain('body b')
  expect(out).toContain('class="ls-item off"')
  expect(rows[1]).toContain('aria-expanded="false"')
  expect(rows[1]).toContain('<span class="ls-act"><button>Sign in</button></span>')
  expect(rows[2]).not.toContain('ls-open')
  expect(rows[2]).toContain('<span class="ls-act"></span>')
})
