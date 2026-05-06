const crypto = require('crypto')
const { Readable } = require('stream')

jest.mock('axios', () => ({
  post: jest.fn()
}))

jest.mock('../src/utils/proxyHelper', () => ({
  createProxyAgent: jest.fn(() => null)
}))

jest.mock('../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  api: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  setKiroAccount: jest.fn(),
  getClientSafe: jest.fn()
}))

jest.mock('../src/services/apiKeyService', () => ({
  recordUsage: jest.fn(),
  recordUsageWithDetails: jest.fn()
}))

jest.mock('../src/services/scheduler/unifiedKiroScheduler', () => ({
  listSchedulableAccounts: jest.fn()
}))

jest.mock('../src/services/account/kiroAccountService', () => ({
  getAccount: jest.fn(),
  getPublicAccount: jest.fn(),
  refreshAccountIfNeeded: jest.fn(),
  markAccountUsed: jest.fn(),
  recordAuditEvent: jest.fn(),
  markAccountRateLimited: jest.fn(),
  markAccountBlocked: jest.fn(),
  markAccountSuspended: jest.fn()
}))

jest.mock('../src/services/relay/kiroWebSearchService', () => {
  const actual = jest.requireActual('../src/services/relay/kiroWebSearchService')
  return {
    ...actual,
    maybeHandle: jest.fn(async () => ({ intercepted: false }))
  }
})

jest.mock('../src/services/relay/kiroRuntimeAdmissionService', () => ({
  waitForTurn: jest.fn(async () => ({
    accountId: 'kiro-1',
    waitedMs: 0,
    dailyRequests: 1,
    requestCount: 1,
    lastRequestAt: '2026-04-18T10:00:00.000Z'
  })),
  maybeApplyHumanLikeDelay: jest.fn(async () => ({
    applied: false,
    delayMs: 0,
    bucket: null,
    sinceLastRequestMs: null
  })),
  resetStateForTests: jest.fn()
}))

jest.mock('../src/utils/upstreamErrorHelper', () => ({
  markTempUnavailable: jest.fn(),
  getAllTempUnavailable: jest.fn(async () => ({}))
}))

const axios = require('axios')
const redis = require('../src/models/redis')
const apiKeyService = require('../src/services/apiKeyService')
const unifiedKiroScheduler = require('../src/services/scheduler/unifiedKiroScheduler')
const kiroAccountService = require('../src/services/account/kiroAccountService')
const kiroWebSearchService = require('../src/services/relay/kiroWebSearchService')
const kiroRuntimeAdmissionService = require('../src/services/relay/kiroRuntimeAdmissionService')
const requestDetailService = require('../src/services/requestDetailService')
const kiroPayloadBuilder = require('../src/services/relay/kiroPayloadBuilder')
const kiroRelayService = require('../src/services/relay/kiroRelayService')
const upstreamErrorHelper = require('../src/utils/upstreamErrorHelper')

function createConversationRedisClient() {
  const strings = new Map()

  return {
    get: jest.fn(async (key) => (strings.has(key) ? strings.get(key) : null)),
    set: jest.fn(async (key, value) => {
      strings.set(key, String(value))
      return 'OK'
    }),
    del: jest.fn(async (key) => {
      const existed = strings.delete(key)
      return existed ? 1 : 0
    }),
    _strings: strings
  }
}

function encodeHeaderString(name, value) {
  const nameBuffer = Buffer.from(name)
  const valueBuffer = Buffer.from(value)
  const lengthBuffer = Buffer.alloc(2)
  lengthBuffer.writeUInt16BE(valueBuffer.length, 0)

  return Buffer.concat([
    Buffer.from([nameBuffer.length]),
    nameBuffer,
    Buffer.from([7]),
    lengthBuffer,
    valueBuffer
  ])
}

function createEventStreamFrame(eventType, payload) {
  const headers = encodeHeaderString(':event-type', eventType)
  const payloadBuffer = Buffer.from(JSON.stringify(payload))
  const prelude = Buffer.alloc(12)
  const totalLength = 12 + headers.length + payloadBuffer.length + 4

  prelude.writeUInt32BE(totalLength, 0)
  prelude.writeUInt32BE(headers.length, 4)
  prelude.writeUInt32BE(0, 8)

  return Buffer.concat([prelude, headers, payloadBuffer, Buffer.alloc(4)])
}

function createAssistantFrame(content, extra = {}) {
  return createEventStreamFrame('assistantResponseEvent', {
    assistantResponseEvent: {
      content,
      ...extra
    }
  })
}

function createMetadataFrame(tokenUsage) {
  return createEventStreamFrame('messageMetadataEvent', {
    messageMetadataEvent: {
      tokenUsage
    }
  })
}

function createStopFrame(extra = {}) {
  return createEventStreamFrame('messageStopEvent', {
    messageStopEvent: extra
  })
}

function createMeteringFrame(usage, unit) {
  return createEventStreamFrame('meteringEvent', {
    meteringEvent: {
      usage,
      unit
    }
  })
}

function createConversationStateFrame(conversationId, continuationId) {
  return createEventStreamFrame('conversationStateEvent', {
    conversationStateEvent: {
      conversationId,
      agentContinuationId: continuationId
    }
  })
}

function createBinaryResponse(...frames) {
  return Buffer.concat(frames)
}

function createRetryableNetworkError(message = 'socket hang up', code = 'ECONNRESET') {
  const error = new Error(message)
  error.code = code
  return error
}

function createAsyncIterableStream(steps = []) {
  let index = 0

  return {
    destroy: jest.fn(),
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (index >= steps.length) {
            return Promise.resolve({ done: true })
          }

          const step = steps[index++]
          if (step?.type === 'hang') {
            return new Promise(() => {})
          }
          if (step?.type === 'reject') {
            return Promise.reject(step.error)
          }
          if (step?.type === 'done') {
            return Promise.resolve({ done: true })
          }

          return Promise.resolve({ value: step?.value, done: false })
        }
      }
    }
  }
}

function createStreamRes() {
  return {
    setHeader: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    json: jest.fn(),
    status: jest.fn(function status(code) {
      this.statusCode = code
      return this
    }),
    statusCode: 200
  }
}

function createJsonRes() {
  return {
    json: jest.fn(),
    status: jest.fn(function status(code) {
      this.statusCode = code
      return this
    }),
    statusCode: 200
  }
}

function createBaseReq(overrides = {}) {
  return {
    method: 'POST',
    path: '/v1/messages',
    originalUrl: '/kiro/api/v1/messages',
    requestId: 'req_kiro_relay',
    requestStartedAt: Date.parse('2026-04-18T10:00:00.000Z'),
    headers: {},
    body: {
      model: 'kiro-claude-sonnet-4-5',
      system: 'You are helpful.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      ...overrides.body
    },
    apiKey: {
      id: 'key_kiro',
      name: 'Kiro Key',
      permissions: ['claude']
    },
    rateLimitInfo: null,
    ...overrides
  }
}

describe('kiroRelayService', () => {
  let conversationRedisClient

  beforeEach(() => {
    jest.clearAllMocks()
    axios.post.mockReset()
    kiroWebSearchService.resetCachedStateForTests()
    kiroRuntimeAdmissionService.waitForTurn.mockClear()
    kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay.mockClear()
    conversationRedisClient = createConversationRedisClient()
    redis.getClientSafe.mockReturnValue(conversationRedisClient)

    unifiedKiroScheduler.listSchedulableAccounts.mockResolvedValue([
      {
        id: 'kiro-1',
        isActive: true,
        schedulable: true,
        status: 'active',
        tempUnavailable: false,
        tokenExpiresAt: '2026-04-18T11:00:00.000Z'
      }
    ])

    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro One',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'initial-access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
      apiRegion: 'us-east-1'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-1',
      name: 'Kiro One',
      status: 'active',
      isActive: true,
      schedulable: true,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'active',
        routingBlocked: false
      }
    })

    kiroAccountService.refreshAccountIfNeeded.mockResolvedValue({
      accountId: 'kiro-1',
      refreshed: false,
      reason: 'outside_refresh_window'
    })
    kiroAccountService.markAccountUsed.mockResolvedValue({
      accountId: 'kiro-1',
      marked: true,
      lastUsedAt: '2026-04-18T10:00:00.000Z'
    })
    kiroAccountService.markAccountRateLimited.mockResolvedValue({
      accountId: 'kiro-1',
      rateLimited: true
    })
    kiroAccountService.markAccountBlocked.mockResolvedValue({
      accountId: 'kiro-1',
      blocked: true
    })
    kiroAccountService.markAccountSuspended.mockResolvedValue({
      accountId: 'kiro-1',
      suspended: true,
      cooldownReason: 'account_suspended',
      cooldownSeconds: 86400,
      recoveryAt: '2026-04-19T10:00:00.000Z'
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({})
  })

  test('waits for Kiro runtime admission pacing before sending upstream requests', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('paced request'),
        createMetadataFrame({
          outputTokens: 5,
          totalTokens: 19,
          uncachedInputTokens: 14
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroRuntimeAdmissionService.waitForTurn).toHaveBeenCalledWith('kiro-1')
    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_succeeded',
      expect.objectContaining({
        admissionWaitMs: 0,
        admissionDailyRequests: 1
      }),
      expect.any(Object)
    )
  })

  test('applies a one-time human-like delay before the first upstream attempt and records it in audit', async () => {
    kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay.mockResolvedValueOnce({
      applied: true,
      delayMs: 1200,
      bucket: 'normal',
      sinceLastRequestMs: null
    })

    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('human delayed'),
        createMetadataFrame({
          outputTokens: 5,
          totalTokens: 19,
          uncachedInputTokens: 14
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay).toHaveBeenCalledTimes(1)
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          humanDelayMs: 1200,
          humanDelayBucket: 'normal'
        })
      })
    )
    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_succeeded',
      expect.objectContaining({
        humanDelayMs: 1200,
        humanDelayBucket: 'normal'
      }),
      expect.any(Object)
    )
  })

  test('lists the Claude Code compatible Kiro model catalog only', async () => {
    const res = createJsonRes()

    await kiroRelayService.listModels({}, res)

    const payload = res.json.mock.calls[0][0]
    expect(payload).toEqual({
      data: [
        expect.objectContaining({ id: 'claude-opus-4.7', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-opus-4.6', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-sonnet-4.6', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-opus-4.5', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-sonnet-4.5', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-sonnet-4', owned_by: 'aws', type: 'kiro' }),
        expect.objectContaining({ id: 'claude-haiku-4.5', owned_by: 'aws', type: 'kiro' })
      ],
      first_id: 'claude-opus-4.7',
      has_more: false,
      last_id: 'claude-haiku-4.5'
    })
    expect(payload.data.map((model) => model.id)).not.toEqual(
      expect.arrayContaining([
        'kiro-claude-sonnet-4-5',
        'kiro-claude-sonnet-4-5-chat',
        'kiro-claude-sonnet-4-5-agentic',
        'kiro-auto',
        'kiro-deepseek-3-2',
        'kiro-gpt-4o'
      ])
    )
  })

  test('uses an explicit account override instead of the scheduler when provided', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-explicit',
      name: 'Kiro Explicit',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'explicit-access-token',
      refreshToken: 'explicit-refresh-token',
      clientId: 'explicit-client-id',
      profileArn: '',
      apiRegion: 'us-east-1'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-explicit',
      name: 'Kiro Explicit',
      status: 'active',
      isActive: true,
      schedulable: true,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'active',
        routingBlocked: false
      }
    })

    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('explicit account path'),
        createMetadataFrame({
          outputTokens: 6,
          totalTokens: 24,
          uncachedInputTokens: 18
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-explicit' })

    expect(unifiedKiroScheduler.listSchedulableAccounts).not.toHaveBeenCalled()
    expect(kiroAccountService.getAccount).toHaveBeenCalledWith('kiro-explicit')
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'explicit account path' }]
      })
    )
  })

  test('rejects an explicit account override when reconciliation still marks it rate limited', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-limited',
      name: 'Kiro Limited',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'limited-access-token',
      refreshToken: 'limited-refresh-token',
      clientId: 'limited-client-id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
      apiRegion: 'us-east-1',
      rateLimitStatus: 'limited',
      rateLimitEndAt: '2026-04-18T12:30:00.000Z'
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-limited',
      name: 'Kiro Limited',
      status: 'active',
      isActive: true,
      schedulable: false,
      tempUnavailable: false,
      rateLimitStatus: 'limited',
      rateLimitEndAt: '2026-04-18T12:30:00.000Z',
      statusDetail: {
        state: 'rate_limited',
        routingBlocked: true
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-limited' })

    expect(unifiedKiroScheduler.listSchedulableAccounts).not.toHaveBeenCalled()
    expect(axios.post).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_429',
          message: expect.stringContaining('rate limited')
        })
      })
    )
  })

  test('rejects an explicit account override with suspended cooldown details when reconciliation keeps it temp unavailable', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-suspended',
      name: 'Kiro Suspended',
      status: 'active',
      isActive: true,
      schedulable: false,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'temp_unavailable',
        routingBlocked: true
      }
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:kiro-suspended': {
        statusCode: 403,
        reason: 'account_suspended',
        message: 'ACCOUNT_SUSPENDED: subscription entitlement revoked',
        cooldownSeconds: 86400,
        remainingSeconds: 86340,
        expiresAt: '2026-04-19T10:00:00.000Z'
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-suspended' })

    expect(axios.post).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_403',
          message: expect.stringContaining('suspended cooldown until 2026-04-19T10:00:00.000Z')
        })
      })
    )
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining('subscription entitlement revoked')
        })
      })
    )
  })

  test('captures request details and audit metadata for blocked explicit account selection failures', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-suspended',
      name: 'Kiro Suspended',
      status: 'active',
      isActive: true,
      schedulable: false,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'temp_unavailable',
        routingBlocked: true
      }
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:kiro-suspended': {
        statusCode: 403,
        reason: 'account_suspended',
        message: 'ACCOUNT_SUSPENDED: subscription entitlement revoked',
        cooldownSeconds: 86400,
        remainingSeconds: 86340,
        expiresAt: '2026-04-19T10:00:00.000Z'
      }
    })

    const captureSpy = jest
      .spyOn(requestDetailService, 'captureRequestDetail')
      .mockResolvedValue({ captured: true, requestId: 'req_kiro_relay' })
    const req = createBaseReq({
      path: '/admin/kiro-accounts/kiro-suspended/test/messages',
      originalUrl: '/admin/kiro-accounts/kiro-suspended/test/messages'
    })
    const res = createJsonRes()

    try {
      await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-suspended' })

      expect(captureSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req_kiro_relay',
          endpoint: '/admin/kiro-accounts/kiro-suspended/test/messages',
          method: 'POST',
          statusCode: 403,
          accountId: 'kiro-suspended',
          accountType: 'kiro',
          model: 'claude-sonnet-4.5',
          requestBody: req.body,
          providerAudit: expect.objectContaining({
            blockedState: 'temp_unavailable',
            suspendedCooldownReason: 'account_suspended',
            suspendedCooldownSeconds: 86400,
            suspendedRecoveryAt: '2026-04-19T10:00:00.000Z',
            requestedModel: 'kiro-claude-sonnet-4-5',
            effectiveModel: 'claude-sonnet-4.5',
            failureStatusCode: 403
          })
        })
      )
      expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
        'kiro-suspended',
        'request_failed',
        expect.objectContaining({
          requestId: 'req_kiro_relay',
          statusCode: 403,
          blockedState: 'temp_unavailable',
          suspendedCooldownReason: 'account_suspended',
          suspendedCooldownSeconds: 86400,
          suspendedRecoveryAt: '2026-04-19T10:00:00.000Z',
          requestedModel: 'kiro-claude-sonnet-4-5',
          effectiveModel: 'claude-sonnet-4.5'
        }),
        expect.any(Object)
      )
      expect(axios.post).not.toHaveBeenCalled()
    } finally {
      captureSpy.mockRestore()
    }
  })

  test('rejects an explicit account override with recovery timing when temp-unavailable overlay is generic', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-temporary',
      name: 'Kiro Temporary',
      status: 'active',
      isActive: true,
      schedulable: false,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'temp_unavailable',
        routingBlocked: true
      }
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:kiro-temporary': {
        statusCode: 503,
        reason: 'server_error',
        message: 'upstream temporarily unavailable',
        cooldownSeconds: 300,
        remainingSeconds: 240,
        expiresAt: '2026-04-18T10:05:00.000Z'
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-temporary' })

    expect(axios.post).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_503',
          message: expect.stringContaining('temporarily unavailable until 2026-04-18T10:05:00.000Z')
        })
      })
    )
  })

  test('rejects an explicit account override when the raw account still carries temp-unavailable auto-stop state', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockReset()

    kiroAccountService.getAccount.mockResolvedValueOnce({
      id: 'kiro-suspended-fallback',
      name: 'Kiro Suspended Fallback',
      status: 'active',
      isActive: 'true',
      schedulable: 'false',
      tempUnavailableAutoStopped: 'true',
      accessToken: 'fallback-access-token',
      refreshToken: 'fallback-refresh-token',
      clientId: 'fallback-client-id',
      profileArn: '',
      apiRegion: 'us-east-1'
    })
    kiroAccountService.getPublicAccount.mockResolvedValueOnce({
      id: 'kiro-suspended-fallback',
      name: 'Kiro Suspended Fallback',
      status: 'active',
      isActive: true,
      schedulable: true,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'active',
        routingBlocked: false
      }
    })
    upstreamErrorHelper.getAllTempUnavailable.mockResolvedValue({
      'kiro:kiro-suspended-fallback': {
        statusCode: 403,
        reason: 'account_suspended',
        message: 'ACCOUNT_SUSPENDED: entitlement still cooling down',
        cooldownSeconds: 86400,
        remainingSeconds: 86000,
        expiresAt: '2026-04-19T10:00:00.000Z'
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-suspended-fallback' })

    expect(axios.post).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_403',
          message: expect.stringContaining('suspended cooldown until 2026-04-19T10:00:00.000Z')
        })
      })
    )
  })

  test('skips schedulable candidates that still lack runtime credentials and falls through to the next account', async () => {
    unifiedKiroScheduler.listSchedulableAccounts.mockResolvedValueOnce([
      {
        id: 'kiro-missing-creds',
        isActive: true,
        schedulable: true,
        status: 'active',
        tempUnavailable: false,
        tokenExpiresAt: '2026-04-18T11:00:00.000Z'
      },
      {
        id: 'kiro-usable',
        isActive: true,
        schedulable: true,
        status: 'active',
        tempUnavailable: false,
        tokenExpiresAt: '2026-04-18T11:30:00.000Z'
      }
    ])

    kiroAccountService.refreshAccountIfNeeded
      .mockResolvedValueOnce({
        accountId: 'kiro-missing-creds',
        refreshed: false,
        reason: 'outside_refresh_window'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-usable',
        refreshed: false,
        reason: 'outside_refresh_window'
      })

    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-missing-creds',
        name: 'Missing Creds',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: '',
        refreshToken: 'missing-refresh-token',
        clientId: 'missing-client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/missing',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-usable',
        name: 'Usable',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'usable-access-token',
        refreshToken: 'usable-refresh-token',
        clientId: 'usable-client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/usable',
        apiRegion: 'us-east-1'
      })

    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('usable fallback account'),
        createMetadataFrame({
          outputTokens: 4,
          totalTokens: 16,
          uncachedInputTokens: 12
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.getAccount).toHaveBeenNthCalledWith(1, 'kiro-missing-creds')
    expect(kiroAccountService.getAccount).toHaveBeenNthCalledWith(2, 'kiro-usable')
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Bearer usable-access-token')
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'usable fallback account' }]
      })
    )
  })

  test('forwards non-stream requests to Kiro upstream and records usage details', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('hello from kiro'),
        createMetadataFrame({
          outputTokens: 8,
          totalTokens: 34,
          uncachedInputTokens: 20,
          cacheReadInputTokens: 4,
          cacheWriteInputTokens: 2
        }),
        createMeteringFrame(1.25, 'credits'),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenCalledWith(
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.objectContaining({
        headers: expect.objectContaining({
          'amz-sdk-request': 'attempt=1; max=3'
        }),
        responseType: 'arraybuffer'
      })
    )
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.stringMatching(/^msg_[0-9a-f-]{24}$/),
        type: 'message',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'hello from kiro' }],
        usage: {
          input_tokens: 30,
          output_tokens: 8
        }
      })
    )
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      {
        input_tokens: 30,
        output_tokens: 8,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        endpoint: '/kiro/api/v1/messages',
        method: 'POST',
        providerAudit: expect.objectContaining({
          targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
          usageSource: 'upstream_token_usage',
          refreshAttempted: false,
          refreshSucceeded: false,
          metering: {
            usage: 1.25,
            unit: 'credits'
          }
        })
      })
    )
    expect(kiroAccountService.markAccountUsed).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        now: expect.any(Number)
      })
    )
    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_succeeded',
      expect.objectContaining({
        stream: false,
        statusCode: 200,
        model: 'kiro-claude-sonnet-4-5',
        requestedModel: 'kiro-claude-sonnet-4-5',
        effectiveModel: 'claude-sonnet-4.5',
        attemptCount: 1
      }),
      expect.any(Object)
    )
  })

  test('records key usage and request meta using local token attribution when upstream omits token usage', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('locally counted answer'),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    const response = res.json.mock.calls[0][0]
    expect(response.usage.input_tokens).toBeGreaterThan(0)
    expect(response.usage.output_tokens).toBeGreaterThan(0)
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.objectContaining({
        input_tokens: response.usage.input_tokens,
        output_tokens: response.usage.output_tokens,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      }),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        endpoint: '/kiro/api/v1/messages',
        method: 'POST',
        requestBody: req.body,
        providerAudit: expect.objectContaining({
          usageSource: 'local_estimate',
          targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse'
        })
      })
    )
  })

  test('returns reference-style thinking signatures in non-stream responses', async () => {
    const thinking = 'step through the file changes carefully'
    const signature = crypto.createHash('sha256').update(thinking).digest('base64')

    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame(`<thinking>${thinking}</thinking>done`),
        createMetadataFrame({
          outputTokens: 4,
          totalTokens: 20,
          uncachedInputTokens: 16
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [
          {
            type: 'thinking',
            thinking,
            signature
          },
          {
            type: 'text',
            text: 'done'
          }
        ]
      })
    )
  })

  test('records request and response continuation metadata in provider audit', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createConversationStateFrame('conv_resp_1', 'cont_resp_1'),
        createAssistantFrame('continuation ready'),
        createMetadataFrame({
          outputTokens: 5,
          totalTokens: 17,
          uncachedInputTokens: 12
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq({
      body: {
        messages: [
          {
            role: 'user',
            additional_kwargs: {
              conversationId: 'conv_req_1',
              continuationId: 'cont_req_1'
            },
            content: [{ type: 'text', text: 'continue this conversation' }]
          }
        ]
      }
    })
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          requestConversationState: {
            conversationId: 'conv_req_1',
            continuationId: 'cont_req_1'
          },
          responseConversationState: {
            conversationId: 'conv_resp_1',
            continuationId: 'cont_resp_1'
          }
        })
      })
    )
    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_succeeded',
      expect.objectContaining({
        requestConversationState: {
          conversationId: 'conv_req_1',
          continuationId: 'cont_req_1'
        },
        responseConversationState: {
          conversationId: 'conv_resp_1',
          continuationId: 'cont_resp_1'
        }
      }),
      expect.any(Object)
    )
  })

  test('replays stored conversation history when the client only reuses conversationId', async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('stored'),
          createMetadataFrame({
            outputTokens: 2,
            totalTokens: 12,
            uncachedInputTokens: 10
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('replayed'),
          createMetadataFrame({
            outputTokens: 2,
            totalTokens: 14,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const firstReq = createBaseReq({
      body: {
        messages: [
          {
            role: 'user',
            additional_kwargs: {
              conversationId: 'conv_replay_1'
            },
            content: [{ type: 'text', text: 'Remember the word ALBATROSS.' }]
          }
        ]
      }
    })
    const firstRes = createJsonRes()

    await kiroRelayService.handleMessages(firstReq, firstRes)

    const secondReq = createBaseReq({
      body: {
        messages: [
          {
            role: 'user',
            additional_kwargs: {
              conversationId: 'conv_replay_1'
            },
            content: [{ type: 'text', text: 'What word did I ask you to remember?' }]
          }
        ]
      }
    })
    const secondRes = createJsonRes()

    await kiroRelayService.handleMessages(secondReq, secondRes)

    const secondPayload = axios.post.mock.calls[1][1]
    expect(secondPayload.conversationState.conversationId).toBe('conv_replay_1')
    expect(secondPayload.conversationState.agentContinuationId).toBeUndefined()
    expect(secondPayload.conversationState.history).toEqual([
      {
        userInputMessage: expect.objectContaining({
          content: expect.stringContaining('Remember the word ALBATROSS.')
        })
      },
      {
        assistantResponseMessage: {
          content: 'stored'
        }
      }
    ])
    expect(secondPayload.conversationState.currentMessage).toEqual({
      userInputMessage: expect.objectContaining({
        content: expect.stringContaining('What word did I ask you to remember?')
      })
    })
  })

  test('returns reference-style count_tokens response', async () => {
    const req = { body: { model: 'kiro-claude-sonnet-4-5', messages: [] } }
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({
      input_tokens: expect.any(Number),
      count: expect.any(Number)
    })
  })

  test('replays stored conversation history for count_tokens when the client only reuses conversationId', async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('stored for tokens'),
        createMetadataFrame({
          outputTokens: 2,
          totalTokens: 12,
          uncachedInputTokens: 10
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const initialReq = createBaseReq({
      body: {
        messages: [
          {
            role: 'user',
            additional_kwargs: {
              conversationId: 'conv_token_replay_1'
            },
            content: [{ type: 'text', text: 'Remember count token history.' }]
          }
        ]
      }
    })
    const initialRes = createJsonRes()

    await kiroRelayService.handleMessages(initialReq, initialRes)

    const countReq = {
      apiKey: { id: 'key_kiro' },
      body: {
        model: 'kiro-claude-sonnet-4-5',
        messages: [
          {
            role: 'user',
            additional_kwargs: {
              conversationId: 'conv_token_replay_1'
            },
            content: [{ type: 'text', text: 'Count this follow-up turn.' }]
          }
        ]
      }
    }
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(countReq, res)

    const expectedCount = kiroPayloadBuilder.countTokens({
      model: 'kiro-claude-sonnet-4-5',
      messages: [
        {
          role: 'user',
          additional_kwargs: {
            conversationId: 'conv_token_replay_1'
          },
          content: [{ type: 'text', text: 'Remember count token history.' }]
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'stored for tokens' }]
        },
        {
          role: 'user',
          additional_kwargs: {
            conversationId: 'conv_token_replay_1'
          },
          content: [{ type: 'text', text: 'Count this follow-up turn.' }]
        }
      ]
    })

    expect(res.json).toHaveBeenCalledWith({
      input_tokens: expectedCount,
      count: expectedCount
    })
  })

  test('discovers profileArn before generating a response when the account is missing it', async () => {
    kiroAccountService.getAccount.mockResolvedValueOnce({
      id: 'kiro-1',
      name: 'Kiro One',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'initial-access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      profileArn: '',
      apiRegion: 'us-east-1'
    })

    axios.post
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
        data: createBinaryResponse(
          createAssistantFrame('profile discovered'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 18,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/ListAvailableProfiles',
      {},
      expect.objectContaining({
        responseType: 'json'
      })
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.objectContaining({
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/discovered'
      }),
      expect.any(Object)
    )
    expect(redis.setKiroAccount).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/discovered'
      })
    )
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          requestedModel: 'kiro-claude-sonnet-4-5',
          effectiveModel: 'claude-sonnet-4.5'
        })
      })
    )
  })

  test('does not call ListAvailableProfiles for builder_id accounts that do not use profiles', async () => {
    kiroAccountService.getAccount.mockResolvedValueOnce({
      id: 'kiro-builder',
      name: 'Builder',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'builder-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      profileArn: '',
      authenticationMethod: 'builder_id',
      apiRegion: 'us-east-1'
    })

    axios.post.mockResolvedValueOnce({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('builder path'),
        createMetadataFrame({
          outputTokens: 5,
          totalTokens: 15,
          uncachedInputTokens: 10
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.not.objectContaining({
        profileArn: expect.any(String)
      }),
      expect.any(Object)
    )
  })

  test('retries once with a forced token refresh when upstream rejects the bearer token', async () => {
    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'refreshed-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })

    kiroAccountService.refreshAccountIfNeeded
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: false,
        reason: 'outside_refresh_window'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: true,
        tokenExpiresAt: '2026-04-18T12:00:00.000Z'
      })

    axios.post
      .mockResolvedValueOnce({
        status: 403,
        data: {
          message: 'bearer token invalid'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('auth recovered'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 18,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(
      2,
      'kiro-1',
      expect.objectContaining({
        force: true
      })
    )
    expect(kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay).toHaveBeenCalledTimes(1)
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Bearer initial-access-token')
    expect(axios.post.mock.calls[1][2].headers.Authorization).toBe('Bearer refreshed-access-token')
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'auth recovered' }]
      })
    )
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.objectContaining({
        input_tokens: 12,
        output_tokens: 6
      }),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          refreshAttempted: true,
          refreshSucceeded: true,
          authRecovery: true
        })
      })
    )
  })

  test('allows a second forced refresh retry when the first refreshed token is still rejected', async () => {
    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'refreshed-token-1',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'refreshed-token-2',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })

    kiroAccountService.refreshAccountIfNeeded
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: false,
        reason: 'outside_refresh_window'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: true,
        tokenExpiresAt: '2026-04-18T12:00:00.000Z'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: true,
        tokenExpiresAt: '2026-04-18T12:05:00.000Z'
      })

    axios.post
      .mockResolvedValueOnce({
        status: 401,
        data: {
          message: 'token expired'
        }
      })
      .mockResolvedValueOnce({
        status: 401,
        data: {
          message: 'token still invalid'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('recovered after second refresh'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 18,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(
      2,
      'kiro-1',
      expect.objectContaining({
        force: true
      })
    )
    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(
      3,
      'kiro-1',
      expect.objectContaining({
        force: true
      })
    )
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Bearer initial-access-token')
    expect(axios.post.mock.calls[1][2].headers.Authorization).toBe('Bearer refreshed-token-1')
    expect(axios.post.mock.calls[2][2].headers.Authorization).toBe('Bearer refreshed-token-2')
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'recovered after second refresh' }]
      })
    )
  })

  test('uses auth-retry depth instead of endpoint index when recording a 429 cooldown after refresh recovery', async () => {
    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'refreshed-token-1',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })

    kiroAccountService.refreshAccountIfNeeded
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: false,
        reason: 'outside_refresh_window'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: true,
        tokenExpiresAt: '2026-04-18T12:00:00.000Z'
      })

    axios.post
      .mockResolvedValueOnce({
        status: 401,
        data: {
          message: 'token expired'
        }
      })
      .mockResolvedValueOnce({
        status: 429,
        data: {
          message: 'quota exhausted'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('fallback after refreshed 429'),
          createMetadataFrame({
            outputTokens: 5,
            totalTokens: 17,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.markAccountRateLimited).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        attempt: 1,
        now: expect.any(Number)
      })
    )
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'fallback after refreshed 429' }]
      })
    )
  })

  test('forces one refresh retry when Kiro returns a token-like 403 payload buffer', async () => {
    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-1',
        name: 'Kiro One',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'refreshed-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })

    kiroAccountService.refreshAccountIfNeeded
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: false,
        reason: 'outside_refresh_window'
      })
      .mockResolvedValueOnce({
        accountId: 'kiro-1',
        refreshed: true,
        tokenExpiresAt: '2026-04-18T12:00:00.000Z'
      })

    axios.post
      .mockResolvedValueOnce({
        status: 403,
        data: Buffer.from(JSON.stringify({ message: 'token expired or invalid' }))
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('recovered after 403'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 18,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(
      2,
      'kiro-1',
      expect.objectContaining({
        force: true
      })
    )
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe('Bearer initial-access-token')
    expect(axios.post.mock.calls[1][2].headers.Authorization).toBe('Bearer refreshed-token')
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'recovered after 403' }]
      })
    )
  })

  test('falls back to the next runtime endpoint when the primary endpoint returns 429', async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 429,
        data: {
          message: 'quota exhausted'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('fallback success'),
          createMetadataFrame({
            outputTokens: 4,
            totalTokens: 14,
            uncachedInputTokens: 10
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(axios.post.mock.calls[0][2].headers['X-Amz-Target']).toBeUndefined()
    expect(axios.post.mock.calls[1][2].headers['X-Amz-Target']).toBe(
      'AmazonCodeWhispererStreamingService.GenerateAssistantResponse'
    )
    expect(kiroAccountService.markAccountRateLimited).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        attempt: 0,
        now: expect.any(Number)
      })
    )
    expect(kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay).toHaveBeenCalledTimes(1)
    expect(require('../src/utils/upstreamErrorHelper').markTempUnavailable).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'fallback success' }]
      })
    )
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          attemptCount: 2,
          targetEndpoint: 'https://codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse'
        })
      })
    )
  })

  test('resets the 429 cooldown attempt counter when fallback moves to a new endpoint', async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 429,
        data: {
          message: 'q quota exhausted'
        }
      })
      .mockResolvedValueOnce({
        status: 429,
        data: {
          message: 'codewhisperer quota exhausted'
        }
      })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.markAccountRateLimited).toHaveBeenNthCalledWith(
      1,
      'kiro-1',
      expect.objectContaining({
        attempt: 0,
        now: expect.any(Number)
      })
    )
    expect(kiroAccountService.markAccountRateLimited).toHaveBeenNthCalledWith(
      2,
      'kiro-1',
      expect.objectContaining({
        attempt: 0,
        now: expect.any(Number)
      })
    )
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_429',
          message: 'codewhisperer quota exhausted'
        })
      })
    )
  })

  test('retries retryable socket failures on the same endpoint before succeeding', async () => {
    jest.useFakeTimers()
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)

    axios.post.mockRejectedValueOnce(createRetryableNetworkError()).mockResolvedValueOnce({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('socket recovered'),
        createMetadataFrame({
          outputTokens: 4,
          totalTokens: 16,
          uncachedInputTokens: 12
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await jest.runAllTimersAsync()
      await pending
    } finally {
      randomSpy.mockRestore()
      jest.useRealTimers()
    }

    expect(axios.post).toHaveBeenCalledTimes(2)
    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'socket recovered' }]
      })
    )
  })

  test('retries retryable 503 responses on the same endpoint before succeeding', async () => {
    jest.useFakeTimers()
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)

    axios.post
      .mockResolvedValueOnce({
        status: 503,
        data: {
          message: 'service unavailable'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('retry after 503'),
          createMetadataFrame({
            outputTokens: 5,
            totalTokens: 17,
            uncachedInputTokens: 12
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await jest.runAllTimersAsync()
      await pending
    } finally {
      randomSpy.mockRestore()
      jest.useRealTimers()
    }

    expect(axios.post).toHaveBeenCalledTimes(2)
    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.any(Object)
    )
    expect(kiroAccountService.markAccountRateLimited).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'retry after 503' }]
      })
    )
  })

  test('retries non-retryable 500 responses on the same endpoint before succeeding', async () => {
    jest.useFakeTimers()

    axios.post
      .mockResolvedValueOnce({
        status: 500,
        data: {
          message: 'internal server error'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('retry after 500'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 19,
            uncachedInputTokens: 13
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    const req = createBaseReq()
    const res = createJsonRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await jest.runAllTimersAsync()
      await pending
    } finally {
      jest.useRealTimers()
    }

    expect(axios.post).toHaveBeenCalledTimes(2)
    expect(kiroAccountService.markAccountRateLimited).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [{ type: 'text', text: 'retry after 500' }]
      })
    )
  })

  test('returns 504 when repeated runtime timeouts exhaust retry attempts', async () => {
    jest.useFakeTimers()
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)

    axios.post.mockRejectedValue(
      createRetryableNetworkError('timeout of 120000ms exceeded', 'ECONNABORTED')
    )

    const req = createBaseReq()
    const res = createJsonRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await jest.runAllTimersAsync()
      await pending
    } finally {
      randomSpy.mockRestore()
      jest.useRealTimers()
    }

    expect(axios.post).toHaveBeenCalledTimes(4)
    expect(res.status).toHaveBeenCalledWith(504)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_504',
          message: 'timeout of 120000ms exceeded'
        })
      })
    )
  })

  test('returns 499 for client-canceled runtime requests without marking temp unavailable', async () => {
    axios.post.mockRejectedValue(
      Object.assign(new Error('client canceled request'), {
        code: 'ERR_CANCELED'
      })
    )

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(require('../src/utils/upstreamErrorHelper').markTempUnavailable).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(499)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 'kiro_499',
          message: 'client canceled request'
        })
      })
    )
  })

  test('uses pooled keep-alive agents for direct runtime requests without a proxy', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('keep alive'),
        createMetadataFrame({
          outputTokens: 4,
          totalTokens: 14,
          uncachedInputTokens: 10
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    const axiosConfig = axios.post.mock.calls[0][2]
    expect(axiosConfig.proxy).toBeUndefined()
    expect(axiosConfig.httpAgent).toEqual(expect.objectContaining({ keepAlive: true }))
    expect(axiosConfig.httpsAgent).toEqual(expect.objectContaining({ keepAlive: true }))
  })

  test('applies custom runtime headers from account attributes like the reference executor', async () => {
    kiroAccountService.getAccount.mockResolvedValue({
      id: 'kiro-custom-headers',
      name: 'Kiro Headers',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'headers-access-token',
      refreshToken: 'headers-refresh-token',
      clientId: 'headers-client-id',
      profileArn: '',
      apiRegion: 'us-east-1',
      attributes: {
        'header:X-Test-Trace': 'trace-123'
      }
    })
    kiroAccountService.getPublicAccount.mockResolvedValue({
      id: 'kiro-custom-headers',
      name: 'Kiro Headers',
      status: 'active',
      isActive: true,
      schedulable: true,
      tempUnavailable: false,
      rateLimitStatus: '',
      statusDetail: {
        state: 'active',
        routingBlocked: false
      }
    })
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('custom header path'),
        createMetadataFrame({
          outputTokens: 4,
          totalTokens: 14,
          uncachedInputTokens: 10
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-custom-headers' })

    expect(axios.post.mock.calls[0][2].headers['X-Test-Trace']).toBe('trace-123')
  })

  test('puts suspended runtime 403 responses into cooldown instead of temp unavailable', async () => {
    axios.post.mockResolvedValue({
      status: 403,
      data: {
        message: 'ACCOUNT_SUSPENDED: subscription entitlement revoked'
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.markAccountSuspended).toHaveBeenCalledWith(
      'kiro-1',
      'ACCOUNT_SUSPENDED: subscription entitlement revoked',
      expect.objectContaining({
        now: expect.any(Number)
      })
    )
    expect(kiroAccountService.markAccountBlocked).not.toHaveBeenCalled()
    expect(kiroAccountService.markAccountRateLimited).not.toHaveBeenCalled()
    expect(require('../src/utils/upstreamErrorHelper').markTempUnavailable).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
  })

  test('captures request details for failed upstream responses', async () => {
    axios.post.mockResolvedValue({
      status: 400,
      data: {
        message: 'Improperly formed request'
      }
    })

    const captureSpy = jest
      .spyOn(requestDetailService, 'captureRequestDetail')
      .mockResolvedValue({ captured: true, requestId: 'req_kiro_relay' })
    const req = createBaseReq()
    const res = createJsonRes()

    try {
      await kiroRelayService.handleMessages(req, res)

      expect(captureSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req_kiro_relay',
          endpoint: '/kiro/api/v1/messages',
          method: 'POST',
          statusCode: 400,
          stream: false,
          apiKeyId: 'key_kiro',
          accountId: 'kiro-1',
          accountType: 'kiro',
          model: 'claude-sonnet-4.5',
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cost: 0,
          realCost: 0,
          requestBody: req.body,
          providerAudit: expect.objectContaining({
            targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
            refreshAttempted: false,
            refreshSucceeded: false,
            authRecovery: false
          })
        })
      )
      expect(res.status).toHaveBeenCalledWith(400)
    } finally {
      captureSpy.mockRestore()
    }
  })

  test('records model and attempt metadata on failed upstream audit events', async () => {
    axios.post.mockResolvedValue({
      status: 400,
      data: {
        message: 'Improperly formed request'
      }
    })

    const req = createBaseReq()
    const res = createJsonRes()

    await kiroRelayService.handleMessages(req, res)

    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_failed',
      expect.objectContaining({
        model: 'kiro-claude-sonnet-4-5',
        requestedModel: 'kiro-claude-sonnet-4-5',
        exposedModel: 'claude-sonnet-4.5',
        effectiveModel: 'claude-sonnet-4.5',
        statusCode: 400,
        attemptCount: 1
      }),
      expect.any(Object)
    )
  })

  test('captures successful request details for admin self-test requests without an apiKey', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('admin self test ok'),
        createMetadataFrame({
          outputTokens: 6,
          totalTokens: 24,
          uncachedInputTokens: 18
        }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

    kiroAccountService.getAccount
      .mockResolvedValueOnce({
        id: 'kiro-explicit',
        name: 'Kiro Explicit',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })
      .mockResolvedValueOnce({
        id: 'kiro-explicit',
        name: 'Kiro Explicit',
        status: 'active',
        isActive: 'true',
        schedulable: 'true',
        accessToken: 'initial-access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
        apiRegion: 'us-east-1'
      })

    const captureSpy = jest
      .spyOn(requestDetailService, 'captureRequestDetail')
      .mockResolvedValue({ captured: true, requestId: 'req_kiro_admin_test' })
    const req = createBaseReq({
      path: '/admin/kiro-accounts/kiro-explicit/test/messages',
      originalUrl: '/admin/kiro-accounts/kiro-explicit/test/messages',
      requestId: 'req_kiro_admin_test',
      apiKey: null
    })
    const res = createJsonRes()

    try {
      await kiroRelayService.handleMessages(req, res, { accountId: 'kiro-explicit' })

      expect(apiKeyService.recordUsageWithDetails).not.toHaveBeenCalled()
      expect(captureSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req_kiro_admin_test',
          endpoint: '/admin/kiro-accounts/kiro-explicit/test/messages',
          method: 'POST',
          statusCode: 200,
          stream: false,
          apiKeyId: null,
          accountId: 'kiro-explicit',
          accountType: 'kiro',
          model: 'claude-sonnet-4.5',
          inputTokens: 18,
          outputTokens: 6,
          totalTokens: 24,
          cost: 0,
          realCost: 0,
          requestBody: req.body,
          providerAudit: expect.objectContaining({
            targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
            refreshAttempted: false,
            refreshSucceeded: false,
            authRecovery: false
          })
        })
      )
    } finally {
      captureSpy.mockRestore()
    }
  })

  test('writes Anthropic-style SSE events, records usage, and closes the stream', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('hello'),
          createMetadataFrame({
            outputTokens: 5,
            totalTokens: 19,
            uncachedInputTokens: 14
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()
    const expectedStartInputTokens = kiroPayloadBuilder.countTokens(req.body)
    const expectedStartModel = kiroPayloadBuilder.resolveModelDescriptor(
      req.body.model
    ).requestedModelId

    await kiroRelayService.handleMessages(req, res)

    expect(kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay).toHaveBeenCalledTimes(1)
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream')
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache')
    expect(res.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive')
    const written = res.write.mock.calls.map((call) => call[0]).join('')
    expect(written).toContain('event: message_start')
    expect(written).toContain(`"model":"${expectedStartModel}"`)
    expect(written).toContain(
      `"usage":{"input_tokens":${expectedStartInputTokens},"output_tokens":0}`
    )
    expect(written).toContain('"type":"text_delta","text":"hello"')
    expect(written).toContain('event: message_delta')
    expect(written).toContain('"stop_sequence":null')
    expect(written).toContain('"input_tokens":14')
    expect(written).toContain('"output_tokens":5')
    expect(written).toContain('"stop_reason":"end_turn"')
    expect(written).toContain('event: message_stop')
    expect(res.end).toHaveBeenCalled()
    expect(res.json).not.toHaveBeenCalled()
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      {
        input_tokens: 14,
        output_tokens: 5,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      },
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        stream: true,
        providerAudit: expect.objectContaining({
          usageSource: 'upstream_token_usage'
        })
      })
    )
  })

  test('fails streaming requests with a 504 SSE error when no first chunk arrives before timeout', async () => {
    jest.useFakeTimers()

    const hangingStream = createAsyncIterableStream([{ type: 'hang' }])
    axios.post.mockResolvedValue({
      status: 200,
      data: hangingStream
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await Promise.resolve()
      await jest.advanceTimersByTimeAsync(15000)
      await pending
    } finally {
      jest.useRealTimers()
    }

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('event: message_start')
    expect(written).toContain('event: error')
    expect(written).toContain('"code":"kiro_504"')
    expect(written).toContain('first token timeout')
    expect(written).not.toContain('event: message_stop')
    expect(hangingStream.destroy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'ECONNABORTED',
        statusCode: 504
      })
    )
    expect(require('../src/utils/upstreamErrorHelper').markTempUnavailable).toHaveBeenCalledWith(
      'kiro-1',
      'kiro',
      504
    )
  })

  test('fails streaming requests with a 504 SSE error when the upstream stream stalls between chunks', async () => {
    jest.useFakeTimers()

    const stalledStream = createAsyncIterableStream([
      {
        value: createBinaryResponse(createAssistantFrame('hello'))
      },
      { type: 'hang' }
    ])
    axios.post.mockResolvedValue({
      status: 200,
      data: stalledStream
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    try {
      const pending = kiroRelayService.handleMessages(req, res)
      await Promise.resolve()
      await Promise.resolve()
      await jest.advanceTimersByTimeAsync(300000)
      await pending
    } finally {
      jest.useRealTimers()
    }

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('"type":"text_delta","text":"hello"')
    expect(written).toContain('event: error')
    expect(written).toContain('"code":"kiro_504"')
    expect(written).toContain('stream read timeout')
    expect(written).not.toContain('event: message_stop')
    expect(stalledStream.destroy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'ECONNABORTED',
        statusCode: 504
      })
    )
  })

  test('streams ordinary tool_use input via input_json_delta for Claude Code compatibility', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('', {
            toolUses: [
              {
                toolUseId: 'toolu_read_1',
                name: 'Read',
                input: { file_path: '/tmp/demo.txt' }
              }
            ]
          }),
          createMetadataFrame({
            outputTokens: 0,
            totalTokens: 14,
            uncachedInputTokens: 14
          }),
          createStopFrame({ stop_reason: 'tool_use' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()
    const expectedStartInputTokens = kiroPayloadBuilder.countTokens(req.body)

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain(
      `"usage":{"input_tokens":${expectedStartInputTokens},"output_tokens":0}`
    )
    expect(written).toContain('"type":"tool_use","id":"toolu_read_1","name":"Read","input":{}')
    expect(written).toContain('"type":"input_json_delta"')
    expect(written).toContain('"partial_json":"{\\"file_path\\":\\"/tmp/demo.txt\\"}"')
    expect(written).toContain('"stop_sequence":null')
    expect(written).toContain('"input_tokens":14')
    expect(written).toContain('"output_tokens":0')
    expect(written).toContain('"stop_reason":"tool_use"')
  })

  test('suppresses duplicate assistant tool_use ids during streaming like the reference executor', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('', {
            toolUses: [
              {
                toolUseId: 'toolu_dup_stream',
                name: 'Read',
                input: { file_path: '/tmp/demo.txt' }
              }
            ]
          }),
          createAssistantFrame('', {
            toolUses: [
              {
                toolUseId: 'toolu_dup_stream',
                name: 'Read',
                input: { file_path: '/tmp/demo.txt' }
              }
            ]
          }),
          createMetadataFrame({
            outputTokens: 0,
            totalTokens: 14,
            uncachedInputTokens: 14
          }),
          createStopFrame({ stop_reason: 'tool_use' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect((written.match(/"id":"toolu_dup_stream"/g) || []).length).toBe(1)
  })

  test('flushes incomplete toolUseEvent input at EOF using repaired JSON like the reference executor', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createEventStreamFrame('toolUseEvent', {
            toolUseEvent: {
              toolUseId: 'toolu_eof_partial',
              name: 'Read',
              input: '{"file_path":"/tmp/demo.txt"'
            }
          }),
          createStopFrame({ stop_reason: 'tool_use' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('"type":"tool_use","id":"toolu_eof_partial","name":"Read","input":{}')
    expect(written).toContain('"partial_json":"{\\"file_path\\":\\"/tmp/demo.txt\\"}"')
  })

  test('streams assistant thinking tags as thinking blocks before tool_use', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('<thinking>\nThe'),
          createAssistantFrame(' user wants'),
          createAssistantFrame(' a read.\n</thinking>'),
          createAssistantFrame('', {
            toolUses: [
              {
                toolUseId: 'toolu_read_1',
                name: 'Read',
                input: { file_path: '/tmp/demo.txt' }
              }
            ]
          }),
          createMetadataFrame({
            outputTokens: 0,
            totalTokens: 14,
            uncachedInputTokens: 14
          }),
          createStopFrame({ stop_reason: 'tool_use' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('"content_block":{"type":"thinking","thinking":""}')
    expect(written).toContain('"type":"thinking_delta","thinking":"\\nThe"')
    expect(written).toContain('"type":"thinking_delta","thinking":" user wants"')
    expect(written).toContain('"type":"thinking_delta","thinking":" a read.\\n"')
    expect(written).toContain('"type":"tool_use","id":"toolu_read_1","name":"Read","input":{}')
    expect(written).not.toContain('<thinking>')
    expect(written).not.toContain('</thinking>')
  })

  test('emits streaming ping usage updates for long responses like the reference executor', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('A'.repeat(80)),
          createMetadataFrame({
            outputTokens: 20,
            totalTokens: 40,
            uncachedInputTokens: 20
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('event: ping')
    expect(written).toContain('"type":"ping"')
    expect(written).toContain('"estimated":true')
    expect(written).toContain('"input_tokens":20')
    expect(written).toContain('"output_tokens":20')
  })

  test('can emit streaming ping usage updates before any upstream metadata frame arrives', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('B'.repeat(80)),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'stream before metadata' }] }]
      }
    })
    const res = createStreamRes()
    const expectedInputTokens = kiroPayloadBuilder.countTokens(req.body)

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain('event: ping')
    expect(written).toContain(`"input_tokens":${expectedInputTokens}`)
    expect(written).toContain('"estimated":true')
  })

  test('keeps consecutive text chunks on one content block during streaming', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('hel'),
          createAssistantFrame('lo'),
          createMetadataFrame({
            outputTokens: 1,
            totalTokens: 15,
            uncachedInputTokens: 14
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect((written.match(/"content_block":\{"type":"text","text":""\}/g) || []).length).toBe(1)
    expect((written.match(/event: content_block_stop/g) || []).length).toBe(1)
    expect(written).toContain('"index":0,"delta":{"type":"text_delta","text":"hel"}')
    expect(written).toContain('"index":0,"delta":{"type":"text_delta","text":"lo"}')
  })

  test('uses tokenizer-backed request input counts when upstream only exposes context usage percentage', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: Readable.from([
        createBinaryResponse(
          createAssistantFrame('ok'),
          createMetadataFrame({
            outputTokens: 7,
            totalTokens: 70007,
            contextUsagePercentage: 35
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      ])
    })

    const req = createBaseReq({
      body: {
        stream: true
      }
    })
    const res = createStreamRes()
    const expectedInputTokens = kiroPayloadBuilder.countTokens(req.body)

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(written).toContain(`"usage":{"input_tokens":${expectedInputTokens},"output_tokens":7}`)
    expect(written).not.toContain('"input_tokens":70000')
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.objectContaining({
        input_tokens: expectedInputTokens,
        output_tokens: 7
      }),
      expect.any(String),
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          usageSource: 'upstream_hybrid',
          contextUsagePercentage: 35
        })
      })
    )
  })

  test('runs pure web_search requests through MCP and injects indicators into non-stream responses', async () => {
    const req = createBaseReq({
      body: {
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Perform a web search for the query: latest kiro pricing'
              }
            ]
          }
        ]
      }
    })
    const res = createJsonRes()

    kiroWebSearchService.maybeHandle.mockResolvedValueOnce({
      intercepted: true,
      query: 'latest kiro pricing'
    })
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: [{ name: 'web_search', description: 'Fetched remote web_search description' }]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          jsonrpc: '2.0',
          id: 'ws_1',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  results: [
                    {
                      title: 'Kiro pricing',
                      url: 'https://example.com/kiro',
                      snippet: 'Kiro pricing details'
                    }
                  ]
                })
              }
            ]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('Search answer from kiro'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 24,
            uncachedInputTokens: 18,
            cacheReadInputTokens: 0,
            cacheWriteInputTokens: 0
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    await kiroRelayService.handleMessages(req, res)

    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({ method: 'tools/list' }),
      expect.objectContaining({ responseType: 'json' })
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({
        method: 'tools/call',
        params: expect.objectContaining({
          name: 'web_search',
          arguments: expect.objectContaining({ query: 'latest kiro pricing' })
        })
      }),
      expect.objectContaining({ responseType: 'json' })
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      3,
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      expect.any(Object),
      expect.objectContaining({ responseType: 'arraybuffer' })
    )
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [
          expect.objectContaining({ type: 'server_tool_use', name: 'web_search' }),
          expect.objectContaining({ type: 'web_search_tool_result' }),
          { type: 'text', text: 'Search answer from kiro' }
        ],
        stop_reason: 'end_turn'
      })
    )
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          webSearchCount: 1,
          webSearchQueries: ['latest kiro pricing'],
          webSearchResultCounts: [1]
        })
      })
    )
    expect(kiroAccountService.recordAuditEvent).toHaveBeenCalledWith(
      'kiro-1',
      'request_succeeded',
      expect.objectContaining({
        requestedModel: 'claude-sonnet-4.5',
        effectiveModel: 'claude-sonnet-4.5',
        webSearchCount: 1,
        webSearchQueries: ['latest kiro pricing'],
        webSearchResultCounts: [1]
      }),
      expect.any(Object)
    )
  })

  test('streams search indicators before the final Kiro answer for pure web_search requests', async () => {
    const req = createBaseReq({
      body: {
        stream: true,
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Perform a web search for the query: latest kiro pricing'
              }
            ]
          }
        ]
      }
    })
    const res = createStreamRes()

    kiroWebSearchService.maybeHandle.mockResolvedValueOnce({
      intercepted: true,
      query: 'latest kiro pricing'
    })
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: [{ name: 'web_search', description: 'Fetched remote web_search description' }]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          jsonrpc: '2.0',
          id: 'ws_1',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  results: [
                    {
                      title: 'Kiro pricing',
                      url: 'https://example.com/kiro',
                      snippet: 'Kiro pricing details'
                    }
                  ]
                })
              }
            ]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('Search answer from kiro'),
          createMetadataFrame({
            outputTokens: 6,
            totalTokens: 24,
            uncachedInputTokens: 18,
            cacheReadInputTokens: 0,
            cacheWriteInputTokens: 0
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream')
    expect(written).toContain('event: message_start')
    expect(written).toContain('"type":"server_tool_use"')
    expect(written).toContain('"partial_json":"{\\"query\\":\\"latest kiro pricing\\"}"')
    expect(written).toContain('"type":"web_search_tool_result"')
    expect(written).toContain('"type":"text_delta","text":"Search answer from kiro"')
    expect(written).toContain('event: message_delta')
    expect(written).toContain('"stop_sequence":null')
    expect(written).toContain('"input_tokens":18')
    expect(written).toContain('"output_tokens":6')
    expect(written).toContain('"stop_reason":"end_turn"')
    expect(written).toContain('event: message_stop')
    expect(res.end).toHaveBeenCalled()
  })

  test('re-runs MCP search when Kiro asks for a follow-up web_search during streaming', async () => {
    const req = createBaseReq({
      body: {
        stream: true,
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Perform a web search for the query: latest kiro pricing'
              }
            ]
          }
        ]
      }
    })
    const res = createStreamRes()

    kiroWebSearchService.maybeHandle.mockResolvedValueOnce({
      intercepted: true,
      query: 'latest kiro pricing'
    })
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: [{ name: 'web_search', description: 'Fetched remote web_search description' }]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          jsonrpc: '2.0',
          id: 'ws_1',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  results: [
                    {
                      title: 'Kiro pricing',
                      url: 'https://example.com/kiro',
                      snippet: 'Initial search result'
                    }
                  ]
                })
              }
            ]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('Need a narrower search', {
            toolUses: [
              {
                toolUseId: 'srvtoolu_followup',
                name: 'remote_web_search',
                input: { query: 'kiro pricing enterprise' }
              }
            ]
          }),
          createMetadataFrame({
            outputTokens: 5,
            totalTokens: 23,
            uncachedInputTokens: 18,
            cacheReadInputTokens: 0,
            cacheWriteInputTokens: 0
          }),
          createStopFrame({ stop_reason: 'tool_use' })
        )
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          jsonrpc: '2.0',
          id: 'ws_2',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  results: [
                    {
                      title: 'Kiro enterprise pricing',
                      url: 'https://example.com/kiro-enterprise',
                      snippet: 'Follow-up search result'
                    }
                  ]
                })
              }
            ]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: createBinaryResponse(
          createAssistantFrame('Final answer after second search'),
          createMetadataFrame({
            outputTokens: 7,
            totalTokens: 25,
            uncachedInputTokens: 18,
            cacheReadInputTokens: 0,
            cacheWriteInputTokens: 0
          }),
          createStopFrame({ stop_reason: 'end_turn' })
        )
      })

    await kiroRelayService.handleMessages(req, res)

    const written = res.write.mock.calls.map(([chunk]) => chunk).join('')
    expect(axios.post).toHaveBeenCalledTimes(5)
    expect((written.match(/"type":"server_tool_use"/g) || []).length).toBe(2)
    expect((written.match(/"type":"web_search_tool_result"/g) || []).length).toBe(2)
    expect(written).toContain('Final answer after second search')
    expect(written).not.toContain('"type":"tool_use","id":"srvtoolu_followup"')
    expect(apiKeyService.recordUsageWithDetails).toHaveBeenCalledWith(
      'key_kiro',
      expect.any(Object),
      'claude-sonnet-4.5',
      'kiro-1',
      'kiro',
      expect.objectContaining({
        providerAudit: expect.objectContaining({
          webSearchCount: 2,
          webSearchQueries: ['latest kiro pricing', 'kiro pricing enterprise'],
          webSearchResultCounts: [1, 1]
        })
      })
    )
    expect(kiroAccountService.markAccountUsed).toHaveBeenCalledWith(
      'kiro-1',
      expect.objectContaining({
        now: expect.any(Number)
      })
    )
  })

  test('returns reference-style count_tokens response when body is missing', async () => {
    const req = {}
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({
      input_tokens: expect.any(Number),
      count: expect.any(Number)
    })
  })
})
