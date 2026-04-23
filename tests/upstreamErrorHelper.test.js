jest.mock('../src/models/redis', () => ({
  getClientSafe: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
}))

const redis = require('../src/models/redis')
const logger = require('../src/utils/logger')
const { getAllTempUnavailable } = require('../src/utils/upstreamErrorHelper')

describe('upstreamErrorHelper', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  test('keeps malformed temp-unavailable entries active while ttl remains positive', async () => {
    const readPipeline = {
      get: jest.fn(),
      ttl: jest.fn(),
      exec: jest.fn().mockResolvedValue([
        [null, '{bad-json'],
        [null, 47]
      ])
    }
    const cleanupPipeline = {
      del: jest.fn(),
      exec: jest.fn().mockResolvedValue([])
    }
    const client = {
      keys: jest.fn().mockResolvedValue(['temp_unavailable:kiro:broken-overlay']),
      pipeline: jest.fn().mockReturnValueOnce(readPipeline).mockReturnValueOnce(cleanupPipeline)
    }
    redis.getClientSafe.mockReturnValue(client)

    const statuses = await getAllTempUnavailable()

    expect(statuses).toEqual({
      'kiro:broken-overlay': expect.objectContaining({
        accountId: 'broken-overlay',
        accountType: 'kiro',
        ttl: 47,
        remainingSeconds: 47,
        expiresAt: null
      })
    })
    expect(cleanupPipeline.del).not.toHaveBeenCalled()
  })

  test('auto-clears no-ttl temp-unavailable entries and does not surface them in the overlay map', async () => {
    const payload = JSON.stringify({
      statusCode: 503,
      errorType: 'service_unavailable',
      markedAt: '2026-04-16T12:00:00.000Z'
    })
    const readPipeline = {
      get: jest.fn(),
      ttl: jest.fn(),
      exec: jest.fn().mockResolvedValue([
        [null, payload],
        [null, -1]
      ])
    }
    const cleanupPipeline = {
      del: jest.fn(),
      exec: jest.fn().mockResolvedValue([])
    }
    const client = {
      keys: jest.fn().mockResolvedValue(['temp_unavailable:kiro:no-ttl-overlay']),
      pipeline: jest.fn().mockReturnValueOnce(readPipeline).mockReturnValueOnce(cleanupPipeline)
    }
    redis.getClientSafe.mockReturnValue(client)

    const statuses = await getAllTempUnavailable()

    expect(statuses).toEqual({})
    expect(cleanupPipeline.del).toHaveBeenCalledWith('temp_unavailable:kiro:no-ttl-overlay')
    expect(logger.warn).toHaveBeenCalled()
  })
})
