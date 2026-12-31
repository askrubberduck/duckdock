import { groupOf } from '../../protocol.ts'
import type { createAutomationDraft } from '../automation/draft.ts'
import type { Db } from '../db.ts'
import type { createHub } from '../hub/hub.ts'
import type { createKitAgent } from '../kits/agent.ts'
import type { createKitCapture } from '../kits/capture.ts'
import type { createKits } from '../kits/kits.ts'
import type { createKitLibrary } from '../kits/library.ts'
import type { Marketplaces } from '../kits/marketplaces.ts'
import type { Broadcast, Settings } from '../settings/settings.ts'
import type { createVault } from '../settings/vault.ts'
import type { Handlers } from './requests.ts'

type KitsDeps = {
  db: Db
  settings: Settings
  hub: ReturnType<typeof createHub>
  kits: ReturnType<typeof createKits>
  capture: ReturnType<typeof createKitCapture>
  kitAgent: ReturnType<typeof createKitAgent>
  draft: ReturnType<typeof createAutomationDraft>
  library: ReturnType<typeof createKitLibrary>
  vault: ReturnType<typeof createVault>
  markets: Marketplaces
  broadcast: Broadcast
  mcpChanged: <T>(r: T, ...secrets: string[]) => T
  factorySeen: (all?: boolean) => void
}

// Kits, the library and its groups, and the vault.
export function kitsHandlers({
  db,
  settings,
  hub,
  kits,
  capture,
  kitAgent,
  draft,
  library,
  vault,
  markets,
  broadcast,
  mcpChanged,
  factorySeen,
}: KitsDeps) {
  return {
    'kit.agent_list': kitAgent.list,
    'kit.agent_read': kitAgent.read,
    'kit.agent_save': kitAgent.save,
    'automation.agent_draft': draft,
    'kit.list': library.list,
    'kit.get': library.get,
    'kit.put': library.put,
    'kit.assign': library.assign,
    'group.list': () => (library.notWiped(), library.groups()),
    'group.put': library.putGroup,
    'group.delete': library.deleteGroup,
    'kit.remove': library.remove,
    'automation.list': library.automations.list,
    'automation.put': library.automations.put,
    'automation.toggle': library.automations.toggle,
    'automation.delete': library.automations.delete,
    'kit.pending': library.pending,
    'library.state': library.state,
    'library.export': library.export,
    'library.import': library.import,
    'library.wipe': library.wipe,
    'library.wiped': library.wiped,
    'kit.apply': kits.apply,
    'kit.drop': kits.drop,
    'kit.status': () => {
      const group = db.settings('host').group
      return { ...kits.status(), ...(group && { group }) }
    },
    'kit.resolve': kits.resolve,
    'kit.rerun': kits.rerun,
    'kit.answer': kits.answer,
    'kit.capturable': capture.capturable,
    'kit.capture': capture.capture,
    'kit.marketplaces': markets['kit.marketplaces'],
    'kit.marketplace': markets['kit.marketplace'],
    'vault.list': () => (library.notWiped(), vault.list()),
    'vault.set': vault.set,
    'vault.delete': vault.delete,
    'vault.get': vault.get,
    'vault.put': vault.put,
    'vault.secrets': (p) => {
      const moved = settings.secretShare(p)
      // kits: a client waits for the host's copy (client/settings/env-list.ts saveKey)
      if (moved.length) (mcpChanged({}, ...moved), factorySeen(true), broadcast('kits', { library: false }))
      return {}
    },
    'vault.take': (p) => hub.put(p.host, (group) => vault.fileFor(p, groupOf(library.groups(), group))),
    'vault.drop': vault.drop,
    'vault.state': vault.state,
    'vault.keep': vault.keep,
    'kit.log': kits.log,
    'kit.review': library.review,
    'kit.show': library.show,
    'kit.file': library.file,
    'kit.edit': library.edit,
    'kit.approve': library.approve,
  } satisfies Partial<Handlers>
}
