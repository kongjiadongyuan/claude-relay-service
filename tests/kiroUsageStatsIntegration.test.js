const routers = []

jest.mock(
  'express',
  () => ({
    Router: jest.fn(() => {
      const router = {
        get: jest.fn(),
        post: jest.fn(),
        put: jest.fn(),
        delete: jest.fn()
      }
      routers.push(router)
      return router
    })
  }),
  { virtual: true }
)

jest.mock('../config/config', () => ({
  system: {
    timezoneOffset: 8
  }
}))

jest.mock('../src/middleware/auth', () => ({
  authenticateAdmin: jest.fn((_req, _res, next) => next())
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  start: jest.fn()
}))

jest.mock('../src/services/apiKeyService', () => ({
  getAllApiKeysFast: jest.fn()
}))

jest.mock('../src/services/account/claudeAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/claudeConsoleAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/geminiAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/geminiApiAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/openaiAccountService', () => ({
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/openaiResponsesAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/droidAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/bedrockAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/ccrAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/kiroAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn(),
  getPublicAccount: jest.fn()
}))
jest.mock('../src/utils/upstreamErrorHelper', () => ({
  getAllTempUnavailable: jest.fn()
}))
jest.mock('../src/services/pricingService', () => ({
  getModelPricing: jest.fn(() => null),
  getStatus: jest.fn(() => ({}))
}))
jest.mock('../src/utils/costCalculator', () => ({
  calculateCost: jest.fn(() => ({ costs: { total: 0 } })),
  formatCost: jest.fn((cost) => `$${Number(cost).toFixed(6)}`)
}))

const redis = require('../src/models/redis')
const apiKeyService = require('../src/services/apiKeyService')
const claudeAccountService = require('../src/services/account/claudeAccountService')
const claudeConsoleAccountService = require('../src/services/account/claudeConsoleAccountService')
const geminiAccountService = require('../src/services/account/geminiAccountService')
const geminiApiAccountService = require('../src/services/account/geminiApiAccountService')
const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')
const droidAccountService = require('../src/services/account/droidAccountService')
const bedrockAccountService = require('../src/services/account/bedrockAccountService')
const ccrAccountService = require('../src/services/account/ccrAccountService')
const kiroAccountService = require('../src/services/account/kiroAccountService')
const CostCalculator = require('../src/utils/costCalculator')

require('../src/routes/admin/usageStats')
require('../src/routes/admin/dashboard')
require('../src/routes/admin/kiroAccounts')

function createResponse() {
  const res = {
    statusCode: 200,
    body: null,
    json: jest.fn((payload) => {
      res.body = payload
      return res
    }),
    status: jest.fn((code) => {
      res.statusCode = code
      return res
    })
  }
  return res
}

function findGetHandler(path) {
  for (const router of routers) {
    const route = router.get.mock.calls.find((call) => call[0] === path)
    if (route) {
      return route[route.length - 1]
    }
  }
  return null
}

function mockTrendIndexData(storageGranularity, modelName = 'kiro:model:with:colon') {
  const usageIndexPrefix = `account_usage:${storageGranularity}:index:`
  const modelIndexPrefix = `account_usage:model:${storageGranularity}:index:`
  const usageKeyPrefix = `account_usage:${storageGranularity}:kiro|kiro-1:`
  const modelKeyPrefix = `account_usage:model:${storageGranularity}:kiro|kiro-1:${modelName}:`

  redis.client = {
    smembers: jest.fn(async (key) => {
      if (key.startsWith(usageIndexPrefix)) {
        return ['kiro|kiro-1']
      }
      if (key.startsWith(modelIndexPrefix)) {
        return [`kiro|kiro-1:${modelName}`]
      }
      return []
    }),
    get: jest.fn(async () => '1'),
    setex: jest.fn(async () => 'OK')
  }
  redis.batchHgetallChunked = jest.fn(async (keys) =>
    keys.map((key) => {
      if (key.startsWith(usageKeyPrefix)) {
        return {
          inputTokens: '4',
          outputTokens: '1',
          allTokens: '5',
          requests: '2'
        }
      }
      if (key.startsWith(modelKeyPrefix)) {
        return {
          inputTokens: '4',
          outputTokens: '1'
        }
      }
      return {}
    })
  )
  redis.scanKeys = jest.fn().mockResolvedValue([])
}

describe('Task 7 Kiro usage stats integration', () => {
  beforeEach(() => {
    CostCalculator.calculateCost.mockImplementation((_usage, model) => ({
      costs: {
        total: model === 'kiro:model:with:colon' ? 4.2 : 0
      }
    }))
    CostCalculator.formatCost.mockImplementation((cost) => `$${Number(cost).toFixed(6)}`)

    redis.getGlobalStats = jest.fn().mockResolvedValue({
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreateTokens: 0,
      cacheReadTokens: 0,
      allTokens: 0
    })
    redis.getApiKeyCount = jest.fn().mockResolvedValue({ total: 1, active: 1 })
    redis.getAllOpenAIAccounts = jest.fn().mockResolvedValue([])
    redis.getTodayStats = jest.fn().mockResolvedValue({
      apiKeysCreatedToday: 0,
      requestsToday: 0,
      tokensToday: 0,
      inputTokensToday: 0,
      outputTokensToday: 0,
      cacheCreateTokensToday: 0,
      cacheReadTokensToday: 0
    })
    redis.getSystemAverages = jest.fn().mockResolvedValue({ systemRPM: 0, systemTPM: 0 })
    redis.getRealtimeSystemMetrics = jest.fn().mockResolvedValue({ realtimeRPM: 0, realtimeTPM: 0 })
    redis.getAccountUsageStats = jest.fn().mockResolvedValue({
      accountId: 'kiro-1',
      total: { allTokens: 0, requests: 0 },
      daily: { allTokens: 0, requests: 0, cost: 0 },
      monthly: { allTokens: 0, requests: 0 },
      averages: { rpm: 0, tpm: 0, dailyRequests: 0, dailyTokens: 0 }
    })
    redis.scanAndGetAllChunked = jest.fn().mockResolvedValue([])
    redis.getClientSafe = jest.fn().mockReturnValue({
      hgetall: jest.fn().mockResolvedValue({})
    })
    redis.getKiroAccount = jest.fn().mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro Builder',
      createdAt: '2026-04-01T00:00:00.000Z',
      status: 'active',
      isActive: 'true'
    })
    redis.getAccountBalance = jest.fn().mockResolvedValue({
      balance: null,
      currency: 'USD',
      lastRefreshAt: '2026-04-17T00:00:00.000Z',
      queryMethod: 'api',
      status: 'success',
      errorMessage: '',
      rawData: null,
      quota: {
        totalLimit: 1000,
        currentUsage: 125,
        remainingQuota: 875,
        exhausted: false,
        nextReset: '2026-04-18T00:00:00.000Z',
        resourceType: 'requests'
      },
      ttlSeconds: 300
    })
    redis.getKiroAuditEvents = jest.fn().mockResolvedValue([
      {
        accountId: 'kiro-1',
        eventType: 'refresh_succeeded',
        timestamp: '2026-04-17T00:05:00.000Z'
      }
    ])

    apiKeyService.getAllApiKeysFast.mockResolvedValue([])
    claudeAccountService.getAllAccounts.mockResolvedValue([])
    claudeConsoleAccountService.getAllAccounts.mockResolvedValue([])
    geminiAccountService.getAllAccounts.mockResolvedValue([])
    geminiApiAccountService.getAllAccounts.mockResolvedValue([])
    openaiResponsesAccountService.getAllAccounts.mockResolvedValue([])
    droidAccountService.getAllAccounts.mockResolvedValue([])
    bedrockAccountService.getAllAccounts.mockResolvedValue({ success: true, data: [] })
    ccrAccountService.getAllAccounts.mockResolvedValue([])
    kiroAccountService.getAllAccounts.mockResolvedValue([
      {
        id: 'kiro-1',
        name: 'Kiro Builder',
        status: 'active',
        isActive: true,
        schedulable: true
      }
    ])
    kiroAccountService.getAccount.mockImplementation(async (id) => {
      if (id === 'shared-1') {
        return {
          id: 'shared-1',
          name: 'Shared Kiro',
          status: 'active',
          isActive: 'true',
          schedulable: 'true'
        }
      }

      return {
        id: 'kiro-1',
        name: 'Kiro Builder',
        status: 'active',
        isActive: 'true',
        schedulable: 'true'
      }
    })
    kiroAccountService.getPublicAccount.mockImplementation(async (id) => {
      if (id === 'shared-1') {
        return {
          id: 'shared-1',
          name: 'Shared Kiro',
          status: 'active',
          isActive: true,
          schedulable: true,
          statusDetail: {
            state: 'active',
            label: '活跃',
            tone: 'success',
            bucket: 'normal',
            routingBlocked: false
          }
        }
      }

      return {
        id: 'kiro-1',
        name: 'Kiro Builder',
        status: 'active',
        isActive: true,
        schedulable: true,
        statusDetail: {
          state: 'active',
          label: '活跃',
          tone: 'success',
          bucket: 'normal',
          routingBlocked: false
        }
      }
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('redis.getAllAccountsUsageStats aggregates Kiro accounts across platform indexes', async () => {
    const client = {
      hgetall: jest.fn(async (key) => {
        if (key === 'claude:account:claude-1') {
          return {
            name: 'Claude One',
            email: 'claude@example.com',
            status: 'active',
            isActive: 'true'
          }
        }
        if (key === 'kiro:account:kiro-1') {
          return {
            name: 'Kiro One',
            status: 'active',
            isActive: 'true'
          }
        }
        return {}
      }),
      get: jest.fn(async () => null)
    }

    redis.client = client
    jest.spyOn(redis, 'getAllIdsByIndex').mockImplementation(async (indexKey) => {
      if (indexKey === 'claude:account:index') {
        return ['claude-1']
      }
      if (indexKey === 'kiro:account:index') {
        return ['kiro-1']
      }
      return []
    })
    jest
      .spyOn(redis, 'getAccountUsageStats')
      .mockImplementation(async (accountId, accountType) => ({
        accountId,
        total: { allTokens: accountType === 'kiro' ? 200 : 100, requests: 1 },
        daily: { allTokens: accountType === 'kiro' ? 200 : 100, requests: 1, cost: 0 },
        monthly: { allTokens: accountType === 'kiro' ? 200 : 100, requests: 1 },
        averages: { rpm: 0, tpm: 0, dailyRequests: 0, dailyTokens: 0 }
      }))

    const stats = await redis.getAllAccountsUsageStats()

    expect(stats).toHaveLength(2)
    expect(stats[0]).toEqual(
      expect.objectContaining({
        id: 'kiro-1',
        name: 'Kiro One',
        platform: 'kiro',
        accountType: 'kiro'
      })
    )
    expect(stats[1]).toEqual(
      expect.objectContaining({
        id: 'claude-1',
        name: 'Claude One',
        platform: 'claude',
        accountType: 'claude'
      })
    )
    expect(redis.getAccountUsageStats).toHaveBeenCalledWith('kiro-1', 'kiro')
  })

  test('api key usage records resolve Kiro account metadata', async () => {
    const handler = findGetHandler('/api-keys/:keyId/usage-records')
    const res = createResponse()

    redis.getApiKey = jest.fn().mockResolvedValue({ id: 'key-1', name: 'Primary Key' })
    redis.getUsageRecords = jest.fn().mockResolvedValue([
      {
        timestamp: '2026-04-17T00:10:00.000Z',
        accountId: 'kiro-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 12,
        outputTokens: 3,
        totalTokens: 15,
        cost: 0.15
      }
    ])

    await handler({ params: { keyId: 'key-1' }, query: {} }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.records[0]).toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        accountName: 'Kiro Builder',
        accountStatus: 'active',
        accountType: 'kiro',
        accountTypeName: 'Kiro'
      })
    )
  })

  test('api key usage records derive Kiro disabled state from the normalized public account shape', async () => {
    const handler = findGetHandler('/api-keys/:keyId/usage-records')
    const res = createResponse()

    redis.getApiKey = jest.fn().mockResolvedValue({ id: 'key-1', name: 'Primary Key' })
    redis.getUsageRecords = jest.fn().mockResolvedValue([
      {
        timestamp: '2026-04-17T00:10:00.000Z',
        accountId: 'kiro-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 12,
        outputTokens: 3,
        totalTokens: 15,
        cost: 0.15
      }
    ])
    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Disabled Kiro Raw',
      status: 'active',
      isActive: 'false',
      schedulable: 'false'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Disabled Kiro',
      status: 'active',
      isActive: false,
      schedulable: false,
      statusDetail: {
        state: 'disabled',
        label: '已停用',
        tone: 'neutral',
        bucket: 'other',
        routingBlocked: true
      }
    })

    await handler({ params: { keyId: 'key-1' }, query: {} }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.records[0]).toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        accountName: 'Disabled Kiro',
        accountStatus: 'disabled',
        accountStatusDetail: {
          state: 'disabled',
          label: '已停用',
          tone: 'neutral',
          bucket: 'other',
          routingBlocked: true
        },
        accountType: 'kiro'
      })
    )
  })

  test('single-account Kiro usage stats expose normalized status detail from the public getter', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-stats')
    const res = createResponse()

    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro Builder Raw',
      status: 'active',
      isActive: 'true',
      schedulable: 'true'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro Builder',
      status: 'active',
      isActive: true,
      schedulable: true,
      statusDetail: {
        state: 'active',
        label: '活跃',
        tone: 'success',
        bucket: 'normal',
        routingBlocked: false
      }
    })

    await handler(
      {
        params: { accountId: 'kiro-1' },
        query: { platform: 'kiro' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.accountInfo).toEqual(
      expect.objectContaining({
        name: 'Kiro Builder',
        status: 'active',
        statusDetail: {
          state: 'active',
          label: '活跃',
          tone: 'success',
          bucket: 'normal',
          routingBlocked: false
        },
        platform: 'kiro'
      })
    )
  })

  test('account usage records filter by both accountId and accountType/platform', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-records')
    const res = createResponse()

    apiKeyService.getAllApiKeysFast.mockResolvedValue([{ id: 'key-1', name: 'Primary Key' }])
    redis.getUsageRecords = jest.fn().mockResolvedValue([
      {
        timestamp: '2026-04-17T00:10:00.000Z',
        accountId: 'shared-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 12,
        outputTokens: 3,
        totalTokens: 15,
        cost: 0.15
      },
      {
        timestamp: '2026-04-17T00:11:00.000Z',
        accountId: 'shared-1',
        accountType: 'claude',
        model: 'claude-sonnet-4-5',
        inputTokens: 99,
        outputTokens: 1,
        totalTokens: 100,
        cost: 1
      }
    ])
    redis.getKiroAccount = jest.fn().mockResolvedValue({
      id: 'shared-1',
      name: 'Shared Kiro',
      status: 'active',
      isActive: 'true'
    })

    await handler(
      {
        params: { accountId: 'shared-1' },
        query: { platform: 'kiro' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.records).toHaveLength(1)
    expect(res.body.data.records[0]).toEqual(
      expect.objectContaining({
        accountId: 'shared-1',
        accountType: 'kiro',
        accountName: 'Shared Kiro'
      })
    )
  })

  test('account usage records include the normalized Kiro status detail for the selected account', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-records')
    const res = createResponse()

    apiKeyService.getAllApiKeysFast.mockResolvedValue([{ id: 'key-1', name: 'Primary Key' }])
    redis.getUsageRecords = jest.fn().mockResolvedValue([
      {
        timestamp: '2026-04-17T00:10:00.000Z',
        accountId: 'kiro-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 12,
        outputTokens: 3,
        totalTokens: 15,
        cost: 0.15
      }
    ])

    await handler(
      {
        params: { accountId: 'kiro-1' },
        query: { platform: 'kiro' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.records[0]).toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        accountName: 'Kiro Builder',
        accountType: 'kiro',
        accountStatus: 'active',
        accountStatusDetail: {
          state: 'active',
          label: '活跃',
          tone: 'success',
          bucket: 'normal',
          routingBlocked: false
        }
      })
    )
  })

  test('account usage records exclude legacy same-id records with no accountType when platform is known', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-records')
    const res = createResponse()

    apiKeyService.getAllApiKeysFast.mockResolvedValue([{ id: 'key-1', name: 'Primary Key' }])
    redis.getUsageRecords = jest.fn().mockResolvedValue([
      {
        timestamp: '2026-04-17T00:10:00.000Z',
        accountId: 'shared-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 12,
        outputTokens: 3,
        totalTokens: 15,
        cost: 0.15
      },
      {
        timestamp: '2026-04-17T00:11:00.000Z',
        accountId: 'shared-1',
        model: 'legacy-unknown',
        inputTokens: 99,
        outputTokens: 1,
        totalTokens: 100,
        cost: 1
      }
    ])
    redis.getKiroAccount = jest.fn().mockResolvedValue({
      id: 'shared-1',
      name: 'Shared Kiro',
      status: 'active',
      isActive: 'true'
    })

    await handler(
      {
        params: { accountId: 'shared-1' },
        query: { platform: 'kiro' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.records).toHaveLength(1)
    expect(res.body.data.records[0]).toEqual(
      expect.objectContaining({
        accountId: 'shared-1',
        accountType: 'kiro'
      })
    )
  })

  test('usage history accepts Kiro as a first-class platform', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-history')
    const res = createResponse()

    await handler(
      {
        params: { accountId: 'kiro-1' },
        query: { platform: 'kiro', days: 1 }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.overview.accountId).toBe('kiro-1')
  })

  test('usage history account info exposes the normalized Kiro status detail', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-history')
    const res = createResponse()

    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Disabled Kiro Raw',
      status: 'active',
      isActive: 'false',
      schedulable: 'false'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Disabled Kiro',
      status: 'active',
      isActive: false,
      schedulable: false,
      statusDetail: {
        state: 'disabled',
        label: '已停用',
        tone: 'neutral',
        bucket: 'other',
        routingBlocked: true
      }
    })

    await handler(
      {
        params: { accountId: 'kiro-1' },
        query: { platform: 'kiro', days: 1 }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.accountInfo).toEqual(
      expect.objectContaining({
        id: 'kiro-1',
        name: 'Disabled Kiro',
        platform: 'kiro',
        status: 'disabled',
        statusDetail: {
          state: 'disabled',
          label: '已停用',
          tone: 'neutral',
          bucket: 'other',
          routingBlocked: true
        }
      })
    )
  })

  test('usage history parses composite usage ids and colon-delimited model names', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-history')
    const res = createResponse()

    redis.scanAndGetAllChunked.mockImplementation(async (pattern) => {
      const dateKey = pattern.match(/(\d{4}-\d{2}-\d{2})$/)?.[1]
      if (pattern.startsWith('account_usage:model:daily:kiro|kiro-1:*:') && dateKey) {
        return [
          {
            key: `account_usage:model:daily:kiro|kiro-1:kiro:model:with:colon:${dateKey}`,
            data: { inputTokens: '4', outputTokens: '1' }
          }
        ]
      }
      return []
    })

    await handler(
      {
        params: { accountId: 'kiro-1' },
        query: { platform: 'kiro', days: 1 }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.summary.totalCost).toBeCloseTo(4.2, 6)
    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(
      expect.any(Object),
      'kiro:model:with:colon'
    )
  })

  test('hourly usage trend parses composite usage ids and colon-delimited model names', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()
    mockTrendIndexData('hourly')

    await handler({ query: { group: 'kiro', granularity: 'hour', days: 1 } }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    const populatedBucket = res.body.data.find((entry) => entry.accounts['kiro-1'])
    expect(populatedBucket.accounts['kiro-1'].cost).toBeCloseTo(4.2, 6)
    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(
      expect.any(Object),
      'kiro:model:with:colon'
    )
  })

  test('daily usage trend parses composite usage ids and colon-delimited model names', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()
    mockTrendIndexData('daily')

    await handler({ query: { group: 'kiro', granularity: 'day', days: 1 } }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data[0].accounts['kiro-1'].cost).toBeCloseTo(4.2, 6)
    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(
      expect.any(Object),
      'kiro:model:with:colon'
    )
  })

  test('dashboard includes Kiro platform statistics', async () => {
    const handler = findGetHandler('/dashboard')
    const res = createResponse()

    await handler({}, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.overview.totalAccounts).toBe(1)
    expect(res.body.data.overview.accountsByPlatform.kiro).toEqual(
      expect.objectContaining({
        total: 1,
        normal: 1
      })
    )
  })

  test('dashboard totals keep droid and Kiro accounts in the aggregate counts', async () => {
    const handler = findGetHandler('/dashboard')
    const res = createResponse()

    droidAccountService.getAllAccounts.mockResolvedValue([
      {
        id: 'droid-1',
        name: 'Droid Builder',
        status: 'active',
        isActive: 'true',
        schedulable: 'true'
      }
    ])

    await handler({}, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.overview.totalAccounts).toBe(2)
    expect(res.body.data.overview.normalAccounts).toBe(2)
  })

  test('kiro admin routes expose quota and audit timeline endpoints', async () => {
    const quotaHandler = findGetHandler('/:accountId/quota')
    const auditHandler = findGetHandler('/:accountId/audit-events')
    const quotaRes = createResponse()
    const auditRes = createResponse()

    await quotaHandler({ params: { accountId: 'kiro-1' } }, quotaRes)
    await auditHandler({ params: { accountId: 'kiro-1' }, query: { limit: 10 } }, auditRes)

    expect(quotaRes.body).toEqual({
      success: true,
      data: expect.objectContaining({
        accountId: 'kiro-1',
        platform: 'kiro',
        quota: expect.objectContaining({
          totalLimit: 1000,
          currentUsage: 125,
          remainingQuota: 875
        })
      })
    })
    expect(auditRes.body).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          accountId: 'kiro-1',
          eventType: 'refresh_succeeded'
        })
      ]
    })
  })
})
