/** @jsxImportSource react */
// Settings › Groups: the host groups on the kits' source (group.list), each one's hosts, kits, folders and variables. A row
// opens to where the group is assembled: its name (saved by itself), its hosts (a click moves one here, as the host's
// own page does; one off line moves once it connects, followMoves), its kits (kit.assign, as the Kits page does), its
// folders (settings-folders.tsx), its variables (a count, edited on Environment) and its delete; main is never deleted.
import { useContext, useState } from 'react'

import { useFolders } from '../client/folders.ts'
import { groupName, groupRows, toggleGroup } from '../client/kit-look.ts'
import { cancelMove, kitActs, queueMove, setHostGroup, useHostMoves, useKitReads } from '../client/kit-reads.ts'
import { hostLook } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import { type GroupId, onGroup } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { GroupFolders } from './settings-folders.tsx'
import { AutoField, Ctx, Err, Row, Sec, useSave } from './settings-kit.tsx'
import { useVault } from './settings-vault.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Select, Toggles } from './ui/menu.tsx'
import { Checkbox, ConfirmDialog } from './ui/ui.tsx'

const names = (xs: string[], mono = false) =>
  xs.length ? <span className={`trunc${mono ? ' mono' : ''}`}>{xs.join(', ')}</span> : '—'

export function GroupsPage({ client, toEnv }: { client: Pick<WsClient, 'call' | 'on'>; toEnv: () => void }) {
  const { lib, groups, group } = useKitReads(client, true)
  const vault = useVault(client)
  const acts = kitActs(client.call)
  const moves = useHostMoves()
  const folders = useFolders()
  const s = useSave()
  const c = useContext(Ctx)
  const [open, setOpen] = useState<GroupId | null>(null)
  const [drop, setDrop] = useState<GroupId | null>(null)
  const [blank, setBlank] = useState(0) // a name cleared: its field again, showing the group's name
  const [ticked, setSel] = useState<string[]>([]) // the hosts ticked in the hosts table, for a move of them all
  const sel = ticked.filter((x) => state.hosts.some((h) => h.name === x)) // a removed host drops out
  const put = (id: GroupId, name: string) =>
    name
      ? s.go(() => client.call(vault.src, 'group.put', { id, name }).then(acts.reread))
      : (setBlank((n) => n + 1), Promise.resolve(true))
  // a group named New group, open to its name
  const add = () =>
    s.go(async () => {
      const { id } = await client.call(vault.src, 'group.put', { name: t('groups.newName') })
      await acts.reread()
      setOpen(id)
    })
  // A host into group id: at once while it is connected; else its move waits (a click on it again cancels it). Its own
  // group's chip does nothing: a host is in one group.
  const moveHost = (h: string, id: GroupId) => {
    if (state.hosts.find((x) => x.name === h)?.connected)
      return void (group[h] !== id && s.go(() => setHostGroup(client.call, h, id)))
    if (moves[h]?.to === id) return cancelMove(h)
    if (group[h] !== id) queueMove(h, id, group[h])
  }
  const kits = lib?.kits ?? []
  const rows = groups ? groupRows(groups, { group, kits, entries: vault.v?.entries ?? [] }) : []
  return (
    <Sec
      id="groups"
      title={t('settings.page.groups')}
      head={
        <>
          <span className="grow" />
          <button
            className="btn solid sm"
            disabled={!groups || s.busy}
            onClick={() => void add()}
          >
            {t('groups.new')}
          </button>
        </>
      }
    >
      <Err e={s.err} />
      {!!rows.length && (
        <List
          label={t('settings.page.groups')}
          cols={`minmax(120px, 1fr) minmax(120px, 1.2fr) ${folders ? 'minmax(100px, 1fr) ' : ''}minmax(100px, 1fr) minmax(140px, 1.4fr)`}
          head={[
            t('groups.col.group'),
            t('kits.col.hosts'),
            t('settings.page.kits'),
            ...(folders ? [t('folders.col')] : []),
            t('groups.col.vars'),
          ]}
          open={open ?? undefined}
          setOpen={(x) => c.guard(() => setOpen((x as GroupId | undefined) ?? null))}
        >
          {rows.map((r) => (
            <ListRow
              key={r.id}
              id={r.id}
              name={r.name}
              cells={[
                r.name,
                names(r.hosts, true),
                names(r.kits),
                ...(folders ? [names(r.folders, true)] : []),
                names(r.vars, true),
              ]}
              body={
                <>
                  <AutoField
                    key={blank}
                    label={t('groups.name')}
                    value={r.name}
                    save={(v) => put(r.id, v)}
                    name="group-name"
                  />
                  <Row
                    id="group-hosts"
                    title={t('kits.col.hosts')}
                    desc={t('groups.hostsHint')}
                  >
                    <Toggles
                      label={t('kits.col.hosts')}
                      on={state.hosts.map((h) => h.name).filter((h) => group[h] === r.id)}
                      onChange={(h) => moveHost(h, r.id)}
                      options={state.hosts.map((h) => {
                        const wait = !h.connected && moves[h.name]?.to === r.id
                        return {
                          value: h.name,
                          label: h.name,
                          off: !h.connected,
                          wait,
                          title: wait
                            ? t('groups.moveWaits', { host: h.name })
                            : h.connected
                              ? undefined
                              : t('groups.hostOff', { host: h.name }),
                        }
                      })}
                    />
                  </Row>
                  <Row
                    id="group-kits"
                    title={t('settings.page.kits')}
                    desc={t('groups.kitsHint')}
                  >
                    <Toggles
                      label={t('settings.page.kits')}
                      disabled={s.busy} // a second pick reads the first one's groups
                      on={kits.filter((k) => onGroup(k.groups, r.id)).map((k) => k.name)}
                      onChange={(name) =>
                        void s.go(() => acts.assign(name, toggleGroup(kits.find((k) => k.name === name)!.groups, r.id)))
                      }
                      options={kits.map((k) => ({ value: k.name, label: k.title ?? k.name }))}
                    />
                  </Row>
                  {folders && (
                    <GroupFolders
                      client={client}
                      id={r.id}
                      folders={folders}
                    />
                  )}
                  <Row
                    id="group-vars"
                    title={t('groups.col.vars')}
                    desc={tn('groups.varsCount', r.vars.length)}
                  >
                    <button
                      className="btn ghost sm"
                      onClick={toEnv}
                    >
                      {t('groups.toEnv')}
                    </button>
                  </Row>
                  {r.id !== groups!.main && (
                    <div className="ls-acts">
                      <span className="grow" />
                      <button
                        className="btn danger sm"
                        onClick={() => setDrop(r.id)}
                      >
                        {t('kits.removeGo')}
                      </button>
                    </div>
                  )}
                </>
              }
            />
          ))}
        </List>
      )}
      {folders && <ListStatus {...folders.center} />}
      {groups && <span className="xs muted">{t('groups.newHost', { name: groupName(groups, groups.main) })}</span>}
      {groups && state.hosts.length > 1 && (
        <>
          <table className="table group-hosts">
            <thead>
              <tr>
                <th>
                  <Checkbox
                    aria-label={t('groups.selectAll')}
                    checked={sel.length === state.hosts.length}
                    mixed={sel.length > 0 && sel.length < state.hosts.length}
                    onChange={(e) => setSel(e.target.checked ? state.hosts.map((h) => h.name) : [])}
                  />
                </th>
                <th>{t('agents.col.host')}</th>
                <th>{t('groups.col.group')}</th>
                <th>{t('agents.col.status')}</th>
              </tr>
            </thead>
            <tbody>
              {state.hosts.map((h) => {
                const look = hostLook(h),
                  wait = moves[h.name]
                return (
                  <tr key={h.name}>
                    <td>
                      <input
                        type="checkbox"
                        className="cb"
                        aria-label={h.name}
                        checked={sel.includes(h.name)}
                        onChange={(e) =>
                          setSel((xs) => (e.target.checked ? [...xs, h.name] : xs.filter((x) => x !== h.name)))
                        }
                      />
                    </td>
                    <td className={`mono${h.connected ? '' : ' muted'}`}>
                      <b>{h.name}</b>
                    </td>
                    <td>
                      {group[h.name] ? groupName(groups, group[h.name]!) : '—'}
                      {wait && <span className="meta"> → {groupName(groups, wait.to)}</span>}
                    </td>
                    <td className="xs">
                      <ListStatus
                        role={look.role}
                        word={h.connected ? look.word : look.down}
                        hollow={!h.connected}
                        pulse={look.pulse}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {sel.length > 0 && (
            <div className="bulk-bar">
              <span className="xs">
                <b>{tn('groups.selected', sel.length)}</b>
              </span>
              <Select<GroupId | ''>
                label={t('groups.assign')}
                value=""
                options={[
                  { value: '', label: t('groups.assign') },
                  ...groupRows(groups, { group, kits, entries: [] }).map((g) => ({ value: g.id, label: g.name })),
                ]}
                // a host already on its way there keeps its move (moveHost would cancel it)
                onChange={(id) => id && (sel.forEach((h) => moves[h]?.to !== id && moveHost(h, id)), setSel([]))}
              />
            </div>
          )}
        </>
      )}
      {drop && groups && (
        <ConfirmDialog
          text={t('groups.deleteAsk', { name: groupName(groups, drop), main: groupName(groups, groups.main) })}
          close={() => setDrop(null)}
          act={() =>
            s.go(() => client.call(vault.src, 'group.delete', { id: drop }).then(() => (setOpen(null), acts.reread())))
          }
        />
      )}
    </Sec>
  )
}
