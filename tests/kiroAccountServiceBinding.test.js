const redis = require('../src/models/redis')
const kiroAccountService = require('../src/services/account/kiroAccountService')

describe('kiroAccountService redis binding regression', () => {
  let originalGetAllIdsByIndex
  let originalClient

  beforeEach(() => {
    originalGetAllIdsByIndex = redis.getAllIdsByIndex
    originalClient = redis.client
  })

  afterEach(() => {
    redis.getAllIdsByIndex = originalGetAllIdsByIndex
    redis.client = originalClient
    jest.clearAllMocks()
  })

  test('reconciles account states with the default redis loader without losing redis context', async () => {
    redis.getAllIdsByIndex = jest.fn().mockResolvedValue([])

    await expect(
      kiroAccountService.reconcileAllAccountStates({
        tempUnavailableMap: {}
      })
    ).resolves.toEqual([])

    expect(redis.getAllIdsByIndex).toHaveBeenCalledWith(
      'kiro:account:index',
      'kiro:account:*',
      /^kiro:account:(.+)$/
    )
  })

  test('reconciles a single Kiro account by id with default redis load and persist helpers', async () => {
    redis.client = {
      hgetall: jest.fn().mockResolvedValue({
        id: 'kiro-1',
        name: 'Kiro Builder',
        status: 'created',
        isActive: 'true',
        schedulable: 'true',
        tokenExpiresAt: '2026-04-16T12:40:00.000Z'
      }),
      hset: jest.fn().mockResolvedValue(1),
      sadd: jest.fn().mockResolvedValue(1),
      del: jest.fn().mockResolvedValue(1)
    }

    await expect(
      kiroAccountService.reconcileAccountState('kiro-1', {
        tempUnavailableMap: {},
        clearTempUnavailable: jest.fn().mockResolvedValue(false),
        recordAuditEvent: jest.fn().mockResolvedValue()
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 'kiro-1',
        schedulable: false
      })
    )

    expect(redis.client.hgetall).toHaveBeenCalledWith('kiro:account:kiro-1')
    expect(redis.client.hset).toHaveBeenCalledWith(
      'kiro:account:kiro-1',
      expect.objectContaining({ schedulable: 'false' })
    )
  })

  test('refreshes a Kiro account with default redis load and persist helpers', async () => {
    redis.client = {
      hgetall: jest.fn().mockResolvedValue({
        id: 'kiro-1',
        name: 'Kiro Builder',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        tokenExpiresAt: '2026-04-16T12:05:00.000Z'
      }),
      hset: jest.fn().mockResolvedValue(1),
      sadd: jest.fn().mockResolvedValue(1),
      del: jest.fn().mockResolvedValue(1)
    }

    const lockService = {
      acquireRefreshLock: jest.fn().mockResolvedValue(true),
      releaseRefreshLock: jest.fn().mockResolvedValue()
    }

    await expect(
      kiroAccountService.refreshAccountIfNeeded('kiro-1', {
        now: Date.parse('2026-04-16T12:00:00.000Z'),
        performRefresh: jest.fn().mockResolvedValue({
          updates: {
            status: 'active',
            tokenExpiresAt: '2026-04-16T13:00:00.000Z'
          }
        }),
        lockService,
        recordRefreshAuditEvent: jest.fn().mockResolvedValue()
      })
    ).resolves.toEqual(
      expect.objectContaining({
        accountId: 'kiro-1',
        refreshed: true
      })
    )

    expect(redis.client.hgetall).toHaveBeenCalledWith('kiro:account:kiro-1')
    expect(redis.client.hset).toHaveBeenCalledWith(
      'kiro:account:kiro-1',
      expect.objectContaining({
        status: 'active',
        tokenExpiresAt: '2026-04-16T13:00:00.000Z'
      })
    )
    expect(lockService.releaseRefreshLock).toHaveBeenCalledWith('kiro-1', 'kiro')
  })
})
