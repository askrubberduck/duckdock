import type { FactoryLineTalk } from '../protocol.ts'

// Of the talk with the foreman about the line, what the screens show: a day of it.
export const talkNow = (lines: readonly FactoryLineTalk[], now = Date.now()) =>
  lines.filter((x) => x.ts > now - 86_400_000)
