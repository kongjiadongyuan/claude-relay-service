const { setDetachedInterval } = require('../src/utils/timerHelper')

describe('timerHelper', () => {
  const originalSetInterval = global.setInterval

  afterEach(() => {
    global.setInterval = originalSetInterval
    jest.restoreAllMocks()
  })

  test('unrefs interval handles when the runtime supports it', () => {
    const unref = jest.fn()
    const fakeHandle = { unref }
    global.setInterval = jest.fn(() => fakeHandle)

    const callback = jest.fn()
    const handle = setDetachedInterval(callback, 1000)

    expect(global.setInterval).toHaveBeenCalledWith(callback, 1000)
    expect(unref).toHaveBeenCalledTimes(1)
    expect(handle).toBe(fakeHandle)
  })

  test('does not throw when the interval handle has no unref method', () => {
    const fakeHandle = { id: 'timer' }
    global.setInterval = jest.fn(() => fakeHandle)

    expect(() => setDetachedInterval(() => {}, 1000)).not.toThrow()
    expect(global.setInterval).toHaveBeenCalledTimes(1)
  })
})
