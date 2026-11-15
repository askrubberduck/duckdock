// flock(2) through libc: the kernel drops a dead owner's lock, so there is no stale lock to take over. A lock is an
// open file's: a second open of the file in this process does not share it.
import { dlopen, FFIType } from 'bun:ffi'

const LOCK_EX = 2,
  LOCK_NB = 4 // the same on Linux and macOS
let flock: ((fd: number, op: number) => number) | undefined
// Whether fd now holds the exclusive lock; never waits. Closing fd drops it.
export function lockNow(fd: number) {
  flock ??= dlopen(process.platform === 'linux' ? 'libc.so.6' : 'libc.dylib', {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols.flock
  return flock(fd, LOCK_EX | LOCK_NB) === 0
}
