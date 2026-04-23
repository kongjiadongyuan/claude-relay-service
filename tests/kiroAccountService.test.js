jest.mock('../src/models/redis', () => ({
  getClientSafe: jest.fn(),
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  getAccountUsageStats: jest.fn(),
  getAccountBalance: jest.fn(),
  setKiroAccount: jest.fn()
}))

jest.mock('../src/services/tokenRefreshService', () => ({
  acquireRefreshLock: jest.fn(),
  releaseRefreshLock: jest.fn()
}))

jest.mock('../src/utils/upstreamErrorHelper', () => ({
  getAllTempUnavailable: jest.fn(),
  clearTempUnavailable: jest.fn(),
  markTempUnavailable: jest.fn()
}))

const redis = require('../src/models/redis')
const tokenRefreshService = require('../src/services/tokenRefreshService')
const upstreamErrorHelper = require('../src/utils/upstreamErrorHelper')
const kiroAccountService = require('../src/services/account/kiroAccountService')

function expectLastPersistedUpdateToAvoidTempUnavailableMirror() {
  const updates = redis.setKiroAccount.mock.calls.at(-1)?.[1]
  expect(updates).toBeDefined()
  expect(updates).not.toHaveProperty('tempUnavailable')
}

describe('kiroAccountService', () => {
  let auditClient

  beforeEach(() => {
    tokenRefreshService.acquireRefreshLock.mockResolvedValue(true)
    tokenRefreshService.releaseRefreshLock.mockResolvedValue()
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({})
    upstreamErrorHelper.clearTempUnavailable.mockResolvedValue(true)
    upstreamErrorHelper.markTempUnavailable.mockResolvedValue({
      success: true,
      ttlSeconds: 86400,
      errorType: 'auth_error',
      expiresAt: '2026-04-17T12:00:00.000Z'
    })
    redis.getAccountUsageStats.mockResolvedValue(null)
    redis.getAccountBalance.mockResolvedValue(null)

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
      description: 'builder account',
      accountType: 'shared',
      platform: 'kiro',
      isActive: 'true',
      schedulable: 'false',
      status: 'active',
      createdAt: '2026-04-10T00:00:00.000Z',
      ownerName: 'Builder User',
      ownerEmail: 'builder@example.com',
      region: 'us-east-1',
      startUrl: 'https://example.awsapps.com/start',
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
    expect(account.description).toBe('builder account')
    expect(account.accountType).toBe('shared')
    expect(account.createdAt).toBe('2026-04-10T00:00:00.000Z')
    expect(account.ownerName).toBe('Builder User')
    expect(account.ownerEmail).toBe('builder@example.com')
    expect(account.region).toBe('us-east-1')
    expect(account.startUrl).toBe('https://example.awsapps.com/start')
  })

  test('does not treat public expiresAt as token expiry when checking the refresh lead window', () => {
    const now = Date.parse('2026-04-16T12:00:00.000Z')

    expect(
      kiroAccountService.isWithinRefreshLeadWindow(
        {
          id: 'public-subscription-only',
          tokenExpiresAt: '',
          expiresAt: '2026-04-16T12:05:00.000Z'
        },
        now
      )
    ).toBe(false)

    expect(
      kiroAccountService.isWithinRefreshLeadWindow(
        kiroAccountService.toPublicAccount({
          id: 'legacy-raw-expiry',
          expiresAt: '2026-04-16T12:05:00.000Z'
        }),
        now
      )
    ).toBe(true)
  })

  test('buildRefreshRequest reuses reference-style OIDC headers for Builder ID refreshes', () => {
    const request = kiroAccountService.buildRefreshRequest({
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      refreshToken: 'builder-refresh'
    })

    expect(request).toEqual(
      expect.objectContaining({
        authenticationMethod: 'builder_id',
        endpoint: 'https://oidc.us-east-1.amazonaws.com/token',
        body: {
          clientId: 'builder-client',
          clientSecret: 'builder-secret',
          refreshToken: 'builder-refresh',
          grantType: 'refresh_token'
        },
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'amz-sdk-request': 'attempt=1; max=4',
          'amz-sdk-invocation-id': expect.any(String)
        })
      })
    )
    expect(request.headers['x-amz-user-agent']).toMatch(/^aws-sdk-js\/3\.\d+\.\d+ KiroIDE$/)
    expect(request.headers['User-Agent']).toMatch(
      /^aws-sdk-js\/3\.\d+\.\d+ ua\/2\.1 os\/(darwin|windows|linux)#[^ ]+ lang\/js md\/nodejs#[^ ]+ api\/sso-oidc#3\.\d+\.\d+ m\/E KiroIDE$/
    )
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

  test('surfaces a disabled Kiro account as a neutral stopped state instead of an error', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-disabled',
      name: 'Disabled Kiro',
      status: 'active',
      isActive: 'false',
      schedulable: 'false',
      tokenExpiresAt: '2026-04-20T00:00:00.000Z'
    })

    expect(account.statusDetail).toEqual({
      state: 'disabled',
      label: '已停用',
      tone: 'neutral',
      bucket: 'other',
      routingBlocked: true
    })
  })

  test('surfaces unauthorized Kiro accounts as reauthentication-required state', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-unauthorized',
      name: 'Unauthorized Kiro',
      status: 'unauthorized',
      isActive: 'true',
      schedulable: 'false',
      tokenExpiresAt: '2026-04-20T00:00:00.000Z'
    })

    expect(account.statusDetail).toEqual({
      state: 'unauthorized',
      label: '待重新登录',
      tone: 'danger',
      bucket: 'other',
      routingBlocked: true
    })
  })

  test('surfaces active Kiro accounts with the reference-style active status wording', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-active',
      name: 'Active Kiro',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      tokenExpiresAt: '2026-04-20T00:00:00.000Z'
    })

    expect(account.statusDetail).toEqual({
      state: 'active',
      label: '活跃',
      tone: 'success',
      bucket: 'normal',
      routingBlocked: false
    })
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

  test('normalizes a single public account lookup returned from redis', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-public-1',
      name: 'Kiro Public',
      isActive: 'true',
      schedulable: 'true',
      status: 'active',
      expiresAt: '2026-04-20T00:00:00.000Z',
      subscriptionExpiresAt: ''
    })

    const account = await kiroAccountService.getPublicAccount('kiro-public-1')

    expect(account).toEqual(
      expect.objectContaining({
        id: 'kiro-public-1',
        platform: 'kiro',
        isActive: true,
        schedulable: true,
        tokenExpiresAt: '2026-04-20T00:00:00.000Z',
        subscriptionExpiresAt: '',
        expiresAt: '',
        statusDetail: {
          state: 'active',
          label: '活跃',
          tone: 'success',
          bucket: 'normal',
          routingBlocked: false
        }
      })
    )
  })

  test('hydrates temp-unavailable overlay state for single public account lookups by default', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-public-overlay',
      name: 'Kiro Public Overlay',
      isActive: 'true',
      schedulable: 'true',
      status: 'active',
      tokenExpiresAt: '2026-04-20T00:00:00.000Z'
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:kiro-public-overlay': {
        remainingSeconds: 45,
        cooldownSeconds: 60,
        reason: 'account_suspended'
      }
    })

    const account = await kiroAccountService.getPublicAccount('kiro-public-overlay')

    expect(upstreamErrorHelper.getAllTempUnavailable).toHaveBeenCalledTimes(1)
    expect(account).toEqual(
      expect.objectContaining({
        id: 'kiro-public-overlay',
        schedulable: false,
        tempUnavailable: true,
        tempUnavailableDetail: {
          active: true,
          reason: 'account_suspended',
          cooldownSeconds: 60,
          remainingSeconds: 45
        },
        statusDetail: {
          state: 'temp_unavailable',
          label: '暂停冷却',
          tone: 'warning',
          bucket: 'other',
          routingBlocked: true
        }
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('hydrates usage stats for the account list when redis exposes them', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-usage-1',
        name: 'Kiro Usage',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])
    redis.getAccountUsageStats.mockResolvedValue({
      totalRequests: 12,
      promptTokens: 345,
      completionTokens: 678
    })

    const accounts = await kiroAccountService.getAllAccounts()

    expect(redis.getAccountUsageStats).toHaveBeenCalledWith('kiro-usage-1', 'kiro')
    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-usage-1',
        usage: {
          totalRequests: 12,
          promptTokens: 345,
          completionTokens: 678
        }
      })
    ])
  })

  test('hydrates kiro quota snapshot from cached balance data for the account list', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-quota-1',
        name: 'Kiro Quota',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])
    redis.getAccountBalance.mockResolvedValue({
      status: 'success',
      queryMethod: 'api',
      lastRefreshAt: '2026-04-18T09:00:00.000Z',
      ttlSeconds: 300,
      balance: null,
      currency: 'USD',
      quota: {
        totalLimit: 1000,
        currentUsage: 125,
        remainingQuota: 875,
        exhausted: false,
        nextReset: '2026-04-19T00:00:00.000Z',
        resourceType: 'requests'
      }
    })

    const accounts = await kiroAccountService.getAllAccounts()

    expect(redis.getAccountBalance).toHaveBeenCalledWith('kiro', 'kiro-quota-1')
    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-quota-1',
        kiroQuota: {
          status: 'success',
          queryMethod: 'api',
          lastRefreshAt: '2026-04-18T09:00:00.000Z',
          ttlSeconds: 300,
          balance: null,
          quota: {
            totalLimit: 1000,
            currentUsage: 125,
            remainingQuota: 875,
            exhausted: false,
            nextReset: '2026-04-19T00:00:00.000Z',
            resourceType: 'requests'
          }
        }
      })
    ])
  })

  test('classifies exhausted cached Kiro quota as a quota state instead of manual pause', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-quota-exhausted',
        name: 'Kiro Quota Exhausted',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])
    redis.getAccountBalance.mockResolvedValue({
      status: 'success',
      queryMethod: 'api',
      quota: {
        totalLimit: 1000,
        currentUsage: 1000,
        remainingQuota: 0,
        exhausted: true,
        nextReset: '2026-04-19T00:00:00.000Z',
        resourceType: 'AGENTIC_REQUEST'
      }
    })

    const accounts = await kiroAccountService.getAllAccounts()

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-quota-exhausted',
        statusDetail: {
          state: 'quota_exhausted',
          label: '配额耗尽',
          tone: 'warning',
          bucket: 'other',
          routingBlocked: true
        }
      })
    ])
  })

  test('does not classify a Kiro account as quota exhausted when aggregate quota still remains', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-quota-aggregate-remaining',
        name: 'Kiro Aggregate Remaining',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])
    redis.getAccountBalance.mockResolvedValue({
      status: 'success',
      queryMethod: 'api',
      quota: {
        totalLimit: 100,
        currentUsage: 100,
        remainingQuota: 0,
        aggregateTotalLimit: 120,
        aggregateCurrentUsage: 112,
        aggregateRemainingQuota: 8,
        exhausted: false,
        nextReset: '2026-04-19T00:00:00.000Z',
        resourceType: 'AGENTIC_REQUEST'
      }
    })

    const accounts = await kiroAccountService.getAllAccounts()

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-quota-aggregate-remaining',
        statusDetail: {
          state: 'active',
          label: '活跃',
          tone: 'success',
          bucket: 'normal',
          routingBlocked: false
        }
      })
    ])
  })

  test('derives tempUnavailable from overlay state without persisting a mirrored record field', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-overlay',
        name: 'Kiro Overlay',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])

    const accounts = await kiroAccountService.getAllAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {
        'kiro:kiro-overlay': { remainingSeconds: 45 }
      }
    })

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-overlay',
        schedulable: false,
        tempUnavailable: true
      })
    ])
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('classifies temp-unavailable overlays as temporary protection instead of manual unschedulable state', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-overlay-classification',
        name: 'Kiro Overlay Classification',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-20T00:00:00.000Z'
      }
    ])

    const accounts = await kiroAccountService.getAllAccounts({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      tempUnavailableMap: {
        'kiro:kiro-overlay-classification': {
          remainingSeconds: 45,
          cooldownSeconds: 60
        }
      }
    })

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-overlay-classification',
        statusDetail: {
          state: 'temp_unavailable',
          label: '临时暂停',
          tone: 'warning',
          bucket: 'other',
          routingBlocked: true
        }
      })
    ])
    for (const [, updates] of redis.setKiroAccount.mock.calls) {
      expect(updates).not.toHaveProperty('tempUnavailable')
    }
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

  test('keeps malformed refresh backoff metadata closed instead of refreshing immediately', async () => {
    const requestRefresh = jest.fn()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-malformed-backoff',
      name: 'Malformed Backoff',
      status: 'temp_error',
      isActive: 'true',
      schedulable: 'false',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T12:05:00.000Z',
      nextRefreshAfter: 'not-a-real-timestamp',
      lastRefreshError: 'Kiro token refresh failed: upstream unavailable'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-malformed-backoff', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual({
      accountId: 'kiro-malformed-backoff',
      refreshed: false,
      deferred: true,
      reason: 'refresh_backoff_active',
      nextRefreshAfter: 'not-a-real-timestamp'
    })
    expect(requestRefresh).not.toHaveBeenCalled()
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
  })

  test('forces refresh outside the lead window and stored backoff when auth recovery requests it', async () => {
    const requestRefresh = jest.fn(async () => ({
      accessToken: 'forced-access-token',
      refreshToken: 'forced-refresh-token',
      expiresIn: 1800,
      authenticationMethod: 'builder_id'
    }))

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-force-refresh',
      name: 'Force Refresh',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      accessToken: 'old-access-token',
      refreshToken: 'builder-refresh',
      tokenExpiresAt: '2026-04-16T18:00:00.000Z',
      nextRefreshAfter: '2026-04-16T19:00:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-force-refresh', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      force: true,
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-force-refresh',
        refreshed: true
      })
    )
    expect(requestRefresh).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://oidc.us-east-1.amazonaws.com/token'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-force-refresh',
      expect.objectContaining({
        accessToken: 'forced-access-token',
        refreshToken: 'forced-refresh-token',
        nextRefreshAfter: '',
        lastRefreshError: ''
      })
    )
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
    expect(auditClient.lpush).toHaveBeenCalledWith('kiro:audit:kiro-builder', expect.any(String))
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

    expect(result).toEqual(
      expect.objectContaining({ accountId: 'kiro-created-ready', refreshed: true })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-created-ready',
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        accessToken: 'ready-access-token'
      })
    )
  })

  test('preserves an explicit soft pause when a created account refresh succeeds', async () => {
    const requestRefresh = jest.fn(async () => ({
      accessToken: 'paused-access-token',
      refreshToken: 'paused-refresh-token',
      expiresIn: 1800,
      authenticationMethod: 'builder_id'
    }))

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-created-paused',
      name: 'Created Paused',
      status: 'created',
      isActive: 'true',
      schedulable: 'false',
      adminSoftPaused: 'true',
      authenticationMethod: 'builder_id',
      clientId: 'builder-client',
      clientSecret: 'builder-secret',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-created-paused', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({ accountId: 'kiro-created-paused', refreshed: true })
    )
    const persistedUpdates = redis.setKiroAccount.mock.calls[0][1]
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-created-paused',
      expect.objectContaining({
        status: 'active',
        accessToken: 'paused-access-token'
      })
    )
    expect(persistedUpdates.schedulable).toBeUndefined()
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

  test('promotes temp_error accounts back to active when refresh fails but the current token still works', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-temp-error-live-token',
      name: 'Temp Error Live Token',
      status: 'temp_error',
      isActive: 'true',
      schedulable: 'false',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T12:05:00.000Z',
      lastRefreshError: 'Kiro token refresh failed: upstream unavailable',
      errorMessage: 'Kiro credentials require re-authentication after refresh failure',
      nextRefreshAfter: ''
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-temp-error-live-token', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 503
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-temp-error-live-token',
        refreshed: false,
        deferred: true,
        usedExistingToken: true
      })
    )

    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-temp-error-live-token',
      expect.objectContaining({
        status: 'active',
        schedulable: 'true',
        errorMessage: '',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
  })

  test('does not auto-resume scheduling when a temp_error account is soft-paused but its token is still valid', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-temp-error-soft-paused',
      name: 'Temp Error Soft Paused',
      status: 'temp_error',
      isActive: 'true',
      schedulable: 'false',
      adminSoftPaused: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T12:05:00.000Z',
      lastRefreshError: 'Kiro token refresh failed: upstream unavailable',
      nextRefreshAfter: ''
    })

    await kiroAccountService.refreshAccountIfNeeded('kiro-temp-error-soft-paused', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 503
        throw error
      }),
      lockService: tokenRefreshService
    })

    const persistedUpdates = redis.setKiroAccount.mock.calls[0][1]
    expect(persistedUpdates).toEqual(
      expect.objectContaining({
        status: 'active',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(persistedUpdates.schedulable).toBeUndefined()
  })

  test('preserves created status when refresh fails but an unexpired access token still works', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-created-deferred',
      name: 'Created Deferred',
      status: 'created',
      isActive: 'true',
      schedulable: 'false',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-created-deferred', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 503
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-created-deferred',
        refreshed: false,
        deferred: true,
        usedExistingToken: true,
        classification: 'transient',
        reason: 'refresh_unavailable'
      })
    )
    const persistedUpdates = redis.setKiroAccount.mock.calls[0][1]
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-created-deferred',
      expect.objectContaining({
        status: 'created',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(persistedUpdates.schedulable).toBeUndefined()
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-created-deferred',
        eventType: 'refresh_failed',
        classification: 'transient',
        deferred: true,
        status: 'created'
      })
    )
  })

  test('keeps the account active when refresh preparation fails but the current token still works', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-bad-config-live-token',
      name: 'Broken Builder Live Token',
      status: 'active',
      isActive: 'true',
      schedulable: 'false',
      accessToken: 'encrypted-access-token',
      authenticationMethod: 'builder_id',
      refreshToken: 'builder-refresh',
      expiresAt: '2026-04-16T12:05:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-bad-config-live-token', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-bad-config-live-token',
        refreshed: false,
        deferred: true,
        usedExistingToken: true,
        classification: 'error',
        reason: 'refresh_preparation_failed'
      })
    )

    const persistedUpdates = redis.setKiroAccount.mock.calls[0][1]
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-bad-config-live-token',
      expect.objectContaining({
        status: 'active',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(persistedUpdates.schedulable).toBeUndefined()
    expect(persistedUpdates.errorMessage).toBeUndefined()
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-bad-config-live-token',
        eventType: 'refresh_failed',
        classification: 'error',
        deferred: true,
        status: 'active'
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

  test('fails closed when refresh sees malformed token expiry metadata', async () => {
    const requestRefresh = jest.fn()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-invalid-expiry',
      name: 'Invalid Expiry',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: 'not-a-real-timestamp'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-invalid-expiry', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-invalid-expiry',
        refreshed: false,
        failed: true,
        classification: 'error',
        reason: 'refresh_preparation_failed',
        status: 'error'
      })
    )
    expect(requestRefresh).not.toHaveBeenCalled()
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-invalid-expiry',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed')
      })
    )
  })

  test('fails closed when refresh sees missing token expiry metadata for an active account', async () => {
    const requestRefresh = jest.fn()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-missing-expiry-refresh',
      name: 'Missing Expiry Refresh',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: ''
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-missing-expiry-refresh', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh,
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-missing-expiry-refresh',
        refreshed: false,
        failed: true,
        classification: 'error',
        reason: 'refresh_preparation_failed',
        status: 'error'
      })
    )
    expect(requestRefresh).not.toHaveBeenCalled()
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-missing-expiry-refresh',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
  })

  test('does not rewrite or audit the same malformed-expiry error state on every reconcile pass', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()
    const invalidMessage = 'Kiro token expiry metadata is invalid: garbage-expiry-value'

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'invalid-expiry-idempotent',
        name: 'Invalid Expiry Idempotent',
        isActive: 'true',
        schedulable: 'false',
        status: 'error',
        errorMessage: invalidMessage,
        tokenExpiresAt: 'garbage-expiry-value'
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
        id: 'invalid-expiry-idempotent',
        status: 'error',
        schedulable: false,
        errorMessage: invalidMessage
      })
    )
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(recordRefreshAuditEvent).not.toHaveBeenCalled()
  })

  test('clears expired runtime overlays and cooldowns before keeping malformed token expiry fail-closed', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()
    const invalidMessage = 'Kiro token expiry metadata is invalid: garbage-expiry-value'

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'invalid-expiry-runtime-cleanup',
        name: 'Invalid Expiry Runtime Cleanup',
        isActive: 'true',
        schedulable: 'false',
        status: 'error',
        errorMessage: invalidMessage,
        tokenExpiresAt: 'garbage-expiry-value',
        tempUnavailableAutoStopped: 'true',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
        rateLimitEndAt: '2026-04-16T11:59:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {
          'kiro:invalid-expiry-runtime-cleanup': { remainingSeconds: 0 }
        },
        persistAccount: redis.setKiroAccount,
        recordAuditEvent: recordRefreshAuditEvent
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'invalid-expiry-runtime-cleanup',
        status: 'error',
        schedulable: false,
        tempUnavailable: false,
        rateLimitStatus: '',
        errorMessage: invalidMessage
      })
    )
    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'invalid-expiry-runtime-cleanup',
      'kiro'
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'invalid-expiry-runtime-cleanup',
      expect.objectContaining({
        tempUnavailableAutoStopped: '',
        rateLimitStatus: '',
        rateLimitEndAt: '',
        rateLimitAutoStopped: ''
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'invalid-expiry-runtime-cleanup',
      'cooldown_cleared',
      expect.objectContaining({
        status: 'error',
        schedulable: false
      })
    )
  })

  test('marks active accounts with missing token expiry metadata as internal errors during reconcile', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'missing-expiry-reconcile',
        name: 'Missing Expiry Reconcile',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        accessToken: 'encrypted-access-token',
        refreshToken: 'encrypted-refresh-token',
        tokenExpiresAt: ''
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
        id: 'missing-expiry-reconcile',
        status: 'error',
        schedulable: false,
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'missing-expiry-reconcile',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'missing-expiry-reconcile',
      'state_changed',
      expect.objectContaining({
        fromStatus: 'active',
        toStatus: 'error',
        changedFields: expect.arrayContaining(['status', 'schedulable', 'errorMessage'])
      })
    )
  })

  test('marks schedulable active accounts with blank tokens and blank expiry as internal errors during reconcile', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'missing-expiry-routable',
        name: 'Missing Expiry Routable',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        accessToken: '',
        refreshToken: '',
        tokenExpiresAt: ''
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
        id: 'missing-expiry-routable',
        status: 'error',
        schedulable: false,
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'missing-expiry-routable',
      expect.objectContaining({
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'missing-expiry-routable',
      'state_changed',
      expect.objectContaining({
        fromStatus: 'active',
        toStatus: 'error',
        changedFields: expect.arrayContaining(['status', 'schedulable', 'errorMessage'])
      })
    )
  })

  test('keeps active temp-unavailable recovery fail-closed when token expiry metadata is blank and tokens are missing', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'missing-expiry-temp-protected',
        name: 'Missing Expiry Temp Protected',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        accessToken: '',
        refreshToken: '',
        tokenExpiresAt: '',
        tempUnavailableAutoStopped: 'true'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap: {
          'kiro:missing-expiry-temp-protected': {
            remainingSeconds: 0,
            markedAt: '2026-04-16T12:00:00.000Z'
          }
        },
        persistAccount: redis.setKiroAccount,
        recordAuditEvent: recordRefreshAuditEvent
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'missing-expiry-temp-protected',
      'kiro'
    )
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'missing-expiry-temp-protected',
        status: 'error',
        schedulable: false,
        tempUnavailable: false,
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'missing-expiry-temp-protected',
      expect.objectContaining({
        tempUnavailableAutoStopped: '',
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
  })

  test('keeps active cooldown recovery fail-closed when token expiry metadata is blank and tokens are missing', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'missing-expiry-cooldown-protected',
        name: 'Missing Expiry Cooldown Protected',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        accessToken: '',
        refreshToken: '',
        tokenExpiresAt: '',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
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
        id: 'missing-expiry-cooldown-protected',
        status: 'error',
        schedulable: false,
        rateLimitStatus: '',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'missing-expiry-cooldown-protected',
      expect.objectContaining({
        rateLimitStatus: '',
        rateLimitEndAt: '',
        rateLimitAutoStopped: '',
        status: 'error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('token expiry metadata is missing')
      })
    )
  })

  test('does not force a created account without token expiry metadata into error during reconcile', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'created-no-expiry',
        name: 'Created No Expiry',
        isActive: 'true',
        schedulable: 'false',
        status: 'created',
        tokenExpiresAt: ''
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
        id: 'created-no-expiry',
        status: 'created',
        schedulable: false,
        errorMessage: undefined
      })
    )
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(recordRefreshAuditEvent).not.toHaveBeenCalled()
  })

  test('keeps temp protection in place when overlay state cannot be loaded', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'overlay-unknown',
        name: 'Overlay Unknown',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        tempUnavailableAutoStopped: 'true'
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

  test('does not treat ttl-less temp-unavailable overlays as active during reconcileAllAccountStates', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'overlay-no-ttl',
        name: 'Overlay No TTL',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      }
    ])
    // getAllTempUnavailable() now auto-clears ttl === -1 entries and does not surface them.
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({})

    const accounts = await kiroAccountService.reconcileAllAccountStates({
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      loadAccounts: redis.getAllKiroAccounts,
      persistAccount: redis.setKiroAccount
    })

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'overlay-no-ttl',
        status: 'active',
        schedulable: true,
        tempUnavailable: false
      })
    ])
    expect(upstreamErrorHelper.getAllTempUnavailable).toHaveBeenCalled()
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(upstreamErrorHelper.clearTempUnavailable).not.toHaveBeenCalled()
  })

  test('treats refresh lock infrastructure failure as an auto-retryable refresh degradation path', async () => {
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
        classification: 'transient',
        status: 'temp_error',
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-lock-failure',
      expect.objectContaining({
        status: 'temp_error',
        schedulable: 'false',
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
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
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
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
        errorMessage: '',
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

  test('restores scheduling when an expired cooldown is the only stale blocker without auto-stop markers', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'cooldown-no-marker',
        name: 'Cooldown No Marker',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        errorMessage: 'Cooldown still in effect',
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
        id: 'cooldown-no-marker',
        status: 'active',
        schedulable: true,
        errorMessage: '',
        rateLimitStatus: ''
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'cooldown-no-marker',
      expect.objectContaining({
        schedulable: 'true',
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
  })

  test('forces an explicit soft pause back to unschedulable when drift made it schedulable', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'soft-pause-drift',
        name: 'Soft Pause Drift',
        isActive: 'true',
        schedulable: 'true',
        adminSoftPaused: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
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
        id: 'soft-pause-drift',
        status: 'active',
        schedulable: false
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'soft-pause-drift',
      expect.objectContaining({
        schedulable: 'false'
      })
    )
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'soft-pause-drift',
      'state_changed',
      expect.objectContaining({
        fromSchedulable: true,
        toSchedulable: false,
        changedFields: expect.arrayContaining(['schedulable'])
      })
    )
  })

  test('fails closed when a limited cooldown is missing its end timestamp', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'cooldown-missing-end',
        name: 'Cooldown Missing End',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        rateLimitStatus: 'limited'
      },
      {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {},
        persistAccount: redis.setKiroAccount
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'cooldown-missing-end',
        status: 'active',
        schedulable: false,
        rateLimitStatus: 'limited'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'cooldown-missing-end',
      expect.objectContaining({
        schedulable: 'false',
        rateLimitAutoStopped: 'true'
      })
    )
  })

  test('clears expired overlays without undoing an admin soft pause', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'admin-soft-paused',
        name: 'Admin Soft Paused',
        isActive: 'true',
        schedulable: 'false',
        adminSoftPaused: 'true',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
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
        id: 'admin-soft-paused',
        status: 'active',
        schedulable: false,
        tempUnavailable: false,
        rateLimitStatus: ''
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'admin-soft-paused',
      expect.objectContaining({
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
    expect(redis.setKiroAccount).not.toHaveBeenCalledWith(
      'admin-soft-paused',
      expect.objectContaining({
        schedulable: 'true'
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
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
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

  test('keeps transient refresh temp_error accounts unschedulable after overlay cleanup without auto-recovering them', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'temp-recovered',
        name: 'Temp Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        errorMessage: 'Transient upstream failure',
        lastRefreshError: 'Kiro token refresh failed: upstream timeout',
        nextRefreshAfter: '2026-04-16T12:05:00.000Z',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        tempUnavailableAutoStopped: 'true'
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
        status: 'temp_error',
        schedulable: false,
        errorMessage: 'Transient upstream failure',
        tempUnavailable: false
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'temp-recovered',
      expect.objectContaining({
        tempUnavailableAutoStopped: ''
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
    expect(recordRefreshAuditEvent).not.toHaveBeenCalledWith(
      'temp-recovered',
      'state_changed',
      expect.anything()
    )
  })

  test('keeps temp_error status when cooldown metadata clears without a real refresh recovery', async () => {
    const recordRefreshAuditEvent = jest.fn().mockResolvedValue()

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'combined-recovered',
        name: 'Combined Recovered',
        isActive: 'true',
        schedulable: 'false',
        status: 'temp_error',
        errorMessage: 'Transient upstream failure',
        lastRefreshError: 'Kiro token refresh failed: upstream timeout',
        nextRefreshAfter: '2026-04-16T12:05:00.000Z',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        tempUnavailableAutoStopped: 'true',
        rateLimitStatus: 'limited',
        rateLimitAutoStopped: 'true',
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
        id: 'combined-recovered',
        status: 'temp_error',
        schedulable: false,
        tempUnavailable: false,
        rateLimitStatus: ''
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'combined-recovered',
      expect.objectContaining({
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
    expect(recordRefreshAuditEvent).toHaveBeenCalledWith(
      'combined-recovered',
      'cooldown_cleared',
      expect.objectContaining({
        status: 'temp_error',
        schedulable: false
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
        rateLimitStatus: '',
        rateLimitEndAt: ''
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('promotes legacy created IDC accounts with live tokens into active schedulable state during reconciliation', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'legacy-created-idc',
        name: 'Legacy Created IDC',
        isActive: 'true',
        schedulable: 'false',
        status: 'created',
        authenticationMethod: 'idc',
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        clientId: 'client-id',
        clientSecret: 'client-secret'
      },
      {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        tempUnavailableMap: {},
        persistAccount: redis.setKiroAccount
      }
    )

    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'legacy-created-idc',
        status: 'active',
        schedulable: true,
        tempUnavailable: false
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'legacy-created-idc',
      expect.objectContaining({
        status: 'active',
        schedulable: 'true'
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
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
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        tempUnavailableAutoStopped: 'true',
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

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'success-recovered',
      'kiro'
    )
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

  test('treats expired temp-unavailable metadata as recoverable and repairs stale schedulable drift without markers', async () => {
    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'expired-temp-overlay',
        name: 'Expired Temp Overlay',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap: {
          'kiro:expired-temp-overlay': {
            remainingSeconds: 0,
            markedAt: '2026-04-16T12:00:00.000Z'
          }
        },
        persistAccount: redis.setKiroAccount
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'expired-temp-overlay',
      'kiro'
    )
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'expired-temp-overlay',
        status: 'active',
        schedulable: true,
        tempUnavailable: false
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'expired-temp-overlay',
      expect.objectContaining({
        schedulable: 'true'
      })
    )
    expectLastPersistedUpdateToAvoidTempUnavailableMirror()
  })

  test('fails closed when clearing an expired temp-unavailable overlay metadata entry throws', async () => {
    upstreamErrorHelper.clearTempUnavailable.mockRejectedValue(
      new Error('overlay redis unavailable')
    )

    const tempUnavailableMap = {
      'kiro:expired-temp-overlay-failure': {
        remainingSeconds: 0,
        markedAt: '2026-04-16T12:00:00.000Z'
      }
    }

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'expired-temp-overlay-failure',
        name: 'Expired Temp Overlay Failure',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap,
        persistAccount: redis.setKiroAccount
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'expired-temp-overlay-failure',
      'kiro'
    )
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'expired-temp-overlay-failure',
        status: 'active',
        schedulable: false,
        tempUnavailable: true
      })
    )
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(tempUnavailableMap['kiro:expired-temp-overlay-failure']).toEqual(
      expect.objectContaining({ remainingSeconds: 0 })
    )
  })

  test('fails closed when temp-unavailable clearing does not confirm delete success', async () => {
    upstreamErrorHelper.clearTempUnavailable.mockResolvedValue(false)

    const tempUnavailableMap = {
      'kiro:expired-temp-overlay-false': {
        remainingSeconds: 0,
        markedAt: '2026-04-16T12:00:00.000Z'
      }
    }

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'expired-temp-overlay-false',
        name: 'Expired Temp Overlay False',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap,
        persistAccount: redis.setKiroAccount
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'expired-temp-overlay-false',
      'kiro'
    )
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'expired-temp-overlay-false',
        status: 'active',
        schedulable: false,
        tempUnavailable: true
      })
    )
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(tempUnavailableMap['kiro:expired-temp-overlay-false']).toEqual(
      expect.objectContaining({ remainingSeconds: 0 })
    )
  })

  test('does not fail open when success-based temp-unavailable clearing throws', async () => {
    upstreamErrorHelper.clearTempUnavailable.mockRejectedValue(
      new Error('overlay redis unavailable')
    )

    const tempUnavailableMap = {
      'kiro:success-recovered-failure': {
        markedAt: '2026-04-16T12:00:00.000Z',
        remainingSeconds: 120
      }
    }

    const reconciled = await kiroAccountService.reconcileAccountState(
      {
        id: 'success-recovered-failure',
        name: 'Success Recovered Failure',
        isActive: 'true',
        schedulable: 'false',
        status: 'active',
        tokenExpiresAt: '2026-04-16T12:45:00.000Z',
        lastUsedAt: '2026-04-16T12:05:00.000Z'
      },
      {
        now: Date.parse('2026-04-16T12:06:00.000Z'),
        tempUnavailableMap,
        persistAccount: redis.setKiroAccount
      }
    )

    expect(upstreamErrorHelper.clearTempUnavailable).toHaveBeenCalledWith(
      'success-recovered-failure',
      'kiro'
    )
    expect(reconciled).toEqual(
      expect.objectContaining({
        id: 'success-recovered-failure',
        status: 'active',
        schedulable: false,
        tempUnavailable: true
      })
    )
    expect(redis.setKiroAccount).not.toHaveBeenCalled()
    expect(tempUnavailableMap['kiro:success-recovered-failure']).toEqual(
      expect.objectContaining({
        markedAt: '2026-04-16T12:00:00.000Z'
      })
    )
  })

  test('puts suspended or entitlement-blocked refresh 403s into cooldown instead of unauthorized', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-blocked-refresh',
      name: 'Blocked Refresh',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-blocked-refresh', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error(
          'ACCOUNT_SUSPENDED: access denied because subscription entitlement was revoked'
        )
        error.statusCode = 403
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-blocked-refresh',
        refreshed: false,
        failed: true,
        reason: 'account_suspended',
        status: 'active',
        cooldownSeconds: 86400
      })
    )
    expect(result.unauthorized).not.toBe(true)
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-blocked-refresh',
      expect.objectContaining({
        status: 'active',
        schedulable: 'false',
        tempUnavailableAutoStopped: 'true',
        errorMessage: expect.stringContaining('ACCOUNT_SUSPENDED'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: '2026-04-17T12:00:00.000Z'
      })
    )
    expect(redis.setKiroAccount.mock.calls.at(-1)?.[1]?.isActive).toBeUndefined()
    expect(upstreamErrorHelper.markTempUnavailable).toHaveBeenCalledWith(
      'kiro-blocked-refresh',
      'kiro',
      403,
      86400,
      expect.objectContaining({
        reason: 'account_suspended',
        message: expect.stringContaining('ACCOUNT_SUSPENDED')
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-blocked-refresh',
        eventType: 'account_suspended',
        status: 'active',
        cooldownReason: 'account_suspended'
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[1][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-blocked-refresh',
        eventType: 'refresh_failed',
        status: 'active',
        cooldownSeconds: 86400
      })
    )
  })

  test('keeps cooldown-like refresh 403s out of blocked status', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-rate-limited-403',
      name: 'Rate Limited 403',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-rate-limited-403', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('rate limit exceeded: too many requests, retry later')
        error.statusCode = 403
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-rate-limited-403',
        refreshed: false,
        failed: true,
        classification: 'transient',
        reason: 'refresh_unavailable',
        status: 'temp_error',
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(result.unauthorized).not.toBe(true)
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-rate-limited-403',
      expect.objectContaining({
        status: 'temp_error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('rate limit exceeded'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
  })

  test('keeps token-like refresh 403s mapped to unauthorized', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-expired-403',
      name: 'Expired 403',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-expired-403', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('refresh token invalid or expired')
        error.statusCode = 403
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-expired-403',
        refreshed: false,
        unauthorized: true,
        classification: 'auth',
        reason: 'refresh_unavailable',
        status: 'unauthorized'
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-expired-403',
      expect.objectContaining({
        status: 'unauthorized',
        schedulable: 'false',
        errorMessage: expect.stringContaining('re-authentication')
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

  test('uses temp_error backoff instead of terminal error when an expired token hits a transient refresh failure', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-expired-transient',
      name: 'Expired Transient',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      tokenExpiresAt: '2026-04-16T11:59:00.000Z'
    })

    const result = await kiroAccountService.refreshAccountIfNeeded('kiro-expired-transient', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      requestRefresh: jest.fn(async () => {
        const error = new Error('upstream unavailable')
        error.statusCode = 503
        throw error
      }),
      lockService: tokenRefreshService
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-expired-transient',
        refreshed: false,
        failed: true,
        classification: 'transient',
        reason: 'refresh_unavailable',
        status: 'temp_error',
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-expired-transient',
      expect.objectContaining({
        status: 'temp_error',
        schedulable: 'false',
        errorMessage: expect.stringContaining('upstream unavailable'),
        lastRefreshError: expect.stringContaining('Kiro token refresh failed'),
        nextRefreshAfter: expect.any(String)
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-expired-transient',
        eventType: 'refresh_failed',
        classification: 'transient',
        status: 'temp_error',
        nextRefreshAfter: expect.any(String)
      })
    )
  })

  test('marks runtime 429s as limited with a short cooldown window', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-rate-limited',
      name: 'Rate Limited',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      tokenExpiresAt: '2026-04-16T13:00:00.000Z'
    })

    const result = await kiroAccountService.markAccountRateLimited('kiro-rate-limited', {
      now: Date.parse('2026-04-16T12:00:00.000Z'),
      attempt: 2
    })

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-rate-limited',
        rateLimited: true,
        cooldownSeconds: 240
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-rate-limited',
      expect.objectContaining({
        rateLimitStatus: 'limited',
        schedulable: 'false',
        rateLimitAutoStopped: 'true',
        rateLimitedAt: '2026-04-16T12:00:00.000Z',
        rateLimitEndAt: '2026-04-16T12:04:00.000Z'
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-rate-limited',
        eventType: 'rate_limited',
        cooldownSeconds: 240
      })
    )
  })

  test('marks suspended runtime responses as cooldowned instead of permanently blocked', async () => {
    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro-blocked-runtime',
      name: 'Blocked Runtime',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      tokenExpiresAt: '2026-04-16T13:00:00.000Z'
    })

    const result = await kiroAccountService.markAccountSuspended(
      'kiro-blocked-runtime',
      'ACCOUNT_SUSPENDED: entitlement revoked',
      {
        now: Date.parse('2026-04-16T12:00:00.000Z')
      }
    )

    expect(result).toEqual(
      expect.objectContaining({
        accountId: 'kiro-blocked-runtime',
        suspended: true,
        status: 'active',
        cooldownReason: 'account_suspended',
        cooldownSeconds: 86400
      })
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-blocked-runtime',
      expect.objectContaining({
        status: 'active',
        schedulable: 'false',
        tempUnavailableAutoStopped: 'true',
        errorMessage: 'ACCOUNT_SUSPENDED: entitlement revoked',
        nextRefreshAfter: '2026-04-17T12:00:00.000Z'
      })
    )
    expect(upstreamErrorHelper.markTempUnavailable).toHaveBeenCalledWith(
      'kiro-blocked-runtime',
      'kiro',
      403,
      86400,
      expect.objectContaining({
        reason: 'account_suspended',
        message: 'ACCOUNT_SUSPENDED: entitlement revoked'
      })
    )
    expect(JSON.parse(auditClient.lpush.mock.calls[0][1])).toEqual(
      expect.objectContaining({
        accountId: 'kiro-blocked-runtime',
        eventType: 'account_suspended',
        status: 'active',
        cooldownReason: 'account_suspended',
        cooldownSeconds: 86400
      })
    )
  })
})
