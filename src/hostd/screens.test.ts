import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { installedBrowsers } from '../client/browser.ts'
import { afterAnswer, rpcLine } from '../lines.ts'
import {
  type Project,
  readScreenTile,
  type ScreenAhead,
  SCREEN_FRAME,
  type ScreenFrame,
  screenFrames,
  type ScreenInput,
  type ScreenState,
  type Workspace,
} from '../protocol.ts'
import { setEnv, sh } from '../test-hostd.ts'
import { cleanup, client, repo, start, temp, until } from './hostd-harness.ts'

afterEach(cleanup)

// A Chrome that no sandbox profile covers (a downloaded one) runs under the test alone: it opens the test's own page.
const chrome = process.env.CHROME ?? installedBrowsers()[0]?.exe
if (!chrome) console.warn('screens.test: skipped, no Chrome here; name one in CHROME')

const PAGE = `<!doctype html><title>Pond</title><style>body{margin:0}button{width:100%;height:100px;border:0}</style>
<button id=b onclick="n++;this.style.background=n%2?'green':'blue';fetch('/did?click'+event.clientY)">Quack</button><input id=i oninput="fetch('/did?'+this.value)">
<a href="/two" target=_blank style="display:block;height:100px">two</a>
<script>let n=0;onkeydown=e=>{if(e.key==='F2')setInterval(()=>{b.style.background='#'+(n++%4096).toString(16).padStart(3,'0')},16)}</script>`

// What a phone scrolls by itself: a header that stays, a map that takes the touches, a list with a scroll of its own.
const LONG = `<!doctype html><title>Long</title><meta name=viewport content="width=device-width"><style>body{margin:0}</style>
<header style="position:sticky;top:0;height:50px;background:red">top</header><div id=map style="height:150px">map</div>
<div style="height:100px;overflow:auto"><div style="height:900px">list</div></div><div style="height:4000px;background:linear-gradient(red,blue)">text</div>
<script>map.addEventListener('touchmove',e=>e.preventDefault(),{passive:false});for(const t of['scroll','resize'])addEventListener(t,()=>fetch('/did?'+t+Math.round(scrollY)))</script>`

test.skipIf(!chrome)(
  'screen.attach: a page in Chrome as H.264 and sharp stills; a second viewer, a slow one, a dropped one; one Chrome for all',
  async () => {
    const did: string[] = []
    const site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(r) {
        const u = new URL(r.url)
        if (u.pathname === '/did') return (did.push(decodeURIComponent(u.search.slice(1))), new Response(''))
        const page = u.pathname === '/two' ? '<title>Two</title>' : u.pathname === '/long' ? LONG : PAGE
        return new Response(page, { headers: { 'content-type': 'text/html' } })
      },
    })
    const dir = await repo(),
      bin = await temp(),
      { path } = await start(dir)
    const { call } = await client(path)
    const p = await call<Project>('project.add', { path: dir }),
      ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })

    async function look(acks = true, workspace = ws.id, ahead = false) {
      const got: ScreenFrame[] = [],
        v = { got, acks, state: undefined as ScreenState | undefined, over: false, error: undefined as unknown }
      const read = new TransformStream<Uint8Array, Uint8Array>(),
        w = read.writable.getWriter()
      const s = await Bun.connect({
        unix: path,
        socket: { data: (_, b) => void w.write(new Uint8Array(b)), close: () => void w.close().catch(() => {}) },
      })
      const say = (x: ScreenInput) => void s.write(rpcLine(x))
      const size = { width: 400, height: 600, touch: false }
      s.write(rpcLine({ id: 1, method: 'screen.attach', params: { workspace, codecs: ['h264'], ahead, ...size } }))
      const take = screenFrames()
      let open = false
      void (async () => {
        for await (const b of afterAnswer(read.readable, () => (open = true)))
          for (const f of take(b)) {
            if (f.kind === SCREEN_FRAME.state) v.state = JSON.parse(new TextDecoder().decode(f.data))
            got.push(f)
            if (v.acks) say({ do: 'ack', seq: f.seq })
          }
      })()
        .catch((e) => (v.error = e))
        .finally(() => (v.over = true))
      await until(() => open || v.over, 40_000, 'an answer') // nothing may go up before it
      // what came after the first n frames, once a picture and then its still are there
      const pictures = (n = 0) => got.slice(n).filter((f) => f.kind !== SCREEN_FRAME.state)
      const sharp = (n: number, what: string) =>
        until(() => pictures(n).length > 1 && pictures(n).at(-1)!.kind === SCREEN_FRAME.still, 20_000, what)
      return Object.assign(v, { say, sharp, pictures, end: () => s.end() })
    }

    const PATH = process.env.PATH
    try {
      setEnv('PATH', bin)
      if (!installedBrowsers().length) {
        const none = await look()
        expect(none.error).toMatchObject({ kind: 'browser' })
        none.end()
      }
      setEnv('PATH', `${bin}:${PATH}`)
      sh(bin, 'google-chrome', `echo start >>${join(bin, 'starts')}\nexec ${chrome} --no-sandbox "$@"`)

      const a = await look()
      a.say({ do: 'open', url: `http://127.0.0.1:${site.port}/` })
      await until(() => a.state?.title === 'Pond' && !a.state.loading, 40_000, 'the page')
      await a.sharp(0, 'its still')
      expect(a.pictures()[0]!.kind).toBe(SCREEN_FRAME.key)
      expect(a.pictures()[0]!.data.slice(0, 4)).toEqual(new Uint8Array([0, 0, 0, 1])) // annex B
      const jpeg = Buffer.from(a.got.at(-1)!.data)
      expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8')
      expect(await new Bun.Image(jpeg).metadata()).toMatchObject({ width: 800, height: 1200 }) // twice as sharp

      let n = a.got.length
      const click = (y: number) => {
        a.say({ do: 'pointer', type: 'down', x: 50, y })
        a.say({ do: 'pointer', type: 'up', x: 50, y })
      }
      click(50)
      await until(() => did.includes('click50'), 5000, 'the click')
      await a.sharp(n, 'the page after the click')
      // Chrome may take a still at another scale (SCREEN_SCALE): a click meanwhile must land where it was aimed
      for (let i = 0; i < 12; i++) {
        click(50)
        await Bun.sleep(160 + i * 25) // the picture rests, and its still begins
      }
      await until(() => did.length === 13, 10_000, 'every click')
      expect(new Set(did)).toEqual(new Set(['click50']))
      expect(a.state!.field).toBe('')
      click(110)
      await until(() => a.state!.field === 'text', 10_000, 'the field with the focus')
      a.say({ do: 'key', type: 'down', key: ' ', code: 'Space', keyCode: 32, text: ' ' })
      a.say({ do: 'text', text: 'утка' })
      await until(() => did.includes(' утка'), 5000, 'a space and the text')

      // a page at rest: a new viewer gets a key frame and the still, though nothing on it moves
      const b = await look()
      await b.sharp(0, 'the second viewer')
      expect(b.pictures()[0]!.kind).toBe(SCREEN_FRAME.key)

      // a viewer that reads nothing holds up no other, and nothing piles up for it
      b.acks = false
      const was = b.got.length
      n = a.got.length
      a.say({ do: 'key', type: 'down', key: 'F2', code: 'F2', keyCode: 113 })
      await until(() => a.got.length > n + 60, 30_000, 'a page that moves')
      expect(b.got.length - was).toBeLessThanOrEqual(30)
      const stuck = b.got.length
      b.acks = true
      b.say({ do: 'ack', seq: b.got.at(-1)!.seq })
      await until(() => b.got.length > stuck + 3, 10_000, 'the slow viewer again')

      // a lost frame: a key frame on request, though the page's next pictures are on their way
      n = a.got.length
      a.say({ do: 'again' })
      await until(() => a.pictures(n).some((f) => f.kind === SCREEN_FRAME.key), 10_000, 'a key frame')

      // the project's other workspace, at the same size in the same Chrome: a stream of its own, whose end ends no other
      const ws2 = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
      const d = await look(true, ws2.id)
      d.say({ do: 'open', url: `http://127.0.0.1:${site.port}/two` })
      await until(() => d.state?.title === 'Two' && d.pictures().length > 1, 20_000, 'the other tab')
      expect(d.pictures()[0]!.kind).toBe(SCREEN_FRAME.key)
      d.end()
      await until(() => d.over, 5000, 'its end')
      n = a.got.length
      await until(() => a.pictures(n).length > 20, 20_000, 'the first one goes on')
      expect(a.pictures(n).some((f) => f.kind === SCREEN_FRAME.key)).toBe(false)

      // no address but the web's, and the viewer that asks is cut
      b.say({ do: 'open', url: 'file:///etc/passwd' })
      await until(() => b.over, 5000, 'cut')
      a.end()
      await until(() => a.over, 5000, 'dropped')
      const c = await look()
      await until(() => c.state?.title === 'Pond' && c.pictures().length > 0, 10_000, 'the same page')
      // on a phone this page is shown smaller, whole: a tap lands where the picture shows it
      const size = { do: 'size', width: 400, height: 600 } as const
      n = c.got.length
      c.say({ ...size, touch: true })
      await until(() => c.state?.touch, 5000, 'a touch screen')
      await until(() => c.pictures(n).length > 10, 10_000, 'the page on a phone')
      for (let i = 0; i < 20 && !did.some((x) => /^click4[89]/.test(x)); i++) {
        for (const type of ['down', 'up'] as const) c.say({ do: 'pointer', type, x: 50, y: 20 })
        await Bun.sleep(500)
      }
      expect(did.at(-1)).toMatch(/^click4[89]/)
      // a viewer that scrolls by itself gets the content around, and the page notices nothing of that
      const e = await look(true, ws.id, true)
      e.say({ do: 'open', url: `http://127.0.0.1:${site.port}/long` })
      const told = () => {
        const f = e.got.findLast((x) => x.kind === SCREEN_FRAME.ahead)
        return f && (JSON.parse(new TextDecoder().decode(f.data)) as ScreenAhead | null)
      }
      const has = () =>
        new Set(e.got.filter((f) => f.kind === SCREEN_FRAME.tile).map((f) => readScreenTile(f.data).name))
      const whole = () => !!told()?.tiles.length && told()!.tiles.every((t) => has().has(t))
      await until(whole, 20_000, 'the content around')
      const at = told()!
      expect(at).toMatchObject({ y: 0, max: 3700, first: 0, pins: [{ y: 0, height: 50 }] })
      const holes = at.holes.map((h) => [h.y, h.height])
      expect(holes).toContainEqual([200, 100]) // the list
      expect(holes).toContainEqual([50, 150]) // the map
      const tile = readScreenTile(e.got.find((f) => f.kind === SCREEN_FRAME.tile)!.data).data
      expect(await new Bun.Image(Buffer.from(tile)).metadata()).toMatchObject({ width: 400, height: 512 })
      expect(did.filter((x) => x.startsWith('scroll'))).toEqual([])
      // its own scroll: no picture on the way, then a word that the pictures show the place
      n = e.got.length
      for (const y of [200, 700, 1500]) e.say({ do: 'scroll', y, n: y, end: y === 1500 })
      await until(() => e.got.slice(n).some((f) => f.kind === SCREEN_FRAME.still), 20_000, 'the page there')
      const kinds = e.got.slice(n).map((f) => f.kind),
        here = kinds.indexOf(SCREEN_FRAME.here)
      expect(JSON.parse(new TextDecoder().decode(e.got[n + here]!.data))).toBe(1500)
      expect(kinds.slice(0, here).filter((k) => k !== SCREEN_FRAME.state && k !== SCREEN_FRAME.delta)).toEqual([])
      expect(did).toContain('scroll1500')
      expect(did.filter((x) => x.startsWith('resize')).length).toBeLessThanOrEqual(1) // as it opened
      await until(() => told()?.y === 1500 && whole(), 20_000, 'the content around that')
      e.end()
      c.say({ do: 'go', to: 'back' })
      await until(() => c.state?.title === 'Pond', 10_000, 'the first page')
      c.say({ ...size, touch: false })
      await until(() => !c.state?.touch, 5000, 'the mouse again')
      // a link that opens a window goes on in the tab
      const there = () => c.state?.title === 'Two' && c.state.back
      for (let i = 0; i < 20 && !there(); i++) {
        for (const type of ['down', 'up'] as const) c.say({ do: 'pointer', type, x: 5, y: 150 })
        await Bun.sleep(500) // the page may still take its new size
      }
      expect(there()).toBe(true)
      expect(readFileSync(join(bin, 'starts'), 'utf8')).toBe('start\n')
      c.end()
    } finally {
      setEnv('PATH', PATH)
      await site.stop(true)
    }
  },
  120_000,
)
