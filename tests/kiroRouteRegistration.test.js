const request = require('supertest')

function createMockMiddleware() {
  return jest.fn((_req, _res, next) => {
    if (typeof next === 'function') {
      next()
    }
  })
}

function createApiRouteHarness() {
  const mockRouter = {
    use: jest.fn(),
    post: jest.fn(),
    get: jest.fn()
  }

  const kiroRelayService = {
    handleMessages: jest.fn(),
    handleModels: jest.fn(),
    handleCountTokens: jest.fn()
  }

  const apiKeyService = {
    hasPermission: jest.fn(() => true)
  }
  const authenticateApiKey = jest.fn((req, res, next) => {
    if (req.apiKey) {
      return next()
    }
    return res.status(401).json({
      error: 'Unauthorized'
    })
  })

  jest.unmock('../src/routes/api')

  jest.isolateModules(() => {
    jest.unmock('../src/routes/api')
    jest.doMock(
      'express',
      () => ({
        Router: () => mockRouter
      }),
      { virtual: true }
    )

    jest.doMock('../src/services/relay/claudeRelayService', () => ({}))
    jest.doMock('../src/services/relay/claudeConsoleRelayService', () => ({}))
    jest.doMock('../src/services/relay/bedrockRelayService', () => ({}))
    jest.doMock('../src/services/relay/ccrRelayService', () => ({}))
    jest.doMock('../src/services/relay/kiroRelayService', () => kiroRelayService)
    jest.doMock('../src/services/account/bedrockAccountService', () => ({}))
    jest.doMock('../src/services/scheduler/unifiedClaudeScheduler', () => ({}))
    jest.doMock('../src/services/apiKeyService', () => apiKeyService)
    jest.doMock('../src/middleware/auth', () => ({
      authenticateApiKey
    }))
    jest.doMock('../src/utils/logger', () => ({
      error: jest.fn(),
      warn: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      api: jest.fn()
    }))
    jest.doMock('../src/utils/modelHelper', () => ({
      getEffectiveModel: jest.fn((model) => model),
      parseVendorPrefixedModel: jest.fn()
    }))
    jest.doMock('../src/utils/sessionHelper', () => ({
      generateSessionHash: jest.fn(() => 'session-hash')
    }))
    jest.doMock('../src/utils/rateLimitHelper', () => ({
      updateRateLimitCounters: jest.fn(() => Promise.resolve({ totalTokens: 0, totalCost: 0 }))
    }))
    jest.doMock('../src/services/claudeRelayConfigService', () => ({}))
    jest.doMock('../src/services/account/claudeAccountService', () => ({}))
    jest.doMock('../src/services/account/claudeConsoleAccountService', () => ({}))
    jest.doMock('../src/utils/warmupInterceptor', () => ({
      isWarmupRequest: jest.fn(() => false),
      buildMockWarmupResponse: jest.fn(),
      sendMockWarmupStream: jest.fn()
    }))
    jest.doMock('../src/utils/errorSanitizer', () => ({
      sanitizeUpstreamError: jest.fn((payload) => payload)
    }))
    jest.doMock('../src/utils/anthropicRequestDump', () => ({
      dumpAnthropicMessagesRequest: jest.fn()
    }))
    jest.doMock('../src/utils/requestDetailHelper', () => ({
      createRequestDetailMeta: jest.fn(() => null)
    }))
    jest.doMock('../src/services/anthropicGeminiBridgeService', () => ({
      handleAnthropicMessagesToGemini: jest.fn(),
      handleAnthropicCountTokensToGemini: jest.fn()
    }))

    require('../src/routes/api')
  })

  return {
    mockRouter,
    kiroRelayService,
    apiKeyService,
    authenticateApiKey
  }
}

async function createAppKiroMountHarness() {
  jest.unmock('express')

  const mockApiRoutes = jest.fn((req, res) => {
    res.status(204).json({
      vendor: req._anthropicVendor || null
    })
  })

  let Application
  const mockKiroAccountsRoutes = createMockMiddleware()
  mockKiroAccountsRoutes.handleOAuthCallback = createMockMiddleware()

  jest.isolateModules(() => {
    jest.unmock('express')
    jest.doMock('cors', () => () => (_req, _res, next) => next())
    jest.doMock('helmet', () => () => (_req, _res, next) => next())
    jest.doMock('compression', () => {
      const mockCompression = () => (_req, _res, next) => next()
      mockCompression.filter = () => true
      return mockCompression
    })
    jest.doMock('bcryptjs', () => ({
      hash: jest.fn(),
      compare: jest.fn()
    }))
    jest.doMock('fs', () => ({
      existsSync: jest.fn(() => false),
      statSync: jest.fn(() => ({ isFile: () => false }))
    }))

    jest.doMock('../config/config', () => ({
      web: { enableCors: false },
      server: { trustProxy: false }
    }))
    jest.doMock('../src/utils/logger', () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      success: jest.fn(),
      debug: jest.fn(),
      api: jest.fn(),
      timer: jest.fn(() => ({ end: jest.fn() }))
    }))

    jest.doMock('../src/models/redis', () => ({
      connect: jest.fn(),
      getMigratedVersion: jest.fn(() => Promise.resolve('0.0.0')),
      setMigratedVersion: jest.fn(),
      needsGlobalStatsMigration: jest.fn(() => Promise.resolve(false)),
      migrateGlobalStats: jest.fn(),
      cleanupSystemMetrics: jest.fn(),
      ensureMonthlyMonthsIndex: jest.fn(() => Promise.resolve()),
      migrateUsageIndex: jest.fn(() => Promise.resolve()),
      migrateAlltimeModelStats: jest.fn(),
      get: jest.fn(),
      set: jest.fn()
    }))
    jest.doMock('../src/services/pricingService', () => ({
      initialize: jest.fn()
    }))
    jest.doMock('../src/services/modelService', () => ({
      initialize: jest.fn()
    }))
    jest.doMock('../src/services/account/accountBalanceService', () => ({}))
    jest.doMock('../src/services/balanceProviders', () => ({
      registerAllProviders: jest.fn()
    }))
    jest.doMock('../src/services/costInitService', () => ({
      needsInitialization: jest.fn(() => Promise.resolve(false))
    }))
    jest.doMock('../src/services/weeklyClaudeCostInitService', () => ({
      backfillCurrentWeekClaudeCosts: jest.fn()
    }))
    jest.doMock('../src/services/account/claudeAccountService', () => ({
      initializeSessionWindows: jest.fn()
    }))
    jest.doMock('../src/services/costRankService', () => ({
      initialize: jest.fn()
    }))
    jest.doMock('../src/services/apiKeyIndexService', () => ({
      init: jest.fn(),
      checkAndRebuild: jest.fn()
    }))
    jest.doMock('../src/services/accountGroupService', () => ({
      ensureReverseIndexes: jest.fn(() => Promise.resolve())
    }))
    jest.doMock('../src/utils/commonHelper', () => ({
      getAppVersion: jest.fn(() => '1.0.0'),
      versionGt: jest.fn(() => false)
    }))
    jest.doMock('../src/utils/cacheMonitor', () => ({}))
    jest.doMock('../src/utils/errorSanitizer', () => ({
      getSafeMessage: jest.fn((err) => err?.message || 'error')
    }))
    jest.doMock('../src/middleware/browserFallback', () => ({
      browserFallbackMiddleware: (_req, _res, next) => next()
    }))
    jest.doMock('../src/middleware/auth', () => ({
      corsMiddleware: (_req, _res, next) => next(),
      requestLogger: (_req, _res, next) => next(),
      securityMiddleware: (_req, _res, next) => next(),
      errorHandler: jest.fn(),
      globalRateLimit: (_req, _res, next) => next(),
      requestSizeLimit: (_req, _res, next) => next()
    }))

    jest.doMock('../src/routes/api', () => mockApiRoutes)
    jest.doMock('../src/routes/unified', () => createMockMiddleware())
    jest.doMock('../src/routes/admin', () => createMockMiddleware())
    jest.doMock('../src/routes/admin/kiroAccounts', () => mockKiroAccountsRoutes)
    jest.doMock('../src/routes/web', () => createMockMiddleware())
    jest.doMock('../src/routes/apiStats', () => createMockMiddleware())
    jest.doMock('../src/routes/geminiRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/openaiGeminiRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/standardGeminiRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/openaiClaudeRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/openaiRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/droidRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/userRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/azureOpenaiRoutes', () => createMockMiddleware())
    jest.doMock('../src/routes/webhook', () => createMockMiddleware())

    Application = require('../src/app')
  })

  const app = new Application()
  app.initializeCacheMonitoring = jest.fn(() => Promise.resolve())
  app.initializeAdmin = jest.fn(() => Promise.resolve())
  app.cleanupInvalidSessions = jest.fn(() => Promise.resolve())

  await app.initialize()

  return {
    app,
    mockApiRoutes
  }
}

describe('kiro route registration', () => {
  beforeEach(() => {
    jest.resetModules()
    jest.clearAllMocks()
  })

  test('mounts the kiro admin router at /kiro-accounts with authenticateAdmin middleware', () => {
    const mockRouter = { use: jest.fn() }
    const mockSubRouter = createMockMiddleware()
    const mockKiroAccountsRoutes = createMockMiddleware()
    const mockAuthenticateAdmin = jest.fn()

    jest.isolateModules(() => {
      jest.doMock(
        'express',
        () => ({
          Router: () => mockRouter
        }),
        { virtual: true }
      )

      jest.doMock('../src/routes/admin/apiKeys', () => mockSubRouter)
      jest.doMock('../src/routes/admin/accountGroups', () => mockSubRouter)
      jest.doMock('../src/routes/admin/claudeAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/claudeConsoleAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/ccrAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/bedrockAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/geminiAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/geminiApiAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/openaiAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/azureOpenaiAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/openaiResponsesAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/droidAccounts', () => mockSubRouter)
      jest.doMock('../src/routes/admin/dashboard', () => mockSubRouter)
      jest.doMock('../src/routes/admin/usageStats', () => mockSubRouter)
      jest.doMock('../src/routes/admin/accountBalance', () => mockSubRouter)
      jest.doMock('../src/routes/admin/system', () => mockSubRouter)
      jest.doMock('../src/routes/admin/concurrency', () => mockSubRouter)
      jest.doMock('../src/routes/admin/claudeRelayConfig', () => mockSubRouter)
      jest.doMock('../src/routes/admin/sync', () => mockSubRouter)
      jest.doMock('../src/routes/admin/serviceRates', () => mockSubRouter)
      jest.doMock('../src/routes/admin/quotaCards', () => mockSubRouter)
      jest.doMock('../src/routes/admin/errorHistory', () => mockSubRouter)
      jest.doMock('../src/routes/admin/requestDetails', () => mockSubRouter)
      jest.doMock('../src/routes/admin/kiroAccounts', () => mockKiroAccountsRoutes)
      jest.doMock('../src/middleware/auth', () => ({
        authenticateAdmin: mockAuthenticateAdmin
      }))

      require('../src/routes/admin')
    })

    expect(mockRouter.use).toHaveBeenCalledWith(
      '/kiro-accounts',
      mockAuthenticateAdmin,
      mockKiroAccountsRoutes
    )
  })

  test('recognizes /kiro/api/* paths for Claude-compatible clients', () => {
    const { CLIENT_IDS, isPathAllowedForClient } = require('../src/validators/clientDefinitions')

    expect(isPathAllowedForClient(CLIENT_IDS.CLAUDE_CODE, '/kiro/api/v1/messages')).toBe(true)
    expect(isPathAllowedForClient(CLIENT_IDS.CLAUDE_CODE, '/kiro/api/v1/models')).toBe(true)
    expect(
      isPathAllowedForClient(CLIENT_IDS.CLAUDE_CODE, '/kiro/api/v1/messages/count_tokens')
    ).toBe(true)
    expect(isPathAllowedForClient(CLIENT_IDS.CLAUDE_CODE, '/kiro/api/v1/usage')).toBe(true)
  })

  test('injects kiro vendor before api router handles /kiro/api requests', async () => {
    const { app, mockApiRoutes } = await createAppKiroMountHarness()

    await request(app.app).get('/kiro/api/v1/models').expect(204)

    expect(mockApiRoutes).toHaveBeenCalledTimes(1)
    expect(mockApiRoutes.mock.calls[0][0]._anthropicVendor).toBe('kiro')
  })

  test('dispatches forced Kiro requests to kiroRelayService for all supported endpoints', async () => {
    const { mockRouter, kiroRelayService } = createApiRouteHarness()

    const messagesHandler = mockRouter.post.mock.calls.find((call) => call[0] === '/v1/messages')[2]
    const modelsHandler = mockRouter.get.mock.calls.find((call) => call[0] === '/v1/models')[2]
    const countTokensHandler = mockRouter.post.mock.calls.find(
      (call) => call[0] === '/v1/messages/count_tokens'
    )[2]

    const messagesReq = {
      method: 'POST',
      path: '/v1/messages',
      _anthropicVendor: 'kiro',
      body: {
        model: 'claude-sonnet',
        messages: [{ role: 'user', content: 'hello' }]
      },
      apiKey: { permissions: ['claude'], name: 'Kiro key' },
      headers: {}
    }
    const modelsReq = {
      method: 'GET',
      path: '/v1/models',
      _anthropicVendor: 'kiro',
      apiKey: { permissions: ['claude'] }
    }
    const countTokensReq = {
      method: 'POST',
      path: '/v1/messages/count_tokens',
      _anthropicVendor: 'kiro',
      body: { messages: [] },
      apiKey: { permissions: ['claude'], name: 'Kiro key' }
    }
    const res = {}

    await messagesHandler(messagesReq, res)
    await modelsHandler(modelsReq, res)
    await countTokensHandler(countTokensReq, res)

    expect(kiroRelayService.handleMessages).toHaveBeenCalledWith(messagesReq, res)
    expect(kiroRelayService.handleModels).toHaveBeenCalledWith(modelsReq, res)
    expect(kiroRelayService.handleCountTokens).toHaveBeenCalledWith(countTokensReq, res)
  })

  test('returns explicit 501 for unsupported forced-Kiro endpoints after auth', async () => {
    const { mockRouter, authenticateApiKey } = createApiRouteHarness()
    const vendorGuard = mockRouter.use.mock.calls.find((call) => typeof call[0] === 'function')[0]
    const next = jest.fn()

    const res = {
      status: jest.fn(() => res),
      json: jest.fn(() => res)
    }

    await vendorGuard(
      {
        method: 'GET',
        path: '/v1/usage',
        _anthropicVendor: 'kiro',
        apiKey: { id: 'key-1' }
      },
      res,
      next
    )

    expect(authenticateApiKey).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(501)
    expect(res.json).toHaveBeenCalledWith({
      error: {
        type: 'not_implemented',
        message: 'Unsupported Kiro endpoint: GET /v1/usage'
      }
    })
  })

  test('returns auth failure before kiro 501 for unauthenticated unsupported forced-Kiro endpoints', async () => {
    const { mockRouter, authenticateApiKey } = createApiRouteHarness()
    const vendorGuard = mockRouter.use.mock.calls.find((call) => typeof call[0] === 'function')[0]
    const next = jest.fn()

    const res = {
      status: jest.fn(() => res),
      json: jest.fn(() => res)
    }

    await vendorGuard(
      {
        method: 'GET',
        path: '/v1/me',
        _anthropicVendor: 'kiro'
      },
      res,
      next
    )

    expect(authenticateApiKey).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(401)
    expect(res.json).toHaveBeenCalledWith({
      error: 'Unauthorized'
    })
  })
})
