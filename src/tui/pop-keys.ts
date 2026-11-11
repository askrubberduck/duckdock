import { type KeyEvent } from '@opentui/core'

import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type AddProject } from './hooks/use-add-project.ts'
import { type Composer } from './hooks/use-composer.ts'
import { type ChatForm } from './hooks/use-form.tsx'
import { type Nav } from './hooks/use-nav.ts'
import { type Prompts } from './hooks/use-prompts.ts'
import { type Running } from './hooks/use-running.ts'
import { type Scripts } from './hooks/use-scripts.ts'
import { type Slash } from './hooks/use-slash.ts'
import { type Pop, type Item } from './items/pop.ts'
import { latin, CONFIRM_DELAY, ESC_AGAIN, selAt, parentDir, pathParts } from './keys.ts'
import { run, parentOf, connectedHosts, scrolls } from './nav.ts'

type PopKeysModel = Pick<Nav, 'cur' | 'docRef' | 'focusOn' | 'mode' | 'opener' | 'pickWs' | 'popRef' | 'setPop'>
  & Pick<Composer, 'compose'>
  & Pick<Prompts, 'approveKey'>
  & Pick<AddProject, 'addProject' | 'listed'>
  & Pick<Running, 'details' | 'runScript' | 'task'>
  & Pick<Scripts, 'setWantScript'>
  & Pick<ChatForm, 'defaultWs' | 'formFields' | 'formPrompt' | 'submitForm'>
  & Pick<Slash, 'slashKey'> & {
    call: Client['call']
    toggleLine: () => unknown // /factory's A: the line halted, or resumed when stopped
    resumeProviders: () => unknown // /factory's R: its out providers back
    lines: number
    menuItems: (m: Extract<Pop, { k: 'menu' }>) => Item[]
  }
// An open popup's keys: a menu's, a rename's, the tasks', a choice's letter and the form's; esc goes back.
export function popKeys(m: PopKeysModel) {
  const {
    addProject,
    approveKey,
    call,
    compose,
    cur,
    defaultWs,
    details,
    docRef,
    focusOn,
    formFields,
    formPrompt,
    lines,
    resumeProviders,
    toggleLine,
    listed,
    menuItems,
    mode,
    opener,
    pickWs,
    popRef,
    runScript,
    setPop,
    setWantScript,
    slashKey,
    submitForm,
    task,
  } = m
  // A choice's letter picks it (CONFIRM_DELAY after it opened; earlier it is ignored); anything else cancels. A
  // letter other than n that cancels, the choice opened by a letter, means the user was typing: both go to the
  // composer, so a slow "deploy" in the workspaces list is a message, not "eploy". A pick's promise fails as a notice.
  function letter(pop: Extract<Pop, { k: 'choose' }>, c: string) {
    const pick = pop.opts[latin(c)]
    if (pick && Date.now() - pop.at < CONFIRM_DELAY) return
    if (!pick) {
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
      const r = pop.kind === 'add' ? listed(pop) : undefined,
        up = r && parentDir(r.path, r.home)
      // /factory: its letters are its keys (no filter typed here): j/k move, enter inspects a ticket's row
      const fac = pop.kind === 'factory',
        dir = id === 'down' || (fac && k.sequence === 'j') ? 1 : id === 'up' || (fac && k.sequence === 'k') ? -1 : 0
      if (id === 'escape')
        pop.hostP || pop.legend
          ? setPop({ ...pop, hostP: undefined, legend: undefined })
          : pop.insp && it?.insp
            ? setPop({ ...pop, insp: undefined })
            : popBack(pop) // one shown: it closes
      else if (k.shift && it?.shift && (id === 'down' || id === 'up')) it.shift(id === 'up' ? -1 : 1)
      else if (dir) {
        const idx = Math.max(0, Math.min(items.length - 1, at + dir))
        setPop({ ...pop, idx, sel: items[idx]?.id })
      } else if (pop.kind === 'add' && id === 'return') it ? it.run?.() : listed(pop) && addProject(pop) // a typed path nothing matched
      else if ((pop.kind === 'add' || pop.kind === 'tickets') && id === 'tab') it?.add?.()
      else if ((pop.kind === 'tickets' || pop.kind === 'factory') && id === 'right') it?.view?.()
      else if (pop.kind === 'facSettings' && id === 'tab') {
        const idx = items.findIndex((x, n) => n > at && x.id?.startsWith('group/'))
        if (idx >= 0) setPop({ ...pop, idx, sel: items[idx]!.id })
      } else if (pop.kind === 'views' && k.sequence === 'R') (setPop(pop.back ?? null), it?.add?.())
      else if (fac && k.sequence === 'A') toggleLine()
      else if (fac && k.sequence === 'R') resumeProviders()
      // a ticket's row: enter its inspector, enter again its actions (the row's choice)
      else if (fac && id === 'return' && it?.insp && !pop.insp)
        setPop({ ...pop, insp: true, hostP: undefined, legend: undefined, sel: it.id })
      else if (fac && k.sequence === 'i')
        // the selected row's inspector (an item's row: its id the one it follows), and back
        (pop.insp || it?.insp)
          && setPop({ ...pop, insp: pop.insp ? undefined : true, hostP: undefined, legend: undefined, sel: it?.id })
      else if (fac && k.sequence === 'H') {
        // the selected row's host's panel (a row's id starts with its host), else the first host's; and back
        const row = it?.id?.split('/')[0],
          host = row && connectedHosts().includes(row) ? row : connectedHosts()[0] // a section's row: the first's
        if (pop.hostP || host)
          setPop({ ...pop, hostP: pop.hostP ? undefined : host, insp: undefined, legend: undefined })
      } else if (fac && k.sequence === 'L')
        // the legend, and back
        setPop({ ...pop, legend: pop.legend ? undefined : true, insp: undefined, hostP: undefined })
      else if (pop.kind === 'add' && id === 'backspace' && !pathParts(pop.q).tail && up)
        setPop({ ...pop, q: up, idx: 0, sel: undefined })
      else if (pop.kind === 'add' && (id === 'left' || id === 'right')) {
        const hosts = connectedHosts()
        const host = hosts[(hosts.indexOf(pop.host!) + (id === 'left' ? -1 : 1) + hosts.length) % hosts.length]
        if (host) setPop({ ...pop, host, idx: 0, sel: undefined })
      } else if (id === 'return') {
        if (!it?.keep) setPop(pop.back ?? null)
        opener.current = pop
        try {
          it?.run?.()
        } finally {
          opener.current = null
        }
      } else if (fac) return true // no filter here
      else if (id === 'backspace')
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q.slice(0, -1), idx: 0, sel: undefined, insp: undefined } : m))
      // Functional: keys typed in one burst arrive before the next render.
      else if (k.sequence.length === 1 && k.sequence >= ' ' && !k.ctrl && !k.meta)
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q + k.sequence, idx: 0, sel: undefined, insp: undefined } : m))
      return true
    }
    if (pop.k === 'rename') {
      if (id === 'escape') popBack(pop)
      else if (id === 'return') void run(pop.save(pop.q).then(() => setPop((m) => (m === pop ? (pop.up ?? null) : m)))) // back; a save that opened another popup keeps it
      else return false // the input's
      return true
    }
    if (pop.k === 'tasks') {
      if (id === 'escape') popBack(pop)
      else if (id === 'down' || id === 'up' || id === 'j' || id === 'k')
        setPop({
          ...pop,
          idx: Math.max(0, Math.min(details.length - 1, pop.idx + (id === 'up' || id === 'k' ? -1 : 1))),
        })
      else if (id === 'return' && runScript) (setPop(null), setWantScript(runScript), focusOn('scripts'))
      else if (id === 'x' && cur && task?.status === 'running') {
        const host = cur.host.name,
          session = cur.session.id,
          x = task.id
        setPop({
          k: 'choose',
          text: t('tasks.stopAsk', { name: task.description }),
          opts: { y: () => call(host, 'session.stopTask', { session, task: x }) },
          at: Date.now(),
          up: pop,
        })
      }
      return true
    }
    // A choice: one letter; enter never confirms.
    if (pop.k === 'choose') {
      if (id === 'escape') popBack(pop)
      else if (scrolls(pop) && ['up', 'down', 'pageup', 'pagedown'].includes(id))
        docRef.current?.scrollBy(
          id === 'up' ? -1 : id === 'down' ? 1 : (id === 'pageup' ? -1 : 1) * Math.max(1, lines - 8),
        )
      else if (c) letter(pop, c)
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
