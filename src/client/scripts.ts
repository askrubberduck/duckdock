// A workspace's run scripts (script.list), one copy for the app and the TUI in the hosts domain (scripts/<workspace>).
// Each reader reads it again on its own cues; all of them show the last answer.
import type { WorkspaceId } from '../protocol.ts'
import { readHost, readKey, scope, useDomainValue } from './scope.ts'
import type { Client } from './types.ts'

export const readScripts = (call: Client['call'], host: string, ws: WorkspaceId) =>
  readHost(call, host, 'scripts', { ws })
export const peekScripts = (host: string, ws: WorkspaceId) =>
  scope.read('hosts').by[host]?.reads[readKey('scripts', { ws })]
export const useScriptList = (host: string | undefined, ws: WorkspaceId | undefined) =>
  useDomainValue('hosts', (s) => (host && ws ? s.by[host]?.reads[readKey('scripts', { ws })] : undefined))
