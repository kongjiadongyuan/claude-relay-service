const mockRouter = {
  get: jest.fn(),
  post: jest.fn()
}

jest.mock(
  'express',
  () => ({
    Router: () => mockRouter
  }),
  { virtual: true }
)

jest.mock('../src/services/account/kiroAccountService', () => ({
  getAllAccounts: jest.fn()
}))

jest.mock('../src/services/account/kiroAuthSessionService', () => ({
  startLoginSession: jest.fn(),
  getLoginSessionStatus: jest.fn(),
  importCredentials: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn()
}))

const kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
require('../src/routes/admin/kiroAccounts')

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

function findPostHandler(path) {
  const route = mockRouter.post.mock.calls.find((call) => call[0] === path)
  return route?.[1]
}

function findGetHandler(path) {
  const route = mockRouter.get.mock.calls.find((call) => call[0] === path)
  return route?.[1]
}

describe('kiroAccounts admin auth routes', () => {
  beforeEach(() => {
    kiroAuthSessionService.startLoginSession.mockReset()
    kiroAuthSessionService.getLoginSessionStatus.mockReset()
    kiroAuthSessionService.importCredentials.mockReset()
  })

  test('starts a Builder ID login session', async () => {
    kiroAuthSessionService.startLoginSession.mockResolvedValue({
      sessionId: 'sess_1',
      status: 'pending',
      authUrl: 'https://builder.example/authorize'
    })

    const handler = findPostHandler('/login-sessions')
    const res = createResponse()

    await handler(
      { body: { method: 'builder_id', mode: 'auth_code', name: 'Kiro Builder' } },
      res
    )

    expect(res.body.success).toBe(true)
    expect(res.body.data.sessionId).toBe('sess_1')
    expect(kiroAuthSessionService.startLoginSession).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'builder_id', mode: 'auth_code' })
    )
  })

  test('returns 400 for invalid login-session payloads', async () => {
    const handler = findPostHandler('/login-sessions')
    const res = createResponse()

    await handler({ body: { method: 'builder_id' } }, res)

    expect(kiroAuthSessionService.startLoginSession).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.body).toEqual({
      success: false,
      error: 'method and mode are required'
    })
  })

  test('returns login-session status by session id', async () => {
    kiroAuthSessionService.getLoginSessionStatus.mockResolvedValue({
      sessionId: 'sess_2',
      status: 'pending'
    })

    const handler = findGetHandler('/login-sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'sess_2' } }, res)

    expect(res.body).toEqual({
      success: true,
      data: {
        sessionId: 'sess_2',
        status: 'pending'
      }
    })
    expect(kiroAuthSessionService.getLoginSessionStatus).toHaveBeenCalledWith('sess_2')
  })

  test('imports manual credentials through the admin route', async () => {
    kiroAuthSessionService.importCredentials.mockResolvedValue({
      accountId: 'kiro_imported_1',
      imported: true,
      method: 'manual'
    })

    const handler = findPostHandler('/import')
    const res = createResponse()
    const payload = {
      method: 'manual',
      accessToken: 'token',
      refreshToken: 'refresh'
    }

    await handler({ body: payload }, res)

    expect(res.body).toEqual({
      success: true,
      data: {
        accountId: 'kiro_imported_1',
        imported: true,
        method: 'manual'
      }
    })
    expect(kiroAuthSessionService.importCredentials).toHaveBeenCalledWith(payload)
  })

  test('returns 400 for invalid import payloads', async () => {
    const handler = findPostHandler('/import')
    const res = createResponse()

    await handler({ body: {} }, res)

    expect(kiroAuthSessionService.importCredentials).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.body).toEqual({
      success: false,
      error: 'method is required'
    })
  })
})
