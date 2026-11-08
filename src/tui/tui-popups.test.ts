import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, until, keys, fresh, launch } = tuiHarness()

// The ticket page loads (tickets.view, factory.list) after its row in ? ran and closed the keys' list: it still opens
// under that list; esc goes back to it. A pick on the page (m: a comment) goes back to it too, and the page reloads there.
test.skipIf(!Bun.which('tmux'))(
  'a popup opened after its load keeps its parent; a pick in it goes back one',
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Fix the login redirect loop'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'Fix the login redirect loop')
    await until('the workspace row', (s) => /│› +demo › Fix the login redirect loop\s+workspace/.test(s))
    await keys('Enter', '?')
    await until("the workspaces' keys", (s) => s.includes('keys · workspaces'))
    tmux('send-keys', '-t', 'tui', '-l', 'description, comments')
    await keys('Enter')
    await until(
      'the ticket page, under the keys',
      (s) => s.includes('keys · workspaces › ENG-142') && s.includes('ENG-142 · In Progress'),
    )
    await keys('Escape')
    await until(
      'the keys again, not closed',
      (s) => s.includes('keys · workspaces') && !s.includes('ENG-142 · In Progress'),
    )
    await Bun.sleep(1100) // not an esc esc
    await keys('Enter')
    await until('the page again', (s) => s.includes('ENG-142 · In Progress'))
    await Bun.sleep(450) // CONFIRM_DELAY
    await keys('m')
    await until(
      'the comment prompt, under the page',
      (s) => s.includes('Comment on ENG-142') && s.includes('keys · workspaces › ENG-142 ›'),
    )
    await keys('Escape')
    await until(
      'the page, the prompt canceled',
      (s) => s.includes('ENG-142 · In Progress') && !s.includes('Comment on ENG-142'),
    )
    await Bun.sleep(1100) // not an esc esc
    await keys('m')
    await until('the comment prompt again', (s) => s.includes('Comment on ENG-142'))
    await keys('on it', 'Enter')
    await until(
      'the page again, under the keys',
      (s) => s.includes('Commented on ENG-142') && s.includes('keys · workspaces › ENG-142'),
    )
    await keys('Escape')
    await until('back to the keys', (s) => s.includes('keys · workspaces') && !s.includes('ENG-142 · In Progress'))
  },
  30_000,
)

// workspace.diff and script.list run when their tab shows, not for each workspace picked (the activity log has each call).
test.skipIf(!Bun.which('tmux'))(
  'diff and scripts load when their tab shows',
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('Tab', 'j', 'j', 'k') // through rows
    await Bun.sleep(800) // past LOAD_DELAY
    const log = async () => {
      await keys('C-k')
      tmux('send-keys', '-t', 'tui', '-l', 'activity')
      await keys('Enter')
      const s = await until('the activity log', (s) => s.includes('palette › activity'))
      await keys('Escape', 'Escape')
      return s
    }
    let s = await log()
    expect(s).not.toContain('workspace.diff')
    expect(s).not.toMatch(/script\.list(?! ✕)/)
    await keys('C-d')
    await until('the changes tab', (s) => /│ changes \d+ │/.test(s) || s.includes('no changes'))
    s = await log()
    expect(s).toContain('workspace.diff')
    await keys('C-s')
    await Bun.sleep(800)
    s = await log()
    expect(s).toContain('script.list')
  },
  30_000,
)
