import { toolName, versionLook } from '../../client/installs/installs.ts'
import { t } from '../../i18n/index.ts'
import type { AcpId, Tool } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item } from './pop.ts'

// A tool's or an agent's row in the host's popups: its version and its install.
export function installRow(
  host: string,
  tool: Tool | AcpId,
  x: { version?: string | null } | null | undefined,
  go: () => unknown,
): Item {
  // The app's Version (client/installs/installs.ts versionLook): ↓ a newer one or missing, a spinner and the target while it
  // runs, a red ! with the error once it failed (enter: its log).
  const v = versionLook(host, tool, x)
  const cur = v.current ?? '—',
    name = toolName(tool)
  if (v.state === 'run')
    return {
      id: `install/${tool}`,
      left: name,
      right: '',
      keep: true,
      lines: [
        [
          [`${name}  `, C.text],
          'spin',
          v.run!.queued
            ? [` ${t('tui.queued', { tool: name })}`, C.dim]
            : v.run!.terminal
              ? [` ${t('tui.terminal', { tool: name })}`, C.dim]
              : [` ${v.run!.up ? (v.next ?? '') : t('tui.installing', { tool: name })}`, C.ok],
        ],
      ],
    }
  if (v.state === 'fail')
    return {
      id: `install/${tool}`,
      left: name,
      right: t('install.showLog'),
      run: v.run!.show,
      lines: [
        [
          [`${name}  ${cur} `, C.text],
          ['!', C.err],
          [`  ${v.error ?? ''}`, C.err],
        ],
      ],
    }
  if (v.state === 'done')
    return {
      id: `install/${tool}`,
      left: name,
      right: '',
      keep: true,
      lines: [
        [
          [`${name}  ${cur} `, C.text],
          ['✓', C.ok],
        ],
      ],
    }
  return {
    id: `install/${tool}`,
    left: name,
    right: '',
    keep: true,
    run: go,
    lines: [
      [
        [`${name}  ${cur} `, C.text],
        ['↓', C.ok],
        [` ${v.state === 'v2' ? 'v2' : (v.next ?? '')}${v.channel ? ` · ${t(`channel.${v.channel}`)}` : ''}`, C.dim],
      ],
    ],
  }
}
