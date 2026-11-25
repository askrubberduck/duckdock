import { expect, test } from 'bun:test'

import { kept, replaceAttachmentTags } from '../client/tags.ts'
import { cleanFileName, fileNameOk, MAX_FILE_BYTES } from '../protocol.ts'
import {
  type Att,
  attsDrop,
  attsPut,
  finderMatches,
  copiedRefs,
  lru,
  pastedFiles,
  readAttachments,
  reread,
  sendable,
  shared,
} from './attach.tsx'

test('a copied draft selection takes only its attachments and renumbers their tags in one pass', () => {
  const picture = (n: number, data: string): Att => ({
    n,
    data,
    name: 'image.png',
    bytes: 3,
    mime: 'image/png',
    url: '',
  })
  const first = picture(1, 'AQID'),
    second = picture(2, 'BAUG'),
    third = picture(3, 'BwgJ')
  const text = '[Image #1] then [Image #2], again [Image #1], typed [File #9]'
  const atts = kept(text, [third, second, first])
  expect(atts.map((a) => a.data)).toEqual(['AQID', 'BAUG'])
  expect(replaceAttachmentTags(text, atts, ['[Image #2]', '[Image #3]'])).toBe(
    '[Image #2] then [Image #3], again [Image #2], typed [File #9]',
  )
})

test('Finder metadata must describe the paste event before it can provide extra files', () => {
  const names = ['first.png', 'second.png']
  expect(finderMatches('ordinary text', [], names)).toBe(false)
  expect(finderMatches('old.png', [new File([], 'old.png')], names)).toBe(false)
  expect(finderMatches('first.png\nsecond.png', [], names)).toBe(true)
  expect(finderMatches('', [new File([], 'first.png')], names)).toBe(true)
})

test('pending attachments are per chat: adding and sending in one leaves the others alone', () => {
  const img = (name: string): Att => ({ mime: 'image/png', data: '', name, bytes: 1, url: '', n: 1 })
  let m = attsPut(new Map(), 'h/a', [img('1'), img('2')])
  m = attsPut(m, 'h/b', [img('3')])
  m = attsPut(m, 'h/a', [img('4'), img('5'), img('6')]) // no cap on their number
  expect(m.get('h/a')!.map((x) => x.name)).toEqual(['1', '2', '4', '5', '6'])
  m = attsDrop(m, 'h/a') // sent
  expect(m.has('h/a')).toBe(false)
  expect(m.get('h/b')!.map((x) => x.name)).toEqual(['3'])
})

test('image cache: the newest 20 stay, a read refreshes one, the evicted are handed back to revoke', () => {
  const gone: number[] = []
  const c = lru<number>(2, (v) => gone.push(v))
  c.set('a', 1)
  c.set('b', 2)
  c.get('a') // a is now newer than b
  c.set('c', 3)
  expect(gone).toEqual([2])
  expect([c.get('a'), c.get('b'), c.get('c')]).toEqual([1, undefined, 3])
})

test('a shared image pushed out of the cache is freed only once nobody shows it', () => {
  const freed: string[] = []
  const c = shared<string>(1, (v) => freed.push(v))
  const a = c.use('a', () => 'A')
  const a2 = c.use('a', () => 'A?') // made once
  expect(a2.v).toBe('A')
  const b = c.use('b', () => 'B') // a pushed out, still shown twice
  expect(freed).toEqual([])
  a.release()
  a.release() // once per use
  expect(freed).toEqual([])
  a2.release()
  expect(freed).toEqual(['A'])
  c.use('c', () => 'C') // b pushed out, still shown
  expect(freed).toEqual(['A'])
  b.release()
  expect(freed).toEqual(['A', 'B'])
})

test("several picked images all arrive though the input's reset empties its FileList at once (WebKit)", async () => {
  const live = [1, 2, 3].map((n) => new File([new Uint8Array([n])], `${n}.jpg`, { type: 'image/jpeg' }))
  const read = readAttachments(live)
  live.length = 0 // AddMenu: e.target.value = "" right after add(), before the first file is read
  const { out, why } = await read
  expect([out.map((a) => [a.name, a.data, a.url]), why]).toEqual([
    [
      ['1.jpg', 'AQ==', 'data:image/jpeg;base64,AQ=='],
      ['2.jpg', 'Ag==', 'data:image/jpeg;base64,Ag=='],
      ['3.jpg', 'Aw==', 'data:image/jpeg;base64,Aw=='],
    ],
    '',
  ])
})

test('any other file is attached as a file, under the size cap', async () => {
  const odt = new File(['doc'], 'Волгоград.odt', { type: 'application/vnd.oasis.opendocument.text' })
  const png = new File(['x'], 'a.png', { type: 'image/png' })
  const { out, why } = await readAttachments([odt, png])
  expect([out.map((a) => [a.name, a.mime ?? 'file']), why]).toEqual([
    [
      ['Волгоград.odt', 'file'],
      ['a.png', 'image/png'],
    ],
    '',
  ])
  expect(sendable(out)).toEqual({
    images: [{ mime: 'image/png', data: 'eA==', name: 'a.png', n: 0 }],
    files: [{ name: 'Волгоград.odt', data: 'ZG9j', n: 0 }],
  })
  const big = new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'big.zip')
  expect((await readAttachments([big])).out).toEqual([])
})

test("a file's name is cleaned to what hostd stores: no separators, at most 200 bytes, the extension kept", () => {
  expect(cleanFileName('a/b\\c\n.odt')).toBe('a_b_c_.odt')
  const long = cleanFileName(`${'名'.repeat(100)}.pdf`)
  expect([new TextEncoder().encode(long).length <= 200, long.endsWith('.pdf'), fileNameOk(long)]).toEqual([
    true,
    true,
    true,
  ])
  expect(cleanFileName('..')).toBe('file')
  expect(fileNameOk('x\u2028y')).toBe(false)
})

test('a paste attaches what WebKit puts in items alone (a screenshot, a copied image): its files list is empty', () => {
  const shot = new File(['x'], 'image.png', { type: 'image/png' })
  const d = (files: File[], items: { kind: string; getAsFile: () => File | null }[]) =>
    ({ files, items }) as unknown as DataTransfer
  expect(
    pastedFiles(
      d(
        [],
        [
          { kind: 'string', getAsFile: () => null },
          { kind: 'file', getAsFile: () => shot },
        ],
      ),
    ),
  ).toEqual([shot])
  const a = new File(['a'], 'a.txt')
  expect(pastedFiles(d([a], [{ kind: 'file', getAsFile: () => shot }]))).toEqual([a])
})

test('a copied message pastes with its files: each tagged one read again, its new tag where the old stood', async () => {
  const c = {
    s: 'pic [Image #2]\nfile [File #1], again [Image #2], typed [Image #9]',
    images: [{ id: 'i2', mime: 'image/png' as const, bytes: 3, name: 'a.png', n: 2 }],
    files: [{ id: 'f1', name: 'r.json', bytes: 2, n: 1 }],
    f: async () => ({ mime: 'image/png', data: 'AAAA' }),
    file: async () => [new Uint8Array([1]), new Uint8Array([2])],
  }
  const { refs, wrap } = copiedRefs(c)
  const atts = await reread(c, refs)
  expect(atts.map((a) => [a.name, a.data, a.mime])).toEqual([
    ['a.png', 'AAAA', 'image/png'],
    ['r.json', 'AQI=', undefined],
  ])
  expect(wrap(['[Image #5]', '[File #6]'])).toBe('pic [Image #5]\nfile [File #6], again [Image #5], typed [Image #9]')
  const { file: _, ...noFile } = c // a file the message cannot read back: the paste stays text
  await expect(reread(noFile, copiedRefs(noFile).refs)).rejects.toThrow('r.json')
})
