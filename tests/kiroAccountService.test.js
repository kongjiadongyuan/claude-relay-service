jest.mock('../src/models/redis', () => ({
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  setKiroAccount: jest.fn()
}))

const redis = require('../src/models/redis')
const kiroAccountService = require('../src/services/account/kiroAccountService')

describe('kiroAccountService', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  test('real redis module exposes Kiro account accessors used by Task 2', () => {
    const actualRedis = jest.requireActual('../src/models/redis')

    expect(typeof actualRedis.setKiroAccount).toBe('function')
    expect(typeof actualRedis.getKiroAccount).toBe('function')
    expect(typeof actualRedis.getAllKiroAccounts).toBe('function')
  })

  test('maps token expiry into tokenExpiresAt and keeps expiresAt for subscription expiry', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-1',
      name: 'Kiro Builder',
      platform: 'kiro',
      isActive: 'true',
      schedulable: 'false',
      status: 'active',
      expiresAt: '2026-04-20T00:00:00.000Z',
      subscriptionExpiresAt: '2026-05-01T00:00:00.000Z',
      authenticationMethod: 'builder_id'
    })

    expect(account.isActive).toBe(true)
    expect(account.schedulable).toBe(false)
    expect(account.tokenExpiresAt).toBe('2026-04-20T00:00:00.000Z')
    expect(account.subscriptionExpiresAt).toBe('2026-05-01T00:00:00.000Z')
    expect(account.expiresAt).toBe('2026-05-01T00:00:00.000Z')
    expect(account.authenticationMethod).toBe('builder_id')
  })

  test('defaults authenticationMethod to manual and omits private credential fields', () => {
    const account = kiroAccountService.toPublicAccount({
      id: 'kiro-2',
      name: 'Safe Account',
      status: 'active',
      isActive: 'false',
      schedulable: 'true',
      expiresAt: '2026-04-20T00:00:00.000Z',
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      clientSecret: 'secret-client-secret',
      authBundle: { secret: true }
    })

    expect(account.authenticationMethod).toBe('manual')
    expect(account.isActive).toBe(false)
    expect(account.schedulable).toBe(true)
    expect(account.accessToken).toBeUndefined()
    expect(account.refreshToken).toBeUndefined()
    expect(account.clientSecret).toBeUndefined()
    expect(account.authBundle).toBeUndefined()
  })

  test('normalizes all accounts returned from redis', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      {
        id: 'kiro-1',
        name: 'Kiro Builder',
        isActive: 'true',
        schedulable: 'true',
        status: 'active',
        expiresAt: '2026-04-20T00:00:00.000Z',
        subscriptionExpiresAt: ''
      }
    ])

    const accounts = await kiroAccountService.getAllAccounts()

    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'kiro-1',
        platform: 'kiro',
        isActive: true,
        schedulable: true,
        tokenExpiresAt: '2026-04-20T00:00:00.000Z',
        subscriptionExpiresAt: '',
        expiresAt: ''
      })
    ])
  })
})
