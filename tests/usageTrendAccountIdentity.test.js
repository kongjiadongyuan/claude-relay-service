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
  calculateCost: jest.fn(),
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
  getAccountUsageIdCandidates: jest.fn(),
  parseAccountUsageId: jest.fn((usageId) => {
    const [accountType, accountId] = String(usageId).split('|')
    return { accountId, accountType, internalId: usageId }
  })
}))

const redis = require('../src/models/redis')
const CostCalculator = require('../src/utils/costCalculator')
const openaiAccountService = require('../src/services/account/openaiAccountService')
const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')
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

describe('account usage trend identity separation', () => {
  beforeEach(() => {
    CostCalculator.calculateCost.mockReset()
    CostCalculator.formatCost.mockClear()
    jest.useFakeTimers().setSystemTime(Date.parse('2026-04-17T08:00:00.000Z'))

    openaiAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'OpenAI Shared' }
    ])
    openaiResponsesAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Responses Shared' }
    ])

    redis.getAccountUsageIdCandidates.mockImplementation((accountId, accountType) => [
      `${accountType}|${accountId}`
    ])
    redis.client.get.mockResolvedValue(null)
    redis.client.smembers.mockImplementation(async (key) => {
      if (key === 'account_usage:daily:index:2026-04-17') {
        return ['openai|shared-1', 'openai-responses|shared-1']
      }
      if (key === 'account_usage:model:daily:index:2026-04-17') {
        return ['openai|shared-1:gpt-4o', 'openai-responses|shared-1:gpt-4o-mini']
      }
      return []
    })
    redis.batchHgetallChunked.mockImplementation(async (keys) =>
      keys.map((key) => {
        if (key === 'account_usage:daily:openai|shared-1:2026-04-17') {
          return { inputTokens: '10', outputTokens: '2', allTokens: '12', requests: '1' }
        }
        if (key === 'account_usage:daily:openai-responses|shared-1:2026-04-17') {
          return { inputTokens: '4', outputTokens: '1', allTokens: '5', requests: '1' }
        }
        if (key === 'account_usage:model:daily:openai|shared-1:gpt-4o:2026-04-17') {
          return { inputTokens: '10', outputTokens: '2' }
        }
        if (key === 'account_usage:model:daily:openai-responses|shared-1:gpt-4o-mini:2026-04-17') {
          return { inputTokens: '4', outputTokens: '1' }
        }
        return {}
      })
    )
    CostCalculator.calculateCost.mockImplementation((_usage, model) => ({
      costs: { total: model === 'gpt-4o' ? 0.11 : 0.22 }
    }))
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('trend output keeps same bare id distinct across openai and openai-responses', async () => {
    const handler = findGetHandler('/account-usage-trend')
    const res = createResponse()

    await handler(
      {
        query: { group: 'openai', granularity: 'day', days: '1' }
      },
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.totalAccounts).toBe(2)

    const dayEntries = Array.isArray(res.body.data[0].accounts)
      ? res.body.data[0].accounts
      : Object.values(res.body.data[0].accounts)

    expect(dayEntries).toHaveLength(2)
    expect(dayEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: 'shared-1',
          accountType: 'openai',
          platform: 'openai',
          name: 'OpenAI Shared'
        }),
        expect.objectContaining({
          accountId: 'shared-1',
          accountType: 'openai-responses',
          platform: 'openai-responses',
          name: 'Responses Shared'
        })
      ])
    )

    expect([...res.body.topAccounts].sort()).toEqual([
      'openai-responses|shared-1',
      'openai|shared-1'
    ])
  })
})
