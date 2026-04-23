jest.mock('../src/models/redis', () => ({
  getClientSafe: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  debug: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn()
}))

const redis = require('../src/models/redis')
const tokenRefreshService = require('../src/services/tokenRefreshService')

describe('tokenRefreshService', () => {
  let client

  beforeEach(() => {
    client = {
      set: jest.fn(),
      eval: jest.fn(),
      exists: jest.fn(),
      ttl: jest.fn()
    }
    redis.getClientSafe.mockReturnValue(client)
  })

  afterEach(() => {
    tokenRefreshService.cleanup()
    jest.clearAllMocks()
  })

  test('uses the documented Kiro refresh lock key across refresh lock helpers', async () => {
    client.set.mockResolvedValue('OK')
    client.eval.mockResolvedValue(1)
    client.exists.mockResolvedValue(1)
    client.ttl.mockResolvedValue(42)

    await expect(tokenRefreshService.acquireRefreshLock('kiro-123', 'kiro')).resolves.toBe(true)
    await tokenRefreshService.releaseRefreshLock('kiro-123', 'kiro')
    await expect(tokenRefreshService.isRefreshLocked('kiro-123', 'kiro')).resolves.toBe(true)
    await expect(tokenRefreshService.getLockTTL('kiro-123', 'kiro')).resolves.toBe(42)

    expect(client.set).toHaveBeenCalledWith(
      'kiro:refresh_lock:kiro-123',
      expect.any(String),
      'NX',
      'EX',
      60
    )
    expect(client.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'kiro:refresh_lock:kiro-123',
      expect.any(String)
    )
    expect(client.exists).toHaveBeenCalledWith('kiro:refresh_lock:kiro-123')
    expect(client.ttl).toHaveBeenCalledWith('kiro:refresh_lock:kiro-123')
  })

  test('throws strict Kiro lock acquisition errors instead of reporting fake contention', async () => {
    client.set.mockRejectedValue(new Error('redis write failed'))

    await expect(
      tokenRefreshService.acquireRefreshLock('kiro-error', 'kiro', { strict: true })
    ).rejects.toThrow('redis write failed')
    expect(client.set).toHaveBeenCalledWith(
      'kiro:refresh_lock:kiro-error',
      expect.any(String),
      'NX',
      'EX',
      60
    )
  })
})
