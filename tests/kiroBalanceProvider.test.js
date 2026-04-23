jest.mock('axios', () => jest.fn())
jest.mock('../src/utils/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
}))
jest.mock('../src/services/account/kiroAccountService', () => ({
  refreshAccountIfNeeded: jest.fn().mockResolvedValue({ accountId: 'kiro-1', refreshed: false }),
  getAccount: jest.fn().mockResolvedValue({
    id: 'kiro-1',
    accessToken: 'kiro-access-token',
    refreshToken: 'kiro-refresh-token',
    clientId: 'kiro-client-id',
    profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo'
  })
}))

const axios = require('axios')
const kiroAccountService = require('../src/services/account/kiroAccountService')
const KiroBalanceProvider = require('../src/services/balanceProviders/kiroBalanceProvider')

describe('KiroBalanceProvider', () => {
  beforeEach(() => {
    axios.mockReset()
  })

  test('queries getUsageLimits and maps the quota snapshot', async () => {
    axios.mockResolvedValue({
      status: 200,
      data: {
        nextDateReset: 1776470400000,
        usageBreakdownList: [
          {
            resourceType: 'AGENTIC_REQUEST',
            displayName: 'Agentic Request',
            usageLimitWithPrecision: 100,
            currentUsageWithPrecision: 25,
            freeTrialInfo: {
              freeTrialStatus: 'ACTIVE',
              usageLimitWithPrecision: 10,
              currentUsageWithPrecision: 2
            }
          }
        ],
        subscriptionInfo: {
          subscriptionTitle: 'Kiro Pro',
          type: 'PAID'
        },
        userInfo: {
          email: 'kiro@example.com'
        }
      }
    })

    const provider = new KiroBalanceProvider()
    const result = await provider.queryBalance({
      id: 'kiro-1',
      accessToken: 'kiro-access-token',
      refreshToken: 'kiro-refresh-token',
      clientId: 'kiro-client-id',
      profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo'
    })

    expect(axios).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: 'https://q.us-west-2.amazonaws.com/getUsageLimits',
        params: {
          origin: 'AI_EDITOR',
          profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo',
          resourceType: 'AGENTIC_REQUEST'
        },
        headers: expect.objectContaining({
          Authorization: 'Bearer kiro-access-token',
          'amz-sdk-request': 'attempt=1; max=1'
        })
      })
    )

    expect(result).toEqual(
      expect.objectContaining({
        balance: null,
        currency: 'USD',
        queryMethod: 'api',
        quota: expect.objectContaining({
          totalLimit: 110,
          currentUsage: 27,
          remainingQuota: 83,
          exhausted: false,
          resourceType: 'AGENTIC_REQUEST',
          nextReset: '2026-04-18T00:00:00.000Z'
        }),
        rawData: expect.objectContaining({
          subscriptionInfo: expect.objectContaining({ type: 'PAID' })
        })
      })
    )
    expect(result.quota.buckets).toEqual([
      expect.objectContaining({
        resourceType: 'AGENTIC_REQUEST',
        totalLimit: 110,
        currentUsage: 27,
        remainingQuota: 83
      })
    ])
  })

  test('falls back to the default runtime region before profileArn is discovered', async () => {
    kiroAccountService.getAccount.mockResolvedValueOnce({
      id: 'kiro-2',
      accessToken: 'kiro-access-token',
      refreshToken: 'kiro-refresh-token',
      clientId: 'kiro-client-id',
      profileArn: '',
      region: 'ap-southeast-1'
    })
    axios
      .mockResolvedValueOnce({
        status: 200,
        data: {
          profiles: [
            {
              arn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/discovered'
            }
          ]
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          usageBreakdownList: [
            {
              resourceType: 'AGENTIC_REQUEST',
              usageLimitWithPrecision: 40,
              currentUsageWithPrecision: 10
            }
          ]
        }
      })

    const provider = new KiroBalanceProvider()
    await provider.queryBalance({
      id: 'kiro-2',
      accessToken: 'kiro-access-token',
      refreshToken: 'kiro-refresh-token',
      clientId: 'kiro-client-id',
      profileArn: '',
      region: 'ap-southeast-1'
    })

    expect(axios).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: 'POST',
        url: 'https://q.us-east-1.amazonaws.com/ListAvailableProfiles'
      })
    )
    expect(axios).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'GET',
        url: 'https://q.us-east-1.amazonaws.com/getUsageLimits',
        params: expect.objectContaining({
          profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/discovered'
        })
      })
    )
  })

  test('skips profile discovery for builder_id accounts and queries usage limits directly', async () => {
    kiroAccountService.getAccount.mockResolvedValueOnce({
      id: 'kiro-builder',
      accessToken: 'kiro-access-token',
      refreshToken: 'kiro-refresh-token',
      clientId: 'kiro-client-id',
      profileArn: '',
      authenticationMethod: 'builder_id',
      apiRegion: 'us-east-1'
    })
    axios.mockResolvedValueOnce({
      status: 200,
      data: {
        usageBreakdownList: [
          {
            resourceType: 'AGENTIC_REQUEST',
            usageLimitWithPrecision: 25,
            currentUsageWithPrecision: 5
          }
        ]
      }
    })

    const provider = new KiroBalanceProvider()
    await provider.queryBalance({
      id: 'kiro-builder',
      accessToken: 'kiro-access-token',
      refreshToken: 'kiro-refresh-token',
      clientId: 'kiro-client-id',
      profileArn: '',
      authenticationMethod: 'builder_id',
      apiRegion: 'us-east-1'
    })

    expect(axios).toHaveBeenCalledTimes(1)
    expect(axios).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: 'https://q.us-east-1.amazonaws.com/getUsageLimits',
        params: {
          origin: 'AI_EDITOR',
          resourceType: 'AGENTIC_REQUEST',
          isEmailRequired: 'true'
        },
        headers: expect.objectContaining({
          Authorization: 'Bearer kiro-access-token'
        })
      })
    )
  })
})
