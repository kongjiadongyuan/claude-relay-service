jest.mock('ioredis', () => jest.fn())

jest.mock('../config/config', () => ({
  system: {
    timezoneOffset: 8,
    metricsWindow: 5
  },
  redis: {}
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  success: jest.fn(),
  start: jest.fn()
}))

jest.mock('../src/utils/costCalculator', () => ({
  calculateCost: jest.fn(() => ({ costs: { total: 0.42 } }))
}))

const redis = require('../src/models/redis')
const CostCalculator = require('../src/utils/costCalculator')

describe('account usage composite identifiers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers().setSystemTime(Date.parse('2026-04-17T08:00:00.000Z'))
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  test('incrementAccountUsage writes composite internal account usage keys and indexes', async () => {
    const calls = []
    redis.client = {
      hincrby: jest.fn((key, field, value) => {
        calls.push(['hincrby', key, field, value])
        return Promise.resolve(1)
      }),
      expire: jest.fn((key, ttl) => {
        calls.push(['expire', key, ttl])
        return Promise.resolve(1)
      }),
      sadd: jest.fn((key, value) => {
        calls.push(['sadd', key, value])
        return Promise.resolve(1)
      }),
      del: jest.fn((key) => {
        calls.push(['del', key])
        return Promise.resolve(1)
      })
    }

    await redis.incrementAccountUsage(
      'shared-1',
      30,
      20,
      10,
      0,
      0,
      0,
      0,
      'kiro-claude-sonnet-4-5',
      false,
      'kiro'
    )

    const touchedKeys = calls.map((entry) => entry[1])
    expect(touchedKeys).toContain('account_usage:kiro|shared-1')
    expect(touchedKeys).toContain('account_usage:daily:kiro|shared-1:2026-04-17')
    expect(touchedKeys).toContain(
      'account_usage:model:daily:kiro|shared-1:kiro-claude-sonnet-4-5:2026-04-17'
    )
    expect(calls).toContainEqual(['sadd', 'account_usage:daily:index:2026-04-17', 'kiro|shared-1'])
    expect(calls).toContainEqual([
      'sadd',
      'account_usage:model:daily:index:2026-04-17',
      'kiro|shared-1:kiro-claude-sonnet-4-5'
    ])
  })

  test('getAccountDailyCostFallback keeps full model names for composite usage keys', async () => {
    const modelKey =
      'account_usage:model:daily:bedrock|shared-1:us.anthropic.claude-3-5-sonnet-20241022-v2:0:2026-04-17'

    redis.client = {
      pipeline: jest.fn(() => {
        const pipeline = {
          hgetall: jest.fn(() => pipeline),
          exec: jest.fn(async () => [[null, { inputTokens: '7', outputTokens: '3' }]])
        }
        return pipeline
      })
    }

    redis.scanKeys = jest.fn(async (pattern) =>
      pattern.includes('bedrock|shared-1') ? [modelKey] : []
    )

    const totalCost = await redis.getAccountDailyCostFallback(
      'shared-1',
      '2026-04-17',
      CostCalculator,
      'bedrock'
    )

    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(
      expect.objectContaining({
        input_tokens: 7,
        output_tokens: 3
      }),
      'us.anthropic.claude-3-5-sonnet-20241022-v2:0'
    )
    expect(totalCost).toBe(0.42)
  })

  test('batchGetAccountDailyCost reads composite index entries for typed account descriptors', async () => {
    redis.client = {
      smembers: jest.fn(async () => ['kiro|shared-1:kiro-claude-sonnet-4-5']),
      pipeline: jest.fn(() => {
        const pipeline = {
          hgetall: jest.fn(() => pipeline),
          exec: jest.fn(async () => [[null, { inputTokens: '4', outputTokens: '1' }]])
        }
        return pipeline
      })
    }

    const costMap = await redis.batchGetAccountDailyCost([
      { accountId: 'shared-1', accountType: 'kiro' }
    ])

    expect(CostCalculator.calculateCost).toHaveBeenCalledWith(
      expect.objectContaining({
        input_tokens: 4,
        output_tokens: 1
      }),
      'kiro-claude-sonnet-4-5'
    )
    expect(costMap.get('shared-1')).toBe(0.42)
  })

  test('batchGetAccountDailyCost passes accountType to fallback for typed account descriptors', async () => {
    redis.client = {
      smembers: jest.fn(async () => []),
      pipeline: jest.fn(() => {
        const pipeline = {
          hgetall: jest.fn(() => pipeline),
          exec: jest.fn(async () => [])
        }
        return pipeline
      })
    }

    const fallbackSpy = jest.spyOn(redis, 'getAccountDailyCostFallback').mockResolvedValueOnce(0.84)

    const costMap = await redis.batchGetAccountDailyCost([
      { accountId: 'shared-1', accountType: 'kiro' }
    ])

    expect(fallbackSpy).toHaveBeenCalledWith('shared-1', '2026-04-17', CostCalculator, 'kiro')
    expect(costMap.get('shared-1')).toBe(0.84)
  })

  test('getAccountUsageStats merges composite and legacy usage hashes for the same platform account', async () => {
    const hashes = {
      'account_usage:kiro|shared-1': {
        totalTokens: '20',
        totalInputTokens: '12',
        totalOutputTokens: '8',
        totalAllTokens: '20',
        totalRequests: '2'
      },
      'account_usage:daily:kiro|shared-1:2026-04-17': {
        tokens: '20',
        inputTokens: '12',
        outputTokens: '8',
        allTokens: '20',
        requests: '2'
      },
      'account_usage:monthly:kiro|shared-1:2026-04': {
        tokens: '20',
        inputTokens: '12',
        outputTokens: '8',
        allTokens: '20',
        requests: '2'
      },
      'account_usage:shared-1': {
        totalTokens: '10',
        totalInputTokens: '6',
        totalOutputTokens: '4',
        totalAllTokens: '10',
        totalRequests: '1'
      },
      'account_usage:daily:shared-1:2026-04-17': {
        tokens: '10',
        inputTokens: '6',
        outputTokens: '4',
        allTokens: '10',
        requests: '1'
      },
      'account_usage:monthly:shared-1:2026-04': {
        tokens: '10',
        inputTokens: '6',
        outputTokens: '4',
        allTokens: '10',
        requests: '1'
      },
      'kiro:account:shared-1': {
        createdAt: '2026-04-01T00:00:00.000Z'
      }
    }

    redis.client = {
      hgetall: jest.fn(async (key) => hashes[key] || {}),
      get: jest.fn(async () => null)
    }
    jest.spyOn(redis, 'getAccountDailyCost').mockResolvedValue(1.23)

    const stats = await redis.getAccountUsageStats('shared-1', 'kiro')

    expect(stats.accountId).toBe('shared-1')
    expect(stats.total.requests).toBe(3)
    expect(stats.total.allTokens).toBe(30)
    expect(stats.daily.requests).toBe(3)
    expect(stats.daily.allTokens).toBe(30)
    expect(stats.daily.cost).toBe(1.23)
    expect(redis.getAccountDailyCost).toHaveBeenCalledWith('shared-1', 'kiro')
  })
})
