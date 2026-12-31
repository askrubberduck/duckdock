import { type KeyEvent } from '@opentui/core'

import { ANSI } from '../client/format.ts'
import { installOf } from '../client/installs/installs.ts'
import { run } from '../client/notices.ts'
import { connectedHosts, ESC_AGAIN } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type AddProject } from './hooks/use-add-project.ts'
import { type Board } from './hooks/use-board.ts'
import { type Composer } from './hooks/use-composer.ts'
import { type ChatForm } from './hooks/use-form.tsx'
import { type Nav } from './hooks/use-nav.ts'
import { type Prompts } from './hooks/use-prompts.ts'
import { rowId, type Running } from './hooks/use-running.ts'
import { type Scripts } from './hooks/use-scripts.ts'
import { type Slash } from './hooks/use-slash.ts'
import { boardOf } from './items/board.ts'
import { nextView } from './items/factory.ts'
import { NEW_WS_SRC, type Pop, type Item } from './items/pop.ts'
import { latin, CONFIRM_DELAY, selAt, parentDir, pathParts } from './keys.ts'
import { parentOf, scrolls } from './nav.ts'

const saving = new WeakSet<(v: string) => Promise<unknown>>() // a rename's save under way
type PopKeysModel = Pick<Nav, 'cur' | 'docRef' | 'focusOn' | 'mode' | 'opener' | 'pickWs' | 'popRef' | 'setPop'>
  & Pick<Composer, 'compose'>
  & Pick<Prompts, 'approveKey'>
  & Pick<AddProject, 'addProject' | 'listed' | 'cycle' | 'nextOwner'>
  & Pick<Board, 'boardKey'>
  & Pick<Running, 'taskRows' | 'taskIdx' | 'runScript' | 'sel' | 'task' | 'taskKey' | 'taskOut'>
  & Pick<Scripts, 'setWantScript'>
  & Pick<ChatForm, 'defaultWs' | 'formFields' | 'formPrompt' | 'submitForm'>
  & Pick<Slash, 'slashKey'> & {
    call: Client['call']
    copyOut: (s: string) => void
    toggleLine: () => unknown // /factory's A: the line halted, or resumed when stopped
    resumeProviders: () => unknown // /factory's R: its out providers back
    lines: number
    menuItems: (m: Extract<Pop, { k: 'menu' }>) => Item[]
  }
// An open popup's keys: a menu's, a rename's, the tasks', a choice's letter and the form's; esc goes back.
// Letter menus: a row's own keys by keyId, and no filter typed.
const LETTERS = new Set([
  'archive',
  'terms',
  'automations',
  'helpers',
  'groups',
  'kits',
  'env',
  'permissions',
  'statusline',
  'box',
  'prefs',
  'kitEdit',
  'kitSec',
  'kitPick',
  'queue',
  'subs',
])
export function popKeys(m: PopKeysModel) {
  const {
    addProject,
    approveKey,
    boardKey,
    call,
    compose,
    copyOut,
    cur,
    cycle,
    defaultWs,
    docRef,
    focusOn,
    formFields,
    formPrompt,
    lines,
    resumeProviders,
    taskIdx,
    taskRows,
    toggleLine,
    listed,
    menuItems,
    mode,
    nextOwner,
    opener,
    pickWs,
    popRef,
    runScript,
    sel,
    setPop,
    setWantScript,
    slashKey,
    submitForm,
    task,
    taskKey,
    taskOut,
  } = m
  // A choice's letter picks it (CONFIRM_DELAY after it opened; earlier it is ignored); anything else cancels. A
  // letter other than n that cancels, the choice opened by a letter, means the user was typing: both go to the
  // composer, so a slow "deploy" in the workspaces list is a message, not "eploy". A pick's promise fails as a notice.
  function letter(pop: Extract<Pop, { k: 'choose' }>, c: string) {
    const pick = pop.opts[latin(c)]
    if (pick && Date.now() - pop.at < CONFIRM_DELAY) return
    if (!pick) {
      pop.onClose?.()
      setPop(pop.up ?? null) // no: back
      if (pop.by && latin(c) !== 'n' && /^[\p{L}\p{N}]/u.test(c)) compose(pop.by + c)
      return
    }
    // A popup the pick opens nests under this one; else, once the pick is done, back to the one this came from.
    opener.current = pop
    let r: unknown
    try {
      r = pick()
    } finally {
      opener.current = null
    }
    const back = () => void (popRef.current === pop && setPop(pop.up ?? null))
    if (r instanceof Promise) void run(r.finally(back))
    else back()
  }
  // esc: back to the popup this one came from; esc esc (ESC_AGAIN), or esc on the first, closes them all.
  function popBack(p: Pop) {
    const now = Date.now(),
      to = now - mode.current.escAt < ESC_AGAIN ? undefined : parentOf(p)
    mode.current.escAt = to ? now : 0 // a closing esc arms nothing (the composer's esc esc clears)
    setPop(to ?? null)
  }
  function popKey(id: string, k: KeyEvent, c: string): boolean {
    const pop = popRef.current
    if (!pop) return false
    if (pop.k === 'approve') return (approveKey(pop, id, k, c), true)
    if (pop.k === 'menu') {
      const items = menuItems(pop)
      const at = selAt(pop, items),
        it = items[at]
      const b = boardOf(pop)
      if (b === pop && boardKey(b, id, k, it)) return true
      const r = pop.kind === 'add' ? listed(pop) : undefined,
        up = r && parentDir(r.path, r.home)
      // /factory: its letters are its keys (no filter typed here): j/k move, enter a ticket's card
      const fac = pop.kind === 'factory',
        line = fac && !pop.boss, // the line's own keys, not the foreman's page's
        dir = id === 'down' || (fac && k.sequence === 'j') ? 1 : id === 'up' || (fac && k.sequence === 'k') ? -1 : 0
      if (id === 'escape')
        pop.legend || pop.metrics ? setPop({ ...pop, legend: undefined, metrics: undefined }) : popBack(pop) // the legend or the numbers shown: they close
      else if (k.shift && it?.shift && (id === 'down' || id === 'up')) it.shift(id === 'up' ? -1 : 1)
      else if (dir) {
        let idx = at + dir
        while (items[idx]?.head) idx += dir // a heading: the row past it
        if (!items[idx]) idx = Math.max(0, Math.min(items.length - 1, at))
        setPop({ ...pop, idx, sel: items[idx]?.id })
      } else if (pop.kind === 'add' && id === 'shift+tab') cycle(pop)
      else if (pop.kind === 'add' && id === 'ctrl+o') nextOwner(pop)
      else if (pop.kind === 'add' && id === 'return') it ? it.run?.() : listed(pop) && addProject(pop) // a typed path nothing matched
      else if (pop.kind === 'newWs' && (id === 'tab' || id === 'shift+tab')) {
        // the next source, the query cleared
        const n = NEW_WS_SRC.length,
          i = NEW_WS_SRC.indexOf(pop.src ?? 'branch') + (id === 'tab' ? 1 : -1)
        setPop({ ...pop, src: NEW_WS_SRC[(i + n) % n], q: '', idx: 0, sel: undefined })
      } else if ((pop.kind === 'add' || pop.kind === 'tickets') && id === 'tab') it?.add?.()
      else if (pop.kind === 'subs' && id === 'tab' && it?.add) (setPop(parentOf(pop) ?? null), it.add()) // as enter: closed first
      else if (pop.kind === 'newWs' && pop.src === 'ticket' && id === 'right') it?.view?.()
      else if ((pop.kind === 'tickets' || pop.kind === 'factory') && id === 'right') it?.view?.()
      else if (line && k.sequence === 'A') toggleLine()
      else if (line && k.sequence === 'R') resumeProviders()
      else if (LETTERS.has(pop.kind) && it?.keys?.[id]) it.keys[id]!()
      else if (line && (id === 'tab' || k.sequence === 'v'))
        setPop({ ...pop, fv: nextView(pop.fv), idx: 0, sel: undefined })
      else if (line && k.sequence === '?') setPop({ ...pop, legend: pop.legend ? undefined : true, metrics: undefined })
      else if (line && k.sequence === 'm')
        setPop({ ...pop, metrics: pop.metrics ? undefined : true, legend: undefined })
      else if (pop.kind === 'add' && id === 'backspace' && !pathParts(pop.q).tail && up)
        setPop({ ...pop, q: up, idx: 0, sel: undefined })
      else if (pop.kind === 'add' && (id === 'left' || id === 'right')) {
        const hosts = connectedHosts()
        const host = hosts[(hosts.indexOf(pop.host!) + (id === 'left' ? -1 : 1) + hosts.length) % hosts.length]
        if (host) setPop({ ...pop, host, idx: 0, sel: undefined })
      } else if (id === 'return') {
        if (!it?.keep) setPop(parentOf(pop) ?? null) // back one; a popup the row opens nests under this one
        opener.current = pop
        try {
          it?.run?.()
        } finally {
          opener.current = null
        }
      } else if (fac || LETTERS.has(pop.kind)) return true // no filter here
      else if (id === 'backspace')
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q.slice(0, -1), idx: 0, sel: undefined } : m))
      // Functional: keys typed in one burst arrive before the next render.
      else if (k.sequence.length === 1 && k.sequence >= ' ' && !k.ctrl && !k.meta)
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q + k.sequence, idx: 0, sel: undefined } : m))
      return true
    }
    if (pop.k === 'rename') {
      if (id === 'escape') popBack(pop)
      else if (id === 'return') {
        const { save } = pop
        if (saving.has(save)) return true // a second enter before the host answers
        saving.add(save)
        void run(
          save(pop.q)
            .then(() => setPop((m) => (m === pop ? (pop.up ?? null) : m))) // back; a save that opened another popup keeps it
            .finally(() => saving.delete(save)),
        )
      } else if (pop.picks?.length && (id === 'left' || id === 'right')) {
        const n = pop.picks.length,
          i = pop.picks.indexOf(pop.q)
        setPop({ ...pop, q: pop.picks[(i + (id === 'left' ? n - 1 : 1) + (i < 0 && id === 'left' ? 1 : 0)) % n]! })
      } else if (pop.hide && id === 'backspace') setPop((m) => (m?.k === 'rename' ? { ...m, q: m.q.slice(0, -1) } : m))
      else if (pop.hide && k.sequence.length >= 1 && !/[\x00-\x1f\x7f]/.test(k.sequence) && !k.ctrl && !k.meta)
        setPop((m) => (m?.k === 'rename' ? { ...m, q: m.q + k.sequence } : m)) // typed, or pasted in one burst
      else return false // the input's
      return true
    }
    if (pop.k === 'tasks') {
      if (id === 'escape') popBack(pop)
      else if (id === 'down' || id === 'up' || id === 'j' || id === 'k') {
        const to = taskRows[Math.max(0, Math.min(taskRows.length - 1, taskIdx + (id === 'up' || id === 'k' ? -1 : 1)))]
        if (to) setPop({ ...pop, at: rowId(to) })
      } else if (id === 'return' && taskRows[taskIdx] === 'fold') setPop({ ...pop, ended: !pop.ended })
      else if (id === 'return' && runScript) (setPop(null), setWantScript(runScript), focusOn('scripts'))
      else if (id === 'return' && sel?.task) setPop({ ...pop, open: pop.open === sel.id ? undefined : sel.id })
      else if (id === 'c' && sel && sel.id === pop.open && task && taskOut?.for === taskKey)
        copyOut(taskOut.text.replace(ANSI, ''))
      else if (id === 'x' && cur && sel?.task?.status === 'running') {
        const host = cur.host.name,
          session = cur.session.id,
          x = sel.task.id
        setPop({
          k: 'choose',
          text: t('tasks.stopAsk', { name: sel.task.description }),
          opts: { y: () => call(host, 'session.stopTask', { session, task: x }) },
          at: Date.now(),
          up: pop,
        })
      }
      return true
    }
    const scroll = (id: string, vim = false) =>
      (['up', 'down', 'pageup', 'pagedown'].includes(id) || (vim && (id === 'j' || id === 'k')))
      && (docRef.current?.scrollBy(
        id === 'up' || id === 'k'
          ? -1
          : id === 'down' || id === 'j'
            ? 1
            : (id === 'pageup' ? -1 : 1) * Math.max(1, lines - 8),
      ),
      true)
    // A choice: one letter; enter never confirms.
    if (pop.k === 'choose') {
      if (id === 'escape') (pop.onClose?.(), popBack(pop))
      else if (scrolls(pop) && scroll(id, !(id in pop.opts))) return true
      else if (c) letter(pop, c)
      return true
    }
    // A failed install's log: it scrolls; r runs it hidden again, t the old way (the popups closed first).
    if (pop.k === 'log') {
      const x = installOf(pop.key)
      if (id === 'escape') popBack(pop)
      else if (scroll(id, true)) return true
      else if (x && c === 'r') (setPop(pop.up ?? null), void run(x.retry()))
      else if (x && c === 't') (setPop(null), x.term())
      return true
    }
    const fields = formFields(pop)
    const f = fields[Math.min(pop.focus, fields.length - 1)]!
    if (formPrompt(pop) && slashKey(id)) return true // the menu's keys first, esc too
    // In the message, ↑/↓ move between its lines (the textarea's); tab and shift-tab still change fields.
    if (id === 'escape' || (f.key === 'skip' && id === 'return'))
      (id === 'escape' ? popBack(pop) : setPop(null), pop.ws && (pickWs(pop.ws), focusOn('ws')))
    else if (id === 'tab' || id === 'shift+tab' || ((id === 'up' || id === 'down') && !formPrompt(pop))) {
      const d = id === 'up' || id === 'shift+tab' ? -1 : 1
      setPop({ ...pop, focus: (pop.focus + d + fields.length) % fields.length })
    } else if (f.key === 'skip') return !!c || id === 'm'
    else if (f.shown !== undefined && (id === 'return' || id === 'm'))
      setPop({ k: 'menu', kind: 'models', q: '', idx: 0, back: pop })
    else if (f.choices && (id === 'left' || id === 'right')) {
      const i = f.choices.indexOf(pop.values[f.key] ?? '') + (id === 'left' ? -1 : 1)
      const c = f.choices[(i + f.choices.length) % f.choices.length]!
      // another agent: its default model, until m picks one
      setPop({
        ...pop,
        values: {
          ...pop.values,
          [f.key]: c,
          ...(f.key === 'host' && { workspace: defaultWs(c) }),
          ...(f.key === 'agent' && { model: '', effort: '', fast: '' }),
        },
      })
    } else if (f.choices && id === 'return') void run(submitForm(pop, pop.values))
    else return false
    return true
  }
  return { popKey }
}
export type PopKeys = ReturnType<typeof popKeys>
