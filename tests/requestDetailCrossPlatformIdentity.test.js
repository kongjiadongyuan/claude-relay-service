jest.mock('../config/config', () => ({
  security: {
    apiKeyPrefix: 'crs_'
  },
  system: {
    timezoneOffset: 8
  }
}))

jest.mock('../src/models/redis', () => ({
  getClient: jest.fn(),
  getClientSafe: jest.fn(),
  getApiKey: jest.fn(),
  getKiroAccount: jest.fn()
}))

jest.mock('../src/services/claudeRelayConfigService', () => ({
  getConfig: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  start: jest.fn(),
  success: jest.fn(),
  api: jest.fn(),
  database: jest.fn()
}))

jest.mock('../src/services/serviceRatesService', () => ({}))
jest.mock('../src/services/requestBodyRuleService', () => ({
  normalizeRule: jest.fn((rule) => rule),
  validateAndNormalizeRules: jest.fn(() => ({ valid: true, rules: [] }))
}))
jest.mock('../src/utils/modelHelper', () => ({
  isClaudeFamilyModel: jest.fn(() => false)
}))

jest.mock('../src/services/account/claudeAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/claudeConsoleAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/ccrAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/geminiAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/geminiApiAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/openaiAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/openaiResponsesAccountService', () => ({
  getAccount: jest.fn()
}))
jest.mock('../src/services/account/azureOpenaiAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/droidAccountService', () => ({ getAccount: jest.fn() }))
jest.mock('../src/services/account/bedrockAccountService', () => ({ getAccount: jest.fn() }))

const redis = require('../src/models/redis')
const claudeRelayConfigService = require('../src/services/claudeRelayConfigService')
const requestDetailService = require('../src/services/requestDetailService')
const openaiAccountService = require('../src/services/account/openaiAccountService')
const openaiResponsesAccountService = require('../src/services/account/openaiResponsesAccountService')

function createInMemoryRequestDetailClient() {
  const items = new Map()
  const dayIndexes = new Map()

  const client = {
    multi: jest.fn(() => {
      const ops = []
      const pipeline = {
        set: jest.fn((key, value) => {
          ops.push(() => items.set(key, value))
          return pipeline
        }),
        zadd: jest.fn((key, score, member) => {
          ops.push(() => {
            const bucket = dayIndexes.get(key) || []
            bucket.push({ score: Number(score), member })
            dayIndexes.set(key, bucket)
          })
          return pipeline
        }),
        expire: jest.fn(() => {
          ops.push(() => {})
          return pipeline
        }),
        exec: jest.fn(async () => {
          ops.forEach((op) => op())
          return []
        })
      }
      return pipeline
    }),
    get: jest.fn(async (key) => items.get(key) || null),
    mget: jest.fn(async (keys) => keys.map((key) => items.get(key) || null)),
    zrangebyscore: jest.fn(async (key, min, max) => {
      const bucket = (dayIndexes.get(key) || [])
        .filter((entry) => entry.score >= Number(min) && entry.score <= Number(max))
        .sort((left, right) => left.score - right.score)

      const flattened = []
      for (const entry of bucket) {
        flattened.push(entry.member, String(entry.score))
      }
      return flattened
    })
  }

  return client
}

describe('request detail cross-platform identity', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers().setSystemTime(Date.parse('2026-04-17T08:00:00.000Z'))

    claudeRelayConfigService.getConfig.mockResolvedValue({
      requestDetailCaptureEnabled: true,
      requestDetailRetentionHours: 6,
      requestDetailBodyPreviewEnabled: false
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test('enrichment keeps the recorded accountType even if another service matches the same bare id', async () => {
    const client = createInMemoryRequestDetailClient()
    redis.getClient.mockReturnValue(client)
    redis.getApiKey.mockResolvedValue({ name: 'Shared Key' })
    openaiResponsesAccountService.getAccount.mockResolvedValue(null)
    openaiAccountService.getAccount.mockResolvedValue({ id: 'shared-1', name: 'OpenAI Shared' })

    await requestDetailService.captureRequestDetail({
      requestId: 'req_shared_1',
      timestamp: '2026-04-17T06:30:00.000Z',
      endpoint: '/v1/responses',
      method: 'POST',
      statusCode: 200,
      apiKeyId: 'key_shared',
      accountId: 'shared-1',
      accountType: 'openai-responses',
      model: 'gpt-4o-mini',
      inputTokens: 9,
      outputTokens: 1,
      totalTokens: 10,
      cost: 0.01
    })

    const listResult = await requestDetailService.listRequestDetails({
      startDate: '2026-04-17T05:00:00.000Z',
      endDate: '2026-04-17T07:00:00.000Z'
    })

    expect(listResult.records).toHaveLength(1)
    expect(listResult.records[0].accountType).toBe('openai-responses')
    expect(listResult.records[0].accountTypeName).toBe('OpenAI Responses')
    expect(listResult.records[0].accountName).toBe('shared-1')
  })

  test('available account filters keep same bare id separate across account types', async () => {
    const client = createInMemoryRequestDetailClient()
    redis.getClient.mockReturnValue(client)
    redis.getApiKey.mockResolvedValue({ name: 'Shared Key' })
    openaiAccountService.getAccount.mockResolvedValue({ id: 'shared-1', name: 'OpenAI Shared' })
    openaiResponsesAccountService.getAccount.mockResolvedValue({
      id: 'shared-1',
      name: 'Responses Shared'
    })

    await requestDetailService.captureRequestDetail({
      requestId: 'req_shared_openai',
      timestamp: '2026-04-17T06:10:00.000Z',
      endpoint: '/v1/chat/completions',
      method: 'POST',
      statusCode: 200,
      apiKeyId: 'key_shared',
      accountId: 'shared-1',
      accountType: 'openai',
      model: 'gpt-4o',
      inputTokens: 12,
      outputTokens: 3,
      totalTokens: 15,
      cost: 0.02
    })

    await requestDetailService.captureRequestDetail({
      requestId: 'req_shared_responses',
      timestamp: '2026-04-17T06:20:00.000Z',
      endpoint: '/v1/responses',
      method: 'POST',
      statusCode: 200,
      apiKeyId: 'key_shared',
      accountId: 'shared-1',
      accountType: 'openai-responses',
      model: 'gpt-4o-mini',
      inputTokens: 8,
      outputTokens: 2,
      totalTokens: 10,
      cost: 0.01
    })

    const listResult = await requestDetailService.listRequestDetails({
      startDate: '2026-04-17T05:00:00.000Z',
      endDate: '2026-04-17T07:00:00.000Z'
    })

    expect(listResult.availableFilters.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'shared-1', accountType: 'openai' }),
        expect.objectContaining({ id: 'shared-1', accountType: 'openai-responses' })
      ])
    )
    expect(listResult.availableFilters.accounts).toHaveLength(2)
  })
})
