// This machine's own hostd, for a client. Off (prefs.ts setHostOn): no client starts it. One that started it meanwhile
// stops it held, as the off did.
import { connectHostd, shutdownHeld } from '../../node/bridge.ts'
import { HostError } from '../../protocol.ts'
import { readOff } from '../prefs.ts'

export async function connectLocal() {
  const off = () => {
    if (readOff().includes('local')) throw new HostError('disconnected', 'local is off')
  }
  off()
  const s = await connectHostd()
  try {
    off()
  } catch (e) {
    s.destroy()
    await shutdownHeld()
    throw e
  }
  return s
}
