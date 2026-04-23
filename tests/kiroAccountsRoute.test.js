const mockRouter = {
  get: jest.fn(),
  post: jest.fn(),
  put: jest.fn(),
  delete: jest.fn()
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
  upsertFromAuthSession: jest.fn(),
  getAccount: jest.fn()
}))

jest.mock('../src/services/account/kiroAuthSessionService', () => ({
  startLoginSession: jest.fn(),
  getLoginSessionStatus: jest.fn(),
  importCredentials: jest.fn(),
  completeLoginSession: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  getKiroAccount: jest.fn(),
  setKiroAccount: jest.fn(),
  deleteKiroAccount: jest.fn(),
  getAccountBalance: jest.fn(),
  getKiroAuditEvents: jest.fn()
}))

jest.mock('../src/services/apiKeyService', () => ({
  unbindAccountFromAllKeys: jest.fn()
}))

jest.mock('../src/services/relay/kiroRelayService', () => ({
  handleMessages: jest.fn(),
  handleCountTokens: jest.fn(),
  handleModels: jest.fn()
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

function findPutHandler(path) {
  const route = mockRouter.put.mock.calls.find((call) => call[0] === path)
  return route ? route[route.length - 1] : undefined
}

function findDeleteHandler(path) {
  const route = mockRouter.delete.mock.calls.find((call) => call[0] === path)
  return route ? route[route.length - 1] : undefined
}

describe('kiroAccounts admin auth routes', () => {
  let kiroAccountService
  let kiroAuthSessionService
  let redis
  let apiKeyService
  let kiroRelayService
  let accountStore

  beforeEach(() => {
    jest.resetModules()
    jest.restoreAllMocks()

    mockRouter.get.mockClear()
    mockRouter.post.mockClear()
    mockRouter.put.mockClear()
    mockRouter.delete.mockClear()

    kiroAccountService = require('../src/services/account/kiroAccountService')
    kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
    redis = require('../src/models/redis')
    apiKeyService = require('../src/services/apiKeyService')
    kiroRelayService = require('../src/services/relay/kiroRelayService')

    redis.getKiroAccount.mockReset()
    redis.setKiroAccount.mockReset()
    redis.deleteKiroAccount.mockReset()
    redis.getAccountBalance.mockReset()
    redis.getKiroAuditEvents.mockReset()
    apiKeyService.unbindAccountFromAllKeys.mockReset()

    accountStore = new Map()

    // Make list route output causally depend on what the import path materializes.
    kiroAccountService.getAllAccounts.mockReset()
    kiroAccountService.getAllAccounts.mockImplementation(async () =>
      Array.from(accountStore.values())
    )
    kiroAccountService.upsertFromAuthSession.mockReset()
    kiroAccountService.getAccount.mockReset()
    kiroRelayService.handleMessages.mockReset()
    kiroRelayService.handleCountTokens.mockReset()
    kiroRelayService.handleModels.mockReset()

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

  test('starts an IDC device-code login session and returns the verification payload', async () => {
    kiroAuthSessionService.startLoginSession.mockResolvedValue({
      sessionId: 'sess_idc_1',
      status: 'pending',
      method: 'idc',
      mode: 'device_code',
      authUrl: 'https://device.example.test/verify?user_code=ABCD-EFGH',
      verificationUrl: 'https://device.example.test/verify',
      verificationUri: 'https://device.example.test/verify',
      verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
      userCode: 'ABCD-EFGH',
      intervalSeconds: 5
    })

    const handler = findPostHandler('/login-sessions')
    const res = createResponse()

    await handler(
      {
        body: {
          method: 'idc',
          mode: 'device_code',
          name: 'IDC Tenant',
          region: 'us-west-2',
          startUrl: 'https://d-example.awsapps.com/start'
        },
        headers: {
          host: '127.0.0.1:3011'
        },
        protocol: 'http',
        get: jest.fn((header) => {
          if (String(header).toLowerCase() === 'host') {
            return '127.0.0.1:3011'
          }
          return undefined
        })
      },
      res
    )

    expect(kiroAuthSessionService.startLoginSession).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'idc',
        mode: 'device_code',
        region: 'us-west-2',
        startUrl: 'https://d-example.awsapps.com/start',
        publicBaseUrl: 'http://127.0.0.1:3011'
      })
    )
    expect(res.body).toEqual({
      success: true,
      data: expect.objectContaining({
        sessionId: 'sess_idc_1',
        mode: 'device_code',
        verificationUri: 'https://device.example.test/verify',
        verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        userCode: 'ABCD-EFGH',
        intervalSeconds: 5
      })
    })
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

    await callbackHandler({ query: { code: 'auth-code', state: 'sess_123:opaque-state' } }, res)

    expect(kiroAuthSessionService.completeLoginSession).toHaveBeenCalledWith({
      sessionId: '',
      query: expect.objectContaining({
        code: 'auth-code',
        state: 'sess_123:opaque-state'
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

  test('renders HTML 400 when the callback omits both sessionId and state', async () => {
    const callbackHandler = findGetHandler('/oauth/callback')
    const res = createResponse()

    await callbackHandler({ query: { code: 'auth-code' } }, res)

    expect(kiroAuthSessionService.completeLoginSession).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('sessionId or state is required')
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

  test('preserves callback validation status codes when completion throws', async () => {
    const callbackHandler = findGetHandler('/oauth/callback')
    const res = createResponse()
    const error = new Error('authorization code is required')
    error.statusCode = 400

    kiroAuthSessionService.completeLoginSession.mockRejectedValue(error)

    await callbackHandler({ query: { sessionId: 'sess_400' } }, res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('authorization code is required')
  })

  test('toggles kiro account active status', async () => {
    const handler = findPutHandler('/:accountId/toggle')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_toggle_1',
      isActive: 'true',
      schedulable: 'true',
      status: 'active'
    })
    redis.setKiroAccount.mockResolvedValue(true)

    await handler({ params: { accountId: 'kiro_toggle_1' } }, res)

    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro_toggle_1',
      expect.objectContaining({
        id: 'kiro_toggle_1',
        isActive: 'false',
        schedulable: 'false'
      })
    )
    expect(res.body).toEqual({
      success: true,
      isActive: false,
      schedulable: false
    })
  })

  test('re-enables kiro account scheduling when the account is enabled again', async () => {
    const handler = findPutHandler('/:accountId/toggle')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_toggle_2',
      isActive: 'false',
      schedulable: 'false',
      status: 'created'
    })
    redis.setKiroAccount.mockResolvedValue(true)

    await handler({ params: { accountId: 'kiro_toggle_2' } }, res)

    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro_toggle_2',
      expect.objectContaining({
        id: 'kiro_toggle_2',
        isActive: 'true',
        schedulable: 'true'
      })
    )
    expect(res.body).toEqual({
      success: true,
      isActive: true,
      schedulable: true
    })
  })

  test('deletes kiro accounts and unbinds dependent api keys', async () => {
    const handler = findDeleteHandler('/:accountId')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_delete_1',
      accountType: 'shared'
    })
    apiKeyService.unbindAccountFromAllKeys.mockResolvedValue(2)
    redis.deleteKiroAccount.mockResolvedValue(1)

    await handler({ params: { accountId: 'kiro_delete_1' } }, res)

    expect(apiKeyService.unbindAccountFromAllKeys).toHaveBeenCalledWith('kiro_delete_1', 'kiro')
    expect(redis.deleteKiroAccount).toHaveBeenCalledWith('kiro_delete_1')
    expect(res.body).toEqual(
      expect.objectContaining({
        success: true,
        unboundKeys: 2
      })
    )
  })

  test('routes account-targeted model validation through kiroRelayService', async () => {
    const handler = findGetHandler('/:accountId/test/models')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_test_1',
      isActive: 'true',
      schedulable: 'true',
      status: 'active'
    })
    kiroRelayService.handleModels.mockImplementation(async (_req, reply, options) =>
      reply.json({ ok: true, options })
    )

    expect(handler).toBeDefined()

    await handler({ params: { accountId: 'kiro_test_1' } }, res)

    expect(kiroRelayService.handleModels).toHaveBeenCalledWith(
      expect.objectContaining({ params: { accountId: 'kiro_test_1' } }),
      res,
      expect.objectContaining({ accountId: 'kiro_test_1' })
    )
    expect(res.body).toEqual({ ok: true, options: { accountId: 'kiro_test_1' } })
  })

  test('routes account-targeted count_tokens validation through kiroRelayService', async () => {
    const handler = findPostHandler('/:accountId/test/count_tokens')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_test_2',
      isActive: 'true',
      schedulable: 'true',
      status: 'active'
    })
    kiroRelayService.handleCountTokens.mockImplementation(async (_req, reply, options) =>
      reply.json({ ok: true, approximate: true, options })
    )

    expect(handler).toBeDefined()

    await handler(
      {
        params: { accountId: 'kiro_test_2' },
        body: { model: 'kiro-claude-sonnet-4-5', messages: [] }
      },
      res
    )

    expect(kiroRelayService.handleCountTokens).toHaveBeenCalledWith(
      expect.objectContaining({ params: { accountId: 'kiro_test_2' } }),
      res,
      expect.objectContaining({ accountId: 'kiro_test_2' })
    )
    expect(res.body).toEqual({
      ok: true,
      approximate: true,
      options: { accountId: 'kiro_test_2' }
    })
  })

  test('routes account-targeted message validation through kiroRelayService', async () => {
    const handler = findPostHandler('/:accountId/test/messages')
    const res = createResponse()

    redis.getKiroAccount.mockResolvedValue({
      id: 'kiro_test_3',
      isActive: 'true',
      schedulable: 'true',
      status: 'active'
    })
    kiroRelayService.handleMessages.mockImplementation(async (_req, reply, options) =>
      reply.json({ ok: true, options })
    )

    expect(handler).toBeDefined()

    await handler(
      {
        params: { accountId: 'kiro_test_3' },
        body: {
          model: 'kiro-claude-sonnet-4-5',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
        }
      },
      res
    )

    expect(kiroRelayService.handleMessages).toHaveBeenCalledWith(
      expect.objectContaining({ params: { accountId: 'kiro_test_3' } }),
      res,
      expect.objectContaining({ accountId: 'kiro_test_3' })
    )
    expect(res.body).toEqual({ ok: true, options: { accountId: 'kiro_test_3' } })
  })
})
