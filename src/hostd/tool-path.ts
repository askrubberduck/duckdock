// Where a host's tool is: the one lookup of host.status, the kits' items and the screens.
import { join } from 'node:path'

import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { installedBrowsers } from '../client/hosts/browser.ts'
import { userHome, which } from '../node/proc.ts'
import type { Tool } from '../protocol.ts'

const adb = (PATH?: string) =>
  which('adb', PATH)
  ?? [process.env.ANDROID_HOME, join(userHome(), 'Android/Sdk'), join(userHome(), 'Library/Android/sdk')]
    .flatMap((d) => (d ? [Bun.which(join(d, 'platform-tools/adb'))] : []))
    .find(Boolean)
  ?? null
// chrome: the browser that a screen starts, by its app on macOS; adb: Android Studio's too.
export const toolPath = (t: Exclude<Tool, 'floorplan'>, PATH?: string): string | null =>
  t === 'chrome'
    ? (installedBrowsers(process.platform, userHome(), PATH === undefined ? process.env : { ...process.env, PATH })[0]
        ?.exe ?? null)
    : t === 'adb'
      ? adb(PATH)
      : which(isAgent(t) ? AGENT_TRAITS[t].exe : t, PATH)
