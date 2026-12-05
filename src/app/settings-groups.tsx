/** @jsxImportSource react */
// Settings › Groups: the host groups on the kits' source (group.list), each one's hosts, kits and variables. A row
// opens to its name and its delete; main is never deleted. A host picks its group on its own page.
import { useState } from 'react'

import { groupName, groupRows } from '../client/kit-look.ts'
import { kitActs, useKitReads } from '../client/kit-reads.ts'
import { t } from '../i18n/index.ts'
import type { GroupId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err, Field, Sec, useSave } from './settings-kit.tsx'
import { useVault } from './settings-vault.tsx'
import { List, ListRow } from './ui/list.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

const names = (xs: string[], mono = false) => (
  <span className={`trunc${mono ? ' mono' : ''}`}>{xs.join(', ') || '—'}</span>
)

export function GroupsPage({ client }: { client: Pick<WsClient, 'call' | 'on'> }) {
  const { lib, groups, group } = useKitReads(client, true)
  const vault = useVault(client)
  const acts = kitActs(client.call)
  const s = useSave()
  const [open, setOpen] = useState<GroupId | null>(null)
  const [draft, setDraft] = useState<string | null>(null) // the open row's name as typed
  const [drop, setDrop] = useState<GroupId | null>(null)
  const put = (id: GroupId, name: string) =>
    s.go(() => client.call(vault.src, 'group.put', { id, name }).then(acts.reread))
  // a group named New group, open to its name
  const add = () =>
    s.go(async () => {
      const { id } = await client.call(vault.src, 'group.put', { name: t('groups.newName') })
      await acts.reread()
      setOpen(id)
      setDraft(null)
    })
  const rows = groups ? groupRows(groups, { group, kits: lib?.kits ?? [], entries: vault.v?.entries ?? [] }) : []
  return (
    <Sec
      id="groups"
      title={t('settings.page.groups')}
      head={
        <>
          <span className="grow" />
          <button
            className="primary"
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
          cols="minmax(120px, 1fr) minmax(120px, 1.2fr) minmax(100px, 1fr) minmax(140px, 1.4fr)"
          head={[t('groups.col.group'), t('kits.col.hosts'), t('settings.page.kits'), t('groups.col.vars')]}
          open={open ?? undefined}
          setOpen={(x) => (setOpen((x as GroupId | undefined) ?? null), setDraft(null))}
        >
          {rows.map((r) => (
            <ListRow
              key={r.id}
              id={r.id}
              name={r.name}
              cells={[r.name, names(r.hosts, true), names(r.kits), names(r.vars, true)]}
              body={
                <div className="ls-acts">
                  <Field
                    label={t('groups.name')}
                    value={draft ?? r.name}
                    set={setDraft}
                  />
                  <button
                    disabled={s.busy || !(draft ?? r.name).trim() || (draft ?? r.name) === r.name}
                    onClick={() => void put(r.id, (draft ?? r.name).trim()).then((ok) => ok && setDraft(null))}
                  >
                    {t('common.save')}
                  </button>
                  <span className="grow" />
                  {r.id !== groups!.main && (
                    <button
                      className="danger"
                      onClick={() => setDrop(r.id)}
                    >
                      {t('kits.removeGo')}
                    </button>
                  )}
                </div>
              }
            />
          ))}
        </List>
      )}
      {groups && <p className="dim small">{t('groups.newHost', { name: groupName(groups, groups.main) })}</p>}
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
