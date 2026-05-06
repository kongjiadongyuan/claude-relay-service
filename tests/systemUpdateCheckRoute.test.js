const mockRouter = {
  get: jest.fn(),
  delete: jest.fn(),
  post: jest.fn(),
  put: jest.fn()
}

jest.mock(
  'express',
  () => ({
    Router: () => mockRouter
  }),
  { virtual: true }
)

jest.mock('../src/middleware/auth', () => ({
  authenticateAdmin: jest.fn((_req, _res, next) => next())
}))

jest.mock('../src/services/claudeCodeHeadersService', () => ({
  getAllAccountHeaders: jest.fn(),
  clearAccountHeaders: jest.fn(),
  getLatestVersion: jest.fn(),
  refreshLatestVersion: jest.fn(),
  clearLatestVersionCache: jest.fn()
}))

jest.mock('../src/services/account/claudeAccountService', () => ({
  getAllAccounts: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  getClient: jest.fn()
}))

jest.mock('../config/config', () => ({
  oem: {}
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn()
}))

jest.mock('../src/utils/commonHelper', () => ({
  getAppVersion: jest.fn()
}))

jest.mock('axios', () => ({
  get: jest.fn()
}))

const axios = require('axios')
const redis = require('../src/models/redis')
const { getAppVersion } = require('../src/utils/commonHelper')

require('../src/routes/admin/system')

function createResponse() {
  const res = {
    statusCode: 200,
    body: null,
    json: jest.fn((payload) => {
      res.body = payload
      return res
    }),
    status: jest.fn((code) => {
      res.statusCode = code
      return res
    })
  }
  return res
}

function findGetHandler(path) {
  const route = mockRouter.get.mock.calls.find((call) => call[0] === path)
  return route ? route[route.length - 1] : undefined
}

describe('system update check route', () => {
  beforeEach(() => {
    axios.get.mockReset()
    redis.getClient.mockReset()
    getAppVersion.mockReset()
    redis.getClient.mockReturnValue({
      get: jest.fn(async () => null),
      set: jest.fn(async () => 'OK')
    })
    getAppVersion.mockReturnValue('1.1.303')
    axios.get.mockResolvedValue({
      data: {
        tag_name: 'v1.1.303',
        name: 'Release 1.1.303',
        body: 'latest release',
        published_at: '2026-04-15T08:40:44Z',
        html_url: 'https://github.com/Wei-Shaw/claude-relay-service/releases/tag/v1.1.303'
      }
    })
  })

  test('uses unified app version and does not report an update when release matches', async () => {
    const handler = findGetHandler('/check-updates')
    const res = createResponse()

    await handler({ query: {} }, res)

    expect(getAppVersion).toHaveBeenCalled()
    expect(res.body.success).toBe(true)
    expect(res.body.data.current).toBe('1.1.303')
    expect(res.body.data.latest).toBe('1.1.303')
    expect(res.body.data.hasUpdate).toBe(false)
  })

  test('ignores local build metadata when comparing versions', async () => {
    getAppVersion.mockReturnValue('1.1.303-kiro-native')
    const handler = findGetHandler('/check-updates')
    const res = createResponse()

    await handler({ query: {} }, res)

    expect(res.body.data.current).toBe('1.1.303-kiro-native')
    expect(res.body.data.latest).toBe('1.1.303')
    expect(res.body.data.hasUpdate).toBe(false)
  })
})
