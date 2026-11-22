// flock(2) through libc: the kernel drops a dead owner's lock, so there is no stale lock to take over. A lock is an
// open file's: a second open of the file in this process does not share it.
import { dlopen, FFIType } from 'bun:ffi'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'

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
// fn under the lock of file, across processes: polled every 50 ms, given up after waitMs with busy's message. The file
// stays: removing a locked file would let a second lock in.
export async function withLock<T>(file: string, waitMs: number, busy: string, fn: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(file), { recursive: true })
  const fd = openSync(file, 'a', 0o600)
  try {
    for (const t0 = Date.now(); !lockNow(fd); await Bun.sleep(50)) if (Date.now() - t0 > waitMs) throw new Error(busy)
    return await fn()
  } finally {
    closeSync(fd) // drops the lock
  }
}
// withLock for a short synchronous fn: the thread sleeps while it waits.
export function withLockSync<T>(file: string, waitMs: number, busy: string, fn: () => T): T {
  mkdirSync(dirname(file), { recursive: true })
  const fd = openSync(file, 'a', 0o600)
  try {
    for (const t0 = Date.now(); !lockNow(fd); Bun.sleepSync(10)) if (Date.now() - t0 > waitMs) throw new Error(busy)
    return fn()
  } finally {
    closeSync(fd)
  }
}
