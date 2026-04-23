jest.mock('../src/models/redis', () => ({
  getClientSafe: jest.fn(),
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  setKiroAccount: jest.fn()
}))

jest.mock('../src/utils/upstreamErrorHelper', () => ({
  getAllTempUnavailable: jest.fn(),
  clearTempUnavailable: jest.fn()
}))

jest.mock('../src/services/tokenRefreshService', () => ({
  acquireRefreshLock: jest.fn(),
  releaseRefreshLock: jest.fn()
}))

const redis = require('../src/models/redis')
const upstreamErrorHelper = require('../src/utils/upstreamErrorHelper')
const tokenRefreshService = require('../src/services/tokenRefreshService')
const kiroAccountService = require('../src/services/account/kiroAccountService')
const kiroScheduler = require('../src/services/scheduler/unifiedKiroScheduler')

function createAccountStore(accounts) {
  const store = new Map(accounts.map((account) => [account.id, { ...account }]))

  redis.getAllKiroAccounts.mockImplementation(async () => Array.from(store.values()).map((account) => ({ ...account })))
  redis.getKiroAccount.mockImplementation(async (accountId) => {
    const account = store.get(accountId)
    return account ? { ...account } : null
  })
  redis.setKiroAccount.mockImplementation(async (accountId, updates) => {
    const current = store.get(accountId) || { id: accountId }
    store.set(accountId, { ...current, ...updates })
    return true
  })

  return store
}

describe('unifiedKiroScheduler', () => {
  beforeEach(() => {
    redis.getClientSafe.mockReturnValue({
      lpush: jest.fn().mockResolvedValue(1),
      ltrim: jest.fn().mockResolvedValue('OK'),
      expire: jest.fn().mockResolvedValue(1),
      exists: jest.fn().mockResolvedValue(0),
      ping: jest.fn().mockResolvedValue('PONG')
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({})
    upstreamErrorHelper.clearTempUnavailable.mockResolvedValue()
    tokenRefreshService.acquireRefreshLock.mockResolvedValue(true)
    tokenRefreshService.releaseRefreshLock.mockResolvedValue()
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  test('filters accounts by the full Task 2 schedulable eligibility contract', async () => {
    createAccountStore([
      { id: 'good', name: 'Good', isActive: 'true', schedulable: 'true', status: 'active' },
      { id: 'inactive', name: 'Inactive', isActive: 'false', schedulable: 'true', status: 'active' },
      {
        id: 'unschedulable',
        name: 'Unschedulable',
        isActive: 'true',
        schedulable: 'false',
        status: 'active'
      },
      { id: 'error', name: 'Error', isActive: 'true', schedulable: 'true', status: 'error' },
      {
        id: 'unauthorized',
        name: 'Unauthorized',
        isActive: 'true',
        schedulable: 'true',
        status: 'unauthorized'
      },
      {
        id: 'temp_error',
        name: 'Temp Error',
        isActive: 'true',
        schedulable: 'true',
        status: 'temp_error'
      },
      { id: 'blocked', name: 'Blocked', isActive: 'true', schedulable: 'true', status: 'blocked' },
      {
        id: 'temp-unavailable',
        name: 'Cooling',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      tempUnavailableMap: {
        'kiro:temp-unavailable': true
      }
    })

    expect(accounts.map((item) => item.id)).toEqual(['good'])
  })

  test('reconciles active temp-unavailable overlays without changing the main status', async () => {
    createAccountStore([
      {
        id: 'temp-unavailable',
        name: 'Cooling',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      tempUnavailableMap: {
        'kiro:temp-unavailable': { remainingSeconds: 45 }
      }
    })

    expect(accounts).toEqual([])
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'temp-unavailable',
      expect.objectContaining({
        schedulable: 'false',
        tempUnavailable: 'true'
      })
    )
  })

  test('forces active cooldown accounts back to unschedulable when state drift made them schedulable', async () => {
    const store = createAccountStore([
      {
        id: 'cooldown-drift',
        name: 'Cooldown Drift',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        rateLimitStatus: 'limited',
        rateLimitEndAt: '2026-04-16T12:30:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('cooldown-drift')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'false',
        rateLimitStatus: 'limited'
      })
    )
  })

  test('loads Redis temp-unavailable overlays on the default scheduler path', async () => {
    createAccountStore([
      {
        id: 'redis-overlay',
        name: 'Redis Overlay',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:redis-overlay': { remainingSeconds: 45, markedAt: '2026-04-16T12:00:00.000Z' }
    })

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:10.000Z')
    })

    expect(accounts).toEqual([])
    expect(upstreamErrorHelper.getAllTempUnavailable).toHaveBeenCalled()
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'redis-overlay',
      expect.objectContaining({
        schedulable: 'false',
        tempUnavailable: 'true'
      })
    )
  })

  test('does not leak an account that became unauthorized during the refresh step', async () => {
    const store = createAccountStore([
      {
        id: 'refresh-failed',
        name: 'Refresh Failed',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])
    const refreshSpy = jest
      .spyOn(kiroAccountService, 'refreshAccountIfNeeded')
      .mockImplementation(async (accountId) => {
        const current = store.get(accountId)
        store.set(accountId, { ...current, status: 'unauthorized', schedulable: 'false' })
        return { accountId, refreshed: false, unauthorized: true }
      })

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('refresh-failed')).toEqual(
      expect.objectContaining({
        status: 'unauthorized',
        schedulable: 'false'
      })
    )
    refreshSpy.mockRestore()
  })

  test('does not leave an expired account schedulable when refresh throws unexpectedly', async () => {
    createAccountStore([
      {
        id: 'expired-after-error',
        name: 'Expired After Error',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-16T11:59:00.000Z'
      }
    ])
    const refreshSpy = jest
      .spyOn(kiroAccountService, 'refreshAccountIfNeeded')
      .mockRejectedValue(new Error('unexpected refresh failure'))

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    refreshSpy.mockRestore()
  })

  test('does not force a second reconcile when refresh is lock-contended', async () => {
    createAccountStore([
      {
        id: 'refresh-locked',
        name: 'Refresh Locked',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])
    const reconcileSpy = jest.spyOn(kiroAccountService, 'reconcileAllAccountStates')
    const refreshSpy = jest
      .spyOn(kiroAccountService, 'refreshAccountIfNeeded')
      .mockResolvedValue({ accountId: 'refresh-locked', refreshed: false, deferred: true, reason: 'refresh_locked' })

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['refresh-locked'])
    expect(reconcileSpy).toHaveBeenCalledTimes(1)

    refreshSpy.mockRestore()
    reconcileSpy.mockRestore()
  })

  test('recovers expired cooldown and temp protection states back to active scheduling', async () => {
    const store = createAccountStore([
      {
        id: 'cooldown-cleared',
        name: 'Cooldown Cleared',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        rateLimitStatus: 'limited',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      },
      {
        id: 'temp-recovered',
        name: 'Temp Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tempUnavailable: 'true'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['cooldown-cleared', 'temp-recovered'])
    expect(store.get('cooldown-cleared')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
    expect(store.get('temp-recovered')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        tempUnavailable: ''
      })
    )
  })

  test('returns accounts whose temp-unavailable overlay is cleared after observed successful traffic', async () => {
    const store = createAccountStore([
      {
        id: 'success-recovered',
        name: 'Success Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tempUnavailable: 'true',
        lastUsedAt: '2026-04-16T12:05:00.000Z'
      }
    ])

    const tempUnavailableMap = {
      'kiro:success-recovered': {
        markedAt: '2026-04-16T12:00:00.000Z',
        remainingSeconds: 120
      }
    }

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:06:00.000Z'),
      tempUnavailableMap
    })

    expect(accounts.map((item) => item.id)).toEqual(['success-recovered'])
    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith('success-recovered', 'kiro')
    expect(store.get('success-recovered')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        tempUnavailable: ''
      })
    )
    expect(tempUnavailableMap['kiro:success-recovered']).toBeUndefined()
  })
})
