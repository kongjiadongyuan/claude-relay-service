jest.mock('../src/models/redis', () => ({
  getClientSafe: jest.fn(),
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  setKiroAccount: jest.fn()
}))

jest.mock('../src/services/tokenRefreshService', () => ({
  acquireRefreshLock: jest.fn(),
  releaseRefreshLock: jest.fn()
}))

jest.mock('../src/utils/upstreamErrorHelper', () => ({
  getAllTempUnavailable: jest.fn(),
  clearTempUnavailable: jest.fn()
}))

const redis = require('../src/models/redis')
const tokenRefreshService = require('../src/services/tokenRefreshService')
const upstreamErrorHelper = require('../src/utils/upstreamErrorHelper')
const kiroAccountService = require('../src/services/account/kiroAccountService')

describe('kiroAccountService', () => {
  let auditClient

  beforeEach(() => {
    tokenRefreshService.acquireRefreshLock.mockResolvedValue(true)
    tokenRefreshService.releaseRefreshLock.mockResolvedValue()
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({})
    upstreamErrorHelper.clearTempUnavailable.mockResolvedValue()

    auditClient = {
      lpush: jest.fn().mockResolvedValue(1),
      ltrim: jest.fn().mockResolvedValue('OK'),
      expire: jest.fn().mockResolvedValue(1),
      exists: jest.fn().mockResolvedValue(0),
      ping: jest.fn().mockResolvedValue('PONG')
    }
    redis.getClientSafe.mockReturnValue(auditClient)
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  test('real redis module exposes Kiro account accessors used by Task 2', () => {
    const actualRedis = jest.requireActual('../src/models/redis')

    expect(typeof actualRedis.setKiroAccount).toBe('function')
    expect(typeof actualRedis.getKiroAccount).toBe('function')
    expect(typeof actualRedis.getAllKiroAccounts).toBe('function')
  })

  test('maps token expiry into tokenExpiresAt and keeps expiresAt for subscription expiry', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-1',
      name: 'Kiro Builder',
      platform: 'kiro',
      isActive: 'true',
      schedulable: 'false',
      status: 'active',
      expiresAt: '2026-04-20T00:00:00.000Z',
      subscriptionExpiresAt: '2026-05-01T00:00:00.000Z',
      authenticationMethod: 'builder_id'
    })

    expect(account.isActive).toBe(true)
    expect(account.schedulable).toBe(false)
    expect(account.tokenExpiresAt).toBe('2026-04-20T00:00:00.000Z')
    expect(account.subscriptionExpiresAt).toBe('2026-05-01T00:00:00.000Z')
    expect(account.expiresAt).toBe('2026-05-01T00:00:00.000Z')
    expect(account.authenticationMethod).toBe('builder_id')
  })

  test('defaults authenticationMethod to manual and omits private credential fields', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-2',
      name: 'Safe Account',
      status: 'active',
      isActive: 'false',
      schedulable: 'true',
      expiresAt: '2026-04-20T00:00:00.000Z',
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      clientSecret: 'secret-client-secret',
      authBundle: { secret: true }
    })

    expect(account.authenticationMethod).toBe('manual')
    expect(account.isActive).toBe(false)
    expect(account.schedulable).toBe(true)
    expect(account.accessToken).toBeUndefined()
    expect(account.refreshToken).toBeUndefined()
    expect(account.clientSecret).toBeUndefined()
    expect(account.authBundle).toBeUndefined()
  })

  test('normalizes all accounts returned from redis', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-1',
        name: 'Kiro Builder',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-20T00:00:00.000Z',
        subscriptionExpiresAt: ''
      }
    ])

    const accounts = await kiroAccountService.getAllAccounts()

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-1',
        platform: 'kiro',
        isActive: true,
        schedulable: true,
        tokenExpiresAt: '2026-04-20T00:00:00.000Z',
        subscriptionExpiresAt: '',
        expiresAt: ''
      })
    ])
  })

  test('coalesces concurrent refreshes per account', async () => {
    const account = {
      id: 'kiro-1',
      name: 'Kiro Builder',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      expiresAt: '2026-04-16T12:05:00.000Z'
    }
    let resolveRefresh
    const refreshPromise = new Promise((resolve) => {
      resolveRefresh = resolve
    })
    const performRefresh = jest.fn(async () => {
      await refreshPromise
      return { refreshed: true, refreshedAt: '2026-04-16T12:00:00.000Z' }
    })

    redis.getKiroAccount.mockResolvedValue(account)

    const first = kiroAccountService.refreshAccountIfNeeded('kiro-1', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      performRefresh,
      lockService: tokenRefreshService,
      recordRefreshAuditEvent: jest.fn().mockResolvedValue()
    })
    const second = kiroAccountService.refreshAccountIfNeeded('kiro-1', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      performRefresh,
      lockService: tokenRefreshService,
      recordRefreshAuditEvent: jest.fn().mockResolvedValue()
    })

    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))

    expect(performRefresh).toHaveBeenCalledTimes(1)

    resolveRefresh()

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ refreshed: true }),
      expect.objectContaining({ refreshed: true })
    ])
    expect(redis.getKiroAccount).toHaveBeenCalledTimes(2)
  })

  test('does not emit an unhandled rejection when unexpected refresh setup fails', async () => {
    const failure = new Error('redis read failed')
    const onUnhandledRejection = jest.fn()
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      await expect(
        kiroAccountService.refreshAccountIfNeeded('kiro-setup-fail', {
          loadAccount: jest.fn().mockRejectedValue(failure),
          lockService: tokenRefreshService
        })
      ).rejects.toThrow('redis read failed')

      await new Promise((resolve) => setImmediate(resolve))

      expect(onUnhandledRejection).not.toHaveBeenCalled()
    } finally {
      process.removeListener('unhandledRejection', onUnhandledRejection)
    }
  })

  test('recordAuditEvent swallows redis client acquisition failures', async () => {
    redis.getClientSafe.mockImplementation(() => {
      throw new Error('redis unavailable')
    })

    await expect(
      kiroAccountService.recordAuditEvent('kiro-audit', 'refresh_succeeded', { ok: true })
    ).resolves.toBeUndefined()
  })

  test('reloads the account after lock acquisition before attempting refresh', async () => {
    const requestRefresh = jest.fn()
    const loadAccount = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'kiro-race',
        name: 'Kiro Race',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        authenticationMethod: 'builder_id',
        clientId: 'stale-client',
        clientSecret: 'stale-secret',
        refreshToken: 'stale-refresh',
        expiresAt: '2026-04-16T12:05:00.000Z'
      })
      .mockResolvedValueOnce({
        id: 'kiro-race',
        name: 'Kiro Race',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        authenticationMethod: 'builder_id',
        clientId: 'fresh-client',
        clientSecret: 'fresh-secret',
        refreshToken: 'fresh-refresh',
        expiresAt: '2026-04-16T12:45:00.000Z'
      })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-race', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      loadAccount,
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual({
      accountId: 'kiro-race',
      refreshed: false,
      reason: 'outside_refresh_window'
    })
    expect(loadAccount).toHaveBeenCalledTimes(2)
    expect(requestRefresh).not.toHaveBeenCalled()
  })

  test('writes refresh_succeeded events to the Kiro audit timeline on production refresh success', async () => {
    const requestRefresh = jest.fn(async () => ({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
      expiresIn: 1800,
      authenticationMethod: 'builder_id'
    }))

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-builder',
      name: 'Kiro Builder',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-builder', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-builder',
        refreshed: true
      })
    )
    expect(requestRefresh).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://oidc.us-east-1.amazonaws.com/token',
        body: {
          clientId: 'builder-client',
          clientSecret: 'builder-secret',
          refreshToken: 'builder-refresh',
          grantType: 'refresh_token'
        }
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-builder',
      expect.objectContaining({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
        tokenExpiresAt: expect.any(String),
        lastRefreshAt: expect.any(String),
        lastRefreshError: ''
      })
    )
    expect(auditClient.lpush).toHaveBeenCalledWith(
      'kiro:audit:kiro-builder',
      expect.any(String)
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-builder',
        eventType: 'refresh_succeeded',
        authenticationMethod: 'builder_id'
      })
    )
  })

  test('promotes created accounts to active and schedulable when refresh completes readiness', async () => {
    const requestRefresh = jest.fn(async () => ({
      accessToken: 'ready-access-token',
      refreshToken: 'ready-refresh-token',
      expiresIn: 1800,
      authenticationMethod: 'builder_id'
    }))

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-created-ready',
      name: 'Created Ready',
      status: 'created',
      isActive: 'true',
      schedulable: 'false',
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-created-ready', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(expect.objectContaining({ accountId: 'kiro-created-ready', refreshed: true }))
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-created-ready',
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        accessToken: 'ready-access-token'
      })
    )
  })

  test('records refresh_failed audits and keeps active status when auth refresh fails but the token still works', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro Builder',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      expiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-1', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 401
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        refreshed: false,
        deferred: true,
        classification: 'auth',
        reason: 'refresh_unavailable'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        status: 'active',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        eventType: 'refresh_failed',
        classification: 'auth',
        deferred: true
      })
    )
  })

  test('marks refresh preparation faults as account errors instead of unauthorized auth failures', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-bad-config',
      name: 'Broken Builder',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      authenticationMethod: 'builder_id',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-bad-config', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-bad-config',
        refreshed: false,
        failed: true,
        classification: 'error',
        reason: 'refresh_preparation_failed',
        status: 'error'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-bad-config',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('clientId and clientSecret'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed')
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-bad-config',
        eventType: 'refresh_failed',
        classification: 'error',
        status: 'error'
      })
    )
  })

  test('keeps temp protection in place when overlay state cannot be loaded', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'overlay-unknown',
        name: 'Overlay Unknown',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tempUnavailable: 'true'
      }
    ])
    upstreamErrorHelper.getAllTempUnavailable.mockRejectedValue(new Error('redis overlay down'))

    const accounts = await kiroAccountService.reconcileAllAccountStates({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      loadAccounts: redis.getAllKiroAccounts,
      persistAccount: redis.setKiroAccount
    })

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'overlay-unknown',
        status: 'temp_error',
        schedulable: false,
        tempUnavailable: true
      })
    ])
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(upstreamErrorHelper.clearTempUnavailable).not.toHaveBeenCalled()
  })

  test('treats refresh lock infrastructure failure as a real refresh degradation path', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-lock-failure',
      name: 'Lock Failure',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T11:59:00.000Z'
    })
    tokenRefreshService.acquireRefreshLock.mockResolvedValue(false)
    redis.getClientSafe.mockImplementation(() => {
      throw new Error('redis lock unavailable')
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-lock-failure', {
      now: Date.parse('2026-04-16T12:00:00.000Z')
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-lock-failure',
        refreshed: false,
        failed: true,
        status: 'error'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-lock-failure',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed')
      })
    )
  })

  test('writes cooldown_cleared when reconciliation removes an expired cooldown', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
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
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {},
        persistAccount: redis.setKiroAccount,
        recordAuditEvent: recordRefreshAuditEvent
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'cooldown-cleared',
        schedulable: true,
        status: 'active',
        rateLimitStatus: ''
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'cooldown-cleared',
      expect.objectContaining({
        schedulable: 'true',
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'cooldown-cleared',
      'cooldown_cleared',
      expect.objectContaining({
        status: 'active'
      })
    )
  })

  test('forwards recordAuditEvent through reconcileAllAccountStates', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'all-cooldown-cleared',
        name: 'All Cooldown Cleared',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        rateLimitStatus: 'limited',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      }
    ])

    await kiroAccountService.reconcileAllAccountStates({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {},
      loadAccounts: redis.getAllKiroAccounts,
      persistAccount: redis.setKiroAccount,
      recordAuditEvent: recordRefreshAuditEvent
    })

    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'all-cooldown-cleared',
      'cooldown_cleared',
      expect.objectContaining({ status: 'active' })
    )
  })

  test('writes state_changed when reconciliation recovers temp_error back to active', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'temp-recovered',
        name: 'Temp Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tempUnavailable: 'true'
      },
      {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {},
        persistAccount: redis.setKiroAccount,
        recordAuditEvent: recordRefreshAuditEvent
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'temp-recovered',
        status: 'active',
        schedulable: true,
        tempUnavailable: false
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'temp-recovered',
      'state_changed',
      expect.objectContaining({
        fromStatus: 'temp_error',
        toStatus: 'active'
      })
    )
  })

  test('keeps created accounts unschedulable when cooldown and temp cleanup run', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'created-account',
        name: 'Created Account',
        isActive: 'true',
        schedulable: 'false',
        status: 'created',
        tempUnavailable: 'true',
        rateLimitStatus: 'limited',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {},
        persistAccount: redis.setKiroAccount
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'created-account',
        status: 'created',
        schedulable: false,
        tempUnavailable: false,
        rateLimitStatus: ''
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'created-account',
      expect.objectContaining({
        tempUnavailable: '',
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
  })

  test('clears success-survived temp-unavailable overlays when traffic has already resumed', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'success-recovered',
        name: 'Success Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tempUnavailable: 'true',
        lastUsedAt: '2026-04-16T12:05:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap: {
          'kiro:success-recovered': {
            markedAt: '2026-04-16T12:00:00.000Z',
            remainingSeconds: 120
          }
        },
        persistAccount: redis.setKiroAccount,
        recordAuditEvent: recordRefreshAuditEvent
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith('success-recovered', 'kiro')
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'success-recovered',
        status: 'active',
        schedulable: true,
        tempUnavailable: false
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'success-recovered',
      'state_changed',
      expect.objectContaining({
        fromStatus: 'active',
        toStatus: 'active',
        changedFields: expect.arrayContaining(['schedulable', 'tempUnavailable'])
      })
    )
  })

  test('marks the account unauthorized when the token is expired and auth refresh can no longer recover it', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-expired',
      name: 'Expired Kiro',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      expiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-expired', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 401
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-expired',
        refreshed: false,
        unauthorized: true,
        classification: 'auth',
        reason: 'refresh_unavailable',
        status: 'unauthorized'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-expired',
      expect.objectContaining({
        status: 'unauthorized',
        schedulable: 'false',
        errorMessage: expect.stringContaining('re-authentication'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed')
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-expired',
        eventType: 'refresh_failed',
        classification: 'auth',
        status: 'unauthorized'
      })
    )
  })
})
