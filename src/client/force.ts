import { isKind } from '../protocol.ts'

// hostd refuses to archive or remove what is busy (an agent mid-turn, a task, a shell, a terminal) unless forced:
// go(false), then ask, whose yes is go(true).
export const unlessBusy = (go: (force: boolean) => Promise<unknown>, ask: (yes: () => Promise<unknown>) => void) =>
  go(false).catch((e: unknown) => {
    if (!isKind(e, 'busy')) throw e
    ask(() => go(true))
  })
