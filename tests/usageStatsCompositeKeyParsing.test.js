const routers = []

jest.mock(
  'express',
  () => ({
    Router: jest.fn(() => {
      const router = {
        get: jest.fn(),
        post: jest.fn()
      }
      routers.push(router)
      return router
    })
  }),
  { virtual: true }
)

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

jest.mock('../src/utils/costCalculator', () => ({
  calculateCost: jest.fn(() => ({ costs: { total: 0.42 } })),
  formatCost: jest.fn((value) => `$${Number(value).toFixed(2)}`)
}))

jest.mock('../src/services/pricingService', () => ({
  getStatus: jest.fn(() => ({})),
  getModelPricing: jest.fn(() => null)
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

jest.mock('../src/services/account/ccrAccountService', () => ({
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
  getAllAccounts: jest.fn(),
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

jest.mock('../src/services/account/kiroAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))

jest.mock('../src/services/account/bedrockAccountService', () => ({
  getAllAccounts: jest.fn(),
  getAccount: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  client: {
    smembers: jest.fn(),
    get: jest.fn(),
    setex: jest.fn(),
    sadd: jest.fn()
  },
  batchHgetallChunked: jest.fn(),
  scanKeys: jest.fn(),
  getDateStringInTimezone: jest.fn((date = new Date()) =>
    new Date(date).toISOString().slice(0, 10)
  ),
  getDateInTimezone: jest.fn((date = new Date()) => new Date(date)),
  getAccountUsageStats: jest.fn(),
  getAccountUsageIdCandidates: jest.fn(),
  getClientSafe: jest.fn(),
  scanAndGetAllChunked: jest.fn()
}))

const redis = require('../src/models/redis')
const CostCalculator = require('../src/utils/costCalculator')
const bedrockAccountService = require('../src/services/account/bedrockAccountService')

const usageStatsRouter = require('../src/routes/admin/usageStats')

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
  const route = usageStatsRouter.get.mock.calls.find((call) => call[0] === path)
  if (route) {
    return route[route.length - 1]
  }

  for (const router of routers) {
    const fallbackRoute = router.get.mock.calls.find((call) => call[0] === path)
    if (fallbackRoute) {
      return fallbackRoute[fallbackRoute.length - 1]
    }
  }

  return null
}

describe('usage stats composite-key parsing', () => {
  const fullModel = 'us.anthropic.claude-3-5-sonnet-20241022-v2:0'
  const compositeUsageId = 'bedrock|shared-1'
  const modelKey = `account_usage:model:daily:${compositeUsageId}:${fullModel}:2026-04-17`
  const dailyUsageKey = `account_usage:daily:${compositeUsageId}:2026-04-17`

  beforeEach(() => {
    CostCalculator.calculateCost.mockClear()
    CostCalculator.formatCost.mockClear()
    jest.useFakeTimers().setSystemTime(Date.parse('2026-04-17T08:00:00.000Z'))

    bedrockAccountService.getAccount.mockResolvedValue({
      success: true,
      data: {
        id: 'shared-1',
        name: 'Bedrock Shared',
        createdAt: '2026-04-01T00:00:00.000Z'
      }
    })
    bedrockAccountService.getAllAccounts.mockResolvedValue({
      success: true,
      data: [{ id: 'shared-1', name: 'Bedrock Shared' }]
    })

    redis.getAccountUsageIdCandidates.mockReturnValue([compositeUsageId])
    redis.getAccountUsageStats.mockResolvedValue({
      accountId: 'shared-1',
      total: { allTokens: 15, requests: 1 },
      daily: { allTokens: 15, requests: 1, cost: 0.42 },
      monthly: { allTokens: 15, requests: 1 },
      averages: { rpm: 0, tpm: 0, dailyRequests: 1, dailyTokens: 15 }
    })
    redis.scanAndGetAllChunked.mockResolvedValue([
      {
        key: modelKey,
        data: {
          inputTokens: '10',
          outputTokens: '5'
        }
      }
    ])
    redis.getClientSafe.mockReturnValue({
      hgetall: jest.fn(async (key) =>
        key === dailyUsageKey
          ? {
              inputTokens: '10',
              outputTokens: '5',
              allTokens: '15',
              requests: '1'
            }
          : {}
      )
    })
    redis.client.get.mockResolvedValue(null)
    redis.client.smembers.mockImplementation(async (key) => {
      if (key === 'account_usage:daily:index:2026-04-17') {
        return [compositeUsageId]
      }
      if (key === 'account_usage:model:daily:index:2026-04-17') {
        return [`${compositeUsageId}:${fullModel}`]
      }
      return []
    })
    redis.batchHgetallChunked.mockImplementation(async (keys) =>
      keys.map((key) => {
        if (key === dailyUsageKey) {
          return {
            inputTokens: '10',
            outputTokens: '5',
            allTokens: '15',
            requests: '1'
          }
        }
        if (key === modelKey) {
          return {
            inputTokens: '10',
            outputTokens: '5'
          }
        }
        return {}
      })
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('usage history keeps full model names when composite account ids are used', async () => {
    const handler = findGetHandler('/accounts/:accountId/usage-history')
    const res = createResponse()

    await handler(
      {
        params: { accountId: 'shared-1' },
        query: { platform: 'bedrock', days: '1' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(expect.any(Object), fullModel)
  })

  test('account usage trend keeps full model names when composite account ids are used', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()

    await handler(
      {
        query: { group: 'bedrock', granularity: 'day', days: '1' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data[0].accounts['shared-1']).toEqual(
      expect.objectContaining({
        name: 'Bedrock Shared',
        formattedCost: '$0.42',
        requests: 1
      })
    )
    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(expect.any(Object), fullModel)
  })

  test('account usage trend preserves public account identity when platforms share the same bare id', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()
    const openaiUsageId = 'openai|shared-1'
    const responsesUsageId = 'openai-responses|shared-1'
    const openaiModel = 'gpt-4o-mini-2024-07-18'
    const responsesModel = 'gpt-4.1-mini'
    const openaiDailyKey = `account_usage:daily:${openaiUsageId}:2026-04-17`
    const responsesDailyKey = `account_usage:daily:${responsesUsageId}:2026-04-17`
    const openaiModelKey = `account_usage:model:daily:${openaiUsageId}:${openaiModel}:2026-04-17`
    const responsesModelKey = `account_usage:model:daily:${responsesUsageId}:${responsesModel}:2026-04-17`
    const openaiAccountService = require('../src/services/account/openaiAccountService')
    const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')

    openaiAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'OpenAI Shared' }
    ])
    openaiResponsesAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Responses Shared' }
    ])

    redis.getAccountUsageIdCandidates.mockImplementation((accountId, accountType) => {
      if (accountId !== 'shared-1') {
        return [accountId]
      }
      if (accountType === 'openai') {
        return [openaiUsageId]
      }
      if (accountType === 'openai-responses') {
        return [responsesUsageId]
      }
      return [accountId]
    })

    redis.client.smembers.mockImplementation(async (key) => {
      if (key === 'account_usage:daily:index:2026-04-17') {
        return [openaiUsageId, responsesUsageId]
      }
      if (key === 'account_usage:model:daily:index:2026-04-17') {
        return [`${openaiUsageId}:${openaiModel}`, `${responsesUsageId}:${responsesModel}`]
      }
      return []
    })

    redis.batchHgetallChunked.mockImplementation(async (keys) =>
      keys.map((key) => {
        if (key === openaiDailyKey) {
          return { inputTokens: '8', outputTokens: '2', allTokens: '10', requests: '1' }
        }
        if (key === responsesDailyKey) {
          return { inputTokens: '6', outputTokens: '4', allTokens: '10', requests: '2' }
        }
        if (key === openaiModelKey) {
          return { inputTokens: '8', outputTokens: '2' }
        }
        if (key === responsesModelKey) {
          return { inputTokens: '6', outputTokens: '4' }
        }
        return {}
      })
    )

    await handler(
      {
        query: { group: 'openai', granularity: 'day', days: '1' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(Object.keys(res.body.data[0].accounts).sort()).toEqual([
      'openai-responses|shared-1',
      'openai|shared-1'
    ])
    expect(res.body.data[0].accounts['openai|shared-1']).toEqual(
      expect.objectContaining({
        accountId: 'shared-1',
        accountType: 'openai',
        platform: 'openai',
        name: 'OpenAI Shared'
      })
    )
    expect(res.body.data[0].accounts['openai-responses|shared-1']).toEqual(
      expect.objectContaining({
        accountId: 'shared-1',
        accountType: 'openai-responses',
        platform: 'openai-responses',
        name: 'Responses Shared'
      })
    )
    expect([...res.body.topAccounts].sort()).toEqual([
      'openai-responses|shared-1',
      'openai|shared-1'
    ])
  })

  test('account usage trend does not misattribute legacy bare-id data when platforms share the same id', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()
    const openaiAccountService = require('../src/services/account/openaiAccountService')
    const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')

    openaiAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'OpenAI Shared' }
    ])
    openaiResponsesAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Responses Shared' }
    ])

    redis.getAccountUsageIdCandidates.mockImplementation((accountId, accountType) => {
      if (accountId !== 'shared-1') {
        return [accountId]
      }
      if (accountType === 'openai') {
        return ['openai|shared-1', 'shared-1']
      }
      if (accountType === 'openai-responses') {
        return ['openai-responses|shared-1', 'shared-1']
      }
      return ['shared-1']
    })

    redis.client.smembers.mockImplementation(async (key) => {
      if (key === 'account_usage:daily:index:2026-04-17') {
        return ['shared-1']
      }
      if (key === 'account_usage:model:daily:index:2026-04-17') {
        return ['shared-1:gpt-4o-mini-2024-07-18']
      }
      return []
    })

    redis.batchHgetallChunked.mockImplementation(async (keys) =>
      keys.map((key) => {
        if (key === 'account_usage:daily:shared-1:2026-04-17') {
          return { inputTokens: '8', outputTokens: '2', allTokens: '10', requests: '1' }
        }
        if (key === 'account_usage:model:daily:shared-1:gpt-4o-mini-2024-07-18:2026-04-17') {
          return { inputTokens: '8', outputTokens: '2' }
        }
        return {}
      })
    )

    await handler(
      {
        query: { group: 'openai', granularity: 'day', days: '1' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data[0].accounts).toEqual({})
    expect(res.body.topAccounts).toEqual([])
    expect(res.body.totalAccounts).toBe(0)
  })
})
