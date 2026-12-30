// Whether the human works at this computer: serve --remote holds its pushes while they do (serve/remote/push.ts). serve and the
// TUI tell every host (host.here). On a Mac the system says it, whatever app is in front (the human, 2026-12-23);
// elsewhere the input in duckdock's own window does.
import { Duration } from '../lib/time.ts'
import type { Client } from './types.ts'

const HERE = { lookMs: 15_000, idleMs: 5 * Duration.Minute }

const ioreg = (...args: string[]) =>
  new Response(Bun.spawn(['/usr/sbin/ioreg', ...args], { stdout: 'pipe', stderr: 'ignore' }).stdout).text()
// ms since the last input on this Mac; Infinity: locked, or not told (a push too many beats one lost).
async function macIdle(read = ioreg) {
  try {
    const [root, hid] = await Promise.all([read('-n', 'Root', '-d1'), read('-c', 'IOHIDSystem', '-rd1')])
    if (/"(?:IOConsoleLocked|CGSSessionScreenIsLocked)"\s*=\s*Yes/.test(root)) return Infinity
    return Number(/"HIDIdleTime"\s*=\s*(\d+)/.exec(hid)?.[1] ?? Infinity) / 1e6
  } catch {
    return Infinity
  }
}

// input, left: duckdock's window got input or lost the focus; a Mac does not need them.
export function tellHere(
  client: Pick<Client, 'hosts' | 'on' | 'call'>,
  every: (ms: number, f: () => unknown) => unknown,
  systemIdle = process.platform === 'darwin' ? macIdle : undefined,
) {
  let here = false,
    last = -Infinity
  const tell = (host?: string) => {
    for (const h of client.hosts())
      if (h.connected && (!host || h.name === host)) void client.call(h.name, 'host.here', { on: here }).catch(() => {})
  }
  const set = (on: boolean) => void (on !== here && ((here = on), tell()))
  const look = async () => set((systemIdle ? await systemIdle() : Date.now() - last) < HERE.idleMs)
  every(HERE.lookMs, look)
  void look()
  const off = client.on((u) => void (u.type === 'hosts' && !u.change && here && tell(u.host)))
  const at = (ms: number) => {
    if (systemIdle) return
    last = ms
    void look()
  }
  return { input: () => at(Date.now()), left: () => at(-Infinity), off }
}
