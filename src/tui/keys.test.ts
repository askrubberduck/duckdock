import { expect, test } from 'bun:test'

import { reopen } from '../client/last.ts'
import { state } from '../client/store.ts'
import { recall } from '../client/transcript.ts'
import { en } from '../i18n/en.ts'
import { ru } from '../i18n/ru.ts'
import type { Session } from '../protocol.ts'
import {
  anchorOf,
  askDetail,
  asks,
  attention,
  ESC_AGAIN,
  QUIT_AGAIN,
  route,
  SLASH,
  type Mode,
  dispatch,
  forCtx,
  helpKeys,
  keyId,
  KEYS,
  LISTS,
  matches,
  neighbour,
  newBelow,
  restoreTop,
  selAt,
  shortVer,
  shownKeys,
  caret,
  VER,
  type Ctx,
} from './keys.ts'

const k = (name: string, o: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; sequence: string }> = {}) => ({
  name,
  ctrl: false,
  meta: false,
  shift: false,
  sequence: name.length === 1 ? name : '',
  ...o,
})

test('keyId names printable keys by what they type', () => {
  expect(keyId(k('j'))).toBe('j')
  expect(keyId(k('j', { shift: true, sequence: 'J' }))).toBe('J')
  expect(keyId(k('/', { shift: true, sequence: '?' }))).toBe('?')
  expect(keyId(k('x', { ctrl: true, sequence: '\x18' }))).toBe('ctrl+x')
  expect(keyId(k('tab', { shift: true, sequence: '\x1b[Z' }))).toBe('shift+tab')
  expect(keyId(k('space', { sequence: ' ' }))).toBe('space')
  expect(keyId(k('return', { sequence: '\r' }))).toBe('return')
  expect(keyId(k('', { sequence: '\x1b!' }))).toBe('meta+!') // alt+! comes unnamed
  expect(keyId(k('', { sequence: '\x1b[' }))).toBe('meta+[')
  expect(keyId(k('1', { meta: true, shift: true, sequence: '!' }))).toBe('meta+!') // kitty's alt+shift+1, alternate keys on
  expect(keyId(k('1', { meta: true, sequence: '1' }))).toBe('meta+1')
})

test("a Russian layout's letter is the Latin key it sits on: bindings and y answer there too", () => {
  expect(keyId(k('н', { sequence: 'н' }))).toBe('y')
  expect(keyId(k('Т', { shift: true, sequence: 'Т' }))).toBe('N')
  expect(keyId(k('х', { sequence: 'х' }))).toBe('[') // its punctuation keys too, shifted ones included
  expect(['ъ', 'Х', 'Ъ', 'ж', 'э', 'б', 'ю', 'ё', '.', ','].map((c) => keyId(k(c, { sequence: c })))).toEqual([
    ']',
    '{',
    '}',
    ';',
    "'",
    ',',
    '.',
    '`',
    '/',
    '?',
  ])
})

test('every binding has a label in en and ru, and no key means two things in one context', () => {
  for (const b of KEYS) expect([b.id, en[b.label] && ru[b.label] ? 'ok' : 'missing']).toEqual([b.id, 'ok'])
  const ctxs: Ctx[] = [...LISTS, 'chats', 'main']
  for (const c of ctxs) {
    const seen = new Map<string, string>()
    for (const b of KEYS.filter((b) => b.ctx.includes(c)))
      for (const key of b.keys) {
        const prev = seen.get(key)
        if (prev) throw new Error(`${c}: ${key} is ${prev} and ${b.id}`)
        seen.set(key, b.id)
      }
  }
})

test('dispatch: the context first, then global; a passing action falls through', () => {
  const ran: string[] = []
  const run = (pass: string[]) => (b: { id: string }) => (ran.push(b.id), !pass.includes(b.id))
  expect(dispatch(KEYS, 'chats', 'escape', run(['interrupt', 'back']))).toBe(false) // nothing running: back, the notice's
  expect(ran).toEqual(['interrupt', 'back'])
  expect(matches(KEYS, 'ws', 'n').map((b) => b.id)).toEqual(['newWs'])
  expect(matches(KEYS, 'chats', 'y')).toEqual([]) // approvals are the prompt's (main.tsx)
  expect(matches(KEYS, 'scripts', 'd')).toEqual([])
  expect(matches(KEYS, 'ws', 'r').map((b) => b.id)).toEqual(['restoreWs']) // its confirm wants a y
  expect(matches(KEYS, 'scripts', 'r').map((b) => b.id)).toEqual(['restart'])
  // ^d ^s: straight to the changes and scripts tabs, from anywhere; M-! the next chat waiting
  for (const c of [...LISTS, 'chats', 'main'] as Ctx[])
    expect([
      c,
      matches(KEYS, c, 'ctrl+d')[0]?.id,
      matches(KEYS, c, 'ctrl+s')[0]?.id,
      matches(KEYS, c, 'meta+!')[0]?.id,
    ]).toEqual([c, 'changesTab', 'scriptsTab', 'approvals'])
  for (const c of [...LISTS, 'main'] as Ctx[]) expect([c, matches(KEYS, c, '!').map((b) => b.id)]).toEqual([c, []]) // shell mode: no verb takes it
  expect(matches(KEYS, 'chats', '!').map((b) => b.id)).toEqual(['shellMode'])
  expect(matches(KEYS, 'ws', 'return').map((b) => b.id)).toEqual(['open'])
  expect(dispatch(KEYS, 'main', 'y', () => false)).toBe(false)
})

test('every footer key is in the ? list of its context', () => {
  for (const c of [...LISTS, 'chats', 'main'] as Ctx[]) {
    const help = forCtx(KEYS, c)
    for (const b of KEYS.filter((b) => b.footer && b.ctx.includes(c))) expect(help).toContain(b)
  }
  expect(shownKeys(KEYS.find((b) => b.id === 'removeWs')!)).toBe('d')
  expect(shownKeys(KEYS.find((b) => b.id === 'down')!)).toBe('↓ j')
  expect(shownKeys(KEYS.find((b) => b.id === 'palette')!)).toBe('^k')
})

// Types `text` key by key, gap ms apart, from `focus`: what each key routes to. A key that opens the composer moves
// focus there, as main.tsx does.
function typed(text: string, focus: Ctx | 'composer', m: Mode = { escAt: 0, quitAt: 0 }, gap = 150, working = true) {
  let now = 1e6
  return [...text].map((ch) => {
    const r = route(m, { focus, id: keyId(k(ch)), ch, text: focus === 'composer', working, now: (now += gap) })
    if (r === 'compose') focus = 'composer'
    return r
  })
}
const key = (
  focus: Ctx | 'composer',
  id: string,
  o: Partial<{ text: boolean; working: boolean; now: number; m: Mode }> = {},
) =>
  route(o.m ?? { escAt: 0, quitAt: 0 }, {
    focus,
    id,
    ch: '',
    text: o.text ?? false,
    working: o.working ?? false,
    now: o.now ?? 1,
  })

test('router: the composer always types, at any speed: words, digits, [ ] ? and the old chat letters', () => {
  for (const w of ['and', 'can', 'deploy', 'yes', 'quit', 'mudcovtIlRH', '[]1209?!/@'])
    for (const gap of [5, 60, 150, 600]) {
      expect([w, typed(w, 'composer', undefined, gap).every((r) => r === 'input')]).toEqual([w, true])
    }
})

test("router: a list's bound letters act while it has focus; one no verb takes opens the composer with it", () => {
  expect(typed('nadl', 'ws')).toEqual(['verb', 'verb', 'verb', 'verb'])
  expect(typed('zoo', 'ws')).toEqual(['compose', 'input', 'input'])
  expect(typed('[]bet ', 'changes')).toEqual(['verb', 'verb', 'verb', 'verb', 'verb', 'verb'])
  expect(typed('x', 'scripts')).toEqual(['compose'])
  for (const id of ['down', 'return', 'tab', 'ctrl+k', 'escape']) expect([id, key('ws', id)]).toEqual([id, 'verb'])
})

test("router: the composer's verbs: tab, ^k, page up/down, alt+1-9, and ← → only with nothing typed", () => {
  for (const id of ['tab', 'shift+tab', 'ctrl+k', 'pageup', 'pagedown', 'meta+1', 'meta+9', 'meta+[', 'meta+]'])
    expect([id, key('composer', id, { text: true })]).toEqual([id, 'verb'])
  expect([key('composer', 'left'), key('composer', 'right')]).toEqual(['verb', 'verb'])
  expect([key('composer', 'left', { text: true }), key('composer', 'right', { text: true })]).toEqual([
    'input',
    'input',
  ])
  for (const id of ['return', 'up', 'down', 'home', 'end', 'meta+return'])
    expect([id, key('composer', id, { text: true })]).toEqual([id, 'input'])
})

test('router: esc interrupts a running turn from anywhere; else a list goes back; a draft clears on a quick second esc', () => {
  for (const f of ['composer', 'ws', 'changes', 'main'] as const)
    expect([f, key(f, 'escape', { working: true, text: true })]).toEqual([f, 'interrupt'])
  expect([key('ws', 'escape', { text: true }), key('main', 'escape')]).toEqual(['verb', 'verb']) // back
  expect(key('composer', 'escape')).toBe('verb') // nothing typed: the notice goes
  const m: Mode = { escAt: 0, quitAt: 0 }
  expect([
    key('composer', 'escape', { m, text: true, now: 1000 }),
    key('composer', 'escape', { m, text: true, now: 1500 }),
  ]).toEqual(['clearArm', 'clear'])
  expect([
    key('composer', 'escape', { m, text: true, now: 5000 }),
    key('composer', 'escape', { m, text: true, now: 5000 + ESC_AGAIN }),
  ]).toEqual(['clearArm', 'clearArm']) // too slow
})

test("router: the composer keeps every ctrl key but ^c ^v and the palette's ^k; ^q is no quit", () => {
  for (const id of ['ctrl+o', 'ctrl+t', 'ctrl+x', 'ctrl+n', 'ctrl+d', 'ctrl+a', 'ctrl+w', 'ctrl+u', 'ctrl+q'])
    expect([id, key('composer', id, { text: true, working: true })]).toEqual([id, 'input'])
  expect([key('composer', 'ctrl+s', { text: true }), key('composer', 'ctrl+d')]).toEqual(['verb', 'verb']) // the tabs (^d: nothing to delete)
  expect(key('composer', 'ctrl+v', { text: true })).toBe('paste')
  expect(key('ws', 'ctrl+q')).toBe('verb') // which no binding takes
})

test('router: ^c clears a draft on screen from any focus, then twice within QUIT_AGAIN quits', () => {
  const m: Mode = { escAt: 0, quitAt: 0 }
  const c = (focus: Ctx | 'composer', text: boolean, now: number) =>
    route(m, { focus, id: 'ctrl+c', ch: '', text, working: true, now })
  expect(c('ws', true, 500)).toBe('clear')
  expect(c('composer', true, 1000)).toBe('clear')
  expect(c('composer', false, 1100)).toBe('quitArm')
  expect(c('composer', false, 1200)).toBe('quit')
  expect(c('scripts', false, 10_000)).toBe('quitArm')
  expect(c('scripts', false, 10_000 + QUIT_AGAIN)).toBe('quitArm') // too late: asks again
})

test("caret: the textarea's cursor as a plainText index, past Cyrillic, CJK and emoji", async () => {
  const { createTestRenderer } = await import('@opentui/core/testing')
  const { TextareaRenderable } = await import('@opentui/core')
  const { renderer } = await createTestRenderer({ width: 40, height: 4 })
  const ta = new TextareaRenderable(renderer, { width: 30, height: 2 })
  renderer.root.add(ta)
  for (const s of ['сделай /co', '中文 /co', 'a👍b\nc /co']) {
    ta.setText(s)
    ta.gotoBufferEnd()
    expect([s, caret(ta)]).toEqual([s, s.length])
  }
  renderer.destroy()
})

test("approval line: what runs (the prompt's question); another chat's names it and how to get there", () => {
  expect(asks({ agent: 'claude', tool: 'Bash', input: { command: 'npm test\nrm -rf x' } })).toBe(
    '! Claude Code wants to run: npm test',
  )
  expect(asks({ agent: 'codex', tool: 'Edit', input: { file_path: 'a.ts' } })).toBe('! Codex wants to use Edit: a.ts')
  expect(asks({ agent: 'claude', tool: 'Bash', input: { command: 'ls' }, chat: 'fix tests', more: 2 })).toBe(
    '! fix tests: Claude Code wants to run: ls — ! answers it (+2)',
  )
  expect(asks({ agent: 'claude', tool: 'Bash', input: { command: 'ls' }, chat: 'fix tests', key: 'M-!' })).toBe(
    '! fix tests: Claude Code wants to run: ls — M-! answers it',
  )
  expect(asks({ agent: 'claude', tool: 'Bash', input: { command: 'ls' }, chat: 'fix tests', here: true })).toBe(
    '! fix tests: Claude Code wants to run: ls — enter to answer',
  )
})

test("askDetail: what the question leaves out, a command's other lines or an edit's size", () => {
  expect(askDetail('Bash', { command: 'rm -rf build' })).toBe('')
  expect(askDetail('Bash', { command: 'npm test\n  rm -rf x' })).toBe('$ npm test ⏎ rm -rf x')
  expect(askDetail('Bash', { command: 'x'.repeat(70) })).toBe(`$ ${'x'.repeat(70)}`) // past the question's 60
  expect(askDetail('Edit', { file_path: 'a.ts', old_string: 'a\nb', new_string: 'c' })).toBe(
    'Updated a.ts with 1 addition and 2 removals',
  )
  expect(askDetail('Write', { file_path: 'b.ts', content: 'x\ny' })).toBe('Wrote 2 lines to b.ts')
  expect(askDetail('WebFetch', { url: 'https://x' })).toBe('')
})

test("duckdock's own / commands each run a binding (its label is the description)", () => {
  for (const [name, id] of Object.entries(SLASH)) expect([name, KEYS.some((b) => b.id === id)]).toEqual([name, true])
})

test('m on a workspace moves it, not in the chats', () => {
  expect(matches(KEYS, 'ws', 'm').map((b) => b.id)).toEqual(['moveWs'])
  expect(matches(KEYS, 'chats', 'm')).toEqual([])
})

test("the main view showing a list: its own keys first, then that list's verbs, then global; none types into the composer", () => {
  expect(matches(KEYS, 'main', '[', 'ws').map((b) => b.id)).toEqual(['stackDown'])
  expect(matches(KEYS, 'main', 'j', 'ws').map((b) => b.id)).toEqual(['down']) // main's scroll wins
  expect(matches(KEYS, 'main', 'space', 'scripts').map((b) => b.id)).toEqual(['toggle'])
  expect(matches(KEYS, 'main', 'escape', 'ws').map((b) => b.id)).toEqual(['interrupt', 'back'])
  expect(matches(KEYS, 'main', '[')).toEqual([])
  const ran: string[] = []
  expect(dispatch(KEYS, 'main', 'r', (b) => void ran.push(b.id), 'scripts')).toBe(true)
  expect(ran).toEqual(['restart'])
  const r = (ch: string, also?: Ctx) =>
    route({ escAt: 0, quitAt: 0 }, { focus: 'main', id: keyId(k(ch)), ch, text: false, working: false, now: 1, also })
  expect(['[', 'd', 'c', 'l'].map((ch) => r(ch, 'ws'))).toEqual(['verb', 'verb', 'verb', 'verb'])
  expect([r('['), r('z', 'ws')]).toEqual(['compose', 'compose'])
})

test('composer history: up from the first line goes back, down from the last comes forward to the draft', () => {
  expect(recall(2, -1, true, 0, 1)).toBe(0) // draft -> newest
  expect(recall(2, 0, true, 0, 1)).toBe(1)
  expect(recall(2, 1, true, 0, 1)).toBeNull() // oldest: nothing further
  expect(recall(2, 1, false, 0, 1)).toBe(0)
  expect(recall(2, 0, false, 0, 1)).toBe(-1) // back to the draft
  expect(recall(2, -1, false, 0, 1)).toBeNull()
  expect(recall(2, -1, true, 1, 3)).toBeNull() // multi-line: arrows move between lines first
  expect(recall(2, 0, false, 1, 3)).toBeNull()
  expect(recall(2, 0, false, 2, 3)).toBe(-1)
  expect(recall(0, -1, true, 0, 1)).toBeNull() // nothing sent yet
})

test("attention: title counts waiting and unread chats; the bell rings on an off-screen chat's new wait or turn end", () => {
  const m = (o: Record<string, 'input' | 'working' | 'unread' | 'error' | undefined>) => new Map(Object.entries(o))
  expect(attention(undefined, m({ a: 'input', b: 'unread', c: 'unread', d: 'working' }))).toEqual({
    title: `⠋ 1 · ${VER} · ! 1 · ● 2`,
    ring: false,
    working: 1,
  })
  expect(attention(undefined, m({ a: 'working', b: 'working', c: 'input' }), undefined, 12).title).toBe(
    `⠹ 2 · ${VER} · ! 1`,
  ) // frame 12: the third step
  expect(attention(undefined, m({ a: undefined }))).toEqual({ title: VER, ring: false, working: 0 })
  expect(shortVer('0.2.45+abc')).toBe('0.2.45')
  expect(attention(m({ a: 'working' }), m({ a: 'input' })).ring).toBe(true) // approval
  expect(attention(m({ a: 'input', b: 'working' }), m({ a: 'input', b: 'unread' })).who).toBe('b') // the notification names it
  expect(attention(m({ a: 'working' }), m({ a: 'unread' })).ring).toBe(true) // turn ended
  expect(attention(m({ a: 'working' }), m({ a: 'error' })).ring).toBe(true)
  expect(attention(m({ a: 'working' }), m({ a: 'input' }), 'a').ring).toBe(false) // on screen
  expect(attention(m({ a: 'input' }), m({ a: 'input' })).ring).toBe(false) // no transition
  expect(attention(m({ a: undefined }), m({ a: 'unread' })).ring).toBe(false) // a reply mid-turn is no turn end
  expect(attention(m({ a: 'input' }), m({ a: 'working' })).ring).toBe(false)
  expect(attention(m({}), m({ b: 'input' })).ring).toBe(true) // a new chat already waiting
  // the boards' posts tagging the human: counted in the title; more of them ring, the first look does not
  expect(attention(m({}), m({}), undefined, 0, { was: 1, now: 2 })).toEqual({
    title: `${VER} · feed 2`,
    ring: true,
    working: 0,
  })
  expect(attention(undefined, m({}), undefined, 0, { now: 2 }).ring).toBe(false)
  expect(attention(m({}), m({}), undefined, 0, { was: 2, now: 0 })).toEqual({ title: VER, ring: false, working: 0 })
})

test('chat tabs: ← → on an empty composer and in the workspaces panel, alt+[ ] alt+1-9 from anywhere', () => {
  expect(matches(KEYS, 'chats', 'left').map((b) => b.id)).toEqual(['tabPrev'])
  expect(matches(KEYS, 'chats', 'meta+]').map((b) => b.id)).toEqual(['tabNext'])
  expect(matches(KEYS, 'chats', '3')).toEqual([])
  expect(matches(KEYS, 'ws', '[').map((b) => b.id)).toEqual(['stackDown']) // the tree's own [ ]
  expect(matches(KEYS, 'ws', 'meta+2').map((b) => b.id)).toEqual(['tab'])
  expect(keyId(k('1', { meta: true, sequence: '\x1b1' }))).toBe('meta+1')
  expect(shownKeys(KEYS.find((b) => b.id === 'tab')!)).toBe('M-1-9')
})

test('reopen: a waiting chat, else one with an unread reply (a working one too), else the one open last, else the first', () => {
  const ks = ['h/a', 'h/b', 'h/c'],
    no = () => false
  const input = (k: string) => (k === 'h/c' ? 'input' : undefined),
    b = (k: string) => k === 'h/b'
  expect(reopen(ks, 'h/a', input, b)).toBe('h/c')
  expect(reopen(ks, 'h/a', () => 'working', b)).toBe('h/b')
  expect(reopen(ks, 'h/c', () => undefined, no)).toBe('h/c')
  expect(reopen(ks, 'h/gone', () => undefined, no)).toBe('h/a')
  expect(reopen([], 'h/a', () => undefined, no)).toBeUndefined()
  // by default, unread is the store's: a working chat's new reply counts
  const was = state.hosts
  state.hosts = [
    { name: 'h', connected: true, projects: [], workspaces: [], sessions: [{ id: 'reo', replySeq: 1 } as Session] },
  ]
  expect(reopen(['h/a', 'h/reo'], 'h/a', () => 'working')).toBe('h/reo')
  state.hosts = was
})

test('removing the open chat opens the next tab, else the previous; none when it was the last', () => {
  const ks = ['h/a', 'h/b', 'h/c']
  expect(neighbour(ks, 'h/b')).toBe('h/c')
  expect(neighbour(ks, 'h/c')).toBe('h/b')
  expect(neighbour(['h/a'], 'h/a')).toBeUndefined()
  expect(neighbour(ks, 'h/x')).toBeUndefined()
})

test("the composer's ? list: its own keys and the global ones that are not typed there; no / command's", () => {
  const chat = new Map(helpKeys(KEYS, 'chats').map(({ b, keys }) => [b.id, keys]))
  expect([
    chat.get('send'),
    chat.get('newline'),
    chat.get('commands'),
    chat.get('interrupt'),
    chat.get('clearDraft'),
  ]).toEqual(['enter', '^j', '/', 'esc', 'esc esc'])
  expect([chat.get('tabPrev'), chat.get('tab'), chat.get('palette'), chat.get('next')]).toEqual([
    '← M-[',
    'M-1-9',
    '^k',
    'tab',
  ])
  expect(chat.get('scrollDown')).toBe('pgdn') // not J: it types
  for (const id of ['help', 'back', 'down', 'quit', 'log', 'model']) expect([id, chat.has(id)]).toEqual([id, false])
  expect(KEYS.filter((b) => b.footer && ['tab', 'tabPrev', 'tabNext'].includes(b.id))).toEqual([])
})

test('g/G and home/end in the main view (a diff, a log); the composer keeps them', () => {
  expect(['g', 'home'].map((x) => matches(KEYS, 'main', x)[0]?.id)).toEqual(['top', 'top'])
  expect(['G', 'end'].map((x) => matches(KEYS, 'main', x)[0]?.id)).toEqual(['bottom', 'bottom'])
  expect(matches(KEYS, 'chats', 'home')).toEqual([])
  expect(matches(KEYS, 'ws', 'g')).toEqual([]) // types into the composer there
  expect(matches(KEYS, 'ws', 'I').map((b) => b.id)).toEqual(['import'])
})

test('transcript place: the entry at the top and the rows into it, kept as pages load above; gone or at the end: the bottom', () => {
  const es = [
    { id: 'ev-1', y: 1, height: 4 },
    { id: 'ev-2', y: 5, height: 0 },
    { id: 'ev-3', y: 5, height: 10 },
  ]
  expect(anchorOf(es, 7)).toEqual({ id: 'ev-3', off: 2 })
  expect(anchorOf(es, 0)).toEqual({ id: 'ev-1', off: -1 }) // the handoff line above the first entry
  expect(anchorOf(es, 99)).toBeUndefined()
  const older = [{ id: 'ev-0', y: 0, height: 30 }, ...es.map((e) => ({ ...e, y: e.y + 30 }))]
  expect(restoreTop({ id: 'ev-3', off: 2 }, older, 40)).toBe(37)
  expect(restoreTop({ id: 'ev-1', off: -1 }, es, 40)).toBe(0)
  expect(restoreTop({ id: 'ev-9', off: 0 }, es, 40)).toBeUndefined() // evicted or reloaded
  expect(restoreTop({ id: 'ev-3', off: 8 }, es, 13)).toBeUndefined() // content shrank: that is the end
  expect(restoreTop(undefined, es, 40)).toBeUndefined()
})

test('new below: entries after the last one seen at the bottom', () => {
  expect(newBelow([1, 2, 5, 9], 2)).toBe(2)
  expect(newBelow([-3, -1, 1, 2], 2)).toBe(0) // an older page loaded above is not new
  expect(newBelow([1, 2], undefined)).toBe(0)
})

// A live list (hosts, chats) shifts under an open popup: the pick follows its row, a gone row selects nothing (home:
// the first row that runs). A group's heading is never the selected row: the row after it is.
test('selAt follows the picked row as a live list shifts; a gone row selects nothing; a heading is skipped', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  expect(selAt({ idx: 1 }, rows)).toBe(1)
  expect(selAt({ idx: 1, sel: 'b' }, rows.slice(1))).toBe(0) // host a dropped: still b, not c
  expect(selAt({ idx: 1, sel: 'b' }, [rows[0]!, rows[2]!])).toBe(-1)
  const run = () => {}
  const grouped = [{ head: true as const }, { id: 'a' }, { head: true as const }, { id: 'b', run }]
  expect(selAt({ idx: 0 }, grouped)).toBe(1) // opened, or a filter typed
  expect(selAt({ idx: 2 }, grouped)).toBe(3)
  expect(selAt({ idx: 0, sel: 'x', home: true }, grouped)).toBe(3)
})
