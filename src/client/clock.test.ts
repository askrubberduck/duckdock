import { expect, jest, test } from 'bun:test'

import { onTick } from './clock.ts'

test('one 150 ms interval serves all clocks and stops after the last clock leaves', () => {
  jest.useFakeTimers()
  try {
    const first = jest.fn(),
      second = jest.fn()
    const offFirst = onTick(first)
    jest.advanceTimersByTime(50)
    const offSecond = onTick(second)
    jest.advanceTimersByTime(99)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    offFirst()
    jest.advanceTimersByTime(150)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
    offSecond()
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    jest.useRealTimers()
  }
})
