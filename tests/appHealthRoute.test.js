describe('app health route', () => {
  beforeEach(() => {
    jest.resetModules()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  function loadApplication({ redisPingError = null, loggerHealthy = true } = {}) {
    const mockExpressApp = {
      use: jest.fn(),
      get: jest.fn(),
      all: jest.fn(),
      set: jest.fn()
    }

    const ping = redisPingError
      ? jest.fn(() => Promise.reject(redisPingError))
      : jest.fn(() => Promise.resolve('PONG'))

    const redis = {
      connect: jest.fn(() => Promise.resolve()),
      getMigratedVersion: jest.fn(() => Promise.resolve('1.1.303')),
      ensureMonthlyMonthsIndex: jest.fn(() => Promise.resolve()),
      migrateUsageIndex: jest.fn(() => Promise.resolve()),
      migrateAlltimeModelStats: jest.fn(() => Promise.resolve()),
      getClient: jest.fn(() => ({ ping }))
    }

    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      success: jest.fn(),
      debug: jest.fn(),
      api: jest.fn(),
      start: jest.fn(),
      security: jest.fn(),
      timer: jest.fn(() => ({ end: jest.fn() })),
      getStats: jest.fn(() => ({ requests: 0 })),
      healthCheck: jest.fn(() =>
        loggerHealthy
          ? { healthy: true, timestamp: '2026-04-22T00:00:00.000Z' }
          : {
              healthy: false,
              error: 'logger down',
              timestamp: '2026-04-22T00:00:00.000Z'
            }
      )
    }

    let Application
    jest.isolateModules(() => {
      const expressFn = Object.assign(() => mockExpressApp, {
        json: jest.fn(() => (_req, _res, next) => next()),
        urlencoded: jest.fn(() => (_req, _res, next) => next())
      })

      jest.doMock('express', () => expressFn)
      jest.doMock('cors', () => () => (_req, _res, next) => next())
      jest.doMock('helmet', () => () => (_req, _res, next) => next())
      jest.doMock('compression', () => {
        const compression = () => (_req, _res, next) => next()
        compression.filter = () => true
        return compression
      })
      jest.doMock('bcryptjs', () => ({ hash: jest.fn(), compare: jest.fn() }))
      jest.doMock('fs', () => ({
        existsSync: jest.fn(() => false),
        mkdirSync: jest.fn(),
        readFileSync: jest.fn(() => '1.1.303'),
        statSync: jest.fn(() => ({ isFile: () => false }))
      }))
      jest.doMock('../config/config', () => ({
        server: { port: 4317, host: '127.0.0.1', trustProxy: false },
        system: { cleanupInterval: 60000, rateLimitCleanupInterval: 5 },
        web: { enableCors: false },
        accountTestScheduler: { enabled: false }
      }))
      jest.doMock('../src/utils/logger', () => logger)
      jest.doMock('../src/models/redis', () => redis)
      jest.doMock('../src/services/pricingService', () => ({
        initialize: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/utils/cacheMonitor', () => ({}))
      jest.doMock('../src/utils/errorSanitizer', () => ({
        getSafeMessage: jest.fn((error) => error.message)
      }))
      jest.doMock('../src/utils/commonHelper', () => ({
        getAppVersion: jest.fn(() => '1.1.303'),
        versionGt: jest.fn(() => false)
      }))
      jest.doMock('../src/routes/api', () => jest.fn())
      jest.doMock('../src/routes/unified', () => ({}))
      jest.doMock('../src/routes/admin', () => ({}))
      jest.doMock('../src/routes/admin/kiroAccounts', () => ({
        handleOAuthCallback: jest.fn()
      }))
      jest.doMock('../src/routes/web', () => ({}))
      jest.doMock('../src/routes/apiStats', () => ({}))
      jest.doMock('../src/routes/geminiRoutes', () => ({}))
      jest.doMock('../src/routes/openaiGeminiRoutes', () => ({}))
      jest.doMock('../src/routes/standardGeminiRoutes', () => ({}))
      jest.doMock('../src/routes/openaiClaudeRoutes', () => ({}))
      jest.doMock('../src/routes/openaiRoutes', () => ({}))
      jest.doMock('../src/routes/droidRoutes', () => ({}))
      jest.doMock('../src/routes/userRoutes', () => ({}))
      jest.doMock('../src/routes/azureOpenaiRoutes', () => ({}))
      jest.doMock('../src/routes/webhook', () => ({}))
      jest.doMock('../src/middleware/auth', () => ({
        corsMiddleware: (_req, _res, next) => next(),
        requestLogger: (_req, _res, next) => next(),
        securityMiddleware: (_req, _res, next) => next(),
        errorHandler: jest.fn(),
        globalRateLimit: (_req, _res, next) => next(),
        requestSizeLimit: (_req, _res, next) => next()
      }))
      jest.doMock('../src/middleware/browserFallback', () => ({
        browserFallbackMiddleware: (_req, _res, next) => next()
      }))
      jest.doMock('../src/services/costInitService', () => ({
        needsInitialization: jest.fn(() => Promise.resolve(false))
      }))
      jest.doMock('../src/services/weeklyClaudeCostInitService', () => ({
        backfillCurrentWeekClaudeCosts: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/services/account/claudeAccountService', () => ({
        initializeSessionWindows: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/services/costRankService', () => ({
        initialize: jest.fn(() => Promise.resolve()),
        shutdown: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/services/modelService', () => ({
        initialize: jest.fn(() => Promise.resolve()),
        cleanup: jest.fn()
      }))
      jest.doMock('../src/services/apiKeyIndexService', () => ({
        init: jest.fn(),
        checkAndRebuild: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/services/accountGroupService', () => ({
        ensureReverseIndexes: jest.fn(() => Promise.resolve())
      }))
      jest.doMock('../src/services/account/accountBalanceService', () => ({}))
      jest.doMock('../src/services/balanceProviders', () => ({
        registerAllProviders: jest.fn()
      }))

      Application = require('../src/app')
    })

    const app = new Application()
    jest.spyOn(app, 'initializeCacheMonitoring').mockResolvedValue()
    jest.spyOn(app, 'initializeAdmin').mockResolvedValue()
    jest.spyOn(app, 'cleanupInvalidSessions').mockResolvedValue()

    return { Application, app, logger, mockExpressApp, redis }
  }

  async function getHealthHandler(mockExpressApp) {
    const healthRoute = mockExpressApp.get.mock.calls.find(([route]) => route === '/health')
    return healthRoute[1]
  }

  test('returns healthy when all components are healthy', async () => {
    const { app, mockExpressApp } = loadApplication()
    await app.initialize()

    const handler = await getHealthHandler(mockExpressApp)
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    }

    await handler({}, res)

    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'healthy',
        components: expect.objectContaining({
          redis: expect.objectContaining({ status: 'healthy' }),
          logger: expect.objectContaining({ status: 'healthy' })
        })
      })
    )
  })

  test('returns unhealthy when redis is unavailable', async () => {
    const { app, mockExpressApp } = loadApplication({
      redisPingError: new Error('connect ECONNREFUSED 127.0.0.1:6379')
    })
    await app.initialize()

    const handler = await getHealthHandler(mockExpressApp)
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    }

    await handler({}, res)

    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'unhealthy',
        components: expect.objectContaining({
          redis: expect.objectContaining({ status: 'unhealthy', connected: false }),
          logger: expect.objectContaining({ status: 'healthy' })
        })
      })
    )
  })
})
