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

jest.mock('axios', () => ({ post: jest.fn(), get: jest.fn() }))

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

jest.mock('../src/utils/webhookNotifier', () => ({ notify: jest.fn() }))
jest.mock('../src/routes/admin/utils', () => ({
  formatAccountExpiry: jest.fn((account) => account),
  mapExpiryField: jest.fn((account) => account)
}))
jest.mock('../src/utils/testPayloadHelper', () => ({
  createOpenAITestPayload: jest.fn(() => ({})),
  extractErrorMessage: jest.fn((error) => error?.message || 'error')
}))
jest.mock('../src/utils/proxyHelper', () => ({ getProxyAgent: jest.fn(() => null) }))
jest.mock('../src/utils/workosOAuthHelper', () => ({
  startDeviceAuthorization: jest.fn(),
  pollDeviceAuthorization: jest.fn(),
  WorkOSDeviceAuthError: class WorkOSDeviceAuthError extends Error {}
}))

jest.mock('../src/services/apiKeyService', () => ({
  getAllApiKeysLite: jest.fn()
}))

jest.mock('../src/services/accountGroupService', () => ({
  batchGetAccountGroupsByIndex: jest.fn(async () => new Map()),
  getGroup: jest.fn(),
  getGroupMembers: jest.fn()
}))

jest.mock('../src/services/account/openaiResponsesAccountService', () => ({
  getAllAccounts: jest.fn(),
  checkAndClearRateLimit: jest.fn(async () => undefined)
}))

jest.mock('../src/services/account/geminiApiAccountService', () => ({
  getAllAccounts: jest.fn(),
  checkAndClearRateLimit: jest.fn(async () => undefined)
}))

jest.mock('../src/services/account/droidAccountService', () => ({
  getAllAccounts: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  batchGetAccountDailyCost: jest.fn(),
  getAccountUsageStats: jest.fn(),
  getDateStringInTimezone: jest.fn(() => '2026-04-17'),
  getDateInTimezone: jest.fn(() => new Date('2026-04-17T00:00:00.000Z')),
  getClientSafe: jest.fn()
}))

const apiKeyService = require('../src/services/apiKeyService')
const accountGroupService = require('../src/services/accountGroupService')
const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')
const geminiApiAccountService = require('../src/services/account/geminiApiAccountService')
const droidAccountService = require('../src/services/account/droidAccountService')
const redis = require('../src/models/redis')

require('../src/routes/admin/openaiResponsesAccounts')
require('../src/routes/admin/geminiApiAccounts')
require('../src/routes/admin/droidAccounts')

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

describe('typed composite stats in account list routes', () => {
  beforeEach(() => {
    redis.batchGetAccountDailyCost.mockReset()
    redis.getAccountUsageStats.mockReset()
    apiKeyService.getAllApiKeysLite.mockReset()
    accountGroupService.batchGetAccountGroupsByIndex.mockReset()
    openaiResponsesAccountService.getAllAccounts.mockReset()
    geminiApiAccountService.getAllAccounts.mockReset()
    droidAccountService.getAllAccounts.mockReset()
    apiKeyService.getAllApiKeysLite.mockResolvedValue([])
    accountGroupService.batchGetAccountGroupsByIndex.mockResolvedValue(new Map())
    redis.batchGetAccountDailyCost.mockResolvedValue(new Map([['shared-1', 0.42]]))
    redis.getAccountUsageStats.mockResolvedValue({
      total: { allTokens: 120, requests: 3 },
      daily: { allTokens: 40, requests: 1 },
      monthly: { allTokens: 120, requests: 3 },
      averages: { rpm: 0.1, tpm: 1.2, dailyRequests: 1, dailyTokens: 40 }
    })
  })

  test('openai responses list uses typed account usage stats', async () => {
    const handler = findGetHandler('/openai-responses-accounts')
    const res = createResponse()

    openaiResponsesAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Responses' }
    ])

    await handler({ query: {} }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(redis.getAccountUsageStats).toHaveBeenCalledWith('shared-1', 'openai-responses')
    expect(res.body.data[0].usage.total.allTokens).toBe(120)
    expect(res.body.data[0].usage.daily.cost).toBe(0.42)
  })

  test('gemini api list uses typed account usage stats', async () => {
    const handler = findGetHandler('/gemini-api-accounts')
    const res = createResponse()

    geminiApiAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Gemini API' }
    ])

    await handler({ query: {} }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(redis.getAccountUsageStats).toHaveBeenCalledWith('shared-1', 'gemini-api')
    expect(res.body.data[0].usage.total.allTokens).toBe(120)
    expect(res.body.data[0].usage.daily.cost).toBe(0.42)
  })

  test('droid list uses typed account usage stats', async () => {
    const handler = findGetHandler('/droid-accounts')
    const res = createResponse()

    droidAccountService.getAllAccounts.mockResolvedValue([
      { id: 'shared-1', name: 'Droid', createdAt: '2026-04-01T00:00:00.000Z' }
    ])

    await handler({ query: {} }, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(redis.getAccountUsageStats).toHaveBeenCalledWith('shared-1', 'droid')
    expect(res.body.data[0].usage.total.allTokens).toBe(120)
    expect(res.body.data[0].usage.daily.cost).toBe(0.42)
  })
})
