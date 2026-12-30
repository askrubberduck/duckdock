import { expect, test } from 'bun:test'

import { localUrl } from './loopback.ts'

// The bug: a remote host's http://localhost:5173 opened in this machine's browser hit this machine's own port; so did
// the forward's own localhost, where this machine has a server on ::1 (the forward listens on 127.0.0.1 alone).
// localUrl, over each link kind and host: which go through a forward, and on which port.
test('localUrl: a remote host loopback link goes through a forward of its port, others open as they are', async () => {
  const asked: [string, number, boolean][] = []
  const forward = async (h: string, p: number, v6: boolean) => (
    asked.push([h, p, v6]),
    { port: p === 5173 ? 5173 : 40001 }
  )
  const rows: [url: string, host: string | undefined, want: string][] = [
    ['http://localhost:5173/a?b=1', 'box', 'http://127.0.0.1:5173/a?b=1'],
    ['http://127.0.0.1:8080/', 'box', 'http://127.0.0.1:40001/'],
    ['http://[::1]:3000/x', 'box', 'http://127.0.0.1:40001/x'],
    ['http://0.0.0.0:4000/', 'box', 'http://127.0.0.1:40001/'],
    ['http://localhost/', 'box', 'http://127.0.0.1:40001/'],
    ['https://localhost/', 'box', 'https://127.0.0.1:40001/'],
    ['http://localhost:0/', 'box', 'http://localhost:0/'],
    ['http://localhost:5173/', 'local', 'http://localhost:5173/'],
    ['http://localhost:5173/', undefined, 'http://localhost:5173/'],
    ['https://example.com:5173/', 'box', 'https://example.com:5173/'],
    ['mailto:a@b.c', 'box', 'mailto:a@b.c'],
    ['not a url', 'box', 'not a url'],
  ]
  for (const [url, host, want] of rows) expect([url, await (localUrl(url, host, forward) ?? url)]).toEqual([url, want])
  expect(asked).toEqual([
    ['box', 5173, false],
    ['box', 8080, false],
    ['box', 3000, true],
    ['box', 4000, false],
    ['box', 80, false],
    ['box', 443, false],
  ])
})
