// What the app's screens and dialogs share with main.tsx: the two slots (hooks/use-overlay.ts) and their helpers.
import type { MouseEvent } from 'react'

import type { Put } from '../client/away.ts'
import type { BoardFilter } from '../client/board/board.ts'
import type { Moving } from '../client/hosts/move-project.ts'
import type {
  AgentId,
  AgentKind,
  AutomationId,
  HelperId,
  Workspace,
  WorkspaceId,
  ProjectId,
  PostId,
} from '../protocol.ts'
import type { AddMode } from './dialogs/add-project.tsx'
import type { Enqueue, FactoryView } from './factory/factory.tsx'
import type { SettingsTab } from './settings/settings.tsx'
import type { MenuItems } from './ui/menu.tsx'

// A place in Settings. project: "host/projectId"; sec: a section to scroll to; row: that host's row on Agents opens.
export type SettingsLink = {
  tab: SettingsTab
  host?: string
  project?: string
  agent?: AgentId
  sec?: string
  row?: true
}

// A full screen, or a page in place of the chat.
export type Screen =
  | ({ k: 'settings' } & SettingsLink)
  | { k: 'work'; item?: string } // the Work board (work/work.tsx), or the item with that id (Card.id)
  | { k: 'factory'; pre?: Enqueue; fv?: FactoryView; item?: string } // the Factory (factory/factory.tsx) in its view (default floor); pre: its enqueue form filled in; item: the card open
  | { k: 'foreman'; at?: string } // the foreman's conversation (factory/foreman-page.tsx); at: the question open, its host/project/key
  | { k: 'board'; host: string; project: ProjectId; at?: PostId; view?: BoardFilter; all?: true } // a project's board (board/board.tsx); at: scrolled to, in view (absent: the project stream); all: every project's (board/all.tsx), host and project its post's default
  | { k: 'term'; pane: string } // a terminal in its space (client/spaces.ts shellPane) or a host's command (t<id>) in place of the chat (hosts/host-terms.tsx)
  | { k: 'report' } // the Spend page (report.tsx): every host's spend
  | { k: 'automations'; id?: AutomationId } // the Automations page (automations/automations.tsx); id: the one shown
  | { k: 'bot'; host: string; id: HelperId } // a bot's conversation (bots/page.tsx)
  | { k: 'accounts' } // the Accounts page (agents/accounts.tsx): every host's agent accounts: plans, limits, billing

// Over the screen or the chat, never instead of it: closed, what was under it is there again.
export type Dialog =
  | { k: 'palette'; q: string }
  | { k: 'search'; q: string } // every message hit (palette.tsx AllMatches); esc goes back to the palette
  | { k: 'decisions'; q: string } // the factory's decisions journal (palette.tsx Decisions)
  | { k: 'keys' }
  | { k: 'notices' } // recent notices, newest first
  | {
      k: 'confirm'
      text: string
      act: () => Promise<unknown>
      label?: string
      danger?: false
      alt?: { label: string; act: () => Promise<unknown> } // a second act, beside the first
    }
  | { k: 'host' }
  | { k: 'project'; host: string; q: string; mode: AddMode } // q: the Folder tab's path
  | { k: 'import' }
  | { k: 'labs' } // features in testing (prefs.ts LABS), reached only from the palette
  | { k: 'installLog'; key: string } // a failed hidden install's log (client/installs/installs.ts), by its key
  | { k: 'usage' } // the chat's usage popover
  | { k: 'workspaceTicket'; host: string; ws: Workspace; origin?: string; detach: boolean }
  | { k: 'move'; host: string; what: Moving; to: string }
  | { k: 'snooze'; put: Put } // a typed time for the chats put away (dialogs/snooze.tsx)
  | { k: 'signIn'; host: string; agent: AgentKind; device?: boolean } // a sign-in hostd runs (dialogs/sign-in.tsx)

export type Overlay = Screen | Dialog
export type SetScreen = (s: Screen | null) => void // goes there (null: back to the chat): an open dialog closes
export type LeaveScreen = (when: (s: Screen) => boolean) => void // the screen alone, if it is that one: a dialog stays
export type SetDialog = (d: Dialog | null) => void // the screen under it stays

// A page in place of the chat: a pick in the sidebar leaves it. Settings covers the window and stays.
export const isPage = (s: Screen) => s.k !== 'settings'

// App's own helpers, typed once for the modules it hands them to.
export type OpenSettings = (tab?: SettingsTab, extra?: Omit<SettingsLink, 'tab'>) => void
export type OpenBot = (host: string, id: HelperId) => void
export type OpenForeman = (at?: string) => void
export type AddProject = (host?: string, q?: string) => void
// pick: client/changes.ts diffParams; at: a workspace not shown yet, else the shown one
export type ShowChanges = (path?: string, pick?: string, at?: { host: string; ws: WorkspaceId }) => void
export type MenuOn = (items: () => MenuItems) => {
  onMouseDown: (e: MouseEvent) => false | void
  onContextMenu: (e: MouseEvent) => void
}
// item: the card to open, an item's host/project/key
export type OpenFactory = (fv?: FactoryView | 'settings', pre?: Enqueue, item?: string) => void
