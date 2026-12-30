// A workspace's listening ports (hostd's host.ports, the hosts domain's 'ports' load) as both frontends show them:
// the dock's Ports tab, the workspace menu's open items, the TUI's panel.
import { t } from '../../i18n/index.ts'
import type { WorkspaceId, WorkspacePort } from '../../protocol.ts'

export const wsPorts = (all: WorkspacePort[] | null | undefined, ws: WorkspaceId | undefined) =>
  (all ?? []).filter((p) => p.workspace === ws)
// Its link on the host: a server on ::1 alone is not reached on localhost there (ports/loopback.ts forwards it to ::1).
export const portUrl = (p: WorkspacePort) => `http://${p.v6 ? '[::1]' : 'localhost'}:${p.port}`
// Who started it: a script, a chat's agent, else the human (a terminal).
export const portWho = (p: WorkspacePort) =>
  p.script ? t('ports.script', { name: p.script }) : p.session ? t('ports.agent') : t('ports.terminal')
