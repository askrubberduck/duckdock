import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import type { CheckStep } from '../client/deploy.ts'
import { kv } from '../client/sshconfig.ts'
import { t } from '../i18n/index.ts'
import { settle } from './factory-harness.tsx'
import { CheckList, checkState, useCheck } from './hostform-check.tsx'
import { formErrors, formOf, HostForm, keyFileError, put, withKey } from './hostform.tsx'

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

test('a field rewrites its own line; comments, unknown keys and their order stay', () => {
  const raw = 'Host box\n  # the gpu box\n  User=me\n  FutureOption on\n  #duckdock bin=/opt/dd'
  expect(put(raw, 'user', 'vk')).toBe(
    'Host box\n  # the gpu box\n  User vk\n  FutureOption on\n  #duckdock bin=/opt/dd',
  )
  expect(put(raw, 'hostname', '10.0.0.2')).toBe(
    'Host box\n  HostName 10.0.0.2\n  # the gpu box\n  User=me\n  FutureOption on\n  #duckdock bin=/opt/dd',
  )
  expect(put(raw, 'user', '')).toBe('Host box\n  # the gpu box\n  FutureOption on\n  #duckdock bin=/opt/dd')
  expect(put('Host box', 'host', '')).toBe('Host ')
  expect(formOf(raw)).toMatchObject({ name: 'box', user: 'me', bin: '/opt/dd' })
  expect(Object.keys(formErrors('Host box\n  HostName h\n  Prot 22'))).toEqual(['raw'])
  expect(Object.keys(formErrors('Host box\n  HostName h\n  Port 70000', { taken: (a) => a === 'box' }))).toEqual([
    'name',
    'port',
  ])
})

// What OpenSSH 10.5 reads (checked with ssh -G): a trailing " # comment" is no part of the value; quotes come off.
test('values as ssh reads them: inline comments and quotes are no error, and an edit keeps the comment', () => {
  const raw = 'Host box # the box\n  HostName "a.b"\n  Port 22 # not 2222'
  expect(formErrors(raw)).toEqual({})
  expect(formOf(raw)).toMatchObject({ name: 'box', host: 'a.b', port: '22' })
  expect(put(raw, 'port', '2200')).toBe('Host box # the box\n  HostName "a.b"\n  Port 2200 # not 2222')
  expect(put(raw, 'host', 'box2')).toBe('Host box2 # the box\n  HostName "a.b"\n  Port 22 # not 2222')
  expect(put('Host box', 'identityfile', '~/.ssh/my key')).toBe('Host box\n  IdentityFile "~/.ssh/my key"')
})

test('a value with # is quoted, and reads back the same', () => {
  const r = put('Host b', 'identityfile', '~/.ssh/key #1')
  expect(r).toBe('Host b\n  IdentityFile "~/.ssh/key #1"')
  expect(kv(r.split('\n')[1]!)!.value).toBe('~/.ssh/key #1')
  expect(put('Host b\n  IdentityFile "~/.ssh/key #1" # mine', 'identityfile', '~/.ssh/k2')).toBe(
    'Host b\n  IdentityFile ~/.ssh/k2 # mine',
  )
})

test("no Name field (Settings › Connection): the Host line's errors show on the raw line, renaming included", () => {
  expect(formErrors('Host a*\n  HostName h', { alias: 'a' })).toEqual({ raw: expect.stringContaining('Line 1') })
  expect(formErrors('Host b\n  HostName h', { alias: 'a' })).toEqual({ raw: expect.stringContaining('Line 1') })
  expect(formErrors('Host a\n  HostName h', { alias: 'a' })).toEqual({})
  expect(Object.keys(formErrors('Host a*\n  HostName h'))).toEqual(['name']) // the dialog: its Name field says it
})

async function render(start: string, alias?: string, more: Partial<Parameters<typeof HostForm>[0]> = {}) {
  let el: ReactNode,
    raw = ''
  function Host() {
    const [r, setR] = useState(start)
    raw = r
    el = HostForm({
      raw: r,
      set: setR,
      aliases: [{ alias: 'x', own: false, added: false, identity: '~/.ssh/x_key' }],
      keys: [
        { path: '~/.ssh/id_ed25519', agent: true },
        { path: '~/.ssh/id_rsa', agent: false },
      ],
      alias,
      expert: true,
      ...more,
    })
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  return {
    settle: () => settle(r),
    find,
    byId: (id: string) => find((e) => e.props.id === id),
    raw: () => raw,
    all: () => all(el),
  }
}

// As settings-form.test: the form's hooks in OpenTUI's test renderer, its tree read without a DOM.
test('HostForm ⇄ raw: a field edits the block, the block fills the fields; other options stay in the block', async () => {
  const f = await render('Host box\n  HostName 10.0.0.2\n  Compression yes')
  const editor = () => f.find((e) => typeof e.props.set === 'function' && 'bad' in e.props)
  await act(async () => f.byId('hf-port').props.onChange({ target: { value: '2222' } }))
  await f.settle()
  expect(f.raw()).toBe('Host box\n  HostName 10.0.0.2\n  Port 2222\n  Compression yes')
  expect(editor().props.raw).toBe(f.raw())
  await act(async () => editor().props.set('Host box\n  HostName 10.0.0.9\n  User vk\n  ForwardAgent yes'))
  await f.settle()
  expect([f.byId('hf-host').props.value, f.byId('hf-user').props.value, f.byId('hf-port').props.value]).toEqual([
    '10.0.0.9',
    'vk',
    '',
  ])
  await act(async () => f.byId('hf-name').props.onChange({ target: { value: 'box2' } }))
  await f.settle()
  expect(f.raw()).toBe('Host box2\n  HostName 10.0.0.9\n  User vk\n  ForwardAgent yes')
})

test('Settings › Connection: the raw editor marks the Host line a rename or a pattern breaks', async () => {
  const f = await render('Host b\n  HostName h', 'a')
  expect(f.find((e) => typeof e.props.set === 'function' && 'bad' in e.props).props.bad).toBe(1)
})

test("picking an identity file drops only the form's own ssh-agent line", async () => {
  const pick = async (start: string) => {
    const f = await render(start, 'b')
    const menu = f.find((e) => typeof e.props.items === 'function')
    await act(async () =>
      menu.props
        .items()
        .find((i: { label?: string }) => i?.label === '~/.ssh/id_rsa')
        .act(),
    )
    await f.settle()
    return f.raw()
  }
  expect(await pick('Host b\n  HostName h\n  IdentityAgent ~/.1password/agent.sock')).toBe(
    'Host b\n  HostName h\n  IdentityFile ~/.ssh/id_rsa\n  IdentityAgent ~/.1password/agent.sock',
  )
  expect(await pick('Host b\n  HostName h\n  IdentityAgent SSH_AUTH_SOCK')).toBe(
    'Host b\n  HostName h\n  IdentityFile ~/.ssh/id_rsa',
  )
})

test("the key menu: the aliases' keys, then ~/.ssh's, those in ssh-agent marked; then the agent itself", async () => {
  const f = await render('Host b\n  HostName h', 'b')
  const items = f.find((e) => typeof e.props.items === 'function').props.items()
  expect(items.map((i: { label: string; hint?: string } | null) => i && [i.label, i.hint])).toEqual([
    ['~/.ssh/x_key', undefined],
    ['~/.ssh/id_ed25519', 'in agent'],
    ['~/.ssh/id_rsa', undefined],
    null,
    ['Use ssh-agent', undefined],
  ])
})

test("useCheck: a check started again (or reset) leaves the older one's late steps out", async () => {
  let state: ReturnType<typeof useCheck> | null = null
  function C() {
    state = useCheck()
    return <text>c</text>
  }
  const r = await testRender(<C />, { width: 4, height: 1 })
  const emitters: ((s: CheckStep) => void)[] = [],
    signals: AbortSignal[] = []
  const go = (step: (s: CheckStep) => void, signal: AbortSignal) => (
    emitters.push(step),
    signals.push(signal),
    new Promise<boolean>(() => {})
  )
  await act(async () => state![1](go, () => {})) // the old check
  await act(async () => state![1](go, () => {})) // the new one
  await act(async () => emitters[1]!({ step: 'resolve', state: 'ok' }))
  await act(async () => emitters[0]!({ step: 'connect', state: 'fail', why: 'stale' })) // the old one's, after
  await settle(r, 10)
  expect(state![0]).toEqual({ resolve: { step: 'resolve', state: 'ok' } })
  expect(signals.map((s) => s.aborted)).toEqual([true, false]) // the old one's ssh cancelled
  await act(async () => state![2]()) // an edit: the new one is moot too
  expect(signals[1]!.aborted).toBe(true)
  await act(async () => state![1](go, () => {}))
  await act(async () => emitters[1]!({ step: 'platform', state: 'ok' }))
  await settle(r, 10)
  expect(state![0]).toEqual({})
  await act(async () => r.renderer.destroy()) // the form gone: its check too
  expect(signals[2]!.aborted).toBe(true)
})

test('an unknown host key: the failed step shows its fingerprint, and Trust passes that key on', async () => {
  const key = 'ED25519 SHA256:yCdFP4PNojaoVS7fdKt4L9pfxm24+IQBrLJN/FOYVf8'
  const trusted: string[] = []
  let el: ReactNode
  function C() {
    const fix = all(
      CheckList({
        c: { resolve: { step: 'resolve', state: 'ok' }, connect: { step: 'connect', state: 'fail', why: 'x', key } },
        alias: 'box',
        term: 'ssh box',
        trust: async (k) => void trusted.push(k),
      }),
    ).find((e) => e.props.x?.key)!
    el = (fix.type as (p: unknown) => ReactNode)(fix.props) // Fix, rendered here for its hooks
    return <text>c</text>
  }
  const r = await testRender(<C />, { width: 4, height: 1 })
  expect(all(el).some((e) => e.type === 'code' && e.props.children === key)).toBe(true)
  await act(async () =>
    all(el)
      .find((e) => e.type === 'button')!
      .props.onClick(),
  )
  expect(trusted).toEqual([key])
  await act(async () => r.renderer.destroy())
})

test('a root login warns at its connect step and offers the pick; another uid does not', () => {
  const ok = (detail: string) =>
    ({
      resolve: { step: 'resolve', state: 'ok' },
      connect: { step: 'connect', state: 'ok', detail, root: detail === '0' },
    }) as const
  const picked: string[] = []
  const props = {
    alias: 'box',
    term: 'ssh box',
    fix: { pick: 'auto' as const, set: (p: string) => void picked.push(p) },
  }
  const warn = all(CheckList({ c: ok('0'), ...props })).find((e) => e.props.fix)!
  expect(warn).toBeTruthy()
  const radios = all((warn.type as (p: unknown) => ReactNode)(warn.props)).filter((e) => e.type === 'input')
  expect(radios.map((e) => e.props.checked)).toEqual([false, true, false])
  radios[2]!.props.onChange()
  expect(picked).toEqual(['bypass'])
  expect(all(CheckList({ c: ok('1000'), ...props })).some((e) => e.props.fix)).toBe(false)
})

// Add host's new key: the menu's last item turns it on; a key picked after it turns it off, and the block keeps that
// key's line, not the new one's IdentitiesOnly.
test('the key menu offers a new key; an existing key picked after it ends it', async () => {
  const on: boolean[] = []
  const f = await render(withKey('Host b\n  HostName h', '~/.ssh/b_ed25519'), undefined, {
    fresh: { on: true, path: '~/.ssh/b_ed25519', set: (v) => void on.push(v) },
  })
  const items = () => f.find((e) => typeof e.props.items === 'function').props.items()
  expect(items().at(-1)).toMatchObject({ label: 'New ed25519 key', hint: '~/.ssh/b_ed25519', checked: true })
  expect(f.byId('hf-key').props.readOnly).toBe(true)
  await act(async () =>
    items()
      .find((i: { label?: string }) => i?.label === '~/.ssh/id_rsa')
      .act(),
  )
  await f.settle()
  expect(on).toEqual([false])
  expect(f.raw()).toContain('IdentityFile ~/.ssh/id_rsa')
  expect(keyFileError('id_rsa', [{ path: '~/.ssh/id_rsa', agent: false }])).toContain('~/.ssh/id_rsa exists')
  expect(keyFileError('a/b', [])).not.toBe('')
})

// The check is done only with its admin step; no admin rights warn under it and never fail it: a host to add needs none.
test('the admin step: the check is ready after it; no rights warn without failing', () => {
  const ok = (step: CheckStep['step'], detail = '') => ({ step, state: 'ok' as const, detail })
  const admin = (a: 'none' | 'pass') => ({ ...ok('admin', a), admin: a })
  const c = { resolve: ok('resolve'), connect: ok('connect', '1000'), platform: ok('platform'), hostd: ok('hostd') }
  expect(checkState(c)).toBe('run')
  expect(checkState({ ...c, admin: admin('none') })).toBe('ok')
  const el = all(CheckList({ c: { ...c, admin: admin('none') }, alias: 'box', term: 'ssh box' }))
  expect(el.some((e) => e.props['data-st'] === 'warn')).toBe(true)
  expect(el.some((e) => e.props.children === t('host.admin.noneHint'))).toBe(true)
  expect(
    all(CheckList({ c: { ...c, admin: admin('pass') }, alias: 'box', term: 'ssh box' })).some(
      (e) => e.props['data-st'] === 'warn',
    ),
  ).toBe(false)
})
