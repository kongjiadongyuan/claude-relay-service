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
  getAllAccounts: jest.fn(),
  upsertFromAuthSession: jest.fn()
}))

jest.mock('../src/services/account/kiroAuthSessionService', () => ({
  startLoginSession: jest.fn(),
  getLoginSessionStatus: jest.fn(),
  importCredentials: jest.fn(),
  completeLoginSession: jest.fn()
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  success: jest.fn()
}))

function createResponse() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    json: jest.fn((payload) => {
      res.body = payload
      return res
    }),
    type: jest.fn((value) => {
      res.headers['content-type'] = value === 'html' ? 'text/html; charset=utf-8' : value
      return res
    }),
    set: jest.fn((header, value) => {
      res.headers[String(header).toLowerCase()] = value
      return res
    }),
    send: jest.fn((payload) => {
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
  return route ? route[route.length - 1] : undefined
}

function findGetHandler(path) {
  const route = mockRouter.get.mock.calls.find((call) => call[0] === path)
  return route ? route[route.length - 1] : undefined
}

describe('kiroAccounts admin auth routes', () => {
  let kiroAccountService
  let kiroAuthSessionService
  let accountStore

  beforeEach(() => {
    jest.resetModules()
    jest.restoreAllMocks()

    mockRouter.get.mockClear()
    mockRouter.post.mockClear()

    kiroAccountService = require('../src/services/account/kiroAccountService')
    kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')

    accountStore = new Map()

    // Make list route output causally depend on what the import path materializes.
    kiroAccountService.getAllAccounts.mockReset()
    kiroAccountService.getAllAccounts.mockImplementation(async () => Array.from(accountStore.values()))
    kiroAccountService.upsertFromAuthSession.mockReset()

    // Re-register routes for each test (fresh module cache).
    require('../src/routes/admin/kiroAccounts')

    kiroAuthSessionService.startLoginSession.mockReset()
    kiroAuthSessionService.getLoginSessionStatus.mockReset()
    kiroAuthSessionService.importCredentials.mockReset()
    kiroAuthSessionService.completeLoginSession.mockReset()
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
      {
        body: { method: 'builder_id', mode: 'auth_code', name: 'Kiro Builder' },
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'admin.example.test'
        },
        protocol: 'http',
        get: jest.fn((header) => {
          if (String(header).toLowerCase() === 'host') {
            return 'localhost:3000'
          }
          return undefined
        })
      },
      res
    )

    expect(res.body.success).toBe(true)
    expect(res.body.data.sessionId).toBe('sess_1')

    expect(kiroAuthSessionService.startLoginSession).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'builder_id',
        mode: 'auth_code',
        publicBaseUrl: 'https://admin.example.test'
      })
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

  test('imports manual credentials and then exposes the new account in the list route', async () => {
    kiroAuthSessionService.importCredentials.mockImplementation(async () => {
      // Mimic service-side account materialization so list results are derived from the import flow.
      accountStore.set('kiro_imported_1', {
        id: 'kiro_imported_1',
        name: 'Manual Smoke',
        platform: 'kiro',
        status: 'created',
        isActive: true,
        schedulable: false,
        authenticationMethod: 'manual',
        tokenExpiresAt: '',
        expiresAt: ''
      })

      return {
        accountId: 'kiro_imported_1',
        imported: true,
        method: 'manual',
        status: 'created'
      }
    })

    const importHandler = findPostHandler('/import')
    const listHandler = findGetHandler('/')
    const importRes = createResponse()
    const listRes = createResponse()

    await importHandler(
      {
        body: {
          method: 'manual',
          mode: 'manual_import',
          authenticationMethod: 'manual',
          name: 'Manual Smoke',
          refreshToken: 'refresh-token'
        }
      },
      importRes
    )

    await listHandler({}, listRes)

    expect(kiroAuthSessionService.importCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'manual',
        mode: 'manual_import',
        authenticationMethod: 'manual',
        name: 'Manual Smoke',
        refreshToken: 'refresh-token'
      })
    )

    expect(importRes.body.data.status).toBe('created')
    expect(listRes.body.data).toEqual([
      expect.objectContaining({ id: 'kiro_imported_1', status: 'created' })
    ])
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

  test('returns 400 when a manual import omits refreshToken', async () => {
    const handler = findPostHandler('/import')
    const res = createResponse()

    await handler(
      {
        body: {
          method: 'manual',
          mode: 'manual_import',
          authenticationMethod: 'manual',
          name: 'Manual Smoke'
        }
      },
      res
    )

    expect(kiroAuthSessionService.importCredentials).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.body).toEqual({
      success: false,
      error: 'refreshToken is required'
    })
  })

  test('renders HTML after callback handling and does not pass completeExchange', async () => {
    kiroAuthSessionService.completeLoginSession.mockResolvedValue({
      sessionId: 'sess_123',
      status: 'completed',
      accountId: 'kiro_completed_1'
    })

    const callbackHandler = findGetHandler('/oauth/callback')
    expect(callbackHandler).toBeDefined()

    const res = createResponse()

    await callbackHandler(
      { query: { sessionId: 'sess_123', code: 'auth-code', state: 'opaque-state' } },
      res
    )

    expect(kiroAuthSessionService.completeLoginSession).toHaveBeenCalledWith({
      sessionId: 'sess_123',
      query: expect.objectContaining({
        sessionId: 'sess_123',
        code: 'auth-code',
        state: 'opaque-state'
      })
    })

    expect(kiroAuthSessionService.completeLoginSession.mock.calls[0][0]).not.toHaveProperty(
      'completeExchange'
    )
    expect(res.json).not.toHaveBeenCalled()
    expect(res.send).toHaveBeenCalled()
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('Kiro login completed')
    expect(res.body).toContain('kiro_completed_1')
  })

  test('renders HTML 400 when the callback omits sessionId', async () => {
    const callbackHandler = findGetHandler('/oauth/callback')
    const res = createResponse()

    await callbackHandler({ query: { code: 'auth-code' } }, res)

    expect(kiroAuthSessionService.completeLoginSession).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('sessionId is required')
  })

  test('renders escaped HTML for failed callback sessions', async () => {
    kiroAuthSessionService.completeLoginSession.mockResolvedValue({
      sessionId: 'sess_123',
      status: 'failed',
      error: '<script>alert(1)</script>'
    })

    const callbackHandler = findGetHandler('/oauth/callback')
    const res = createResponse()

    await callbackHandler({ query: { sessionId: 'sess_123', error: 'access_denied' } }, res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(res.body).not.toContain('<script>alert(1)</script>')
  })

  test('renders HTML 410 for expired callback sessions', async () => {
    kiroAuthSessionService.completeLoginSession.mockResolvedValue({
      sessionId: 'sess_999',
      status: 'expired'
    })

    const callbackHandler = findGetHandler('/oauth/callback')
    const res = createResponse()

    await callbackHandler({ query: { sessionId: 'sess_999' } }, res)

    expect(res.status).toHaveBeenCalledWith(410)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('Kiro login session expired')
  })
})
