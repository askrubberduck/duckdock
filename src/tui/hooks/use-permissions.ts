import { useEffect, useState } from 'react'

import { dockNone, takeFrom } from '../../client/dock-take.ts'
import { dockRead } from '../../client/prefs.ts'
import {
  dockRulesOf,
  readHostRules,
  reviewerPatch,
  roundsPatch,
  rulePatch,
  setCodexServer,
  type HostRules,
} from '../../client/rules-edit.ts'
import { readSettings } from '../../client/scope.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { GateConfig } from '../../protocol.ts'
import type { PermissionRule } from '../../settings-schema.ts'

// /permissions: every host's rules (dock.json; all, locked while it does not parse, or
// it is none here and a host keeps, or may keep, a copy that a save would replace) and each connected host's
// (readHostRules), read when the view opens or a host connects, and after a save. save writes one rule by name, review the
// reviewer, agentRounds the review rounds; their host '': every host's, by dock.
export function usePermissions({
  call,
  hosts,
  open,
  dock,
}: {
  call: Client['call']
  hosts: HostState[]
  open: boolean
  dock: (patch: unknown) => Promise<unknown>
}) {
  const [rules, setRules] = useState<Record<string, HostRules>>({})
  const [all, setAll] = useState<HostRules | { locked: string }>()
  const load = (h: HostState) =>
    readHostRules(call, h.name, h.projects).then(
      (r) => setRules((m) => ({ ...m, [h.name]: r })),
      () => {},
    )
  const up = hosts.filter((h) => h.connected)
  const loadAll = async () => {
    const d = dockRead()
    if (!('dock' in d)) return setAll({ locked: t('settings.dockBad', d) })
    const apps = dockNone(d)
      ? await Promise.all(
          up.map((h) =>
            readSettings(call, h.name).then(
              (v) => ({ host: h.name, app: v.app }),
              () => ({ host: h.name, failed: true }),
            ),
          ),
        )
      : []
    const keeps = [
      ...takeFrom(d, apps).flatMap((x) => x.hosts),
      ...apps.filter((x) => 'failed' in x).map((x) => x.host),
    ]
    setAll(keeps.length ? { locked: t('settings.dockNone', { host: keeps.join(', ') }) } : dockRulesOf(d.dock))
  }
  useEffect(
    () => void (open && (void loadAll(), up.forEach((h) => void load(h)))),
    [open, up.map((h) => h.name).join()],
  )
  const reread = (host: string) => () => {
    const h = hosts.find((x) => x.name === host)
    return h && load(h)
  }
  const write = (host: string, patch: object) =>
    host
      ? call(host, 'settings.setHost', { patch }).then(reread(host))
      : dock(patch).then(() => Promise.all([loadAll(), ...up.map(load)]))
  const save = (host: string, k: string, r: PermissionRule | null) => write(host, rulePatch(k, r))
  const review = (host: string, c: GateConfig | false | null) => write(host, reviewerPatch(c))
  const codexServer = (host: string, on: boolean) => setCodexServer(call, host, on).then(reread(host))
  const agentRounds = (host: string, n: number | null) => write(host, roundsPatch(n))
  return { rules, all, save, review, codexServer, agentRounds, write }
}
