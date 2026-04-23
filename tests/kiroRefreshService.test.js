jest.useFakeTimers()

jest.mock('../src/services/account/kiroAccountService', () => ({
  reconcileAllAccountStates: jest.fn(),
  refreshAccountIfNeeded: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  success: jest.fn()
}))

const kiroAccountService = require('../src/services/account/kiroAccountService')
const logger = require('../src/utils/logger')
const kiroRefreshService = require('../src/services/account/kiroRefreshService')

describe('kiroRefreshService', () => {
  beforeEach(() => {
    jest.setSystemTime(new Date('2026-04-16T12:00:00.000Z'))
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  afterAll(() => {
    jest.useRealTimers()
  })

  test('runs reconciliation before refreshing accounts in the lead window', async () => {
    kiroAccountService.reconcileAllAccountStates.mockResolvedValue([
      {
        id: 'kiro-1',
        isActive: true,
        schedulable: true,
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:20:00.000Z'
      },
      {
        id: 'kiro-created',
        isActive: true,
        schedulable: false,
        status: 'created',
        tokenExpiresAt: '2026-04-16T12:19:00.000Z'
      }
    ])

    await kiroRefreshService.runRefreshSweep()

    expect(kiroAccountService.reconcileAllAccountStates).toHaveBeenCalledWith({
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenCalledWith('kiro-1', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenCalledWith('kiro-created', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
  })

  test('does not refresh accounts before the 20 minute lead window opens', async () => {
    kiroAccountService.reconcileAllAccountStates.mockResolvedValue([
      {
        id: 'kiro-1',
        isActive: true,
        schedulable: true,
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:20:01.000Z'
      },
      {
        id: 'kiro-2',
        isActive: true,
        schedulable: true,
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])

    await kiroRefreshService.runRefreshSweep()

    expect(kiroAccountService.refreshAccountIfNeeded).not.toHaveBeenCalled()
  })

  test('retries temp_error accounts that are back inside the refresh loop after token expiry', async () => {
    kiroAccountService.reconcileAllAccountStates.mockResolvedValue([
      {
        id: 'kiro-temp-error',
        isActive: true,
        schedulable: false,
        status: 'temp_error',
        tokenExpiresAt: '2026-04-16T11:59:00.000Z'
      }
    ])

    await kiroRefreshService.runRefreshSweep()

    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenCalledWith('kiro-temp-error', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
  })

  test('skips overlapping refresh sweeps while one is already running', async () => {
    let releaseSweep
    const firstSweep = new Promise((resolve) => {
      releaseSweep = resolve
    })

    kiroAccountService.reconcileAllAccountStates.mockImplementation(async () => {
      await firstSweep
      return []
    })

    const firstRun = kiroRefreshService.runRefreshSweep()
    await Promise.resolve()
    const secondRun = await kiroRefreshService.runRefreshSweep()

    expect(secondRun).toEqual({ skipped: true, reason: 'sweep_in_progress' })
    expect(kiroAccountService.reconcileAllAccountStates).toHaveBeenCalledTimes(1)

    releaseSweep()
    await firstRun
  })

  test('continues refreshing later accounts when one account refresh fails unexpectedly', async () => {
    kiroAccountService.reconcileAllAccountStates.mockResolvedValue([
      {
        id: 'kiro-failing',
        isActive: true,
        schedulable: true,
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:10:00.000Z'
      },
      {
        id: 'kiro-next',
        isActive: true,
        schedulable: true,
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:11:00.000Z'
      }
    ])
    kiroAccountService.refreshAccountIfNeeded
      .mockRejectedValueOnce(new Error('first refresh exploded'))
      .mockResolvedValueOnce({ accountId: 'kiro-next', refreshed: true })

    const result = await kiroRefreshService.runRefreshSweep()

    expect(result).toEqual({ skipped: false })
    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(1, 'kiro-failing', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(2, 'kiro-next', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Kiro refresh sweep failed for account kiro-failing'),
      expect.any(Error)
    )
  })

  test('stop waits for the in-flight sweep to finish before resolving', async () => {
    let releaseSweep
    const firstSweep = new Promise((resolve) => {
      releaseSweep = resolve
    })

    kiroAccountService.reconcileAllAccountStates.mockImplementation(async () => {
      await firstSweep
      return []
    })

    kiroRefreshService.start()
    await Promise.resolve()

    let stopResolved = false
    const stopPromise = Promise.resolve(kiroRefreshService.stop()).then(() => {
      stopResolved = true
    })

    await Promise.resolve()
    expect(stopResolved).toBe(false)

    releaseSweep()
    await stopPromise

    expect(stopResolved).toBe(true)
  })
})
