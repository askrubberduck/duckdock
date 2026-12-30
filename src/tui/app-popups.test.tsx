import { expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { createMockClient } from '../client/mock.ts'
import { nativeName, tmuxNew } from '../lib/tmux.ts'
import { asMachineId, asSessionId } from '../protocol/ids.ts'
import { appHarness, fresh, onPr42, PREFS_DIR } from './app-harness.tsx'

// The TUI's popups in-process (app-harness.tsx): the palette's stack, questions, tasks, tickets, devices, a ticket page.
const count = (s: string, x: string) => s.split(x).length - 1
// A letter menu (/prefs) takes no filter: its cursor walked down to the row that starts with row.
async function to(h: Awaited<ReturnType<typeof appHarness>>, row: string) {
  const on = (s: string) => s.includes(`│› ${row}`)
  for (let i = 0; i < 24 && !on(await h.frame()); i++) await h.keys('Down')
  expect(await h.frame()).toContain(`│› ${row}`)
}

test('popups stack: palette → host shows its path, esc goes back with the query kept, esc on the first closes, esc esc all; the keys show once', async () => {
  const h = await fresh()
  // Its rows once host.status is in: before it, every agent has a log in row, after it local's claude is logged in.
  const toHost = async () => {
    await h.keys('C-k')
    await h.type('/host')
    await h.keys('Enter')
    return h.until(
      'the host popup from the palette',
      (s) =>
        s.includes('palette › host · local')
        && /│› New terminal\s/.test(s)
        && ['Agent access', 'log out Claude Code', 'enter run'].every((x) => s.includes(x)),
    )
  }
  const s = await toHost()
  expect(count(s, 'enter run')).toBe(1) // the frame's, not the status line's too
  await h.keys('Escape')
  await h.until(
    'the palette again, its query kept',
    (s) => s.includes('chats · workspaces · actions') && s.includes('│/ /host') && !s.includes('host · local'),
  )
  h.later(1100) // not an esc esc (ESC_AGAIN)
  await h.keys('Escape')
  await h.until('closed', (s) => !s.includes('chats · workspaces · actions') && s.includes('› message (enter to send)'))
  // A row's popup that opens after a load (the login's ask, after its own host.status and settings.get) nests under
  // the host popup: esc goes back one.
  await toHost()
  await h.keys('Down', 'Down', 'Down', 'Down')
  await h.until('log in opencode picked', (s) => /│› log in opencode\s/.test(s))
  await h.keys('Enter')
  await h.until('the login ask under the host popup', (s) => s.includes('where should its page open?'))
  await h.keys('Escape')
  await h.until('the host popup again', (s) => s.includes('palette › host · local') && /│› log in opencode\s/.test(s))
  h.later(1100)
  await h.keys('Escape')
  await h.until('the palette again', (s) => s.includes('chats · workspaces · actions') && !s.includes('host · local'))
  await h.keys('Escape', 'Escape')
  await h.until('closed again', (s) => !s.includes('chats · workspaces · actions'))
  await toHost()
  await h.keys('Escape', 'Escape')
  await h.until(
    'all closed',
    (s) =>
      !s.includes('chats · workspaces · actions')
      && !s.includes('host · local')
      && s.includes('› message (enter to send)'),
  )
})

// A yes/no question is a choice with the lone option y: esc and n go back to the palette, the chat kept; y removes it.
test('remove chat asks y: esc and n cancel, y removes', async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('remove chat')
  const ask = async () => {
    await h.keys('Enter')
    await h.until(
      'the question',
      (s) => s.includes('Remove chat a3f9 (add request logging)?') && s.includes('y yes  n/esc no'),
    )
    h.later(400) // a letter right after it opened is ignored (CONFIRM_DELAY)
  }
  for (const no of ['Escape', 'n']) {
    await ask()
    await h.keys(no)
    await h.until(
      `back to the palette by ${no}, the chat kept`,
      (s) => !s.includes('Remove chat') && s.includes('› remove this chat') && s.includes('add request logging │'),
    )
    h.later(1100) // not an esc esc
  }
  expect(h.calls.some(([, m]) => m === 'session.remove')).toBe(false)
  await ask()
  await h.keys('y')
  await h.until('the chat removed', (s) => !s.includes('Remove chat') && !s.includes('add request logging │'))
  expect(h.calls.filter(([, m]) => m === 'session.remove')).toHaveLength(1)
})

test("remove chat open in its agent's terminal asks again, then ends that terminal", async () => {
  const client = createMockClient()
  const h = await appHarness({ client })
  await h.until('the chat', (s) => s.includes('add request logging │'))
  await client.call('local', 'session.release', { session: asSessionId('a3f9') })
  const argv = tmuxNew(nativeName(asSessionId('a3f9')), '/')
  const o = { cols: 80, rows: 24, by: 'mac', env: {}, data() {}, size() {}, room: () => true, exit() {} }
  client.terminal!({ ...o, host: 'local', argv })
  await h.keys('C-k')
  await h.type('remove chat')
  await h.keys('Enter')
  await h.until('the question', (s) => s.includes('Remove chat a3f9 (add request logging)?'))
  h.later(400)
  await h.keys('y')
  await h.until('the second question', (s) => s.includes("the agent's terminal is open") && s.includes('y yes'))
  expect((await client.call('local', 'host.terms', {})).sessions).toEqual([asSessionId('a3f9')])
  h.later(400)
  await h.keys('y')
  await h.until('the chat removed', (s) => !s.includes('terminal is open') && !s.includes('add request logging │'))
  expect((await client.call('local', 'host.terms', {})).sessions).toEqual([])
})

// What runs in the open chat is one line above its composer, counted by kind (the demo's background shell and agent,
// then a run script started from the scripts panel); ↓ in the empty composer opens /tasks, grouped by kind, and enter
// on the script there shows its log.
test('the running line above the composer opens the tasks popup with ↓', async () => {
  const h = await appHarness()
  // the chat's background agent is a child: on the children line, not the running one
  await h.until('the line', (s) => s.includes('1 command running') && s.includes('↓ to view'))
  await h.keys('C-s')
  await h.until("the scripts' list, loaded as it shows", (s) => s.includes('› Setup') && s.includes('Dev server'))
  await h.keys('Down', 'Space') // run dev
  await h.until('dev running', (s) => /Dev server.*running/.test(s))
  await h.keys('Tab', 'Enter') // the workspaces, enter: the composer
  await h.until('the running script counted', (s) => s.includes('1 command · 1 script running'))
  await h.keys('Down')
  await h.until(
    'the tasks popup',
    (s) =>
      s.includes('Background tasks · 1 command · 1 script')
      && s.includes('⧗ bun run dev --watch')
      && s.includes('▶ Dev server'),
  )
  await h.keys('Enter') // the first row, the command, opens under its row
  await h.until("the command's output under it", (s) => /⧗ bun run dev --watch.*\n[^\n]*│  │ \S/.test(s))
  await h.keys('Down', 'Enter')
  await h.until(
    "the script's log",
    (s) => s.includes('scripts · a3f9') && s.includes('· Dev server') && s.includes('listening on http://localhost'),
  )
})

test('attach a ticket by key, read it, then detach it', async () => {
  const h = await onPr42('L')
  await h.until('ticket picker', (s) => s.includes('Title or key'))
  await h.type('eng-151')
  await h.keys('Enter')
  await h.until('confirmation', (s) => s.includes('ENG-151 · Rate-limit'))
  h.later(450)
  await h.keys('y')
  await h.idle()
  await h.keys('t')
  await h.until('linked ticket', (s) => s.includes('ENG-151 · Todo'))
  await h.keys('Escape', 'Y')
  await h.until('detach confirmation', (s) => s.includes('Detach ticket · ENG-151'))
  h.later(450)
  await h.keys('y')
  await h.idle()
  await h.keys('t')
  await h.until('detached', (s) => s.includes('No ticket attached.'))
})

// T lists the project's tickets; → reads one (its page: meta, description, comments), esc goes back to the list. t on a
// branch that names no ticket says so.
test('→ in the tickets list reads the ticket; t without a ticket key says so', async () => {
  const h = await onPr42('t')
  await h.until('the no-ticket notice', (s) => s.includes('No ticket attached.'))
  await h.keys('T')
  await h.until(
    'the tickets list',
    (s) => s.includes('New workspace from a ticket') && s.includes('ENG-142 Fix the login redirect loop'),
  )
  await h.keys('Right')
  const s = await h.until('the ticket', (s) => s.includes('ENG-142 · In Progress') && s.includes('Seen on Safari too.'))
  expect(s).toContain('priority High')
  expect(s).toContain('o open')
  await h.keys('Escape')
  await h.until(
    'back to the list',
    (s) => s.includes('New workspace from a ticket') && !s.includes('Seen on Safari too.'),
  )
  // T's own path (n no longer takes it): the workspace first, then its form, which esc leaves without a chat.
  await h.keys('Down', 'Enter') // ENG-151: no workspace has it
  await h.until('the form on the new workspace', (s) => s.includes('open the workspace without a chat'))
  expect(h.calls.filter(([, m]) => m === 'workspace.create')).toHaveLength(1)
  await h.keys('Escape')
  await h.until('the workspace without a chat', (s) => !s.includes('─new chat─') && s.includes('0 chats'))
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
})

// The ticket page's own acts (DD-62): m a comment, v a move to one of the tracker's statuses (a menu, every one), l a
// link, t a new ticket (title, description, epic: this one by default); each said on the notice line.
test('the ticket page comments (then esc still goes back to its list), moves, links and creates', async () => {
  const h = await onPr42('T')
  await h.until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
  await h.keys('Right')
  const page = await h.until('the ticket', (s) => s.includes('ENG-142 · In Progress'))
  expect(page).toContain('e edit · m comment · v move · l link · t new ticket')
  h.later(450) // CONFIRM_DELAY
  await h.keys('m')
  await h.until('the comment prompt', (s) => s.includes('Comment on ENG-142'))
  await h.type('on it')
  await h.keys('Enter')
  await h.until('the comment said', (s) => s.includes('Commented on ENG-142'))
  // the page loaded after its row ran, and the prompt went back to it: still under the list
  await h.until('the page again', (s) => s.includes('ENG-142 · In Progress') && !s.includes('Comment on ENG-142'))
  h.later(1100) // not an esc esc
  await h.keys('Escape')
  await h.until(
    'the list again',
    (s) => s.includes('New workspace from a ticket') && !s.includes('ENG-142 · In Progress'),
  )
  await h.keys('Right')
  await h.until('the page again', (s) => s.includes('ENG-142 · In Progress'))
  h.later(450)
  await h.keys('v')
  const menu = await h.until(
    'the statuses',
    (s) => s.includes('Move ENG-142 to') && s.includes('Todo') && s.includes('Done'),
  )
  expect(menu).not.toMatch(/In Progress\s+started/) // the current one not offered
  await h.type('Done') // a menu: every status reachable by typing, none cut off
  await h.keys('Enter')
  await h.until('the move said', (s) => s.includes('ENG-142 → Done'))
  await h.until('the page again', (s) => s.includes('ENG-142 · In Progress')) // the mock's view stays
  h.later(450)
  await h.keys('l')
  await h.until('the links menu', (s) => s.includes('Links of ENG-142') && s.includes('+ blocked by…'))
  await h.type('+ blocked')
  await h.keys('Enter')
  await h.until('the key prompt', (s) => s.includes('ENG-142: Blocked by'))
  await h.type('ENG-151')
  await h.keys('Enter')
  await h.until('the link said', (s) => s.includes('Saved ENG-142'))
  await h.until('the page again', (s) => s.includes('ENG-142 · In Progress'))
  h.later(450)
  await h.keys('t')
  await h.until('the title prompt', (s) => s.includes('New ticket: title'))
  await h.type('Follow-up')
  await h.keys('Enter')
  await h.until('the description prompt', (s) => s.includes('New ticket: description'))
  await h.keys('Enter')
  const parent = await h.until('the epic prompt', (s) => s.includes('New ticket: epic'))
  expect(parent).toContain('ENG-142') // this one unless changed
  await h.keys('Enter')
  await h.until('the new ticket said', (s) => /Created ENG-2\d\d/.test(s))
})

// /devices: serve --remote's devices, from remote.db beside this TUI's prefs (PREFS_DIR).
test("/devices: access off, then on; pair shows the code and the link as text; a device's row revokes it after y", async () => {
  const { openDevices } = await import('../serve/remote/devices.ts') // after app-harness.tsx set the mock's dirs
  const db = openDevices(PREFS_DIR)
  db.pair(db.issue('Old phone', 'proxy'), 'proxy')
  const h = await appHarness({
    prefs: { remoteDirect: false, remoteProxy: 'https://duck.example.com' },
  })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('devices')
  await h.until('the devices row', (s) => /│› Remote access: pair a device, revoke one\s+\/devices│/.test(s))
  await h.keys('Enter')
  await h.until(
    'access off: the devices alone',
    (s) =>
      /›\s*Access\s+off/.test(s) // the cursor opens on the access row, not a heading
      && /── Devices ──[\s\S]*Old phone\s+never seen/.test(s)
      && !s.includes('+ Add a device')
      && !s.includes('── Connection ──'),
  )
  await h.keys('Enter') // the access row: on (mock: the service's file beside the prefs only)
  await h.until(
    'access on',
    (s) => /Access\s+on/.test(s) && s.includes('+ Add a device') && /Own domain\s+duck\.example\.com/.test(s),
  )
  const unit = process.platform === 'linux' ? 'duckdock-remote.service' : 'dev.askrubberduck.duckdock.remote.plist'
  expect(existsSync(join(PREFS_DIR, unit))).toBe(true)
  await h.type('Runs on') // the filter: its row alone
  await h.keys('Enter')
  await h.until('the places', (s) => /› This Mac\s+✓/.test(s) && s.includes('server-1'))
  await h.type('server-1')
  await h.keys('Enter')
  await h.until('the question', (s) => s.includes('Move access to server-1?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  // Not in this client's hosts file (the mock's hosts are made up): refused, listed, nothing moved.
  await h.until(
    'refused',
    (s) =>
      s.includes('Not moved: server-1 lacks')
      && s.includes('server-1 is not one of the hosts')
      && /Runs on\s+This Mac/.test(s),
  )

  await h.type('Add a device')
  await h.keys('Enter')
  const s = await h.until('the code', (s) =>
    /Code [A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}: one device, for 5 minutes\./.test(s),
  )
  expect(s).toContain('https://duck.example.com/#pair=')
  const code = /Code (\w{4})-(\w{4})/.exec(s)!.slice(1).join('')
  expect(db.pair(code, 'proxy', 'iPhone')).toBeDefined() // the one the TUI just issued

  await h.keys('Escape')
  await h.keys('C-k')
  await h.type('devices')
  await h.keys('Enter')
  await h.until('both', (s) => s.includes('Old phone') && s.includes('iPhone'))
  await h.type('Old phone')
  await h.keys('Enter')
  await h.until('its acts', (s) => s.includes('Terminal') && s.includes('Revoke'))
  await h.type('Revoke')
  await h.keys('Enter')
  await h.until('the question', (s) => s.includes('Revoke Old phone?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('the list without it', (s) => s.includes('+ Add a device') && !s.includes('Old phone'))
  expect(db.list().map((d) => d.name)).toEqual(['iPhone'])
  db.close()
})

// Access turned on returns while the panel still starts: the popup polls, so Add comes with no key pressed (it stayed
// "pairs once access works" until /devices was opened again).
test('/devices: not serving, then serving with no key pressed: the Add row comes', async () => {
  const base = {
    on: true,
    running: true,
    port: 7787,
    own: { anywhere: false },
    ways: [{ way: 'rtc' as const, on: true }],
  }
  let up = false
  const h = await appHarness({
    remoteStatus: async () => (up ? base : { ...base, cause: { kind: 'stopped' as const, log: '/x/remote.log' } }),
  })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('devices')
  await h.keys('Enter')
  await h.until('not serving', (s) => /Access\s+not serving/.test(s) && !s.includes('Add a device'))
  up = true
  await h.until('the Add row', (s) => s.includes('+ Add a device'))
})

// A poll's slow answer that comes after the human turned access off: dropped (it brought "not serving" back, and with
// it the poll).
test('/devices: a slow status answer after access went off does not bring "not serving" back', async () => {
  const cause = { kind: 'stopped' as const, log: '/x/remote.log' }
  const down = { on: true, running: true, port: 7787, own: { anywhere: false }, ways: [], cause }
  let calls = 0,
    answer = () => {}
  const h = await appHarness({
    remoteStatus: () => (++calls === 1 ? Promise.resolve(down) : new Promise((r) => void (answer = () => r(down)))),
  })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('devices')
  await h.keys('Enter')
  await h.until('not serving', (s) => /›\s*Access\s+not serving/.test(s))
  await h.until('the poll asks', () => calls === 2)
  await h.keys('Enter') // the access row: off (the mock panel's own answer)
  await h.until('off', (s) => /Access\s+off/.test(s))
  answer()
  await Promise.resolve()
  const s = await h.frame()
  expect(s).toMatch(/Access\s+off/)
  expect(s).not.toContain('not serving')
})

// → on a /factory ticket opens its ticket page; the builder's question to the human is the needs-you bar, a answers it in
// place, and the bar goes once the line has the answer.
test('the ticket page: the needs-you bar answered in place, gone after the answer', async () => {
  const h = await appHarness({ prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until('the line', (s) => s.includes('ENG-166'))
  const picked = (s: string) => /›(?:YOU )?ENG-166/.test(s)
  for (let n = 0; n < 30 && !picked(await h.frame()); n++) await h.keys('Down')
  await h.until('its ticket picked', picked)
  await h.keys('Right')
  await h.until(
    'its page',
    (s) =>
      s.includes('▌needs you  The builder asks you: Should the export keep')
      && s.includes('a Answer')
      && s.includes('EXECUTION')
      && s.includes('◌ Reviewers'),
  )
  h.later(700) // a letter right after it opened is ignored
  await h.keys('a')
  await h.until('the answer line', (s) => s.includes('drop `legacy_id`?─') && s.includes('enter save')) // its title: the path to it, cut from the left
  await h.type('keep them')
  await h.keys('Enter')
  await h.until(
    'the page without the bar',
    (s) => s.includes('EXECUTION') && s.includes('ENG-166') && !s.includes('▌needs you'),
  )
})

// §3.4 step 8: ^k is one palette, from the composer too.
test('^k in the composer opens the palette and keeps the draft; enter runs the action picked', async () => {
  const h = await fresh()
  await h.type('hi')
  await h.keys('C-k') // not the composer's kill-line
  await h.until('the palette', (s) => s.includes('chats · workspaces · actions'))
  await h.keys('Escape')
  await h.until('the draft kept', (s) => s.includes('› hi'))
  await h.keys('C-k')
  await h.type('usage')
  await h.until('the usage action', (s) => s.includes('/usage'))
  await h.keys('Enter')
  await h.until('the usage popup', (s) => s.includes('usage · Claude Code · local'))
})

// The host, usage and trust popups are lists (their rows and runs: items/menus.test.ts): a digit types a filter.
test('the host popup is a list: a digit types its filter', async () => {
  const h = await fresh()
  await h.type('/host')
  await h.keys('Enter')
  await h.until("the host's rows", (s) => s.includes('host · local') && s.includes('log out Claude Code'))
  await h.settled()
  const before = h.calls.length
  await h.keys('1') // was: run row 1
  await h.until('a filter', (s) => s.includes('│/ 1'))
  await h.settled()
  expect(h.calls.slice(before).filter(([, method]) => method !== 'workspace.status')).toEqual([])
})

// Labs: /labs only once typed; /factory nowhere until its lab is on, then in the palette.
test('/labs turns Factory on: /factory absent before, listed after', async () => {
  const h = await appHarness() // no prefs file: no lab on
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette without it', (s) => s.includes('│/ factory') && !s.includes('/factory'))
  await h.keys('Escape', 'C-k')
  await h.type('lab')
  await h.until('the palette without /labs', (s) => s.includes('│/ lab') && !s.includes('/labs'))
  await h.type('s')
  await h.until('the labs row', (s) => /│› Labs: features in testing\s+\/labs│/.test(s))
  await h.keys('Enter')
  await h.until('the lab, off', (s) => /Factory\s+off/.test(s))
  expect(await h.frame()).not.toMatch(/Feed|Artifacts|Folder sync/) // their switches are in /prefs
  await h.keys('Enter')
  await h.until('the lab, on', (s) => /Factory\s+on/.test(s))
  h.later(1100)
  await h.keys('Escape')
  h.later(1100)
  await h.keys('Escape', 'C-k') // back to the palette, then closed
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
})

// workspace.diff and script.list run when their tab shows, not for each workspace picked.
test('diff and scripts load when their tab shows', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab', 'j', 'j', 'k') // through rows
  // LOAD_DELAY (nav.ts) is a timer, not the clock: past it on the real one.
  const past = performance.now() + 300
  await h.until('past LOAD_DELAY', () => performance.now() > past)
  const ran = (m: string) => h.calls.some(([, x]) => x === m)
  expect(ran('workspace.diff')).toBe(false)
  expect(ran('script.list')).toBe(false)
  await h.keys('C-d')
  await h.until('the changes tab', (s) => /│ changes \d+ │/.test(s) || s.includes('no changes'))
  expect(ran('workspace.diff')).toBe(true)
  await h.keys('C-s')
  await h.until('script.list asked', () => ran('script.list'))
})

// /statusline: the line under the composer is today's until the human edits it; host on and moved first leads it, the
// prefs file keeps the list, r restores the default.
test('/statusline: host on and moved first leads the line, prefs keep it, r restores it', async () => {
  const h = await fresh()
  const saved = () => JSON.parse(readFileSync(join(PREFS_DIR, 'prefs.json'), 'utf8')).statusLine
  const DEFAULT = ['model', 'bg', 'todos', 'context', 'limits', 'cost', 'age']
  await h.keys('C-k')
  await h.type('/statusline')
  await h.keys('Enter')
  await h.until('the menu', (s) => s.includes('│› [x] Model') && s.includes('[ ] Host'))
  for (let i = 0; i < 8; i++) await h.keys('Down')
  await h.until('host selected', (s) => s.includes('│› [ ] Host'))
  await h.keys('Space')
  await h.until('host on', (s) => s.includes('│› [x] Host'))
  for (let i = 0; i < 7; i++) await h.keys('S-Up')
  await h.until('host first', (s) => s.includes('› [x] Host') && s.indexOf('[x] Host') < s.indexOf('[x] Model'))
  expect(saved()).toEqual(['host', ...DEFAULT])
  const hostFirst = (s: string) => s.includes('─ local · ')
  await h.until('the line led by the host', hostFirst)
  await h.keys('r')
  await h.until('host off again', (s) => s.includes('[ ] Host') && !hostFirst(s))
  expect(saved()).toEqual(DEFAULT)
})

// The break: a choice in /run does not reach the chat, the chat does not show it, or the menu has a row that goes.
test('/run: the chat runs its commands in the pool picked, its line says so, and goes back', async () => {
  const [by, machine, client] = [asMachineId('a'), asMachineId('b'), createMockClient()]
  await client.call('local', 'box.pool', { set: { by, hosts: [{ machine, name: 'server-1' }] } })
  const h = await fresh({ client, prefs: { labs: ['boxes'] } })
  const pool = (on: boolean) => (s: string) => s.includes('─ Commands: Pool · ') === on && !s.includes('[ ] Sandbox')
  const open = async (row: string) => {
    await h.keys('C-k', ...'/run', 'Enter') // the pool's note comes with the host's answer: a key before it takes another row
    await h.until(row, (s) => (expect(s).not.toMatch(/│ {4}server-1/), s.includes(row) && /one of 2 hosts/.test(s)))
  }
  await open('│› ✓ local (this host)')
  await h.keys('Up', 'Up', 'Enter') // past the note
  await h.until('the line led by the pool', pool(true))
  await open('│› ✓ Pool')
  await h.keys('Down', 'Down', 'Enter')
  await h.until('its own host again', pool(false))
})

// /prefs: the app's Settings › General. The feed and the language go to the prefs file that both share, a value for
// every host to dock.json (its default as none); the open chat and the TUI's language follow at once.
test('/prefs: the feed and the language write prefs.json, step groups and an artifact value dock.json; the open chat follows', async () => {
  // 60 rows: at 40 the subagent's block and the artifact's, streamed in last, push the group above the transcript's view.
  const h = await fresh({ height: 60, prefs: { labs: ['artifacts'], lang: 'en' } })
  const file = (name: string) => JSON.parse(readFileSync(join(PREFS_DIR, name), 'utf8'))
  const group = /▸ .*\d+ subagents?/
  await h.until('a group of steps, all streamed', (s) => group.test(s) && s.includes('e2e suite: 48 passed'))
  const open = async () => {
    await h.keys('C-k')
    await h.type('/prefs')
    await h.keys('Enter')
    await h.until('the prefs popup', (s) => /│› Language\s/.test(s))
  }
  const press = async (row: string, then: string) => {
    await to(h, row)
    await h.keys('Enter')
    await h.until(then, (s) => s.includes(then))
  }
  const close = async () => {
    h.later(1100) // not an esc esc (ESC_AGAIN)
    await h.keys('Escape')
    h.later(1100)
    await h.keys('Escape')
  }
  await open()
  await press('Step groups: on', 'Step groups: off')
  expect(file('dock.json')).toEqual({ groupSteps: false })
  await close()
  await h.until('no group', (s) => !s.includes('Step groups') && !group.test(s))
  await open()
  await press('Step groups: off', 'Step groups: on')
  expect(file('dock.json')).toEqual({})
  await press('Feed: off', 'Feed: on')
  expect(file('prefs.json').labs).toEqual(['artifacts', 'board'])
  await press('Claude Doc copy: on', 'Claude Doc copy: off')
  expect(file('dock.json')).toEqual({ artifactCopy: false })
  await press('Claude Doc copy: off', 'Claude Doc copy: on')
  expect(file('dock.json')).toEqual({})
  await close()
  await h.until('the group again', (s) => !s.includes('Step groups') && group.test(s))
  await open()
  await h.keys('Enter') // Language, the first row
  await h.until('Russian, at once', (s) => /│› Язык\s+Русский│/.test(s))
  expect(file('prefs.json').lang).toBe('ru')
})

test("/prefs' row for every host writes nothing while dock.json is missing and a host keeps a copy", async () => {
  rmSync(join(PREFS_DIR, 'dock.json'), { force: true }) // the test before left an empty one
  const client = (await import('../client/mock.ts')).createMockClient()
  const h = await appHarness({ client })
  await client.call('server-1', 'settings.dock', { dock: { branchPrefix: 'kept/' } })
  await h.type('/prefs')
  await h.keys('Enter')
  await h.until('the prefs popup', (s) => /│› Language\s/.test(s))
  await to(h, 'Answer style: askrubberduck (STE)')
  await h.keys('Enter')
  await h.until('refused', (s) => s.includes('has no app settings file'))
  expect(existsSync(join(PREFS_DIR, 'dock.json'))).toBe(false)
})

// The kits' n: a chat on the kits' source, in its project's folder, whose first message asks for a kit.
test('/kits: n opens the form of a chat that makes a kit; esc goes back, an empty one is refused, enter starts it', async () => {
  const h = await fresh()
  const kits = async () => {
    await h.keys('n')
    return h.until('the form', (s) => s.includes('Create a kit with an agent') && s.includes('What kit to make'))
  }
  await h.type('/kits')
  await h.keys('Enter')
  await h.until('the library', (s) => s.includes('n create with an agent') && s.includes('/home/mock/.duckdock/kits'))
  await kits()
  await h.keys('Escape')
  await h.until('the library again', (s) => s.includes('n create with an agent') && !s.includes('What kit to make'))
  h.later(1100) // not an esc esc (ESC_AGAIN)
  await kits()
  await h.keys('Enter')
  await h.until('refused', (s) => s.includes('Write what kit to make.'))
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
  await h.type('uv and ruff')
  await h.keys('Enter')
  await h.until('the chat', (s) => s.includes('❯ uv and ruff') && !s.includes('Create a kit with an agent'))
  const made = h.calls.filter(([, m]) => m === 'session.create')
  expect(made.map(([host]) => host)).toEqual(['local'])
  expect(made[0]![2]).toMatchObject({
    plan: false,
    prompt: expect.stringMatching(/^uv and ruff\n\n.*kit_list.*kit_save/),
  })
})
