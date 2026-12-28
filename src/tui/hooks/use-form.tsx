import { useRef } from 'react'

import { builtIn, traitsOf } from '../../agents.ts'
import { agentsOf } from '../../client/acp.ts'
import { fromChat, startHandoff } from '../../client/handoff.ts'
import { type HelperRow, spent } from '../../client/helpers.ts'
import { kitProjects, kitSourceName, startKitChat } from '../../client/kit-chat.ts'
import { agentName } from '../../client/look.ts'
import { unavailable } from '../../client/models.ts'
import { notify, run } from '../../client/notices.ts'
import { askSettings, labOn, loadStatus, peekModels, peekStatus } from '../../client/scope.ts'
import { newChat, placeWs, select, key, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, PERMISSIONS, type AgentId, worksIn } from '../../protocol.ts'
import { type Pop, type FormPop, type ChatAt, type HandoffTo, type KitAt } from '../items/pop.ts'
import { wsChoices, NEW, connectedHosts, COMPOSER_KEYS, textRows, wsId, rowOf, findProject } from '../nav.ts'
import { type Field } from '../popup.tsx'
import { C } from '../views.tsx'
import { type Composer } from './use-composer.ts'
import { type Loadout } from './use-loadout.ts'
import { type Nav } from './use-nav.ts'

type FormModel = Pick<Nav, 'at' | 'cur' | 'focusOn' | 'popRef' | 'setFilter' | 'setPop' | 'setWsPick'>
  & Pick<Loadout, 'modelTarget' | 'slotLabel' | 'slots'>
  & Pick<Composer, 'drafts' | 'formRef' | 'formRows' | 'setDraft' | 'setFormRows'> & {
    call: Client['call']
    client: Client
    late: { reslash: () => void }
    helpers: readonly HelperRow[]
  }
// The new-chat and import form: its fields, opening it and sending it.
export function useForm(m: FormModel) {
  const {
    at,
    call,
    client,
    cur,
    drafts,
    focusOn,
    formRef,
    formRows,
    helpers,
    modelTarget,
    popRef,
    setDraft,
    setFilter,
    setFormRows,
    setPop,
    setWsPick,
    slotLabel,
    slots,
  } = m
  const { reslash } = m.late
  const w = at?.w
  // the picked row's workspace; a task's repository: its task, which has the chats
  const defaultWs = (host: string) =>
    wsChoices(host).find((c) => at?.h.name === host && c.id === (w?.parent ?? w?.id))?.label
    ?? wsChoices(host)[0]?.label
    ?? NEW()

  // Who may work where the form's chat runs. A workspace not made yet has no project: a helper of every project alone.
  const helpersAt = (m: FormPop) => {
    if (m.kind !== 'new' || m.handoff || m.kit || !labOn('bots')) return []
    const host = m.place?.host ?? m.values.host ?? '',
      ws = wsChoices(host).find((c) => c.label === m.values.workspace)?.id,
      project =
        m.place?.project ?? state.hosts.find((h) => h.name === host)?.workspaces.find((x) => x.id === ws)?.projectId
    return helpers.filter((r) => r.host === host && !spent(r) && (project ? worksIn(r.x, project) : !r.x.projects))
  }
  const helperOf = (m: FormPop) => helpersAt(m).find((r) => r.x.name === m.values.helper)?.x
  // The new-chat form with its first message focused: the slash menu works there.
  function formPrompt(m: Pop | null): boolean {
    return m?.k === 'form' && m.kind === 'new' && formFields(m)[m.focus]?.key === 'prompt'
  }
  function formFields(m: FormPop): Field[] {
    const host = { key: 'host', label: t('common.host'), choices: connectedHosts() }
    const onHost = m.values.host ?? ''
    if (onHost) askSettings(call, onHost) // names its agents over ACP
    const agents: AgentId[] = m.kind === 'new' ? agentsOf(onHost) : [...AGENTS]
    const agent = {
      key: 'agent',
      label: t('common.agent'),
      choices: agents,
      names: Object.fromEntries(agents.map((a) => [a, agentName(a)])),
    }
    const permission = {
      key: 'permission',
      label: t('common.permission'),
      choices: [t('common.default'), ...PERMISSIONS.map((x) => t(`perm.${x}`))],
    } // default: omitted, hostd decides
    const by = helpersAt(m),
      its = helperOf(m), // its agent, model and permission go with it
      helper = by.length
        ? [{ key: 'helper', label: t('helper.by'), choices: [t('helper.no'), ...by.map((r) => r.x.name)] }]
        : []
    const picked = its?.agent ?? m.values.agent
    const plan =
      picked !== undefined && traitsOf(picked as AgentId).plan
        ? [{ key: 'plan', label: t('chat.plan'), choices: [t('common.default'), t('tui.on'), t('tui.off')] }]
        : [] // as permission
    if (m.kind === 'import') return [host, agent, { key: 'id', label: t('common.sessionId') }, permission]
    const fresh =
      m.values.workspace === NEW()
        ? [
            { key: 'path', label: t('common.path') },
            { key: 'mode', label: t('common.mode'), choices: [t('modal.worktree'), t('modal.folderMode')] },
            { key: 'branch', label: t('common.branch') },
            { key: 'pr', label: t('tui.prField') },
          ]
        : []
    const tg = modelTarget(m)!
    const model = {
      key: 'model',
      label: t('models.model'),
      shown: `${agentName(tg.slot.agent)} · ${slotLabel(tg.host, tg.slot, tg.project)}`,
    }
    // The first message: multi-line, with the composer's keys and slash menu.
    const prompt = {
      key: 'prompt',
      label: t(m.kit ? 'kits.agentField' : 'common.prompt'),
      rows: formRows,
      node: (focused: boolean) => (
        <textarea
          ref={formRef}
          focused={focused}
          initialValue={m.values.prompt ?? ''}
          flexGrow={1}
          wrapMode="char"
          keyBindings={COMPOSER_KEYS}
          onContentChange={formText}
          onCursorChange={reslash}
          onSubmit={() => {
            const f = popRef.current
            if (f?.k === 'form') void run(submitForm(f, { ...f.values, prompt: formRef.current?.plainText ?? '' }))
          }}
          placeholder={focused ? t(m.handoff ? 'ap.planComment' : m.kit ? 'kits.agentWhat' : 'tui.formPromptHint') : ''}
          placeholderColor={C.dim}
          textColor={C.text}
          focusedTextColor={C.text}
        />
      ),
    }
    const skip = m.ws ? [{ key: 'skip', label: t('tui.noChat'), shown: t('tui.noChatHint') }] : []
    // a plan handed off: where is fixed, each shown as its one choice; its chat starts out of plan mode
    if (m.handoff)
      return [
        { key: 'planFrom', label: t('ap.planTitle'), choices: [fromChat(m.handoff.h.title)] },
        { key: 'onHost', label: t('common.host'), choices: [m.handoff.host] },
        { key: 'inWs', label: t('common.workspace'), choices: [m.handoff.label] },
        agent,
        model,
        permission,
        prompt,
      ]
    // the kits' n: the first message says what kit; hostd decides the rest
    if (m.kit)
      return [
        prompt,
        { key: 'project', label: t('kits.agentProject'), choices: m.kit.projects.map((p) => p.label) },
        agent,
        model,
        { key: 'kitNote', label: '', choices: [t('kits.agentWaits')] },
      ]
    // n's place: fixed, shown as its one choice
    if (m.place)
      return [
        { key: 'where', label: t('newChat.where'), choices: [m.place.label] },
        ...helper,
        ...(its ? [] : [agent, model, permission]),
        ...plan,
        prompt,
      ]
    return [
      host,
      {
        key: 'workspace',
        label: t('common.workspace'),
        choices: [...wsChoices(m.values.host ?? '').map((c) => c.label), NEW()],
      },
      ...fresh,
      ...helper,
      ...(its ? [] : [agent, model, permission]),
      ...plan,
      prompt,
      ...skip,
    ]
  }
  function formText() {
    const ta = formRef.current
    if (!ta) return
    setPop((m) => (m?.k === 'form' ? { ...m, values: { ...m.values, prompt: ta.plainText } } : m))
    setFormRows(textRows(ta))
    reslash()
  }

  // made: a workspace just created (T's ticket), preselected; the form can leave it without a chat. place: where n's chat runs,
  // its workspace made first (placeWs); an empty message makes the workspace alone. handoff: a waiting plan's, sent through startHandoff.
  function openForm(
    kind: 'new' | 'import',
    made?: { host: string; id: string },
    prompt?: string,
    place?: ChatAt,
    handoff?: HandoffTo,
    kit?: KitAt,
    helper?: string, // its name
  ) {
    const hosts = connectedHosts()
    const host =
      handoff?.host
      ?? kit?.host
      ?? place?.host
      ?? made?.host
      ?? (at && hosts.includes(at.h.name) ? at.h.name : (hosts[0] ?? ''))
    const ws = made ? (wsChoices(host).find((c) => c.id === made.id)?.label ?? defaultWs(host)) : defaultWs(host)
    // a hand-off's or a kit's agent: the first loadout slot its host can run, as the app's form
    const slot =
      (handoff || kit)
      && (slots?.find(
        (s) =>
          !unavailable(s, host, peekStatus(host), peekModels(host, s.agent, handoff?.project ?? kit?.projects[0]?.id)),
      ) ?? {
        agent: 'claude',
        model: '',
      })
    const values = {
      host,
      workspace: ws,
      agent: slot?.agent ?? cur?.session.agent ?? 'claude',
      ...(slot && { model: slot.model, effort: slot.effort ?? '', fast: slot.fast ? '1' : '' }),
      mode: t('modal.worktree'),
      permission: t('common.default'),
      plan: t('common.default'),
      path: w?.repoPath ?? at?.p.path ?? '',
      ...(prompt && { prompt }),
      ...(place && { where: place.label }),
      helper: helper ?? t('helper.no'),
      ...(kit && { project: kit.projects[0]!.label, kitNote: t('kits.agentWaits') }),
      ...(handoff && { planFrom: fromChat(handoff.h.title), onHost: handoff.host, inWs: handoff.label }),
    }
    setFormRows(1)
    const m: FormPop = {
      k: 'form',
      kind,
      values,
      focus: 0,
      ...(made && { ws: wsId(made.host, made.id) }),
      ...(place && { place }),
      ...(handoff && { handoff }),
      ...(kit && { kit }),
    }
    const up = kit && popRef.current // the kits' list: esc goes back to it
    setPop({ ...m, ...(up && { up }), focus: formFields(m).findIndex((f) => !f.choices && f.shown === undefined) })
  }
  // The kits' n: a chat that makes a kit, in a project on the source (an open one there first).
  async function openKitForm(source: string | null) {
    const host = kitSourceName(source),
      was = popRef.current
    if (source && kitProjects(source)) await loadStatus(call, source).catch(() => {}) // for the form's agent (openForm)
    const on = popRef.current // its query and row may have moved meanwhile
    if (on !== was && !(on?.k === 'menu' && on.kind === 'kits')) return
    const ps = kitProjects(source, at?.h.name === source ? at.p.id : undefined)
    if (!source || !ps) return notify(t('kits.agentOff', { host }), 'error')
    if (!ps.length) return notify(t('kits.agentNoProject', { host }), 'error')
    const label = (p: (typeof ps)[number]) =>
      ps.some((x) => x !== p && x.name === p.name) ? `${p.name} ${p.path}` : p.name
    openForm('new', undefined, undefined, undefined, undefined, {
      host: source,
      projects: ps.map((p) => ({ label: label(p), id: p.id })),
    })
  }
  const handing = useRef(false) // one start at a time: a second would find the plan answered
  const making = useRef(false) // or make the kit twice
  async function submitForm(m: FormPop, values: Record<string, string>) {
    const v = (k: string) => values[k]?.trim() ?? ''
    const helper = helperOf({ ...m, values }),
      agent = helper?.agent ?? (v('agent') as AgentId)
    const perm = PERMISSIONS.find((x) => t(`perm.${x}`) === v('permission')),
      permission = perm && !helper ? { permission: perm } : {}
    // The first message as typed (its spaces and blank lines are the user's); only an empty one is left out.
    const opts = {
      ...(v('prompt') && { prompt: values.prompt! }),
      ...(helper
        ? {
            helper: helper.id,
            ...(helper.model && { model: helper.model }),
            ...(helper.effort && { effort: helper.effort }),
            ...(helper.fast && { fast: true }),
          }
        : {
            ...(v('model') && { model: v('model') }),
            ...(v('effort') && { effort: v('effort') }),
            ...(v('fast') && { fast: true }),
          }),
      ...(traitsOf(agent).plan
        && v('plan') !== t('common.default')
        && v('plan') && { plan: v('plan') === t('tui.on') }),
    }
    let s, warn: string | undefined, edited: boolean | undefined
    if (m.handoff) {
      if (handing.current) return notify(t('ap.handoffStarting'))
      handing.current = true
      const { h, host, workspace } = m.handoff
      const { plan: _, ...chat } = opts
      ;({ s, warn, edited } = await startHandoff(call, h, host, { workspace, agent, ...permission, ...chat }).finally(
        () => (handing.current = false),
      ))
    } else if (m.kit) {
      const to = m.kit.projects.find((p) => p.label === v('project'))
      if (!to) throw new Error(t('tui.pickWs'))
      if (!v('prompt')) throw new Error(t('kits.agentEmpty'))
      if (making.current) return notify(t('kits.agentStarting'))
      making.current = true
      const { prompt: _, plan: __, ...chat } = opts
      s = await startKitChat(call, m.kit.host, to.id, { agent, ...chat }, values.prompt!).finally(
        () => (making.current = false),
      )
    } else if (m.place) {
      const place = m.place,
        { host, project, at } = place
      if (making.current) return notify(t('newWs.making'))
      making.current = true
      const id = await placeWs(call, host, project, at).finally(() => (making.current = false))
      // made: a retry after a failed start reuses it
      if (at.k !== 'workspace')
        setPop((p) =>
          p?.k === 'form' && p.place === place ? { ...p, place: { ...place, at: { k: 'workspace' as const, id } } } : p,
        )
      if (!v('prompt')) {
        // no first message: the workspace alone, as the app's New workspace screen
        if (findProject(host, project)?.layout === 'chats') notify(t('newWs.made'))
        const on = popRef.current
        if (on?.k !== 'form' || on.place?.project !== project) return
        setPop(null)
        setFilter(null)
        setWsPick(wsId(host, id))
        return focusOn('ws')
      }
      s = await call(host, 'session.create', { workspace: id, agent, ...permission, ...opts })
    } else if (m.kind === 'import') {
      if (!v('id')) throw new Error(t('tui.idRequired'))
      s = await call(v('host'), 'session.import', { agent: builtIn(agent), ...permission, agentSessionId: v('id') })
    } else if (v('workspace') === NEW()) {
      if (!v('path')) throw new Error(t('tui.pathRequired'))
      const pr = v('pr').replace(/^#/, '')
      if (pr && !/^[1-9]\d*$/.test(pr)) throw new Error(t('tui.prNumber'))
      s = await newChat(client, v('host'), {
        agent,
        ...permission,
        path: v('path'),
        mode: v('mode') === t('modal.folderMode') ? 'folder' : 'worktree',
        ...(v('branch') && { branch: v('branch') }),
        ...(pr && { pr: Number(pr) }),
        ...opts,
      })
    } else {
      const ws = wsChoices(v('host')).find((c) => c.label === v('workspace'))
      if (!ws) throw new Error(t('tui.pickWs'))
      s = await call(v('host'), 'session.create', { workspace: ws.id, agent, ...permission, ...opts })
    }
    if (edited) {
      const k = key(v('host'), s.id)
      setDraft(k, [drafts.current.get(k), values.prompt].filter(Boolean).join('\n\n'))
      notify(t('ap.handoffEdited'), 'error')
    }
    if (warn) notify(warn, 'error')
    // left with esc while it started: what is open now stays
    const on = popRef.current,
      form = on?.k === 'menu' ? on.back : on
    if (m.handoff && (form?.k !== 'form' || form.handoff !== m.handoff)) return
    if (m.kit && (form?.k !== 'form' || form.kit !== m.kit)) return
    setPop(null)
    setFilter(null)
    setWsPick(rowOf(v('host'), s))
    select(key(v('host'), s.id))
    focusOn('composer')
  }

  return { defaultWs, formPrompt, formFields, openForm, openKitForm, submitForm }
}
export type ChatForm = ReturnType<typeof useForm>
