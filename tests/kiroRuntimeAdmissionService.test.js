const admissionService = require('../src/services/relay/kiroRuntimeAdmissionService')

describe('kiroRuntimeAdmissionService', () => {
  beforeEach(() => {
    admissionService.resetStateForTests()
  })

  test('does not wait for the first request on an account and records request counters', async () => {
    let currentNow = Date.parse('2026-04-22T14:00:00.000Z')
    const sleep = jest.fn(async (ms) => {
      currentNow += ms
    })
    const random = jest.fn(() => 0.5)

    const result = await admissionService.waitForTurn('kiro-1', {
      now: () => currentNow,
      sleep,
      random
    })

    expect(sleep).not.toHaveBeenCalled()
    expect(result).toEqual({
      accountId: 'kiro-1',
      waitedMs: 0,
      dailyRequests: 1,
      requestCount: 1,
      lastRequestAt: '2026-04-22T14:00:00.000Z'
    })
  })

  test('waits for the remaining jittered interval before routing the next request on the same account', async () => {
    let currentNow = Date.parse('2026-04-22T14:00:00.000Z')
    const sleep = jest.fn(async (ms) => {
      currentNow += ms
    })
    const random = jest
      .fn()
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.5)

    await admissionService.waitForTurn('kiro-1', {
      now: () => currentNow,
      sleep,
      random
    })

    currentNow += 200

    const result = await admissionService.waitForTurn('kiro-1', {
      now: () => currentNow,
      sleep,
      random
    })

    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(1300)
    expect(result).toEqual({
      accountId: 'kiro-1',
      waitedMs: 1300,
      dailyRequests: 2,
      requestCount: 2,
      lastRequestAt: '2026-04-22T14:00:01.500Z'
    })
  })

  test('keeps pacing state isolated per account and resets daily counters at the next local day', async () => {
    let currentNow = Date.parse('2026-04-22T15:59:59.500Z')
    const sleep = jest.fn(async (ms) => {
      currentNow += ms
    })
    const random = jest.fn(() => 0.5)

    await admissionService.waitForTurn('kiro-a', {
      now: () => currentNow,
      sleep,
      random
    })

    const otherAccount = await admissionService.waitForTurn('kiro-b', {
      now: () => currentNow,
      sleep,
      random
    })
    expect(otherAccount.waitedMs).toBe(0)
    expect(otherAccount.dailyRequests).toBe(1)

    currentNow = Date.parse('2026-04-22T16:00:00.100Z')

    const nextDay = await admissionService.waitForTurn('kiro-a', {
      now: () => currentNow,
      sleep,
      random
    })

    expect(nextDay.dailyRequests).toBe(1)
    expect(nextDay.requestCount).toBe(2)
  })

  test('applies the reference-style normal human delay for an isolated first request', async () => {
    let currentNow = Date.parse('2026-04-22T14:00:00.000Z')
    const sleep = jest.fn(async (ms) => {
      currentNow += ms
    })
    const random = jest.fn().mockReturnValueOnce(0.3).mockReturnValueOnce(0.5)

    const result = await admissionService.maybeApplyHumanLikeDelay({
      now: () => currentNow,
      sleep,
      random
    })

    expect(sleep).toHaveBeenCalledWith(2000)
    expect(result).toEqual({
      applied: true,
      delayMs: 2000,
      bucket: 'normal',
      sinceLastRequestMs: null
    })
  })

  test('uses the short human delay bucket for back-to-back requests', async () => {
    let currentNow = Date.parse('2026-04-22T14:00:00.000Z')
    const sleep = jest.fn(async () => {})
    const random = jest.fn().mockReturnValue(0.5)

    await admissionService.maybeApplyHumanLikeDelay({
      now: () => currentNow,
      sleep,
      random
    })

    currentNow += 200

    const result = await admissionService.maybeApplyHumanLikeDelay({
      now: () => currentNow,
      sleep,
      random
    })

    expect(sleep).toHaveBeenLastCalledWith(125)
    expect(result).toEqual({
      applied: true,
      delayMs: 125,
      bucket: 'short',
      sinceLastRequestMs: 200
    })
  })

  test('selects the long human delay bucket when the probability roll lands in the reference range', async () => {
    let currentNow = Date.parse('2026-04-22T14:00:00.000Z')
    const sleep = jest.fn(async (ms) => {
      currentNow += ms
    })
    const random = jest.fn().mockReturnValueOnce(0.22).mockReturnValueOnce(0.5)

    const result = await admissionService.maybeApplyHumanLikeDelay({
      now: () => currentNow,
      sleep,
      random
    })

    expect(sleep).toHaveBeenCalledWith(7500)
    expect(result).toEqual({
      applied: true,
      delayMs: 7500,
      bucket: 'long',
      sinceLastRequestMs: null
    })
  })
})
