import { expect, test } from 'bun:test'

import { fileRef, fileSpans, inWorkspace, linkRef } from './file-links.ts'

test('fileRef: which texts name a file; inWorkspace: one name for a workspace file', () => {
  const cases: [string, string | undefined][] = [
    ['~/code/docs/x/2026-12-02-a-design.md', '~/code/docs/x/2026-12-02-a-design.md'],
    ['/abs/a.ts', '/abs/a.ts'],
    ['src/a.ts', 'src/a.ts'],
    ['./src/a.ts', './src/a.ts'],
    ['src/a.ts:42', 'src/a.ts'],
    ['src/a.ts:42:7', 'src/a.ts'],
    ['src/a.ts:3-5', 'src/a.ts'],
    ['src/a.ts#L42', 'src/a.ts'],
    ['README.md', 'README.md'],
    ['/compact', undefined],
    ['origin/main', undefined],
    ['console.log', undefined],
    ['src/app/**', undefined],
    ['src/*.ts', undefined],
    ['cat src/a.ts', undefined],
    ['https://e.com/a.html', undefined],
    ['//e.com/a.js', undefined],
    ['file:///etc/a.md', undefined],
    ['javascript:x/a.md', undefined],
    ['data:text/a.md', undefined],
  ]
  for (const [text, path] of cases) expect([text, fileRef(text)]).toEqual([text, path])
  expect(inWorkspace('/w', '/w/src/a.ts')).toBe('src/a.ts')
  expect(inWorkspace('/w', './src/a.ts')).toBe('src/a.ts')
  expect(inWorkspace('/w', '/w2/a.ts')).toBe('/w2/a.ts')
  expect(inWorkspace('/w', '~/a.ts')).toBe('~/a.ts')
  expect(inWorkspace('/h/w', '~/w/a.ts', '/h')).toBe('a.ts')
  expect(inWorkspace('/h/w', '~/x/a.ts', '/h')).toBe('~/x/a.ts')
  expect(inWorkspace('/w', '/w/../o/a.ts')).toBe('/w/../o/a.ts')
  expect(linkRef('/a/My%20notes/%D0%BF.md:3')).toBe('/a/My notes/п.md')
  expect(linkRef('a/100%.md')).toBe('a/100%.md')
})

test('fileSpans: the paths in plain text, the rest kept as typed', () => {
  expect(fileSpans('Keep `src/a.ts:3`, or (~/d/b.md)? See https://e.com/a.html and README.md.')).toEqual([
    'Keep `',
    { raw: 'src/a.ts:3', path: 'src/a.ts' },
    '`, or (',
    { raw: '~/d/b.md', path: '~/d/b.md' },
    ')? See https://e.com/a.html and ',
    { raw: 'README.md', path: 'README.md' },
    '.',
  ])
  for (const s of [
    'app/[id]/page.tsx',
    'src/{app,tui}/x.ts',
    'cat "$DIR"/a.sh',
    '${HOME}/etc/x.conf',
    'https://e.com/a,b/c.html',
  ])
    expect(fileSpans(s).filter((x) => typeof x !== 'string')).toEqual([])
  expect(fileSpans('x "/a/b.ts" --file=src/a.ts').flatMap((x) => (typeof x === 'string' ? [] : [x.path]))).toEqual([
    '/a/b.ts',
    'src/a.ts',
  ])
  expect(fileSpans('Merge origin/main?')).toEqual(['Merge origin/main?'])
})
