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
  getKiroAccount: jest.fn(),
  incrementTokenUsage: jest.fn(),
  incrementDailyCost: jest.fn(),
  setApiKey: jest.fn(),
  incrementAccountUsage: jest.fn(),
  addUsageRecord: jest.fn()
}))

jest.mock('../src/services/claudeRelayConfigService', () => ({
  getConfig: jest.fn()
}))

jest.mock('../src/services/apiKeyIndexService', () => ({
  updateLastUsedAt: jest.fn()
}))

jest.mock('../src/utils/costCalculator', () => ({
  calculateCost: jest.fn(() => ({
    costs: {
      total: 0
    }
  }))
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
const apiKeyService = require('../src/services/apiKeyService')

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

describe('Task 7 Kiro request detail integration', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers().setSystemTime(Date.parse('2026-04-17T08:00:00.000Z'))

    claudeRelayConfigService.getConfig.mockResolvedValue({
      requestDetailCaptureEnabled: true,
      requestDetailRetentionHours: 6,
      requestDetailBodyPreviewEnabled: true
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test('apiKeyService._captureRequestDetail forwards Kiro provider audit fields', async () => {
    const captureSpy = jest
      .spyOn(requestDetailService, 'captureRequestDetail')
      .mockResolvedValue({ captured: true, requestId: 'req_kiro_capture' })

    await apiKeyService._captureRequestDetail(
      'key_kiro',
      {
        requestId: 'req_kiro_capture',
        timestamp: '2026-04-17T07:30:00.000Z',
        accountId: 'kiro-1',
        accountType: 'kiro',
        model: 'kiro-claude-sonnet-4-5',
        inputTokens: 120,
        outputTokens: 30,
        totalTokens: 150,
        cost: 0.12,
        realCost: 0.11,
        providerAudit: {
          usageSource: 'local_estimate',
          targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
          refreshAttempted: true,
          refreshSucceeded: false
        }
      },
      {
        requestId: 'req_kiro_capture'
      }
    )

    expect(captureSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'req_kiro_capture',
        accountType: 'kiro',
        providerAudit: {
          usageSource: 'local_estimate',
          targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
          refreshAttempted: true,
          refreshSucceeded: false
        }
      })
    )
  })

  test('recordUsage forwards accountType into account usage aggregation keys', async () => {
    redis.incrementTokenUsage = jest.fn().mockResolvedValue(undefined)
    redis.incrementDailyCost = jest.fn().mockResolvedValue(undefined)
    redis.incrementAccountUsage = jest.fn().mockResolvedValue(undefined)
    redis.setApiKey = jest.fn().mockResolvedValue(undefined)
    redis.addUsageRecord = jest.fn().mockResolvedValue(undefined)
    redis.getApiKey.mockResolvedValue({ id: 'key_kiro', name: 'Kiro Key' })

    jest.spyOn(apiKeyService, 'recordOpusCost').mockResolvedValue(undefined)
    jest.spyOn(apiKeyService, '_captureRequestDetail').mockResolvedValue({ captured: true })

    await apiKeyService.recordUsage('key_kiro', 12, 3, 0, 0, 'unknown', 'kiro-1', 'kiro')

    expect(redis.incrementAccountUsage).toHaveBeenCalledWith(
      'kiro-1',
      15,
      12,
      3,
      0,
      0,
      0,
      0,
      'unknown',
      false,
      'kiro'
    )
  })

  test('recordUsage forwards accountType into account usage aggregation', async () => {
    redis.getApiKey.mockResolvedValue({ id: 'key_kiro', name: 'Kiro Key' })
    redis.setApiKey.mockResolvedValue('OK')
    redis.incrementTokenUsage.mockResolvedValue(1)
    redis.incrementAccountUsage.mockResolvedValue(1)
    redis.addUsageRecord.mockResolvedValue('OK')
    const captureSpy = jest
      .spyOn(apiKeyService, '_captureRequestDetail')
      .mockResolvedValue({ captured: true })

    await apiKeyService.recordUsage(
      'key_kiro',
      12,
      3,
      0,
      0,
      'kiro-claude-sonnet-4-5',
      'shared-1',
      'kiro'
    )

    expect(redis.incrementAccountUsage).toHaveBeenCalledWith(
      'shared-1',
      15,
      12,
      3,
      0,
      0,
      0,
      0,
      'kiro-claude-sonnet-4-5',
      false,
      'kiro'
    )
    expect(captureSpy).toHaveBeenCalled()
  })

  test('request detail records preserve Kiro provider audit only in detail views', async () => {
    const client = createInMemoryRequestDetailClient()
    redis.getClient.mockReturnValue(client)
    redis.getApiKey.mockResolvedValue({ name: 'Kiro Key' })
    redis.getKiroAccount.mockResolvedValue({ id: 'kiro-1', name: 'Kiro Builder' })

    const providerAudit = {
      usageSource: 'upstream_hybrid',
      targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      attemptCount: 2,
      refreshAttempted: true,
      refreshSucceeded: true
    }

    await requestDetailService.captureRequestDetail({
      requestId: 'req_kiro_1',
      timestamp: '2026-04-17T06:30:00.000Z',
      requestStartedAt: '2026-04-17T06:29:57.000Z',
      endpoint: '/kiro/api/v1/messages',
      method: 'POST',
      statusCode: 200,
      apiKeyId: 'key_kiro',
      accountId: 'kiro-1',
      accountType: 'kiro',
      model: 'kiro-claude-sonnet-4-5',
      inputTokens: 90,
      outputTokens: 10,
      totalTokens: 100,
      cost: 0.01,
      durationMs: 900,
      requestBody: {
        prompt: 'hello from kiro'
      },
      providerAudit
    })

    const detailResult = await requestDetailService.getRequestDetail('req_kiro_1')
    const listResult = await requestDetailService.listRequestDetails({
      startDate: '2026-04-17T05:00:00.000Z',
      endDate: '2026-04-17T07:00:00.000Z'
    })

    expect(detailResult.record.accountType).toBe('kiro')
    expect(detailResult.record.accountTypeName).toBe('Kiro')
    expect(detailResult.record.providerAudit).toEqual(providerAudit)

    expect(listResult.records).toHaveLength(1)
    expect(listResult.records[0].accountType).toBe('kiro')
    expect(listResult.records[0].accountTypeName).toBe('Kiro')
    expect(listResult.records[0].providerAudit).toBeUndefined()
  })
})
