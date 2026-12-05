/** @jsxImportSource react */
// Settings › Subchats: the bounds of the subchats that a host's chats start (SpawnSec), and with the Labs' tasks the
// matrix (TasksSec, the host's own layer only). All hosts' form (app) saves a patch of dock.json in place of the host's.
import { spawnUnder } from '../client/spawn.ts'
import { tasksUnder } from '../client/tasks.ts'
import type { Client, HostState } from '../client/types.ts'
import type { DockSettings } from '../protocol.ts'
import { lab } from './models.tsx'
import { useHostSettings } from './settings-host.tsx'
import { Err, Loading } from './settings-kit.tsx'
import { SpawnSec } from './settings-spawn.tsx'
import { TasksSec } from './settings-tasks.tsx'

export function SubchatsPage({
  client,
  h,
  app,
  dock,
}: {
  client: Client
  h: HostState
  app?: (patch: unknown) => Promise<unknown>
  dock?: DockSettings
}) {
  const { v, hs, err, reload, loading } = useHostSettings(client, h)
  const write = (patch: unknown) => (app ? app(patch) : client.call(h.name, 'settings.setHost', { patch }).then(reload))
  return (
    <>
      <Err
        e={err}
        retry={err ? reload : undefined}
      />
      <Loading on={loading} />
      {hs && (
        <SpawnSec
          call={client.call}
          host={h.name}
          own={app ? dock?.spawn : hs.spawn}
          under={spawnUnder([app ? undefined : v?.app?.spawn])}
          write={write}
          base={!!app}
        />
      )}
      {hs && !app && (lab('tasks') || lab('factory')) && (
        <TasksSec
          call={client.call}
          host={h.name}
          own={hs.tasks}
          under={tasksUnder([v?.app?.tasks])}
          write={write}
        />
      )}
    </>
  )
}
