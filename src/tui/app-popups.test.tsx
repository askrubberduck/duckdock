import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { appHarness, fresh, onPr42, PREFS_DIR } from './app-harness.tsx'

// The TUI's popups in-process (app-harness.tsx): the palette's stack, questions, tasks, tickets, devices, a ticket page.
const count = (s: string, x: string) => s.split(x).length - 1

test('popups stack: palette → host shows its path, esc goes back with the query kept, esc on the first closes, esc esc all; the keys show once', async () => {
  const h = await fresh()
  const toHost = async () => {
    await h.keys('C-k')
    await h.type('/host')
    await h.keys('Enter')
    return h.until(
      'the host popup from the palette',
      (s) => s.includes('palette › host · local') && /│› log in claude\s/.test(s) && s.includes('enter run'),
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

// What runs in the open chat shows above its composer (the demo's background shell and agent, then a run script started
// from the scripts panel); ↓ in the empty composer opens /tasks, and enter on the script there shows its log.
test('the running strip above the composer opens the tasks popup with ↓', async () => {
  const h = await appHarness()
  await h.until('the strip', (s) =>
    /│ ◐ Run the slow suite · .*↓ to view\s+│\n.*│ ⧗ bun run dev --watch · \d+m \d+s\s+│\n.*│ › /.test(s),
  )
  await h.until("the background agent's latest step", (s) =>
    s.includes('◐ Run the slow suite · 4 tool uses · Bash bun test e2e'),
  )
  await h.keys('C-s')
  await h.until(
    "the scripts' list, loaded as it shows",
    (s) => s.includes('space run/stop') && /│ › setup\s/.test(s) && s.includes('Dev server'),
  )
  await h.keys('Down', 'Space', 'Tab', 'Enter') // run dev; the workspaces, enter: the composer
  await h.until('the running script in the strip', (s) => /│ ▶ Dev server\s+│\n.*│ › /.test(s))
  await h.keys('Down')
  const s = await h.until(
    'the tasks popup',
    (s) => s.includes('Background tasks') && /▶ script\s+Dev server\s+running/.test(s),
  )
  expect(s).toMatch(/⧗ agent\s+Run the slow suite/)
  await h.keys('Down', 'Down', 'Down', 'Enter')
  await h.until(
    "the script's log",
    (s) => s.includes('scripts · a3f9') && s.includes('· Dev server') && s.includes('listening on http://localhost'),
  )
})

// T lists the project's tickets; → reads one (its page: meta, description, comments), esc goes back to the list. t on a
// branch that names no ticket says so.
test('→ in the tickets list reads the ticket; t without a ticket key says so', async () => {
  const h = await onPr42('t')
  await h.until('the no-ticket notice', (s) => s.includes('This branch names no ticket.'))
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
})

// The ticket page's own acts (DD-62): m a comment, v a move to one of the tracker's statuses (a menu, every one), t a new
// ticket (title, description, epic: this one by default); each said on the notice line.
test('the ticket page comments, moves and creates', async () => {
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
test("/devices (remote lab): access off, then on; pair shows the code and the address as text; a device's row revokes it after y", async () => {
  const { openDevices } = await import('../serve/devices.ts') // after app-harness.tsx set the mock's dirs
  const db = openDevices(PREFS_DIR)
  db.pair(db.issue('Old phone'), 'me@example.com')
  const h = await appHarness({
    prefs: { remoteOrigin: 'https://mac.example.ts.net', remoteLogin: 'me@example.com', labs: ['remote'] },
  })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('devices')
  await h.until('the devices row', (s) => /│› Devices: pair a phone, revoke one\s+\/devices│/.test(s))
  await h.keys('Enter')
  await h.until(
    'access off',
    (s) =>
      /Remote access\s+off/.test(s)
      && s.includes('Turn remote access on to pair a phone.')
      && /Old phone {2}me@example\.com\s+never seen/.test(s),
  )
  await h.until(
    'where it runs: this Mac, then the connected hosts',
    (s) => s.includes('── Runs on ──') && /This Mac\s+✓/.test(s) && s.includes('server-1'),
  )
  await h.type('server-1') // the filter: its row alone
  await h.keys('Enter')
  await h.until('the question', (s) => s.includes('Move the remote panel to server-1?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  // Not in this client's hosts file (the mock's hosts are made up): refused, listed, nothing moved.
  await h.until(
    'refused',
    (s) =>
      s.includes('Not moved: server-1 lacks')
      && s.includes('server-1 is not one of the hosts')
      && /This Mac\s+✓/.test(s),
  )
  await h.keys('Enter') // the access row: on (mock: the plist beside the prefs only)
  await h.until('access on', (s) => /Remote access\s+on/.test(s) && s.includes('+ Add a device'))
  expect(existsSync(join(PREFS_DIR, 'dev.askrubberduck.duckdock.remote.plist'))).toBe(true)

  await h.keys('Down', 'Down', 'Enter') // past the status line, + Add a device: its name first
  await h.until('the name', (s) => s.includes('Device name') && s.includes('iPhone'))
  await h.keys('Enter')
  const s = await h.until('the code', (s) =>
    /Code [A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}: one try, for 5 minutes\./.test(s),
  )
  expect(s).toContain('On the device open https://mac.example.ts.net/, signed in to the') // wrapped
  expect(s).toContain('tailnet as me@example.com.')
  const code = /Code (\w{4})-(\w{4})/.exec(s)!.slice(1).join('')
  expect(db.pair(code, 'me@example.com')!.name).toBe('iPhone') // the one the TUI just issued

  await h.keys('Escape')
  await h.keys('C-k')
  await h.type('devices')
  await h.keys('Enter')
  await h.until('both', (s) => s.includes('Old phone') && /iPhone {2}me@example\.com/.test(s))
  await h.keys('Down', 'Down', 'Down', 'Enter') // Old phone
  await h.until('the question', (s) => s.includes('Revoke Old phone?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('the list without it', (s) => s.includes('+ Add a device') && !s.includes('Old phone'))
  expect(db.list().map((d) => d.name)).toEqual(['iPhone'])
  db.close()
})

// → on a /factory row opens its ticket page; the builder's question to the human is the needs-you bar, a answers it in
// place, and the bar goes once the line has the answer.
test('the ticket page: the needs-you bar answered in place, gone after the answer', async () => {
  const h = await appHarness({ prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until('the line', (s) => s.includes('ENG-166'))
  const picked = (s: string) => /› (?:[^\s─] )?((?:ENG|FP)-\d+|── )/.exec(s)?.[1] // past its state pip
  for (let n = 0; n < 30 && picked(await h.frame()) !== 'ENG-166'; n++) await h.keys('Down')
  await h.until('its row picked', (s) => picked(s) === 'ENG-166')
  await h.keys('Right')
  await h.until(
    'its page',
    (s) =>
      s.includes('▌needs you  The builder asks you: Should the export keep')
      && s.includes('a Answer')
      && s.includes('EXECUTION')
      && s.includes('◌ Check'),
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
