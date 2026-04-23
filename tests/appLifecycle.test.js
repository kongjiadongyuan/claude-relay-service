function flushMicrotasks() {
  return Promise.resolve()
}

describe('app lifecycle', () => {
  beforeEach(() => {
    jest.resetModules()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('starts Kiro refresh bootstrap work and awaits Kiro refresh shutdown without leaking startup timers', async () => {
    const signalHandlers = {}
    const processOnSpy = jest.spyOn(process, 'on').mockImplementation((event, handler) => {
      signalHandlers[event] = handler
      return process
    })
    const processExitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {})
    const setIntervalSpy = jest
      .spyOn(global, 'setInterval')
      .mockImplementation(() => ({ id: 'interval' }))
    const setTimeoutSpy = jest
      .spyOn(global, 'setTimeout')
      .mockImplementation(() => ({ id: 'timeout' }))

    let serverCloseHandler
    const mockServer = {
      close: jest.fn((callback) => {
        serverCloseHandler = callback
      })
    }
    const mockExpressApp = {
      use: jest.fn(),
      get: jest.fn(),
      set: jest.fn()
    }

    const redis = {
      clearAllConcurrencyQueues: jest.fn(() => Promise.resolve()),
      scanKeys: jest.fn(() => Promise.resolve([])),
      batchDelChunked: jest.fn(() => Promise.resolve()),
      disconnect: jest.fn(() => Promise.resolve())
    }
    const pricingService = {
      cleanup: jest.fn()
    }
    const modelService = {
      cleanup: jest.fn()
    }
    const rateLimitCleanupService = {
      start: jest.fn(),
      stop: jest.fn()
    }
    const userMessageQueueService = {
      cleanupStaleLocks: jest.fn(() => Promise.resolve()),
      startCleanupTask: jest.fn(),
      stopCleanupTask: jest.fn()
    }
    const costRankService = {
      shutdown: jest.fn()
    }

    let resolveStop
    const kiroRefreshService = {
      start: jest.fn(),
      stop: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveStop = resolve
          })
      )
    }

    let Application
    jest.isolateModules(() => {
      const expressFn = () => mockExpressApp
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
        statSync: jest.fn()
      }))
      jest.doMock('../config/config', () => ({
        server: { port: 4317, host: '127.0.0.1' },
        system: { cleanupInterval: 60000, rateLimitCleanupInterval: 5 },
        web: { enableCors: false },
        accountTestScheduler: { enabled: false }
      }))
      jest.doMock('../src/utils/logger', () => ({
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        success: jest.fn(),
        debug: jest.fn(),
        api: jest.fn(),
        start: jest.fn(),
        security: jest.fn(),
        timer: jest.fn(() => ({ end: jest.fn() }))
      }))
      jest.doMock('../src/utils/tokenRefreshLogger', () => ({
        logRefreshStart: jest.fn(),
        logRefreshSuccess: jest.fn(),
        logRefreshFailure: jest.fn(),
        logAccountStatusChange: jest.fn(),
        logBatchOperation: jest.fn(),
        logManualRefresh: jest.fn(),
        queryRefreshLogs: jest.fn(() => []),
        cleanupOldLogs: jest.fn()
      }))
      jest.doMock('../src/models/redis', () => redis)
      jest.doMock('../src/services/pricingService', () => pricingService)
      jest.doMock('../src/utils/cacheMonitor', () => ({}))
      jest.doMock('../src/utils/errorSanitizer', () => ({ getSafeMessage: jest.fn(() => 'error') }))
      jest.doMock('../src/routes/api', () => jest.fn())
      jest.doMock('../src/routes/unified', () => ({}))
      jest.doMock('../src/routes/admin', () => ({}))
      jest.doMock('../src/routes/admin/kiroAccounts', () => ({}))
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
      jest.doMock('../src/services/rateLimitCleanupService', () => rateLimitCleanupService)
      jest.doMock('../src/services/userMessageQueueService', () => userMessageQueueService)
      jest.doMock('../src/services/account/kiroRefreshService', () => kiroRefreshService)
      jest.doMock('../src/services/modelService', () => modelService)
      jest.doMock('../src/services/costRankService', () => costRankService)
      jest.doMock('../src/services/accountTestSchedulerService', () => ({
        start: jest.fn(),
        stop: jest.fn()
      }))

      Application = require('../src/app')
    })

    const app = new Application()
    app.server = mockServer

    app.startCleanupTasks()
    await flushMicrotasks()

    expect(setIntervalSpy).toHaveBeenCalledTimes(2)
    expect(kiroRefreshService.start).toHaveBeenCalledTimes(1)
    expect(userMessageQueueService.startCleanupTask).toHaveBeenCalledTimes(1)

    app.setupGracefulShutdown()

    expect(processOnSpy).toHaveBeenCalledWith('SIGTERM', expect.any(Function))

    signalHandlers.SIGTERM()

    expect(mockServer.close).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 10000)
    expect(serverCloseHandler).toEqual(expect.any(Function))

    const shutdownWork = serverCloseHandler()

    expect(kiroRefreshService.stop).toHaveBeenCalledTimes(1)
    expect(redis.disconnect).not.toHaveBeenCalled()
    expect(processExitSpy).not.toHaveBeenCalled()

    resolveStop()
    await shutdownWork

    expect(rateLimitCleanupService.stop).toHaveBeenCalledTimes(1)
    expect(userMessageQueueService.stopCleanupTask).toHaveBeenCalledTimes(1)
    expect(costRankService.shutdown).toHaveBeenCalledTimes(1)
    expect(redis.disconnect).toHaveBeenCalledTimes(1)
    expect(processExitSpy).toHaveBeenCalledWith(0)
  })
})
