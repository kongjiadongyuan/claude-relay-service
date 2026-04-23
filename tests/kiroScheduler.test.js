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

  redis.getAllKiroAccounts.mockImplementation(async () =>
    Array.from(store.values()).map((account) => ({ ...account }))
  )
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

function expectLastPersistedUpdateToAvoidTempUnavailableMirror() {
  const updates = redis.setKiroAccount.mock.calls.at(-1)?.[1]
  expect(updates).toBeDefined()
  expect(updates).not.toHaveProperty('tempUnavailable')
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
    upstreamErrorHelper.clearTempUnavailable.mockResolvedValue(true)
    tokenRefreshService.acquireRefreshLock.mockResolvedValue(true)
    tokenRefreshService.releaseRefreshLock.mockResolvedValue()
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  test('filters accounts by the full Task 2 schedulable eligibility contract', async () => {
    createAccountStore([
      {
        id: 'good',
        name: 'Good',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      },
      {
        id: 'inactive',
        name: 'Inactive',
        isActive: 'false',
        schedulable: 'true',
        status: 'active'
      },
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
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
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
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {
        'kiro:temp-unavailable': { remainingSeconds: 45 }
      }
    })

    expect(accounts).toEqual([])
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'temp-unavailable',
      expect.objectContaining({
        schedulable: 'false',
        tempUnavailableAutoStopped: 'true'
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('forces active cooldown accounts back to unschedulable when state drift made them schedulable', async () => {
    const store = createAccountStore([
      {
        id: 'cooldown-drift',
        name: 'Cooldown Drift',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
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

  test('does not route soft-paused accounts when schedulable drifted back to true', async () => {
    const store = createAccountStore([
      {
        id: 'soft-pause-drift',
        name: 'Soft Pause Drift',
        isActive: 'true',
        schedulable: 'true',
        adminSoftPaused: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('soft-pause-drift')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'false',
        adminSoftPaused: 'true'
      })
    )
  })

  test('fails closed when limited cooldown metadata has a malformed end timestamp', async () => {
    const store = createAccountStore([
      {
        id: 'cooldown-invalid-end',
        name: 'Cooldown Invalid End',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        rateLimitStatus: 'limited',
        rateLimitEndAt: 'not-a-real-timestamp'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('cooldown-invalid-end')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'false',
        rateLimitStatus: 'limited',
        rateLimitEndAt: 'not-a-real-timestamp'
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
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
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
        tempUnavailableAutoStopped: 'true'
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('reloads and returns a recovered temp_error account when refresh fails but the current token is still usable', async () => {
    const store = createAccountStore([
      {
        id: 'deferred-recovered',
        name: 'Deferred Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        accessToken: 'encrypted-access-token',
        refreshToken: 'encrypted-refresh-token',
        authenticationMethod: 'builder_id',
        // Missing clientId/clientSecret forces refresh preparation failure, exercising the
        // "token still usable" deferred path without calling axios.
        tokenExpiresAt: '2026-04-16T12:05:00.000Z',
        lastRefreshError: 'Kiro token refresh failed: upstream unavailable',
        nextRefreshAfter: ''
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['deferred-recovered'])
    expect(store.get('deferred-recovered')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true'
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
        status: 'active',
        expiresAt: '2026-04-16T12:05:00.000Z'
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

  test('fails closed on malformed token expiry data instead of routing forever', async () => {
    const store = createAccountStore([
      {
        id: 'invalid-expiry',
        name: 'Invalid Expiry',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: 'garbage-expiry-value'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('invalid-expiry')).toEqual(
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry')
      })
    )
  })

  test('fails closed on missing token expiry data instead of routing forever', async () => {
    const store = createAccountStore([
      {
        id: 'missing-expiry',
        name: 'Missing Expiry',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        accessToken: 'encrypted-access-token',
        refreshToken: 'encrypted-refresh-token',
        tokenExpiresAt: ''
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('missing-expiry')).toEqual(
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
  })

  test('fails closed on active routable accounts with blank tokens and blank expiry data', async () => {
    const store = createAccountStore([
      {
        id: 'missing-expiry-routable',
        name: 'Missing Expiry Routable',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        accessToken: '',
        refreshToken: '',
        tokenExpiresAt: ''
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('missing-expiry-routable')).toEqual(
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
  })

  test('does not force a second reconcile when refresh is lock-contended', async () => {
    createAccountStore([
      {
        id: 'refresh-locked',
        name: 'Refresh Locked',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-16T12:05:00.000Z'
      }
    ])
    const reconcileSpy = jest.spyOn(kiroAccountService, 'reconcileAllAccountStates')
    const refreshSpy = jest.spyOn(kiroAccountService, 'refreshAccountIfNeeded').mockResolvedValue({
      accountId: 'refresh-locked',
      refreshed: false,
      deferred: true,
      reason: 'refresh_locked'
    })

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['refresh-locked'])
    expect(reconcileSpy).toHaveBeenCalledTimes(1)

    refreshSpy.mockRestore()
    reconcileSpy.mockRestore()
  })

  test('skips refresh calls for accounts outside the Kiro refresh lead window', async () => {
    createAccountStore([
      {
        id: 'outside-window',
        name: 'Outside Window',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-16T13:00:00.000Z'
      }
    ])
    const refreshSpy = jest.spyOn(kiroAccountService, 'refreshAccountIfNeeded')

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['outside-window'])
    expect(refreshSpy).not.toHaveBeenCalled()

    refreshSpy.mockRestore()
  })

  test('does not route temp_error accounts back into scheduling just because cooldown protection drift cleared', async () => {
    const store = createAccountStore([
      {
        id: 'cooldown-cleared',
        name: 'Cooldown Cleared',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      },
      {
        id: 'temp-recovered',
        name: 'Temp Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        lastRefreshError: 'Kiro token refresh failed: upstream timeout',
        nextRefreshAfter: '2026-04-16T12:05:00.000Z',
        tempUnavailableAutoStopped: 'true'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['cooldown-cleared'])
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
        status: 'temp_error',
        schedulable: 'false',
        tempUnavailableAutoStopped: ''
      })
    )
    expect(store.get('temp-recovered')).not.toHaveProperty('tempUnavailable')
  })

  test('keeps temp_error accounts unschedulable after reconciliation clears stale cooldown metadata', async () => {
    const store = createAccountStore([
      {
        id: 'combined-recovered',
        name: 'Combined Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        lastRefreshError: 'Kiro token refresh failed: upstream timeout',
        nextRefreshAfter: '2026-04-16T12:05:00.000Z',
        tempUnavailableAutoStopped: 'true',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts).toEqual([])
    expect(store.get('combined-recovered')).toEqual(
      expect.objectContaining({
        status: 'temp_error',
        schedulable: 'false',
        rateLimitStatus: '',
        rateLimitEndAt: '',
        tempUnavailableAutoStopped: ''
      })
    )
    expect(store.get('combined-recovered')).not.toHaveProperty('tempUnavailable')
  })

  test('retries temp_error accounts during scheduler reconciliation and returns them after refresh recovery', async () => {
    const store = createAccountStore([
      {
        id: 'temp-error-refresh-retry',
        name: 'Temp Error Refresh Retry',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tokenExpiresAt: '2026-04-16T11:59:00.000Z',
        refreshToken: 'encrypted-refresh-token',
        nextRefreshAfter: '2026-04-16T11:58:00.000Z'
      }
    ])
    const refreshSpy = jest
      .spyOn(kiroAccountService, 'refreshAccountIfNeeded')
      .mockImplementation(async (accountId) => {
        const current = store.get(accountId)
        store.set(accountId, {
          ...current,
          status: 'active',
          schedulable: 'true',
          accessToken: 'new-access-token',
          tokenExpiresAt: '2026-04-16T12:45:00.000Z',
          nextRefreshAfter: '',
          errorMessage: '',
          lastRefreshError: ''
        })
        return { accountId, refreshed: true }
      })

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['temp-error-refresh-retry'])
    expect(refreshSpy).toHaveBeenCalledWith('temp-error-refresh-retry', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })

    refreshSpy.mockRestore()
  })

  test('returns accounts whose temp-unavailable overlay is cleared after observed successful traffic', async () => {
    const store = createAccountStore([
      {
        id: 'success-recovered',
        name: 'Success Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        tempUnavailableAutoStopped: 'true',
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
    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'success-recovered',
      'kiro'
    )
    expect(store.get('success-recovered')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true'
      })
    )
    expect(store.get('success-recovered')).not.toHaveProperty('tempUnavailable')
    expect(tempUnavailableMap['kiro:success-recovered']).toBeUndefined()
  })

  test('returns accounts when expired temp-unavailable metadata is cleared without auto-stop markers', async () => {
    const store = createAccountStore([
      {
        id: 'expired-temp-overlay',
        name: 'Expired Temp Overlay',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])

    const tempUnavailableMap = {
      'kiro:expired-temp-overlay': {
        remainingSeconds: 0,
        markedAt: '2026-04-16T12:00:00.000Z'
      }
    }

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:06:00.000Z'),
      tempUnavailableMap
    })

    expect(accounts.map((item) => item.id)).toEqual(['expired-temp-overlay'])
    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'expired-temp-overlay',
      'kiro'
    )
    expect(store.get('expired-temp-overlay')).toEqual(
      expect.objectContaining({
        status: 'active',
        schedulable: 'true'
      })
    )
    expect(store.get('expired-temp-overlay')).not.toHaveProperty('tempUnavailable')
    expect(tempUnavailableMap['kiro:expired-temp-overlay']).toBeUndefined()
  })

  test('orders schedulable accounts by least-recent successful usage, preferring never-used accounts first', async () => {
    createAccountStore([
      {
        id: 'recently-used',
        name: 'Recently Used',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        lastUsedAt: '2026-04-16T11:59:30.000Z'
      },
      {
        id: 'never-used',
        name: 'Never Used',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      },
      {
        id: 'older-used',
        name: 'Older Used',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        lastUsedAt: '2026-04-16T11:30:00.000Z'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {}
    })

    expect(accounts.map((item) => item.id)).toEqual(['never-used', 'older-used', 'recently-used'])
  })
})
