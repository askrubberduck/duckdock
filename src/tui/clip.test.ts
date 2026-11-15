import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fileAtt, freeN, filePaths, kept, tag, tagBefore, type Pic } from './clip.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

test('a pasted path to a file: plain, quoted, escaped or file://; anything else is text', async () => {
  const d = await mkdtemp(join(tmpdir(), 'dd-clip-'))
  dirs.push(d)
  const p = join(d, 'my shot.png')
  await writeFile(
    p,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
  for (const s of [p, ` '${p}' `, `"${p}"`, p.replace(' ', '\\ '), `file://${encodeURI(p)}`])
    expect(filePaths(s)).toEqual([p])
  for (const s of ['hello', join(d, 'none.png'), `${p} ${p}`, `${p}\nmore`, 'my shot.png', d, `'${p}`])
    expect(filePaths(s)).toBeNull()
  // several dragged files: every word a file, or it is text
  const q = join(d, 'b.png')
  await writeFile(q, 'x')
  expect(filePaths(`'${p}' ${q} ${p.replace(' ', '\\ ')}`)).toEqual([p, q, p])
  expect(filePaths(`'${p}' ${q} notes`)).toBeNull()
  expect(fileAtt(p)).toMatchObject({ mime: 'image/png', bytes: 70 })
  // any other file, or bytes that are no image whatever the name, goes as a file
  const odt = join(d, 'Волгоград_доп1.odt'),
    fake = join(d, 'text.png')
  await writeFile(odt, 'doc')
  await writeFile(fake, 'not an image')
  expect(filePaths(`'${p}' '${odt}'`)).toEqual([p, odt])
  expect(fileAtt(odt)).toEqual({ name: 'Волгоград_доп1.odt', data: 'ZG9j', bytes: 3 })
  expect(fileAtt(fake)).toMatchObject({ name: 'text.png', bytes: 12 })
  expect(fileAtt(fake).mime).toBeUndefined()
})

test('placeholders: the text decides which images go and in what order; ⌫ takes a live one whole', () => {
  const pic = (n: number): Pic => ({ mime: 'image/png', data: '', bytes: 1, n })
  const [p1, p2, p3] = [pic(1), pic(2), pic(3)]
  const f4: Pic = { name: 'a.odt', data: '', bytes: 1, n: 4 }
  expect(tag(f4)).toBe('[File #4]')
  expect(kept(`see ${tag(p3)} and ${tag(f4)} ${tag(p1)} twice ${tag(p1)}`, [p1, p2, p3, f4])).toEqual([p3, f4, p1])
  expect(kept('[Image #1', [p1])).toEqual([])
  expect(freeN(2, `pasted [Image #2] and [File #3]`)).toBe(4)
  expect(freeN(2, '')).toBe(2)
  expect(tagBefore(`hi ${tag(p2)}`, [p1, p2])).toBe(tag(p2).length)
  expect(tagBefore(`hi ${tag(f4)}`, [p1, f4])).toBe(tag(f4).length)
  expect(tagBefore(`hi ${tag(p2)} `, [p1, p2])).toBe(0)
  expect(tagBefore(`hi ${tag(pic(5))}`, [p1, p2])).toBe(0) // typed, no image: plain text
})
