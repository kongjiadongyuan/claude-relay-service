jest.mock('../src/models/redis', () => ({
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  setKiroAccount: jest.fn()
}))

const redis = require('../src/models/redis')
const kiroScheduler = require('../src/services/scheduler/unifiedKiroScheduler')

describe('unifiedKiroScheduler', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  test('filters accounts by the full Task 2 schedulable eligibility contract', async () => {
    redis.getAllKiroAccounts.mockResolvedValue([
      { id: 'good', name: 'Good', isActive: 'true', schedulable: 'true', status: 'active' },
      { id: 'inactive', name: 'Inactive', isActive: 'false', schedulable: 'true', status: 'active' },
      {
        id: 'unschedulable',
        name: 'Unschedulable',
        isActive: 'true',
        schedulable: 'false',
        status: 'active'
      },
      { id: 'error', name: 'Error', isActive: 'true', schedulable: 'true', status: 'error' },
      {
        id: 'unauthorized',
        name: 'Unauthorized',
        isActive: 'true',
        schedulable: 'true',
        status: 'unauthorized'
      },
      {
        id: 'temp_error',
        name: 'Temp Error',
        isActive: 'true',
        schedulable: 'true',
        status: 'temp_error'
      },
      { id: 'blocked', name: 'Blocked', isActive: 'true', schedulable: 'true', status: 'blocked' },
      {
        id: 'temp-unavailable',
        name: 'Cooling',
        isActive: 'true',
        schedulable: 'true',
        status: 'active'
      }
    ])

    const accounts = await kiroScheduler.listSchedulableAccounts({
      tempUnavailableMap: {
        'kiro:temp-unavailable': true
      }
    })

    expect(accounts.map((item) => item.id)).toEqual(['good'])
  })
})
