describe('AccountBalanceService Kiro support', () => {
  const buildMockRedis = () => ({
    getLocalBalance: jest.fn().mockResolvedValue(null),
    setLocalBalance: jest.fn().mockResolvedValue(undefined),
    getAccountBalance: jest.fn().mockResolvedValue(null),
    setAccountBalance: jest.fn().mockResolvedValue(undefined),
    deleteAccountBalance: jest.fn().mockResolvedValue(undefined),
    getBalanceScriptConfig: jest.fn().mockResolvedValue(null),
    getAccountUsageStats: jest.fn().mockResolvedValue({
      total: { requests: 0 },
      daily: { requests: 0, cost: 0 },
      monthly: { requests: 0 }
    }),
    getDateInTimezone: (date) => new Date(date.getTime() + 8 * 3600 * 1000)
  })

  const mockLogger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }

  beforeEach(() => {
    jest.resetModules()
  })

  test('loads raw Kiro accounts through the balance-service platform map', async () => {
    const getAccount = jest.fn().mockResolvedValue({
      id: 'kiro-1',
      accessToken: 'kiro-access-token'
    })
    const getAllBalanceSourceAccounts = jest.fn().mockResolvedValue([
      {
        id: 'kiro-1',
        accessToken: 'kiro-access-token'
      }
    ])

    jest.doMock('../src/utils/logger', () => mockLogger)
    jest.doMock('../src/services/account/kiroAccountService', () => ({
      getAccount,
      getAllBalanceSourceAccounts
    }))

    const { AccountBalanceService } = require('../src/services/account/accountBalanceService')
    const service = new AccountBalanceService({ redis: buildMockRedis(), logger: mockLogger })

    expect(service.getSupportedPlatforms()).toContain('kiro')
    await expect(service.getAccount('kiro-1', 'kiro')).resolves.toEqual({
      id: 'kiro-1',
      accessToken: 'kiro-access-token'
    })
    await expect(service.getAllAccountsByPlatform('kiro')).resolves.toEqual([
      {
        id: 'kiro-1',
        accessToken: 'kiro-access-token'
      }
    ])

    expect(getAccount).toHaveBeenCalledWith('kiro-1')
    expect(getAllBalanceSourceAccounts).toHaveBeenCalled()
  })
})
