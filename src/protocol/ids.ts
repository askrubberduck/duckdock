// The one place each id takes its brand without a parse: hostd's minting (db.ts newSessionId, newWorkspaceId,
// newProjectId), the mock's, a client's decode of a key it built itself (host/project), and tests' literals. Every other
// id comes branded: schema/params/params.ts parses it, a row type or a result type carries it. Zod- and node-free: the app
// bundles it.
import type {
  AutomationId,
  HelperId,
  ChannelId,
  GroupId,
  MachineId,
  ProjectId,
  SessionId,
  WorkspaceId,
} from '../protocol.ts'

export const asSessionId = (s: string) => s as SessionId // a fresh id, or one this side stored itself
export const asWorkspaceId = (s: string) => s as WorkspaceId // a fresh id, or one this side stored itself
export const asProjectId = (s: string) => s as ProjectId // a fresh id, or one this side stored itself
export const asChannelId = (s: string) => s as ChannelId // a fresh id, or one this side stored itself
export const asMachineId = (s: string) => s as MachineId // a fresh id (hostd's library.json, the mock's), or a key of a folder's own
export const asGroupId = (s: string) => s as GroupId // a fresh id (hostd's group.put, the mock's), or one this side stored itself
export const asAutomationId = (s: string) => s as AutomationId // a fresh id (a client's new automation), or one this side stored itself
export const asHelperId = (s: string) => s as HelperId // a client's new helper
