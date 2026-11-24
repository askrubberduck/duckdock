import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { newChat, select, key, startChat } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, PERMISSIONS, type AgentKind } from '../../protocol.ts'
import { type Pop, type FormPop, type ChatAt } from '../items/pop.ts'
import { wsChoices, NEW, connectedHosts, COMPOSER_KEYS, run, textRows, wsId, rowOf } from '../nav.ts'
import { type Field } from '../popup.tsx'
import { C } from '../views.tsx'
import { type Composer } from './use-composer.ts'
import { type Loadout } from './use-loadout.ts'
import { type Nav } from './use-nav.ts'

type FormModel = Pick<Nav, 'at' | 'cur' | 'focusOn' | 'popRef' | 'setFilter' | 'setPop' | 'setWsPick'>
  & Pick<Loadout, 'modelTarget' | 'slotLabel'>
  & Pick<Composer, 'formRef' | 'formRows' | 'setFormRows'> & {
    call: Client['call']
    client: Client
    late: { reslash: () => void }
  }
// The new-chat and import form: its fields, opening it and sending it.
export function useForm(m: FormModel) {
  const {
    at,
    call,
    client,
    cur,
    focusOn,
    formRef,
    formRows,
    modelTarget,
    popRef,
    setFilter,
    setFormRows,
    setPop,
    setWsPick,
    slotLabel,
  } = m
  const { reslash } = m.late
  const w = at?.w
  const defaultWs = (host: string) =>
    wsChoices(host).find((c) => at?.h.name === host && c.id === w?.id)?.label ?? wsChoices(host)[0]?.label ?? NEW()

  // The new-chat form with its first message focused: the slash menu works there.
  function formPrompt(m: Pop | null): boolean {
    return m?.k === 'form' && m.kind === 'new' && formFields(m)[m.focus]?.key === 'prompt'
  }
  function formFields(m: FormPop): Field[] {
    const host = { key: 'host', label: t('common.host'), choices: connectedHosts() }
    const agent = { key: 'agent', label: t('common.agent'), choices: [...AGENTS] }
    const permission = {
      key: 'permission',
      label: t('common.permission'),
      choices: [t('common.default'), ...PERMISSIONS.map((x) => t(`perm.${x}`))],
    } // default: omitted, hostd decides
    const picked = m.values.agent
    const plan =
      picked !== undefined && isAgent(picked) && AGENT_TRAITS[picked].plan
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
      shown: `${tg.slot.agent} · ${slotLabel(tg.host, tg.slot, tg.project)}`,
    }
    // The first message: multi-line, with the composer's keys and slash menu.
    const prompt = {
      key: 'prompt',
      label: t('common.prompt'),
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
          placeholder={focused ? t('tui.formPromptHint') : ''}
          placeholderColor={C.dim}
          textColor={C.text}
          focusedTextColor={C.text}
        />
      ),
    }
    const skip = m.ws ? [{ key: 'skip', label: t('tui.noChat'), shown: t('tui.noChatHint') }] : []
    // n's place (the chats layout): fixed, shown as its one choice
    if (m.place)
      return [
        { key: 'where', label: t('newChat.where'), choices: [m.place.label] },
        agent,
        model,
        permission,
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
      agent,
      model,
      permission,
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

  // made: a workspace just created (n), preselected; the form can leave it without a chat. place: where n's chat runs
  // (the chats layout), sent through startChat.
  function openForm(kind: 'new' | 'import', made?: { host: string; id: string }, prompt?: string, place?: ChatAt) {
    const hosts = connectedHosts()
    const host = place?.host ?? made?.host ?? (at && hosts.includes(at.h.name) ? at.h.name : (hosts[0] ?? ''))
    const ws = made ? (wsChoices(host).find((c) => c.id === made.id)?.label ?? defaultWs(host)) : defaultWs(host)
    const values = {
      host,
      workspace: ws,
      agent: cur?.session.agent ?? 'claude',
      mode: t('modal.worktree'),
      permission: t('common.default'),
      plan: t('common.default'),
      path: w?.repoPath ?? at?.p.path ?? '',
      ...(prompt && { prompt }),
      ...(place && { where: place.label }),
    }
    setFormRows(1)
    const m: FormPop = {
      k: 'form',
      kind,
      values,
      focus: 0,
      ...(made && { ws: wsId(made.host, made.id) }),
      ...(place && { place }),
    }
    setPop({ ...m, focus: formFields(m).findIndex((f) => !f.choices && f.shown === undefined) })
  }
  async function submitForm(m: FormPop, values: Record<string, string>) {
    const v = (k: string) => values[k]?.trim() ?? ''
    const agent = v('agent') as AgentKind
    const perm = PERMISSIONS.find((x) => t(`perm.${x}`) === v('permission')),
      permission = perm ? { permission: perm } : {}
    // The first message as typed (its spaces and blank lines are the user's); only an empty one is left out.
    // the agent options picked in the models menu, kept as opt:<id> values
    const options = Object.fromEntries(
      Object.entries(values).flatMap(([k, x]) => (k.startsWith('opt:') && x ? [[k.slice(4), x]] : [])),
    )
    const opts = {
      ...(v('prompt') && { prompt: values.prompt! }),
      ...(v('model') && { model: v('model') }),
      ...(v('effort') && { effort: v('effort') }),
      ...(v('fast') && { fast: true }),
      ...(Object.keys(options).length && { options }),
      ...(AGENT_TRAITS[agent].plan
        && v('plan') !== t('common.default')
        && v('plan') && { plan: v('plan') === t('tui.on') }),
    }
    let s
    if (m.place) s = await startChat(call, m.place.host, m.place.project, m.place.at, { agent, ...permission, ...opts })
    else if (m.kind === 'import') {
      if (!v('id')) throw new Error(t('tui.idRequired'))
      s = await call(v('host'), 'session.import', { agent, ...permission, agentSessionId: v('id') })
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
    setPop(null)
    setFilter(null)
    setWsPick(rowOf(v('host'), s))
    select(key(v('host'), s.id))
    focusOn('composer')
  }

  return { defaultWs, formPrompt, formFields, openForm, submitForm }
}
export type ChatForm = ReturnType<typeof useForm>
