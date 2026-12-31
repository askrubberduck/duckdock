import { afterEach, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { installedBrowsers } from '../../client/hosts/browser.ts'
import { afterAnswer, rpcLine } from '../../lib/lines.ts'
import { limits } from '../../node/limits.ts'
import { quiet } from '../../node/proc.ts'
import {
  type ArtifactThread,
  isKind,
  type Project,
  readScreenTile,
  type ScreenCopied,
  type ScreenDom,
  type ScreenAhead,
  SCREEN_FRAME,
  type ScreenFrame,
  screenFrames,
  type ScreenInput,
  type ScreenLogs,
  type ScreenPins,
  type ScreenSpot,
  type ScreenState,
  type Session,
  type Workspace,
} from '../../protocol.ts'
import { setEnv, sh } from '../../test-hostd.ts'
import { agent, cleanup, client, repo, start, temp, until } from '../hostd-harness.ts'

afterEach(cleanup)

// A Chrome that no sandbox profile covers (a downloaded one) runs under the test alone: it opens the test's own page.
const chrome = process.env.CHROME ?? installedBrowsers()[0]?.exe
if (!chrome) console.warn('screens.test: skipped, no Chrome here; name one in CHROME')

const PAGE = `<!doctype html><title>Pond</title><style>body{margin:0}button{width:100%;height:100px;border:0}</style>
<button id=b onclick="n++;this.style.background=n%2?'green':'blue';fetch('/did?click'+event.clientY)">Quack</button><input id=i oninput="fetch('/did?'+this.value)">
<a href="/two" target=_blank style="display:block;height:100px">two</a>
<script>let n=0;onkeydown=e=>{if(e.key==='F2')setInterval(()=>{b.style.background='#'+(n++%4096).toString(16).padStart(3,'0')},16)}</script>`

// What a viewer that draws the content itself gets: no password, a canvas as an island.
const SECRET = `<!doctype html><title>Secret</title><style>body{margin:0}button{width:100%;height:50px}canvas{display:block}</style>
<button onclick="fetch('/did?hatch');this.textContent+='ling'">Hatch</button><canvas width=100 height=50></canvas><input type=password value=quack123><input type=password id=was value=quack123><input type=hidden value=quack123>
<iframe srcdoc="<input type=password value=quack123>"></iframe><script>was.value=''</script>`

// What a phone scrolls by itself: a header that stays, a map that takes the touches, a list with a scroll of its own.
const LONG = `<!doctype html><title>Long</title><meta name=viewport content="width=device-width"><style>body{margin:0}</style>
<header style="position:sticky;top:0;height:50px;background:red">top</header><div id=map style="height:150px">map</div>
<div style="height:100px;overflow:auto"><div style="height:900px">list</div></div><div style="height:4000px;background:linear-gradient(red,blue)">text</div>
<script>map.addEventListener('touchmove',e=>e.preventDefault(),{passive:false});addEventListener('wheel',e=>{fetch('/did?wheel');if(e.target===map)e.preventDefault()},{passive:false});for(const t of['scroll','resize'])addEventListener(t,()=>fetch('/did?'+t+Math.round(scrollY)))</script>`

// Selects its text, a part of its field or its whole password, by the address.
const COPIED = `<!doctype html><title>Copy</title><p id=p>A pond</p><input id=field value="a duck here"><input id=password type=password value=quack123>
<script>const f=document.getElementById(location.search.slice(1));if(f){f.focus();f.id==='field'?f.setSelectionRange(2,6):f.select()}else getSelection().selectAllChildren(p)
fetch('/did?'+location.pathname+location.search)</script>`

test.skipIf(!chrome)(
  'screen.attach: a page in Chrome as H.264 and sharp stills; a second viewer, a slow one, a dropped one; one Chrome for all',
  async () => {
    const did: string[] = []
    const site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(r) {
        const u = new URL(r.url)
        if (u.pathname === '/late.svg') {
          did.push('late') // the first one never ends
          const svg = '<svg xmlns="http://www.w3.org/2000/svg"><!--late-->'
          return new Response(
            did.filter((x) => x === 'late').length > 1
              ? `${svg}</svg>`
              : new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(svg)) }),
            { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' } },
          )
        }
        if (u.pathname === '/did') return (did.push(decodeURIComponent(u.search.slice(1))), new Response(''))
        const pages: Record<string, string> = {
          '/secret': SECRET,
          '/late': '<title>Late</title><img src="/late.svg#a">',
          '/two': '<title>Two</title>',
          '/long': LONG,
          '/copy': COPIED,
        }
        return new Response(pages[u.pathname] ?? PAGE, { headers: { 'content-type': 'text/html' } })
      },
    })
    const dir = await repo(),
      bin = await temp(),
      { path } = await start(dir)
    const { call } = await client(path)
    const p = await call<Project>('project.add', { path: dir }),
      ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })

    async function look(acks = true, workspace = ws.id, ahead = false, dom?: string[]) {
      const got: ScreenFrame[] = [],
        v = { got, acks, state: undefined as ScreenState | undefined, over: false, error: undefined as unknown }
      const read = new TransformStream<Uint8Array, Uint8Array>(),
        w = read.writable.getWriter()
      const s = await Bun.connect({
        unix: path,
        socket: { data: (_, b) => void quiet(w.write(new Uint8Array(b))), close: () => void quiet(w.close()) },
      })
      const say = (x: ScreenInput) => void s.write(rpcLine(x))
      const size = { width: 400, height: 600, touch: false }
      s.write(rpcLine({ id: 1, method: 'screen.attach', params: { workspace, codecs: ['h264'], ahead, dom, ...size } }))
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
      if (!open && !isKind(v.error, 'browser')) throw v.error ?? new Error('closed with no answer')
      // what came after the first n frames, once a picture and then its still are there
      const pictures = (n = 0) =>
        got.slice(n).filter((f) => f.kind !== SCREEN_FRAME.state && f.kind !== SCREEN_FRAME.logs)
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

      // CI's Chrome can hang at its start: hostd gives up on it and logs why, and the next viewer starts another
      const again = () => (rmSync(join(bin, 'starts'), { force: true }), look())
      const a = await look().catch((e: Error) => (e.message.includes('does not start') ? again() : Promise.reject(e)))
      a.say({ do: 'open', url: `http://127.0.0.1:${site.port}/` })
      await until(() => a.state?.title === 'Pond' && !a.state.loading, 40_000, 'the page')
      await a.sharp(0, 'its still')
      expect(a.pictures()[0]!.kind).toBe(SCREEN_FRAME.key)
      expect(a.pictures()[0]!.data.slice(0, 4)).toEqual(new Uint8Array([0, 0, 0, 1])) // annex B
      const jpeg = Buffer.from(a.pictures().at(-1)!.data)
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
      // the page's content in place of its pictures, the same for two viewers; a press goes to its element or nowhere
      const content = (v: { got: ScreenFrame[] }) =>
        v.got.flatMap((f) =>
          f.kind === SCREEN_FRAME.dom ? [JSON.parse(inflateRawSync(f.data).toString()) as ScreenDom | null] : [],
        )
      const rest = (v: { got: ScreenFrame[] }) => content(v).findLast((x) => x?.rest)?.rest
      const drawn = [await look(true, ws2.id, false, []), await look(true, ws2.id, false, [])]
      const [m, m2] = drawn as [(typeof drawn)[0], (typeof drawn)[0]]
      m.say({ do: 'open', url: `http://127.0.0.1:${site.port}/secret` })
      const says = (v: typeof m, x: string) => JSON.stringify(content(v)).includes(x)
      await until(() => drawn.every((v) => says(v, 'Hatch') && rest(v)?.islands.length), 20_000, 'the content')
      expect(drawn.some((v) => says(v, 'quack123'))).toBe(false)
      expect(rest(m)).toEqual(rest(m2)!)
      const id = +/"tagName":"button","attributes":\{[^}]*\},"childNodes":\[[^\]]*\],"id":(\d+)/.exec(
        JSON.stringify(content(m)),
      )![1]!
      const doc = content(m).findLast((x) => x?.doc)!.doc!
      const press = (el: number, y: number, of = doc) => {
        m.say({ do: 'pointer', type: 'down', x: 390, y, el: { doc: of, id: el, x: 0.5, y: 0.5 } })
        m.say({ do: 'pointer', type: 'up', x: 390, y })
      }
      press(99_999, 25) // over the button, but aimed at what is gone
      press(id, 25, 'another') // the same id in the page before
      press(id, 590) // the button was there as the viewer pressed
      await until(() => drawn.every((v) => says(v, 'Hatchling')) && did.includes('hatch'), 10_000, 'the press at both')
      expect(did.filter((x) => x === 'hatch')).toEqual(['hatch'])
      // a scroll that the viewer did already: the page goes to the same place, unless it takes the wheel for itself
      m.say({ do: 'open', url: `http://127.0.0.1:${site.port}/long` })
      const page = () => content(m).findLast((x) => x?.doc)?.doc
      await until(() => page() !== doc && says(m, '"map"') && rest(m), 10_000, 'a long page')
      const wheel = async (y: number, to: number, n: number) => {
        m.say({ do: 'wheel', x: 390, y, dx: 0, dy: 120, to: { doc: page()!, id: 1, x: 0, y: to, n } })
        const word = () =>
          content(m)
            .flatMap((x) => x?.scrolled ?? [])
            .find((x) => x.n === n)
        await until(word, 10_000, 'the word on it')
        return word()
      }
      m.say({ do: 'wheel', x: 390, y: 400, dx: 0, dy: 120, to: { doc: 'another', id: 1, x: 0, y: 120, n: 0 } })
      expect(await wheel(100, 120, 1)).toEqual({ n: 1, id: 1, x: 0, y: 0, kept: true })
      expect(await wheel(400, 120, 2)).toEqual({ n: 2, id: 1, x: 0, y: 120 }) // not 240: the wheel itself scrolls nothing
      await until(() => did.filter((x) => x === 'wheel').length > 1, 5000, 'the wheel at the page')
      expect(did.filter((x) => x === 'wheel').length).toBe(2) // none of the one for another page
      // what is selected, for the viewer's clipboard; a password is not
      const copied = async (path: string, n: number) => {
        const was = page()
        m.say({ do: 'open', url: `http://127.0.0.1:${site.port}${path}` })
        await until(() => did.includes(path) && page() !== was, 10_000, path)
        m.say({ do: 'copy', n })
        const word = () => {
          const f = m.got.findLast((x) => x.kind === SCREEN_FRAME.copied)
          const x = f && (JSON.parse(new TextDecoder().decode(f.data)) as ScreenCopied)
          return x?.n === n ? x : undefined
        }
        await until(word, 10_000, 'the text')
        return word()!.text
      }
      expect(await copied('/copy', 1)).toBe('A pond')
      expect(await copied('/copy?field', 2)).toBe('duck')
      expect(await copied('/copy?password', 3)).toBe('')
      // a file that a page left while it loaded comes whole the next time
      const open = (path: string) => m.say({ do: 'open', url: `http://127.0.0.1:${site.port}${path}` })
      const files = () =>
        m.got.flatMap((f) =>
          f.kind === SCREEN_FRAME.res ? [new TextDecoder().decode(readScreenTile(f.data).data)] : [],
        )
      open('/late')
      await until(
        () => did.includes('late') && says(m, 'late.svg') === false && says(m, 'Late'),
        10_000,
        'a page that loads',
      )
      await Bun.sleep(500)
      expect(files().some((x) => x.includes('late'))).toBe(false) // not the part that is there
      open('/two')
      await until(() => says(m, 'Two'), 10_000, 'another page')
      open('/late')
      await until(() => files().some((x) => x.endsWith('<!--late--></svg>')), 10_000, 'the file')
      for (const v of drawn) v.end()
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
      const before = did.length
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
      expect(did.slice(before).filter((x) => x.startsWith('scroll'))).toEqual([])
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
      // macOS starts the Chrome of /Applications, never the one on PATH that counts its starts
      if (process.platform !== 'darwin') expect(readFileSync(join(bin, 'starts'), 'utf8')).toBe('start\n')
      c.end()
    } finally {
      setEnv('PATH', PATH)
      await site.stop(true)
    }
  },
  120_000,
)

// What an agent meets: names, a list, a password, a bar that covers a button, a frame, an error and a failed request.
const FORM = `<!doctype html><title>Form</title><style>#bar{position:fixed;bottom:0;height:60px;width:100%;background:red}</style>
<h1 onclick="fetch('/did?x'+event.clientX)">Nest</h1><fieldset disabled><input aria-label=Off></fieldset><input aria-label=Name value=old oninput="fetch('/did?name='+this.value)"><input type=password aria-label=Key value=quack123>
<select aria-label=Size onchange="fetch('/did?size='+this.value)"><option value=s>Small</option><option value=l>Large</option></select>
<iframe title=In srcdoc="<button onclick=&quot;parent.fetch('/did?inner')&quot;>Inner</button>"></iframe><div style="height:3000px"></div>
<button onclick="fetch('/did?save');this.replaceWith('Saved')">Save</button><div style="height:900px"></div><button id=low style="position:fixed;bottom:10px">Low</button><div id=bar></div>
<script>console.error('bad egg',{n:1});fetch('/missing')</script>`

test.skipIf(!chrome)(
  'screen.look, act, logs, open: an agent reads the page and acts on it by refs; the human takes the screen from it, and comments on an element that its pin finds again or calls gone',
  async () => {
    const did: string[] = []
    const card = (x: string) => `<div style="height:100px"><p>${x}</p><button>Buy</button></div>`
    const drop = (n: number) =>
      `<form><input name=id type=hidden></form><button data-testid=drop-${n} onclick="dataset.testid='drop-9';style.color='red'" style="position:absolute;left:600px;top:20px">Drop</button>`
    let cards = `${drop(5)}<h1 data-testid=top>Ducks</h1>${card('red')}${card('blue')}`
    const site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(r) {
        const u = new URL(r.url)
        if (u.pathname === '/did') return (did.push(decodeURIComponent(u.search.slice(1))), new Response(''))
        if (u.pathname === '/shop')
          return new Response(`<!doctype html><title>Shop</title>${cards}`, {
            headers: { 'content-type': 'text/html' },
          })
        if (u.pathname !== '/') return new Response('', { status: 404 })
        return new Response(FORM, { headers: { 'content-type': 'text/html' } })
      },
    })
    const dir = await repo(),
      bin = await temp(),
      a = agent('hang'),
      { path } = await start(dir, a.factory),
      { call } = await client(path)
    const p = await call<Project>('project.add', { path: dir }),
      ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' }),
      s = await call<Session>('session.create', { workspace: ws.id, agent: 'claude', plan: false })
    await call('session.send', { session: s.id, text: 'go' })
    await until(() => a.tokens.length > 0, 5000, 'its token')
    const token = a.tokens[0]!,
      ours = { token, description: 'a check' },
      human = limits.screenHumanMs
    const PATH = process.env.PATH
    try {
      setEnv('PATH', `${bin}:${PATH}`)
      sh(bin, 'google-chrome', `exec ${chrome} --no-sandbox "$@"`)
      await expect(call('screen.look', { token })).rejects.toMatchObject({ kind: 'refused' }) // the lab is off
      await call('settings.labs', { board: true, artifacts: true, browser: true })
      await expect(call('screen.look', { token })).rejects.toMatchObject({ kind: 'absent' })
      await expect(call('screen.open', { ...ours, url: 'file:///etc/passwd' })).rejects.toThrow('http')
      await expect(call('screen.open', { ...ours, url: 'http://127.0.0.1:1/' })).rejects.toThrow('did not load')
      await expect(call('screen.open', { ...ours, device: true, go: 'home' })).rejects.toMatchObject({
        kind: 'refused',
      }) // the human opened none
      const page = await call('screen.open', { ...ours, url: `http://127.0.0.1:${site.port}/`, size: 'phone' })
      expect(page).toMatchObject({ title: 'Form', width: 390, height: 844, touch: true, loading: false })

      type Look = { tree: string; shot?: string }
      const look = await call<Look>('screen.look', { token }),
        ref = (what: string, tree = look.tree) => new RegExp(`(e\\d+) ${what}`).exec(tree)?.[1] ?? `none: ${tree}`
      const act = (x: object) => call('screen.act', { ...ours, ...x })
      expect(await new Bun.Image(Buffer.from(look.shot!, 'base64')).metadata()).toMatchObject({
        width: 390,
        height: 844,
      })
      expect(look.tree).toContain('heading "Nest" level=1')
      expect(look.tree).toContain('textbox "Name" value="old"')
      expect(look.tree).not.toContain('quack123')
      expect((await call<Look>('screen.look', { token, shot: false, ref: ref('Iframe') })).tree).toMatch(
        /^e\d+ Iframe.*\n.*button "Inner"$/,
      )

      await act({ do: 'type', ref: ref('textbox "Name"'), text: 'new' })
      await act({ do: 'type', ref: ref('combobox "Size"'), text: 'Large' })
      await act({ do: 'click', ref: ref('button "Inner"') })
      await act({ do: 'click', ref: ref('button "Save"') }) // far below
      await until(() => did.length >= 4, 5000, 'its acts')
      expect(did.sort()).toEqual(['inner', 'name=new', 'save', 'size=l'])
      await expect(act({ do: 'click', ref: ref('button "Save"') })).rejects.toMatchObject({ kind: 'stale' }) // it went
      await expect(act({ do: 'click', ref: ref('button "Low"') })).rejects.toThrow('behind div "bar"')
      for (const x of ['button "Low"', 'textbox "Off"'])
        // the text never goes to the field that has the focus
        await expect(act({ do: 'type', ref: ref(x), text: 'x' })).rejects.toThrow('takes no text')
      // a page with no layout for a phone is shown smaller, 390 for 980: a place in the picture is another one on the page
      await act({ do: 'scroll', ref: ref('heading') })
      await act({ do: 'click', x: 100, y: 15 })
      await until(() => did.some((x) => x.startsWith('x')), 5000, 'the click by its place')
      expect(did.find((x) => x.startsWith('x'))).toBe('x251')

      const { logs } = await call<{ logs: { kind: string; text: string }[] }>('screen.logs', { token, errors: true })
      expect(logs.map((l) => l.text)).toContainEqual(expect.stringMatching(/^bad egg \{n: 1\}/))
      expect(logs).toContainEqual({ kind: 'failed', text: `404 GET http://127.0.0.1:${site.port}/missing` })

      // a viewer: it is told who has the screen, and its input takes it
      const told: unknown[] = [],
        spots: ScreenSpot[] = [],
        at: ScreenPins[] = [],
        lines: ScreenLogs[] = [],
        take = screenFrames(),
        read = new TransformStream<Uint8Array, Uint8Array>(),
        w = read.writable.getWriter()
      const v = await Bun.connect({
        unix: path,
        socket: { data: (_, b) => void quiet(w.write(new Uint8Array(b))), close: () => void quiet(w.close()) },
      })
      const size = { width: 400, height: 600, touch: false }
      v.write(rpcLine({ id: 1, method: 'screen.attach', params: { workspace: ws.id, codecs: [], ...size } }))
      void (async () => {
        for await (const b of afterAnswer(read.readable))
          for (const f of take(b)) {
            if (f.kind === SCREEN_FRAME.agent) told.push(JSON.parse(new TextDecoder().decode(f.data)))
            if (f.kind === SCREEN_FRAME.logs) lines.push(JSON.parse(new TextDecoder().decode(f.data)))
            if (f.kind === SCREEN_FRAME.at) spots.push(JSON.parse(new TextDecoder().decode(f.data)))
            if (f.kind === SCREEN_FRAME.pins) at.push(JSON.parse(new TextDecoder().decode(f.data)))
            v.write(rpcLine({ do: 'ack', seq: f.seq }))
          }
      })()
      await until(() => told.length > 0, 10_000, 'the agent has it')
      expect(await act({ do: 'scroll', dy: -5000 })).toMatchObject({ width: 390 }) // the size it works at stays
      v.write(rpcLine({ do: 'take' }))
      await until(() => told.at(-1) === null, 5000, 'the human has it')
      await expect(act({ do: 'key', key: 'Enter' })).rejects.toMatchObject({ kind: 'busy' })
      expect((await call<Look>('screen.look', { token })).tree).toContain('Nest') // it still sees
      limits.screenHumanMs = 0
      await act({ do: 'type', ref: ref('textbox "Name"'), text: '' })
      await until(() => did.includes('name='), 5000, 'the field empty')
      expect(told.at(-1)).toHaveProperty('at')

      const url = `http://127.0.0.1:${site.port}/shop`,
        say = (x: ScreenInput) => void v.write(rpcLine(x))
      // the page's console: the count comes unasked, the lines once asked for, then each new one alone
      expect(lines[0]!.lines).toBeUndefined()
      expect(lines[0]!.errors).toBeGreaterThan(1)
      say({ do: 'logs', on: true })
      await until(() => lines.at(-1)!.all, 5000, 'the lines')
      expect(lines.at(-1)!.lines!.map((l) => l.kind)).toContain('failed')
      await call('screen.open', { ...ours, url: `${url}?key=quack`, size: 'computer' })
      const spot = async (x: number, y: number) => {
        const had = spots.length
        say({ do: 'at', n: y, x, y })
        await until(() => spots.length > had, 5000, 'what is there')
        return spots.at(-1)!.found!
      }
      await until(async () => (await spot(20, 40))?.label === 'heading «Ducks»', 10_000, 'the shop')
      await until(() => lines.some((x) => x.lines?.some((l) => l.text.includes('/shop'))), 5000, 'its new page')
      const top = await spot(20, 40),
        five = await spot(610, 30),
        found = new Map<string, NonNullable<ScreenSpot['found']>>()
      for (let y = 80; y < 320; y += 10) {
        const x = await spot(20, y)
        if (x.label === 'button «Buy»') found.set(x.pin.css, x)
      }
      expect(found.size).toBe(2)
      const blue = [...found.values()][1]!
      const th = await call<ArtifactThread>('artifact.comment', {
        id: ws.id,
        path: `${url}?key=quack`,
        session: s.id,
        text: 'wider',
        quote: blue.quote,
        pin: blue.pin,
        shot: Buffer.from(await new Bun.Image(Buffer.from(look.shot!, 'base64')).jpeg().bytes()).toString('base64'),
      })
      expect(th).toMatchObject({ path: url, pin: blue.pin, state: 'open' })
      expect((await call<{ mime: string }>('session.image', { session: s.id, id: th.shot })).mime).toBe('image/jpeg')
      expect(await call('artifact.threads', { id: ws.id, path: url })).toEqual([th])
      await call('artifact.reply', { token, thread: th.id, text: 'done', resolve: true })
      // the pins follow their elements over a reload; one of two alike never moves to the other
      say({ do: 'pins', list: [{ id: 'top', pin: top.pin }, { id: 'blue', pin: blue.pin }, { id: 'five', pin: five.pin }] }) // prettier-ignore
      await until(() => at.at(-1)?.top && at.at(-1)!.blue && at.at(-1)!.five, 5000, 'where they stand')
      expect(at.at(-1)).toEqual({ top: top.rect, blue: blue.rect, five: five.rect })
      for (const type of ['down', 'up'] as const)
        say({ do: 'pointer', type, x: 610, y: 30, button: 'left', clicks: 1, mods: 0 })
      await until(() => at.at(-1)!.five === null, 5000, 'the element made another one in place')
      cards = `${drop(6)}<p style="height:50px"></p>${card('blue')}<h1 data-testid=top>All ducks</h1>`
      say({ do: 'go', to: 'reload' })
      await until(
        () => at.at(-1)!.blue === null && at.at(-1)!.five === null,
        10_000,
        'those gone; five: another test id, the same name',
      )
      expect(at.at(-1)!.top!.y).toBeGreaterThan(top.rect.y)
      say({ do: 'take' })

      expect(await call('screen.profiles', {})).toEqual([{ project: p.id, bytes: expect.any(Number) }])
      // the browser that the human picked opens next
      sh(bin, 'brave-browser', `echo brave >${join(bin, 'picked')}\nexec ${chrome} --no-sandbox "$@"`)
      await call('settings.setHost', { patch: { screen: { browser: 'brave' } } })
      await call('screen.clear', { project: p.id })
      expect(await call('screen.profiles', {})).toEqual([])
      await expect(call('screen.look', { token })).rejects.toMatchObject({ kind: 'absent' })
      v.end()
      expect(await call('screen.open', { ...ours, url: `http://127.0.0.1:${site.port}/` })).toMatchObject({
        title: 'Form',
      })
      if (process.platform !== 'darwin') expect(existsSync(join(bin, 'picked'))).toBe(true)
    } finally {
      limits.screenHumanMs = human
      setEnv('PATH', PATH)
      await site.stop(true)
    }
  },
  60_000,
)
