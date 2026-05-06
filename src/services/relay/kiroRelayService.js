const axios = require('axios')
const http = require('http')
const https = require('https')
const { createHash, randomUUID } = require('crypto')

const redis = require('../../models/redis')
const apiKeyService = require('../apiKeyService')
const requestDetailService = require('../requestDetailService')
const kiroAccountService = require('../account/kiroAccountService')
const kiroRuntimeClient = require('../account/kiroRuntimeClient')
const unifiedKiroScheduler = require('../scheduler/unifiedKiroScheduler')
const ProxyHelper = require('../../utils/proxyHelper')
const {
  createRequestDetailMeta,
  finalizeRequestDetailMeta
} = require('../../utils/requestDetailHelper')
const upstreamErrorHelper = require('../../utils/upstreamErrorHelper')
const logger = require('../../utils/logger')
const kiroEventStreamParser = require('./kiroEventStreamParser')
const kiroConversationStateService = require('./kiroConversationStateService')
const kiroRuntimeAdmissionService = require('./kiroRuntimeAdmissionService')
const kiroPayloadBuilder = require('./kiroPayloadBuilder')
const kiroTokenCounter = require('./kiroTokenCounter')
const kiroWebSearchService = require('./kiroWebSearchService')

const DEFAULT_MODEL = 'claude-sonnet-4.5'
const KIRO_GENERATE_PATH = '/generateAssistantResponse'
const KIRO_SOCKET_MAX_RETRIES = 3
const KIRO_AUTH_RECOVERY_MAX_RETRIES = 2
const KIRO_SOCKET_BASE_RETRY_DELAY_MS = 1000
const KIRO_SOCKET_MAX_RETRY_DELAY_MS = 30000
const KIRO_STREAM_FIRST_TOKEN_TIMEOUT_MS = 15000
const KIRO_STREAM_READ_TIMEOUT_MS = 300000
const RETRYABLE_RUNTIME_STATUS_CODES = new Set([502, 503, 504])
const RETRYABLE_RUNTIME_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT'
])
const RETRYABLE_RUNTIME_ERROR_PATTERNS = [
  'broken pipe',
  'connection refused',
  'connection reset',
  'eof',
  'i/o timeout',
  'network is unreachable',
  'no such host',
  'socket hang up',
  'temporary failure',
  'timeout'
]
const HUMAN_DELAY_APPLIED = Symbol('kiroHumanDelayApplied')

let pooledRuntimeAgents = null

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function buildClaudeMessageId() {
  return `msg_${randomUUID().slice(0, 24)}`
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function setDetachedTimeout(callback, delay, ...args) {
  const handle = setTimeout(callback, delay, ...args)
  handle?.unref?.()
  return handle
}

function getPooledRuntimeAgents() {
  if (!pooledRuntimeAgents) {
    pooledRuntimeAgents = {
      httpAgent: new http.Agent({
        keepAlive: true,
        keepAliveMsecs: 30000,
        maxSockets: 50,
        maxFreeSockets: 20
      }),
      httpsAgent: new https.Agent({
        keepAlive: true,
        keepAliveMsecs: 30000,
        maxSockets: 50,
        maxFreeSockets: 20
      })
    }
  }

  return pooledRuntimeAgents
}

function isRetryableRuntimeStatus(statusCode) {
  return RETRYABLE_RUNTIME_STATUS_CODES.has(Number(statusCode))
}

function isServerErrorRuntimeStatus(statusCode) {
  const normalizedStatusCode = Number(statusCode)
  return (
    Number.isInteger(normalizedStatusCode) &&
    normalizedStatusCode >= 500 &&
    normalizedStatusCode < 600
  )
}

function isRetryableRuntimeError(error) {
  if (!error) {
    return false
  }

  const normalizedCode = trimString(error.code).toUpperCase()
  if (RETRYABLE_RUNTIME_ERROR_CODES.has(normalizedCode)) {
    return true
  }

  const message = trimString(error.message).toLowerCase()
  if (message) {
    for (const pattern of RETRYABLE_RUNTIME_ERROR_PATTERNS) {
      if (message.includes(pattern)) {
        return true
      }
    }
  }

  if (error.cause && error.cause !== error) {
    return isRetryableRuntimeError(error.cause)
  }

  return false
}

function calculateRetryDelayMs(attempt) {
  const baseDelay = Math.min(
    KIRO_SOCKET_BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attempt),
    KIRO_SOCKET_MAX_RETRY_DELAY_MS
  )
  const jitterMultiplier = 1 + (Math.random() * 0.6 - 0.3)
  return Math.max(1, Math.round(baseDelay * jitterMultiplier))
}

function calculateServerErrorRetryDelayMs(attempt) {
  return Math.min(
    KIRO_SOCKET_BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attempt),
    KIRO_SOCKET_MAX_RETRY_DELAY_MS
  )
}

function normalizeAuthenticationMethod(value) {
  const normalized = trimString(value).toLowerCase()
  if (normalized === 'builder-id' || normalized === 'builder_id') {
    return 'builder_id'
  }
  if (normalized === 'idc') {
    return 'idc'
  }
  return normalized
}

function toBoolean(value, fallback = false) {
  if (value === true || value === 'true') {
    return true
  }
  if (value === false || value === 'false') {
    return false
  }
  return fallback
}

function toPositiveInteger(value) {
  const normalized = Number(value)
  return Number.isFinite(normalized) && normalized > 0 ? Math.floor(normalized) : null
}

function isRateLimitedAccount(rawAccount = {}) {
  return trimString(rawAccount?.rateLimitStatus).toLowerCase() === 'limited'
}

function buildFallbackBlockedAccount(rawAccount = {}) {
  if (!rawAccount?.id) {
    return null
  }

  const normalizedStatus = trimString(rawAccount.status).toLowerCase()
  const isActive = toBoolean(rawAccount.isActive, true)
  const schedulable = toBoolean(rawAccount.schedulable, true)
  let state = 'active'

  if (normalizedStatus === 'blocked') {
    state = 'blocked'
  } else if (normalizedStatus === 'unauthorized') {
    state = 'unauthorized'
  } else if (normalizedStatus === 'created') {
    state = 'created'
  } else if (!isActive) {
    state = 'disabled'
  } else if (isRateLimitedAccount(rawAccount)) {
    state = 'rate_limited'
  } else if (toBoolean(rawAccount.tempUnavailableAutoStopped, false)) {
    state = 'temp_unavailable'
  } else if (!schedulable) {
    state = 'paused'
  }

  return {
    id: rawAccount.id,
    status: rawAccount.status,
    isActive,
    schedulable,
    rateLimitStatus: rawAccount.rateLimitStatus || '',
    rateLimitEndAt: rawAccount.rateLimitEndAt || '',
    tempUnavailable: state === 'temp_unavailable',
    statusDetail: {
      state,
      routingBlocked: state !== 'active'
    }
  }
}

function resolveBlockedTempUnavailable(publicAccount = {}, overlay = null) {
  if (publicAccount?.tempUnavailable && typeof publicAccount.tempUnavailable === 'object') {
    return publicAccount.tempUnavailable
  }
  return overlay && typeof overlay === 'object' ? overlay : null
}

function resolveTempUnavailableRecoveryAt(tempUnavailable = {}) {
  const expiresAt = trimString(tempUnavailable?.expiresAt)
  if (expiresAt) {
    return expiresAt
  }

  const markedAt = Date.parse(trimString(tempUnavailable?.markedAt))
  const cooldownSeconds = toPositiveInteger(tempUnavailable?.cooldownSeconds)
  if (Number.isFinite(markedAt) && cooldownSeconds !== null) {
    return new Date(markedAt + cooldownSeconds * 1000).toISOString()
  }

  return ''
}

function resolveBlockedAccountStatusCode(publicAccount = {}, overlay = null) {
  const state = trimString(
    publicAccount?.statusDetail?.state || publicAccount?.status
  ).toLowerCase()
  const tempUnavailable = resolveBlockedTempUnavailable(publicAccount, overlay)

  if (['rate_limited', 'quota_exhausted'].includes(state)) {
    return 429
  }
  if (state === 'blocked') {
    return 403
  }
  if (state === 'unauthorized') {
    return 401
  }
  if (state === 'temp_unavailable' && tempUnavailable?.reason === 'account_suspended') {
    return 403
  }
  if (['created', 'disabled', 'paused'].includes(state)) {
    return 409
  }

  return 503
}

function describeBlockedAccount(publicAccount = {}, overlay = null) {
  const state = trimString(
    publicAccount?.statusDetail?.state || publicAccount?.status
  ).toLowerCase()
  const tempUnavailable = resolveBlockedTempUnavailable(publicAccount, overlay)

  switch (state) {
    case 'rate_limited': {
      const until = trimString(publicAccount?.rateLimitEndAt)
      return until
        ? `Selected Kiro account is currently rate limited until ${until}`
        : 'Selected Kiro account is currently rate limited'
    }
    case 'quota_exhausted':
      return 'Selected Kiro account quota is exhausted'
    case 'blocked':
      return 'Selected Kiro account is blocked'
    case 'unauthorized':
      return 'Selected Kiro account requires re-authentication'
    case 'temp_unavailable': {
      const recoveryAt = resolveTempUnavailableRecoveryAt(tempUnavailable)
      const message = trimString(tempUnavailable?.message)
      const reason = trimString(tempUnavailable?.reason || tempUnavailable?.errorType)

      if (reason === 'account_suspended') {
        const prefix = recoveryAt
          ? `Selected Kiro account is in suspended cooldown until ${recoveryAt}`
          : 'Selected Kiro account is in suspended cooldown'
        return message ? `${prefix}: ${message}` : prefix
      }

      const prefix = recoveryAt
        ? `Selected Kiro account is temporarily unavailable until ${recoveryAt}`
        : 'Selected Kiro account is temporarily unavailable'
      if (message) {
        return `${prefix}: ${message}`
      }
      if (reason) {
        return `${prefix} (${reason})`
      }
      return prefix
    }
    case 'created':
      return 'Selected Kiro account has not completed onboarding yet'
    case 'disabled':
      return 'Selected Kiro account is disabled'
    case 'paused':
      return 'Selected Kiro account is paused'
    default:
      return 'Selected Kiro account is not routable right now'
  }
}

async function getExplicitAccountTempUnavailable(accountId, publicAccount = {}) {
  const state = trimString(
    publicAccount?.statusDetail?.state || publicAccount?.status
  ).toLowerCase()

  if (state !== 'temp_unavailable') {
    return null
  }

  const embedded = resolveBlockedTempUnavailable(publicAccount)
  if (embedded) {
    return embedded
  }

  try {
    const tempUnavailableMap = await upstreamErrorHelper.getAllTempUnavailable()
    return tempUnavailableMap?.[`kiro:${accountId}`] || null
  } catch (error) {
    logger.debug(`Kiro explicit-account temp-unavailable lookup failed: ${error.message}`)
    return null
  }
}

async function assertExplicitAccountRoutable(accountId, now) {
  let publicAccount = null

  try {
    publicAccount = await kiroAccountService.getPublicAccount(accountId, { now })
  } catch (error) {
    logger.debug(`Kiro explicit-account reconciliation failed: ${error.message}`)
    const reconcileError = new Error('Failed to reconcile selected Kiro account runtime state')
    reconcileError.statusCode = 503
    throw reconcileError
  }

  if (!publicAccount?.statusDetail?.routingBlocked) {
    const rawAccount = await kiroAccountService.getAccount(accountId).catch(() => null)
    const fallbackAccount = buildFallbackBlockedAccount(rawAccount)
    if (fallbackAccount?.statusDetail?.routingBlocked) {
      publicAccount = fallbackAccount
    }
  }

  if (publicAccount?.statusDetail?.routingBlocked) {
    const tempUnavailable = await getExplicitAccountTempUnavailable(accountId, publicAccount)
    const error = new Error(describeBlockedAccount(publicAccount, tempUnavailable))
    error.statusCode = resolveBlockedAccountStatusCode(publicAccount, tempUnavailable)
    error.providerAudit = buildBlockedAccountProviderAudit(publicAccount, tempUnavailable)
    throw error
  }
}

const MAX_WEB_SEARCH_ITERATIONS = 5

function createServerToolUseId() {
  return `srvtoolu_${randomUUID().replace(/-/g, '').slice(0, 32)}`
}

async function summarizeExecution(execution, requestBody) {
  let buffer

  if (Buffer.isBuffer(execution.response.data)) {
    buffer = execution.response.data
  } else if (isReadableStream(execution.response.data)) {
    buffer = await readStreamToBuffer(execution.response.data)
  } else if (execution.response.data instanceof ArrayBuffer) {
    buffer = Buffer.from(execution.response.data)
  } else {
    buffer = Buffer.from(execution.response.data || [])
  }

  const decoded = kiroEventStreamParser.decodeEventStream(buffer)
  const summary = kiroEventStreamParser.summarizeFrames(decoded.frames, {
    requestBody
  })

  return { summary, decoded }
}

function extractPendingWebSearch(summary) {
  const blocks = Array.isArray(summary?.blocks) ? summary.blocks : []
  const lastBlock = blocks[blocks.length - 1]
  const name = String(lastBlock?.name || '').toLowerCase()
  const query = trimString(lastBlock?.input?.query)

  if (
    summary?.stopReason !== 'tool_use' ||
    lastBlock?.type !== 'tool_use' ||
    !['web_search', 'websearch', 'remote_web_search'].includes(name) ||
    !query
  ) {
    return null
  }

  return {
    toolUseId: trimString(lastBlock.id) || createServerToolUseId(),
    query
  }
}

function buildRequestFailurePayload(req, providerAudit, statusCode, message) {
  const modelInfo = resolveRequestModelInfo(req?.body)

  return {
    requestId: req.requestId || null,
    model: modelInfo.requestedModel,
    requestedModel: modelInfo.requestedModel,
    exposedModel: modelInfo.exposedModel,
    effectiveModel: modelInfo.effectiveModel,
    stream: req?.body?.stream === true,
    statusCode,
    message,
    targetEndpoint: providerAudit.targetEndpoint,
    attemptCount: providerAudit.attemptCount,
    refreshAttempted: providerAudit.refreshAttempted,
    refreshSucceeded: providerAudit.refreshSucceeded,
    authRecovery: providerAudit.authRecovery,
    blockedState: providerAudit.blockedState || null,
    tempUnavailableReason: providerAudit.tempUnavailableReason || null,
    tempUnavailableStatusCode: providerAudit.tempUnavailableStatusCode || null,
    tempUnavailableRecoveryAt: providerAudit.tempUnavailableRecoveryAt || null,
    suspendedCooldownReason: providerAudit.suspendedCooldownReason || null,
    suspendedCooldownSeconds: providerAudit.suspendedCooldownSeconds || null,
    suspendedRecoveryAt: providerAudit.suspendedRecoveryAt || null,
    webSearchCount: providerAudit.webSearchCount,
    webSearchQueries: providerAudit.webSearchQueries,
    webSearchResultCounts: providerAudit.webSearchResultCounts,
    contextUsagePercentage: providerAudit.contextUsagePercentage ?? null,
    metering: providerAudit.metering || null,
    requestConversationState: providerAudit.requestConversationState || null,
    responseConversationState: providerAudit.responseConversationState || null,
    humanDelayMs: providerAudit.humanDelayMs ?? 0,
    humanDelayBucket: providerAudit.humanDelayBucket || null,
    admissionWaitMs: providerAudit.admissionWaitMs ?? 0,
    admissionDailyRequests: providerAudit.admissionDailyRequests ?? null
  }
}

function buildRequestSuccessPayload(req, summary, providerAudit, statusCode) {
  const modelInfo = resolveRequestModelInfo(req?.body)

  return {
    requestId: req.requestId || null,
    model: modelInfo.requestedModel,
    requestedModel: modelInfo.requestedModel,
    exposedModel: modelInfo.exposedModel,
    effectiveModel: modelInfo.effectiveModel,
    stream: req?.body?.stream === true,
    statusCode,
    inputTokens: summary.usage.input_tokens,
    outputTokens: summary.usage.output_tokens,
    cacheReadInputTokens: summary.usage.cache_read_input_tokens,
    cacheCreationInputTokens: summary.usage.cache_creation_input_tokens,
    usageSource: summary.usageSource,
    targetEndpoint: providerAudit.targetEndpoint,
    attemptCount: providerAudit.attemptCount,
    refreshAttempted: providerAudit.refreshAttempted,
    refreshSucceeded: providerAudit.refreshSucceeded,
    authRecovery: providerAudit.authRecovery,
    webSearchCount: providerAudit.webSearchCount,
    webSearchQueries: providerAudit.webSearchQueries,
    webSearchResultCounts: providerAudit.webSearchResultCounts,
    contextUsagePercentage: providerAudit.contextUsagePercentage ?? null,
    metering: providerAudit.metering || null,
    requestConversationState: providerAudit.requestConversationState || null,
    responseConversationState: providerAudit.responseConversationState || null,
    humanDelayMs: providerAudit.humanDelayMs ?? 0,
    humanDelayBucket: providerAudit.humanDelayBucket || null,
    admissionWaitMs: providerAudit.admissionWaitMs ?? 0,
    admissionDailyRequests: providerAudit.admissionDailyRequests ?? null
  }
}

function classifyExecutionFailure(error) {
  const statusCode = Number(error?.statusCode)
  if (Number.isInteger(statusCode) && statusCode > 0) {
    return {
      statusCode,
      message: trimString(error?.message) || 'Kiro upstream request failed'
    }
  }

  const normalizedCode = trimString(error?.code).toUpperCase()
  const message = trimString(error?.message) || 'Kiro upstream request failed'
  const normalizedMessage = message.toLowerCase()

  if (
    normalizedCode === 'ERR_CANCELED' ||
    normalizedMessage.includes('client canceled') ||
    normalizedMessage.includes('cancelled') ||
    normalizedMessage.includes('canceled')
  ) {
    return { statusCode: 499, message }
  }

  if (
    normalizedCode === 'ECONNABORTED' ||
    normalizedMessage.includes('deadline exceeded') ||
    normalizedMessage.includes('timed out') ||
    normalizedMessage.includes('timeout')
  ) {
    return { statusCode: 504, message }
  }

  return { statusCode: 503, message }
}

async function handleExecutionFailure(req, res, accountId, providerAudit, now, error) {
  const failure = classifyExecutionFailure(error)

  try {
    if (failure.statusCode >= 500) {
      await upstreamErrorHelper.markTempUnavailable(accountId, 'kiro', failure.statusCode)
    }
  } catch (markError) {
    logger.debug(`Kiro upstream failure marking skipped: ${markError.message}`)
  }

  await recordRequestAudit(
    accountId,
    'request_failed',
    buildRequestFailurePayload(req, providerAudit, failure.statusCode, failure.message),
    now
  )
  await captureFailedRequestDetail(
    req,
    accountId,
    providerAudit,
    failure.statusCode,
    failure.message
  )

  return res
    .status(failure.statusCode)
    .json(
      createApiErrorPayload(failure.statusCode, failure.message, 'Kiro upstream request failed')
    )
}

async function executeWebSearchRound(
  account,
  body,
  query,
  providerAudit,
  now,
  toolUseId,
  requestHeaders = null
) {
  const effectiveToolUseId = toolUseId || createServerToolUseId()
  let searchResults = null

  try {
    const search = await kiroWebSearchService.search(account, query)
    searchResults = search?.results || null
  } catch (error) {
    logger.warn(`Kiro web_search MCP request failed: ${error.message}`)
  }

  const simplifiedBody = kiroWebSearchService.replaceWebSearchToolDescription(body)
  const modifiedBody = kiroWebSearchService.injectToolResults(simplifiedBody, {
    toolUseId: effectiveToolUseId,
    query,
    results: searchResults,
    now: new Date(now)
  })
  const execution = await executeWithAuthRecovery(
    account,
    modifiedBody,
    false,
    providerAudit,
    now,
    requestHeaders
  )

  return {
    execution,
    modifiedBody,
    searchResults,
    toolUseId: effectiveToolUseId
  }
}

function writeSseEvent(res, chunk) {
  res.write(`event: ${chunk.event}\n`)
  res.write(`data: ${JSON.stringify(chunk.data)}\n\n`)
}

function writeSseEvents(res, chunks) {
  for (const chunk of chunks) {
    writeSseEvent(res, chunk)
  }
}

function estimateStreamingOutputTokensFromBlocks(blocks = []) {
  let totalChars = 0

  for (const block of blocks) {
    if (block?.type === 'text') {
      totalChars += String(block.text || '').length
    } else if (block?.type === 'thinking') {
      totalChars += String(block.thinking || '').length
    }
  }

  if (!totalChars) {
    return 0
  }

  return Math.max(1, Math.ceil(totalChars / 4))
}

function buildStreamingPingEvent(inputTokens, outputTokens) {
  return {
    event: 'ping',
    data: {
      type: 'ping',
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        estimated: true
      }
    }
  }
}

function maybeWriteStreamingPingEvent(res, summaryState, pingState = {}) {
  const usage =
    summaryState?.usage && typeof summaryState.usage === 'object' ? summaryState.usage : {}
  const inputTokens = Number(usage.input_tokens || 0)
  const outputTokens = Math.max(
    Number(usage.output_tokens || 0),
    estimateStreamingOutputTokensFromBlocks(summaryState?.blocks || [])
  )

  if (inputTokens <= 0 || outputTokens <= (pingState.lastReportedOutputTokens || 0) + 10) {
    return pingState
  }

  writeSseEvent(res, buildStreamingPingEvent(inputTokens, outputTokens))
  return {
    ...pingState,
    lastReportedOutputTokens: outputTokens
  }
}

function buildStreamingDeltaEvent(index, block) {
  if (block?.type === 'thinking') {
    return {
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index,
        delta: {
          type: 'thinking_delta',
          thinking: block.thinking || ''
        }
      }
    }
  }

  return {
    event: 'content_block_delta',
    data: {
      type: 'content_block_delta',
      index,
      delta: {
        type: 'text_delta',
        text: block?.text || ''
      }
    }
  }
}

function closeStreamingTextBlock(res, state = {}) {
  if (state.openIndex === null || state.openIndex === undefined) {
    return state
  }

  writeSseEvent(res, {
    event: 'content_block_stop',
    data: {
      type: 'content_block_stop',
      index: state.openIndex
    }
  })

  return {
    ...state,
    openIndex: null,
    openType: null
  }
}

function writeStreamingBlocks(
  res,
  blocks = [],
  state = { nextIndex: 0, openIndex: null, openType: null }
) {
  let nextState = { ...state }

  for (const block of blocks) {
    if (!block) {
      continue
    }

    if (block.type === 'text' || block.type === 'thinking') {
      if (nextState.openType !== block.type) {
        nextState = closeStreamingTextBlock(res, nextState)

        writeSseEvent(res, {
          event: 'content_block_start',
          data: {
            type: 'content_block_start',
            index: nextState.nextIndex,
            content_block:
              block.type === 'thinking'
                ? { type: 'thinking', thinking: '' }
                : { type: 'text', text: '' }
          }
        })

        nextState = {
          ...nextState,
          openIndex: nextState.nextIndex,
          openType: block.type,
          nextIndex: nextState.nextIndex + 1
        }
      }

      writeSseEvent(res, buildStreamingDeltaEvent(nextState.openIndex, block))
      continue
    }

    nextState = closeStreamingTextBlock(res, nextState)

    const { nextIndex, events } = kiroEventStreamParser.buildContentEvents(
      [block],
      nextState.nextIndex
    )
    nextState = {
      ...nextState,
      nextIndex
    }
    writeSseEvents(res, events)
  }

  return nextState
}

function ensureSseHeaders(res) {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
}

function buildMessageResponse(summary, model) {
  const content =
    summary.blocks.length > 0
      ? summary.blocks.map((block) => {
          if (block?.type !== 'thinking') {
            return block
          }

          const thinking = String(block.thinking || '')
          const signature = createHash('sha256').update(thinking).digest('base64')
          return {
            ...block,
            signature
          }
        })
      : [{ type: 'text', text: '' }]

  return {
    id: buildClaudeMessageId(),
    type: 'message',
    role: 'assistant',
    model: model || DEFAULT_MODEL,
    stop_reason: summary.stopReason,
    content,
    usage: {
      input_tokens: summary.usage.input_tokens,
      output_tokens: summary.usage.output_tokens
    }
  }
}

function buildUsagePayload(summary) {
  return {
    input_tokens: summary.usage.input_tokens,
    output_tokens: summary.usage.output_tokens,
    cache_creation_input_tokens: summary.usage.cache_creation_input_tokens,
    cache_read_input_tokens: summary.usage.cache_read_input_tokens
  }
}

function toNonNegativeInteger(value) {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return 0
  }
  return Math.floor(numericValue)
}

function collectSummaryOutputText(blocks = []) {
  if (!Array.isArray(blocks)) {
    return ''
  }

  return blocks
    .map((block) => {
      if (!block || typeof block !== 'object') {
        return ''
      }
      if (typeof block.text === 'string') {
        return block.text
      }
      if (typeof block.thinking === 'string') {
        return block.thinking
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function countRequestTokensForAttribution(requestBody) {
  if (!requestBody) {
    return 0
  }

  try {
    return toNonNegativeInteger(kiroPayloadBuilder.countTokens(requestBody))
  } catch (error) {
    logger.debug(`Kiro request token attribution fallback failed: ${error.message}`)
    return 0
  }
}

function countOutputTokensForAttribution(summary = {}, requestBody = null) {
  const outputText = collectSummaryOutputText(summary.blocks)
  if (!outputText) {
    return 0
  }

  try {
    return toNonNegativeInteger(
      kiroTokenCounter.countTextTokensDetailed(outputText, requestBody?.model).count
    )
  } catch (error) {
    logger.debug(`Kiro output token attribution fallback failed: ${error.message}`)
    return 0
  }
}

function normalizeSummaryForAttribution(summary = {}, requestBody = null) {
  const rawUsage = summary?.usage && typeof summary.usage === 'object' ? summary.usage : {}
  const usage = {
    input_tokens: toNonNegativeInteger(rawUsage.input_tokens),
    output_tokens: toNonNegativeInteger(rawUsage.output_tokens),
    cache_creation_input_tokens: toNonNegativeInteger(rawUsage.cache_creation_input_tokens),
    cache_read_input_tokens: toNonNegativeInteger(rawUsage.cache_read_input_tokens)
  }
  let usedLocalFallback = false

  if (usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens <= 0) {
    const fallbackInputTokens = countRequestTokensForAttribution(requestBody)
    if (fallbackInputTokens > 0) {
      usage.input_tokens = fallbackInputTokens
      usedLocalFallback = true
    }
  }

  if (usage.output_tokens <= 0) {
    const fallbackOutputTokens = countOutputTokensForAttribution(summary, requestBody)
    if (fallbackOutputTokens > 0) {
      usage.output_tokens = fallbackOutputTokens
      usedLocalFallback = true
    }
  }

  return {
    ...summary,
    usage,
    usageSource: summary?.usageSource || (usedLocalFallback ? 'local_estimate' : null)
  }
}

function buildStreamingMessageDelta(summary = {}) {
  return {
    event: 'message_delta',
    data: {
      type: 'message_delta',
      delta: {
        stop_reason: summary?.stopReason || 'end_turn',
        stop_sequence: null
      },
      usage: {
        input_tokens: summary?.usage?.input_tokens || 0,
        output_tokens: summary?.usage?.output_tokens || 0
      }
    }
  }
}

function normalizeSummaryForTokenOnlyBilling(summary = {}, requestBody = null) {
  const summaryForAttribution = normalizeSummaryForAttribution(summary, requestBody)
  const usage =
    summaryForAttribution?.usage && typeof summaryForAttribution.usage === 'object'
      ? summaryForAttribution.usage
      : {}
  const cacheCreationInputTokens = Number(usage.cache_creation_input_tokens || 0)
  const cacheReadInputTokens = Number(usage.cache_read_input_tokens || 0)

  return {
    ...summaryForAttribution,
    usage: {
      ...usage,
      input_tokens:
        Number(usage.input_tokens || 0) + cacheCreationInputTokens + cacheReadInputTokens,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0
    }
  }
}

function resolveRequestModelInfo(requestBody = {}) {
  const requestedModel = trimString(requestBody?.model) || DEFAULT_MODEL
  const descriptor = kiroPayloadBuilder.resolveModelDescriptor(requestedModel)

  return {
    requestedModel,
    exposedModel: descriptor.exposedModelId || requestedModel,
    effectiveModel: descriptor.runtimeId || requestedModel
  }
}

function annotateModelAudit(providerAudit, requestBody = {}) {
  const modelInfo = resolveRequestModelInfo(requestBody)
  providerAudit.requestedModel = modelInfo.requestedModel
  providerAudit.exposedModel = modelInfo.exposedModel
  providerAudit.effectiveModel = modelInfo.effectiveModel
  return modelInfo
}

function attachProviderAudit(req, statusCode, providerAudit) {
  const requestMeta = createRequestDetailMeta(req, {
    requestBody: req?.body,
    stream: req?.body?.stream === true,
    statusCode
  })
  requestMeta.providerAudit = providerAudit
  return requestMeta
}

function buildFailureProviderAudit(providerAudit = {}, requestBody = {}, statusCode, message) {
  const modelInfo = resolveRequestModelInfo(requestBody)

  return {
    ...(providerAudit && typeof providerAudit === 'object' ? providerAudit : {}),
    requestedModel: providerAudit?.requestedModel || modelInfo.requestedModel,
    exposedModel: providerAudit?.exposedModel || modelInfo.exposedModel,
    effectiveModel: providerAudit?.effectiveModel || modelInfo.effectiveModel,
    failureStatusCode: statusCode,
    failureMessage: trimString(message) || null
  }
}

function buildBlockedAccountProviderAudit(publicAccount = {}, tempUnavailable = null) {
  const state = trimString(
    publicAccount?.statusDetail?.state || publicAccount?.status
  ).toLowerCase()
  const recoveryAt = resolveTempUnavailableRecoveryAt(tempUnavailable)
  const reason = trimString(tempUnavailable?.reason || tempUnavailable?.errorType)
  const statusCode = toPositiveInteger(tempUnavailable?.statusCode)
  const cooldownSeconds = toPositiveInteger(tempUnavailable?.cooldownSeconds)

  return {
    accountSelectionBlocked: true,
    blockedState: state || null,
    ...(reason ? { tempUnavailableReason: reason } : {}),
    ...(statusCode !== null ? { tempUnavailableStatusCode: statusCode } : {}),
    ...(recoveryAt ? { tempUnavailableRecoveryAt: recoveryAt } : {}),
    ...(reason === 'account_suspended' ? { suspendedCooldownReason: reason } : {}),
    ...(reason === 'account_suspended' && cooldownSeconds !== null
      ? { suspendedCooldownSeconds: cooldownSeconds }
      : {}),
    ...(reason === 'account_suspended' && recoveryAt ? { suspendedRecoveryAt: recoveryAt } : {}),
    ...(state === 'rate_limited' && trimString(publicAccount?.rateLimitEndAt)
      ? { rateLimitEndAt: trimString(publicAccount.rateLimitEndAt) }
      : {})
  }
}

async function captureFailedRequestDetail(req, accountId, providerAudit, statusCode, message) {
  const modelInfo = resolveRequestModelInfo(req?.body)
  const requestMeta = finalizeRequestDetailMeta(
    createRequestDetailMeta(req, {
      requestBody: req?.body,
      stream: req?.body?.stream === true,
      statusCode
    })
  )

  try {
    await requestDetailService.captureRequestDetail({
      requestId: requestMeta?.requestId || req?.requestId || null,
      requestStartedAt: requestMeta?.requestStartedAt || null,
      endpoint: requestMeta?.endpoint || null,
      method: requestMeta?.method || null,
      statusCode,
      stream: requestMeta?.stream === true,
      durationMs: requestMeta?.durationMs ?? null,
      requestBody: requestMeta?.requestBody,
      apiKeyId: req?.apiKey?.id || null,
      accountId: accountId || null,
      accountType: 'kiro',
      model: modelInfo.effectiveModel,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreateTokens: 0,
      totalTokens: 0,
      cost: 0,
      realCost: 0,
      providerAudit: buildFailureProviderAudit(providerAudit, req?.body, statusCode, message)
    })
  } catch (error) {
    logger.debug(`Kiro failed request detail capture skipped: ${error.message}`)
  }
}

async function captureSuccessfulRequestDetail(
  req,
  accountId,
  summary,
  providerAudit,
  statusCode = 200,
  requestBody = null
) {
  if (req?.apiKey?.id) {
    return
  }

  const modelInfo = resolveRequestModelInfo(req?.body)
  const requestMeta = finalizeRequestDetailMeta(
    createRequestDetailMeta(req, {
      requestBody: req?.body,
      stream: req?.body?.stream === true,
      statusCode
    })
  )
  const summaryForAttribution = normalizeSummaryForAttribution(
    summary,
    requestBody || req?.body || null
  )
  const usage =
    summaryForAttribution?.usage && typeof summaryForAttribution.usage === 'object'
      ? summaryForAttribution.usage
      : {}
  const inputTokens = Number(usage.input_tokens || 0)
  const outputTokens = Number(usage.output_tokens || 0)
  const cacheReadTokens = Number(usage.cache_read_input_tokens || 0)
  const cacheCreateTokens = Number(usage.cache_creation_input_tokens || 0)

  try {
    await requestDetailService.captureRequestDetail({
      requestId: requestMeta?.requestId || req?.requestId || null,
      requestStartedAt: requestMeta?.requestStartedAt || null,
      endpoint: requestMeta?.endpoint || null,
      method: requestMeta?.method || null,
      statusCode,
      stream: requestMeta?.stream === true,
      durationMs: requestMeta?.durationMs ?? null,
      requestBody: requestMeta?.requestBody,
      apiKeyId: null,
      accountId: accountId || null,
      accountType: 'kiro',
      model: modelInfo.effectiveModel,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreateTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheCreateTokens,
      cost: 0,
      realCost: 0,
      providerAudit:
        providerAudit && typeof providerAudit === 'object' ? { ...providerAudit } : providerAudit
    })
  } catch (error) {
    logger.debug(`Kiro successful request detail capture skipped: ${error.message}`)
  }
}

async function recordUsage(req, accountId, summary, providerAudit, requestBody = null) {
  if (!req?.apiKey?.id) {
    return
  }

  const summaryForAttribution = normalizeSummaryForAttribution(
    summary,
    requestBody || req?.body || null
  )

  const modelInfo = annotateModelAudit(providerAudit, req?.body)

  await apiKeyService.recordUsageWithDetails(
    req.apiKey.id,
    buildUsagePayload(summaryForAttribution),
    modelInfo.effectiveModel,
    accountId,
    'kiro',
    attachProviderAudit(req, 200, providerAudit)
  )
}

async function recordRequestAudit(accountId, eventType, payload, now) {
  if (!accountId) {
    return
  }

  try {
    await kiroAccountService.recordAuditEvent(accountId, eventType, payload, { now })
  } catch (error) {
    logger.debug(`Kiro account audit recording skipped: ${error.message}`)
  }
}

async function prepareConversationRequestBody(body = {}, apiKeyId = null) {
  try {
    return await kiroConversationStateService.prepareRequestBody(body, { apiKeyId })
  } catch (error) {
    logger.warn(`Kiro conversation replay skipped: ${error.message}`)
    return {
      body,
      requestConversationState: null,
      replayedFromStore: false
    }
  }
}

async function recordConversationState(req, accountId, requestBody, summary, providerAudit, now) {
  if (!req?.apiKey?.id) {
    return
  }

  try {
    await kiroConversationStateService.recordSuccessfulTurn({
      apiKeyId: req.apiKey.id,
      requestBody,
      summaryBlocks: summary?.blocks,
      requestConversationState: providerAudit?.requestConversationState,
      responseConversationState: providerAudit?.responseConversationState,
      accountId,
      now
    })
  } catch (error) {
    logger.warn(`Kiro conversation state persistence skipped: ${error.message}`)
  }
}

async function markAccountUsed(accountId, now) {
  if (!accountId) {
    return
  }

  try {
    await kiroAccountService.markAccountUsed(accountId, { now })
  } catch (error) {
    logger.debug(`Kiro lastUsedAt update skipped: ${error.message}`)
  }
}

function buildProviderAudit({ endpoint = null, refreshed = false } = {}) {
  return {
    targetEndpoint: endpoint,
    attemptCount: 0,
    usageSource: null,
    refreshAttempted: false,
    refreshSucceeded: refreshed,
    authRecovery: false,
    webSearchCount: 0,
    webSearchQueries: [],
    webSearchResultCounts: [],
    metering: null,
    requestConversationState: null,
    responseConversationState: null,
    humanDelayMs: 0,
    humanDelayBucket: null,
    admissionWaitMs: 0,
    admissionDailyRequests: null
  }
}

function normalizeConversationAuditState(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return null
  }

  const conversationId = trimString(source.conversationId)
  const continuationId = trimString(source.agentContinuationId || source.continuationId)

  if (!conversationId && !continuationId) {
    return null
  }

  const normalized = {}
  if (conversationId) {
    normalized.conversationId = conversationId
  }
  if (continuationId) {
    normalized.continuationId = continuationId
  }
  return normalized
}

function extractRequestConversationState(payload = {}) {
  return normalizeConversationAuditState(payload?.conversationState)
}

function annotateWebSearchAudit(providerAudit, queries = [], resultCounts = []) {
  providerAudit.webSearchCount = queries.length
  providerAudit.webSearchQueries = queries
  providerAudit.webSearchResultCounts = resultCounts
}

function hasAppliedHumanDelay(providerAudit) {
  return providerAudit?.[HUMAN_DELAY_APPLIED] === true
}

function markHumanDelayApplied(providerAudit) {
  if (!providerAudit || typeof providerAudit !== 'object') {
    return
  }

  Object.defineProperty(providerAudit, HUMAN_DELAY_APPLIED, {
    value: true,
    configurable: true,
    writable: true,
    enumerable: false
  })
}

function resolveRuntimeEndpointPreference(account = {}) {
  return (
    trimString(account.preferredEndpoint) ||
    trimString(account.preferred_endpoint) ||
    trimString(account.endpointPreference)
  )
}

function getRuntimeEndpointConfigs(account = {}) {
  return kiroRuntimeClient.getKiroEndpointConfigs({
    profileArn: account.profileArn,
    apiRegion: account.apiRegion,
    preferredEndpoint: resolveRuntimeEndpointPreference(account)
  })
}

function buildRuntimeEndpoint(account = {}) {
  const [primary] = getRuntimeEndpointConfigs(account)
  return (
    primary?.url ||
    `${kiroRuntimeClient.getKiroApiEndpoint({
      profileArn: account.profileArn,
      apiRegion: account.apiRegion
    })}${KIRO_GENERATE_PATH}`
  )
}

function buildRuntimeHeaders(account = {}) {
  return {
    ...kiroRuntimeClient.buildStreamingHeaders({
      accessToken: account.accessToken,
      clientId: account.clientId,
      refreshToken: account.refreshToken,
      accountId: account.id,
      invocationId: randomUUID(),
      attributes: account.attributes,
      attrs: account.attrs
    }),
    Accept: '*/*',
    'Content-Type': 'application/json',
    'x-amzn-kiro-agent-mode': 'vibe',
    'x-amzn-codewhisperer-optout': 'true',
    ...kiroRuntimeClient.resolveCustomHeaders({
      attributes: account.attributes,
      attrs: account.attrs
    })
  }
}

function buildAxiosConfig(account = {}, stream = false, endpointConfig = null) {
  const proxyAgent = account?.proxy ? ProxyHelper.createProxyAgent(account.proxy) : null
  const headers = buildRuntimeHeaders(account)

  if (trimString(endpointConfig?.amzTarget)) {
    headers['X-Amz-Target'] = trimString(endpointConfig.amzTarget)
  }

  const config = {
    headers,
    responseType: stream ? 'stream' : 'arraybuffer',
    timeout: stream ? 0 : 120000,
    validateStatus: () => true
  }

  if (proxyAgent) {
    config.httpAgent = proxyAgent
    config.httpsAgent = proxyAgent
    config.proxy = false
  } else {
    const directAgents = getPooledRuntimeAgents()
    config.httpAgent = directAgents.httpAgent
    config.httpsAgent = directAgents.httpsAgent
  }

  return config
}

function buildProfileDiscoveryConfig(account = {}) {
  const proxyAgent = account?.proxy ? ProxyHelper.createProxyAgent(account.proxy) : null
  const config = {
    headers: {
      ...kiroRuntimeClient.buildRuntimeHeaders({
        accessToken: account.accessToken,
        clientId: account.clientId,
        refreshToken: account.refreshToken,
        accountId: account.id,
        invocationId: randomUUID(),
        attributes: account.attributes,
        attrs: account.attrs
      }),
      'Content-Type': 'application/json',
      ...kiroRuntimeClient.resolveCustomHeaders({
        attributes: account.attributes,
        attrs: account.attrs
      })
    },
    responseType: 'json',
    timeout: 30000,
    validateStatus: () => true
  }

  if (proxyAgent) {
    config.httpAgent = proxyAgent
    config.httpsAgent = proxyAgent
    config.proxy = false
  } else {
    const directAgents = getPooledRuntimeAgents()
    config.httpAgent = directAgents.httpAgent
    config.httpsAgent = directAgents.httpsAgent
  }

  return config
}

async function discoverProfileArn(account = {}) {
  const authenticationMethod = normalizeAuthenticationMethod(
    account.authenticationMethod || account.authMethod || account.method
  )

  if (trimString(account.profileArn) || authenticationMethod === 'builder_id') {
    return account
  }

  const request = kiroRuntimeClient.buildListAvailableProfilesRequest({
    apiRegion: account.apiRegion
  })
  const response = await axios.post(request.url, request.data, buildProfileDiscoveryConfig(account))

  if (response.status < 200 || response.status >= 300) {
    return account
  }

  const profileArn = trimString(kiroRuntimeClient.extractProfileArn(response.data))
  if (!profileArn) {
    return account
  }

  if (trimString(account.id) && typeof redis.setKiroAccount === 'function') {
    try {
      await redis.setKiroAccount(account.id, { profileArn })
    } catch (error) {
      logger.debug(`Kiro profileArn persistence skipped: ${error.message}`)
    }
  }

  return {
    ...account,
    profileArn
  }
}

function isReadableStream(value) {
  return Boolean(value && typeof value.on === 'function' && typeof value.pipe === 'function')
}

async function readStreamToBuffer(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function createStreamTimeoutError(phase, timeoutMs) {
  const normalizedPhase = phase === 'read' ? 'read' : 'first token'
  const error = new Error(`Kiro stream ${normalizedPhase} timeout after ${timeoutMs}ms`)
  error.code = 'ECONNABORTED'
  error.statusCode = 504
  return error
}

async function readStreamChunkWithTimeout(iterator, stream, timeoutMs, phase) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return iterator.next()
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const timeoutHandle = setDetachedTimeout(() => {
      if (settled) {
        return
      }

      const timeoutError = createStreamTimeoutError(phase, timeoutMs)
      settled = true

      try {
        stream?.destroy?.(timeoutError)
      } catch (destroyError) {
        logger.debug(`Kiro stream destroy after timeout skipped: ${destroyError.message}`)
      }

      reject(timeoutError)
    }, timeoutMs)

    Promise.resolve()
      .then(() => iterator.next())
      .then((result) => {
        if (settled) {
          return
        }

        settled = true
        clearTimeout(timeoutHandle)
        resolve(result)
      })
      .catch((error) => {
        if (settled) {
          return
        }

        settled = true
        clearTimeout(timeoutHandle)
        reject(error)
      })
  })
}

async function* iterateResponseStreamWithTimeout(
  stream,
  {
    firstTokenTimeoutMs = KIRO_STREAM_FIRST_TOKEN_TIMEOUT_MS,
    readTimeoutMs = KIRO_STREAM_READ_TIMEOUT_MS
  } = {}
) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new Error('Kiro upstream stream is not async iterable')
  }

  const iterator = stream[Symbol.asyncIterator]()
  let receivedFirstChunk = false

  for (;;) {
    const timeoutMs = receivedFirstChunk ? readTimeoutMs : firstTokenTimeoutMs
    const result = await readStreamChunkWithTimeout(
      iterator,
      stream,
      timeoutMs,
      receivedFirstChunk ? 'read' : 'first token'
    )

    if (result?.done) {
      return
    }

    receivedFirstChunk = true
    yield result.value
  }
}

async function materializeErrorBody(data) {
  if (isReadableStream(data)) {
    return readStreamToBuffer(data)
  }

  if (Buffer.isBuffer(data)) {
    return data
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data)
  }

  return data
}

function normalizeErrorData(data) {
  if (Buffer.isBuffer(data)) {
    const text = data.toString('utf8').trim()
    if (!text) {
      return { text: '', parsed: null }
    }

    try {
      return { text, parsed: JSON.parse(text) }
    } catch {
      return { text, parsed: null }
    }
  }

  if (typeof data === 'string') {
    const text = data.trim()
    if (!text) {
      return { text: '', parsed: null }
    }

    try {
      return { text, parsed: JSON.parse(text) }
    } catch {
      return { text, parsed: null }
    }
  }

  if (data && typeof data === 'object') {
    try {
      return { text: JSON.stringify(data), parsed: data }
    } catch {
      return { text: String(data), parsed: data }
    }
  }

  return { text: '', parsed: null }
}

function isSuspendedResponse(statusCode, bodyText) {
  if (statusCode !== 403) {
    return false
  }

  const normalized = String(bodyText || '').toUpperCase()
  return normalized.includes('SUSPENDED') || normalized.includes('TEMPORARILY_SUSPENDED')
}

function isTokenLikeForbidden(statusCode, bodyText) {
  if (statusCode !== 403) {
    return false
  }

  const normalized = String(bodyText || '').toLowerCase()
  return ['token', 'expired', 'invalid', 'unauthorized'].some((keyword) =>
    normalized.includes(keyword)
  )
}

function createApiErrorPayload(statusCode, data, fallbackMessage = 'Kiro upstream request failed') {
  const { text, parsed } = normalizeErrorData(data)

  if (parsed && typeof parsed === 'object' && parsed.error) {
    return parsed
  }

  if (parsed && typeof parsed === 'object' && parsed.message) {
    return {
      error: {
        type: 'api_error',
        message: parsed.message,
        code: `kiro_${statusCode || 500}`
      }
    }
  }

  return {
    error: {
      type: 'api_error',
      message: text || fallbackMessage,
      code: `kiro_${statusCode || 500}`
    }
  }
}

async function markRuntimeFailure(accountId, statusCode, endpoint, data) {
  if (!accountId) {
    return
  }

  if (statusCode >= 500) {
    try {
      await upstreamErrorHelper.markTempUnavailable(accountId, 'kiro', statusCode, null, {
        endpoint,
        errorBody: Buffer.isBuffer(data) ? data.toString('utf8') : data
      })
    } catch (error) {
      logger.debug(`Kiro temp-unavailable marking skipped: ${error.message}`)
    }
  }
}

async function selectAccount(now, options = {}) {
  const explicitAccountId = trimString(options.accountId)
  if (explicitAccountId) {
    const preflightRefresh = await kiroAccountService
      .refreshAccountIfNeeded(explicitAccountId, { now })
      .catch(() => null)
    await assertExplicitAccountRoutable(explicitAccountId, now)
    const account = await kiroAccountService.getAccount(explicitAccountId)

    if (!account?.id) {
      const error = new Error('Kiro account not found')
      error.statusCode = 404
      throw error
    }

    if (!account.accessToken) {
      const error = new Error('Selected Kiro account is missing runtime credentials')
      error.statusCode = 401
      throw error
    }

    return { account, preflightRefresh }
  }

  const accounts = await unifiedKiroScheduler.listSchedulableAccounts({ now })
  if (!Array.isArray(accounts) || accounts.length === 0) {
    const error = new Error('No schedulable Kiro accounts available')
    error.statusCode = 503
    throw error
  }

  let sawMissingCredentials = false

  for (const candidate of accounts) {
    const preflightRefresh = await kiroAccountService
      .refreshAccountIfNeeded(candidate.id, { now })
      .catch(() => null)
    const account = await kiroAccountService.getAccount(candidate.id)

    if (account?.id && account?.accessToken) {
      return { account, preflightRefresh }
    }

    sawMissingCredentials = true
  }

  const error = new Error(
    sawMissingCredentials
      ? 'No schedulable Kiro accounts have runtime credentials'
      : 'No schedulable Kiro accounts available'
  )
  error.statusCode = sawMissingCredentials ? 401 : 503
  throw error
}

function isFallbackableStatus(statusCode) {
  return statusCode === 429
}

async function executeRuntimeRequest(
  account,
  body,
  stream,
  endpointConfig = null,
  requestHeaders = null
) {
  const endpoint = endpointConfig?.url || buildRuntimeEndpoint(account)
  const payload = kiroPayloadBuilder.buildPayload(body, account, {
    headers: requestHeaders || undefined
  })
  const response = await axios.post(
    endpoint,
    payload,
    buildAxiosConfig(account, stream, endpointConfig)
  )

  if (stream && response.status >= 400) {
    response.data = await materializeErrorBody(response.data)
  }

  return {
    account,
    endpoint,
    endpointConfig,
    payload,
    requestConversationState: extractRequestConversationState(payload),
    response
  }
}

async function executeRuntimeRequestWithRetries(
  account,
  body,
  stream,
  endpointConfig,
  requestHeaders,
  providerAudit,
  options = {}
) {
  const maxRetries =
    Number.isInteger(options.maxRetries) && options.maxRetries >= 0
      ? options.maxRetries
      : KIRO_SOCKET_MAX_RETRIES
  const sleepFn = typeof options.sleep === 'function' ? options.sleep : sleep
  let lastExecution = null

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    providerAudit.attemptCount = (providerAudit.attemptCount || 0) + 1
    providerAudit.targetEndpoint = endpointConfig?.url || buildRuntimeEndpoint(account)

    if (
      attempt === 0 &&
      Number(options.endpointIndex || 0) === 0 &&
      !hasAppliedHumanDelay(providerAudit)
    ) {
      const humanDelay = await kiroRuntimeAdmissionService.maybeApplyHumanLikeDelay()
      providerAudit.humanDelayMs = Math.max(0, Number(humanDelay?.delayMs) || 0)
      providerAudit.humanDelayBucket = trimString(humanDelay?.bucket) || null
      markHumanDelayApplied(providerAudit)
    }

    try {
      const execution = await executeRuntimeRequest(
        account,
        body,
        stream,
        endpointConfig,
        requestHeaders
      )

      providerAudit.requestConversationState = execution.requestConversationState
      lastExecution = execution

      if (isServerErrorRuntimeStatus(execution.response?.status) && attempt < maxRetries) {
        const delayMs = isRetryableRuntimeStatus(execution.response?.status)
          ? calculateRetryDelayMs(attempt)
          : calculateServerErrorRetryDelayMs(attempt)
        logger.warn(
          `Kiro runtime retry ${attempt + 1}/${maxRetries} after HTTP ${execution.response.status} from ${providerAudit.targetEndpoint}; waiting ${delayMs}ms`
        )
        await sleepFn(delayMs)
        continue
      }

      return execution
    } catch (error) {
      if (isRetryableRuntimeError(error) && attempt < maxRetries) {
        const delayMs = calculateRetryDelayMs(attempt)
        logger.warn(
          `Kiro runtime retry ${attempt + 1}/${maxRetries} after socket error from ${providerAudit.targetEndpoint}: ${error.message}; waiting ${delayMs}ms`
        )
        await sleepFn(delayMs)
        continue
      }

      throw error
    }
  }

  return lastExecution
}

async function executeWithAuthRecovery(
  account,
  body,
  stream,
  providerAudit,
  now,
  requestHeaders = null
) {
  let currentAccount = account
  if (!currentAccount?.id || !currentAccount?.accessToken) {
    currentAccount = (await kiroAccountService.getAccount(account.id)) || account
  }
  currentAccount = await discoverProfileArn(currentAccount).catch(() => currentAccount)
  let lastExecution = null
  let endpointIndex = 0
  let endpointConfig = getRuntimeEndpointConfigs(currentAccount)[endpointIndex]

  while (endpointConfig) {
    let authRecoveryRetries = 0

    for (;;) {
      const currentExecution = await executeRuntimeRequestWithRetries(
        currentAccount,
        body,
        stream,
        endpointConfig,
        requestHeaders,
        providerAudit,
        { endpointIndex }
      )
      const errorInfo = normalizeErrorData(currentExecution.response?.data)
      const suspendedMessage = trimString(errorInfo.parsed?.message) || trimString(errorInfo.text)

      if (isSuspendedResponse(currentExecution.response.status, errorInfo.text)) {
        const suspendedResult = await kiroAccountService
          .markAccountSuspended(currentAccount.id, suspendedMessage, { now })
          .catch((error) => {
            logger.debug(`Kiro suspended-account marking skipped: ${error.message}`)
            return null
          })
        providerAudit.suspendedCooldownReason = suspendedResult?.cooldownReason || null
        providerAudit.suspendedCooldownSeconds = suspendedResult?.cooldownSeconds ?? null
        providerAudit.suspendedRecoveryAt = suspendedResult?.recoveryAt || null
        return currentExecution
      }

      const shouldAttemptRefresh =
        authRecoveryRetries < KIRO_AUTH_RECOVERY_MAX_RETRIES &&
        (currentExecution.response.status === 401 ||
          isTokenLikeForbidden(currentExecution.response.status, errorInfo.text))

      if (shouldAttemptRefresh) {
        providerAudit.refreshAttempted = true
        providerAudit.authRecovery = true

        const refreshResult = await kiroAccountService.refreshAccountIfNeeded(currentAccount.id, {
          now,
          force: true
        })
        providerAudit.refreshSucceeded = Boolean(refreshResult?.refreshed)

        if (providerAudit.refreshSucceeded) {
          authRecoveryRetries += 1
          currentAccount =
            (await kiroAccountService.getAccount(currentAccount.id)) || currentAccount
          currentAccount = await discoverProfileArn(currentAccount).catch(() => currentAccount)
          continue
        }
      }

      if (currentExecution.response.status === 429) {
        await kiroAccountService
          .markAccountRateLimited(currentAccount.id, {
            now,
            attempt: Math.max(0, authRecoveryRetries)
          })
          .catch((error) => logger.debug(`Kiro rate-limit marking skipped: ${error.message}`))
      }

      if (!isFallbackableStatus(currentExecution.response.status)) {
        return currentExecution
      }

      lastExecution = currentExecution
      endpointIndex += 1
      endpointConfig = getRuntimeEndpointConfigs(currentAccount)[endpointIndex]
      break
    }

    if (providerAudit.refreshSucceeded) {
      currentAccount = (await kiroAccountService.getAccount(currentAccount.id)) || currentAccount
    }

    if (
      !endpointConfig &&
      lastExecution &&
      lastExecution.response &&
      isFallbackableStatus(lastExecution.response.status)
    ) {
      return lastExecution
    }
  }

  return lastExecution
}

function finalizeProviderAudit(providerAudit, summary, statusCode) {
  return {
    ...providerAudit,
    usageSource: summary?.usageSource || providerAudit.usageSource || 'local_estimate',
    contextUsagePercentage: summary?.contextUsagePercentage ?? null,
    metering: summary?.metering || providerAudit.metering || null,
    responseConversationState:
      summary?.responseConversationState || providerAudit.responseConversationState || null,
    statusCode
  }
}

async function handleNonStreamingWebSearch(
  req,
  res,
  account,
  providerAudit,
  query,
  now,
  requestBody
) {
  let round

  try {
    round = await executeWebSearchRound(
      account,
      requestBody,
      query,
      providerAudit,
      now,
      null,
      req?.headers
    )
  } catch (error) {
    return handleExecutionFailure(req, res, account.id, providerAudit, now, error)
  }

  if (round.execution.response.status < 200 || round.execution.response.status >= 300) {
    return handleUpstreamFailure(req, res, round.execution, providerAudit, now)
  }

  annotateWebSearchAudit(
    providerAudit,
    [query],
    [Array.isArray(round.searchResults?.results) ? round.searchResults.results.length : 0]
  )

  const { summary } = await summarizeExecution(round.execution, round.modifiedBody)
  const finalizedProviderAudit = finalizeProviderAudit(
    providerAudit,
    summary,
    round.execution.response.status
  )

  await recordUsage(
    req,
    round.execution.account.id,
    summary,
    finalizedProviderAudit,
    round.modifiedBody
  )
  await markAccountUsed(round.execution.account.id, now)
  await captureSuccessfulRequestDetail(
    req,
    round.execution.account.id,
    summary,
    finalizedProviderAudit,
    round.execution.response.status,
    round.modifiedBody
  )
  await recordConversationState(
    req,
    round.execution.account.id,
    round.modifiedBody,
    summary,
    finalizedProviderAudit,
    now
  )
  await recordRequestAudit(
    round.execution.account.id,
    'request_succeeded',
    buildRequestSuccessPayload(
      req,
      summary,
      finalizedProviderAudit,
      round.execution.response.status
    ),
    now
  )

  const response = kiroWebSearchService.injectSearchIndicatorsInResponse(
    buildMessageResponse(summary, requestBody?.model || DEFAULT_MODEL),
    [
      {
        toolUseId: round.toolUseId,
        query,
        results: round.searchResults
      }
    ]
  )

  return res.json(response)
}

async function handleStreamingWebSearch(req, res, account, providerAudit, query, now, requestBody) {
  ensureSseHeaders(res)
  writeSseEvent(res, kiroEventStreamParser.createMessageStartEvent({ requestBody }))

  let streamState = { nextIndex: 0, openIndex: null, openType: null }
  let currentAccount = account
  let currentBody = requestBody
  let currentQuery = query
  let currentToolUseId = createServerToolUseId()
  let finalRound = null
  let finalSummary = null
  const webSearchQueries = []
  const webSearchResultCounts = []

  try {
    for (let iteration = 0; iteration < MAX_WEB_SEARCH_ITERATIONS; iteration += 1) {
      const round = await executeWebSearchRound(
        currentAccount,
        currentBody,
        currentQuery,
        providerAudit,
        now,
        currentToolUseId,
        req?.headers
      )

      if (round.execution.response.status < 200 || round.execution.response.status >= 300) {
        return handleUpstreamFailure(req, res, round.execution, providerAudit, now)
      }

      const { nextIndex: nextIndicatorIndex, events: indicatorEventList } =
        kiroEventStreamParser.buildContentEvents(
          kiroWebSearchService.buildIndicatorBlocks({
            toolUseId: round.toolUseId,
            query: currentQuery,
            results: round.searchResults
          }),
          streamState.nextIndex
        )
      streamState = {
        ...closeStreamingTextBlock(res, streamState),
        nextIndex: nextIndicatorIndex
      }
      writeSseEvents(res, indicatorEventList)

      webSearchQueries.push(currentQuery)
      webSearchResultCounts.push(
        Array.isArray(round.searchResults?.results) ? round.searchResults.results.length : 0
      )

      const { summary } = await summarizeExecution(round.execution, round.modifiedBody)
      const pendingWebSearch = extractPendingWebSearch(summary)
      const visibleBlocks = pendingWebSearch ? summary.blocks.slice(0, -1) : summary.blocks

      if (visibleBlocks.length > 0) {
        streamState = writeStreamingBlocks(res, visibleBlocks, streamState)
      }

      currentAccount = round.execution.account
      currentBody = round.modifiedBody
      finalRound = round
      finalSummary = summary

      if (pendingWebSearch && iteration + 1 < MAX_WEB_SEARCH_ITERATIONS) {
        currentQuery = pendingWebSearch.query
        currentToolUseId = pendingWebSearch.toolUseId
        continue
      }

      break
    }

    annotateWebSearchAudit(providerAudit, webSearchQueries, webSearchResultCounts)

    const finalizedProviderAudit = finalizeProviderAudit(
      providerAudit,
      finalSummary,
      finalRound?.execution?.response?.status || 200
    )
    streamState = closeStreamingTextBlock(res, streamState)
    writeSseEvent(res, buildStreamingMessageDelta(finalSummary))
    writeSseEvent(res, {
      event: 'message_stop',
      data: { type: 'message_stop' }
    })
    res.end()

    await recordUsage(
      req,
      finalRound.execution.account.id,
      finalSummary,
      finalizedProviderAudit,
      finalRound.modifiedBody
    )
    await markAccountUsed(finalRound.execution.account.id, now)
    await captureSuccessfulRequestDetail(
      req,
      finalRound.execution.account.id,
      finalSummary,
      finalizedProviderAudit,
      finalRound.execution.response.status,
      finalRound.modifiedBody
    )
    await recordConversationState(
      req,
      finalRound.execution.account.id,
      finalRound.modifiedBody,
      finalSummary,
      finalizedProviderAudit,
      now
    )
    await recordRequestAudit(
      finalRound.execution.account.id,
      'request_succeeded',
      buildRequestSuccessPayload(
        req,
        finalSummary,
        finalizedProviderAudit,
        finalRound.execution.response.status
      ),
      now
    )
  } catch (error) {
    const failure = classifyExecutionFailure(error)
    logger.error('Kiro streaming web_search relay failed:', error.message)
    if (!res.writableEnded) {
      writeSseEvent(res, {
        event: 'error',
        data: createApiErrorPayload(
          failure.statusCode,
          failure.message,
          'Kiro web_search stream failed'
        )
      })
      res.end()
    }

    try {
      if (failure.statusCode >= 500) {
        await upstreamErrorHelper.markTempUnavailable(currentAccount.id, 'kiro', failure.statusCode)
      }
    } catch (markError) {
      logger.debug(`Kiro stream failure marking skipped: ${markError.message}`)
    }

    await recordRequestAudit(
      currentAccount.id,
      'request_failed',
      buildRequestFailurePayload(req, providerAudit, failure.statusCode, failure.message),
      now
    )
    await captureFailedRequestDetail(
      req,
      currentAccount.id,
      providerAudit,
      failure.statusCode,
      failure.message
    )
  }
}

async function handleWebSearch(req, res, webSearch, account, providerAudit, now, requestBody) {
  if (requestBody?.stream) {
    return handleStreamingWebSearch(
      req,
      res,
      account,
      providerAudit,
      webSearch.query,
      now,
      requestBody
    )
  }

  return handleNonStreamingWebSearch(
    req,
    res,
    account,
    providerAudit,
    webSearch.query,
    now,
    requestBody
  )
}

async function handleNonStreamingSuccess(req, res, execution, providerAudit, now, requestBody) {
  const { summary: rawSummary } = await summarizeExecution(execution, requestBody)
  const summary = normalizeSummaryForTokenOnlyBilling(rawSummary, requestBody)
  const finalizedProviderAudit = finalizeProviderAudit(
    providerAudit,
    summary,
    execution.response.status
  )

  await recordUsage(req, execution.account.id, summary, finalizedProviderAudit, requestBody)
  await markAccountUsed(execution.account.id, now)
  await captureSuccessfulRequestDetail(
    req,
    execution.account.id,
    summary,
    finalizedProviderAudit,
    execution.response.status,
    requestBody
  )
  await recordConversationState(
    req,
    execution.account.id,
    requestBody,
    summary,
    finalizedProviderAudit,
    now
  )
  await recordRequestAudit(
    execution.account.id,
    'request_succeeded',
    buildRequestSuccessPayload(req, summary, finalizedProviderAudit, execution.response.status),
    now
  )

  return res.json(buildMessageResponse(summary, requestBody?.model || DEFAULT_MODEL))
}

async function handleStreamingSuccess(req, res, execution, providerAudit, now, requestBody) {
  ensureSseHeaders(res)
  writeSseEvent(res, kiroEventStreamParser.createMessageStartEvent({ requestBody }))

  let remainder = Buffer.alloc(0)
  let streamState = { nextIndex: 0, openIndex: null, openType: null }
  const summaryState = kiroEventStreamParser.createSummaryState({ requestBody })
  let pingState = { lastReportedOutputTokens: 0 }

  try {
    for await (const chunk of iterateResponseStreamWithTimeout(execution.response.data)) {
      const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const { remainder: nextRemainder, frames } = kiroEventStreamParser.decodeEventStream(
        remainder.length > 0 ? Buffer.concat([remainder, bufferChunk]) : bufferChunk
      )
      remainder = nextRemainder

      for (const frame of frames) {
        const emittedBlocks = kiroEventStreamParser.applyFrame(summaryState, frame)
        if (emittedBlocks.length > 0) {
          streamState = writeStreamingBlocks(res, emittedBlocks, streamState)
        }
        pingState = maybeWriteStreamingPingEvent(res, summaryState, pingState)
      }
    }

    const blockCountBeforeFinalize = summaryState.blocks.length
    const rawSummary = kiroEventStreamParser.finalizeSummaryState(summaryState)
    const summary = normalizeSummaryForTokenOnlyBilling(rawSummary, requestBody)
    const trailingBlocks = summary.blocks.slice(blockCountBeforeFinalize)
    if (trailingBlocks.length > 0) {
      streamState = writeStreamingBlocks(res, trailingBlocks, streamState)
    }

    const finalizedProviderAudit = finalizeProviderAudit(
      providerAudit,
      summary,
      execution.response.status
    )
    streamState = closeStreamingTextBlock(res, streamState)
    writeSseEvent(res, buildStreamingMessageDelta(summary))
    writeSseEvent(res, {
      event: 'message_stop',
      data: { type: 'message_stop' }
    })
    res.end()

    await recordUsage(req, execution.account.id, summary, finalizedProviderAudit, requestBody)
    await markAccountUsed(execution.account.id, now)
    await captureSuccessfulRequestDetail(
      req,
      execution.account.id,
      summary,
      finalizedProviderAudit,
      execution.response.status,
      requestBody
    )
    await recordConversationState(
      req,
      execution.account.id,
      requestBody,
      summary,
      finalizedProviderAudit,
      now
    )
    await recordRequestAudit(
      execution.account.id,
      'request_succeeded',
      buildRequestSuccessPayload(req, summary, finalizedProviderAudit, execution.response.status),
      now
    )
  } catch (error) {
    const failure = classifyExecutionFailure(error)
    logger.error('Kiro streaming relay failed:', error.message)
    if (!res.writableEnded) {
      writeSseEvent(res, {
        event: 'error',
        data: createApiErrorPayload(failure.statusCode, failure.message, 'Kiro stream failed')
      })
      res.end()
    }

    try {
      if (failure.statusCode >= 500) {
        await upstreamErrorHelper.markTempUnavailable(
          execution.account.id,
          'kiro',
          failure.statusCode
        )
      }
    } catch (markError) {
      logger.debug(`Kiro stream failure marking skipped: ${markError.message}`)
    }
    await recordRequestAudit(
      execution.account.id,
      'request_failed',
      buildRequestFailurePayload(req, providerAudit, failure.statusCode, failure.message),
      now
    )
    await captureFailedRequestDetail(
      req,
      execution.account.id,
      providerAudit,
      failure.statusCode,
      failure.message
    )
  }
}

async function handleUpstreamFailure(req, res, execution, providerAudit, now) {
  const statusCode = execution.response?.status || 502
  const errorPayload = createApiErrorPayload(statusCode, execution.response?.data)
  const errorText = normalizeErrorData(execution.response?.data).text
  const failureMessage = errorText || errorPayload.error?.message || 'Kiro upstream request failed'

  await markRuntimeFailure(
    execution.account.id,
    statusCode,
    execution.endpoint,
    execution.response?.data
  )
  await recordRequestAudit(
    execution.account.id,
    'request_failed',
    buildRequestFailurePayload(req, providerAudit, statusCode, failureMessage),
    now
  )
  await captureFailedRequestDetail(
    req,
    execution.account.id,
    providerAudit,
    statusCode,
    failureMessage
  )

  if (req?.body?.stream && res.headersSent) {
    writeSseEvent(res, { event: 'error', data: errorPayload })
    return res.end()
  }

  return res.status(statusCode).json(errorPayload)
}

async function handleMessages(req, res, options = {}) {
  const body = req.body || {}
  const now = Date.now()
  const webSearch = await kiroWebSearchService.maybeHandle(req)
  const preparedRequest = await prepareConversationRequestBody(body, req?.apiKey?.id)
  const requestBody = preparedRequest.body || body
  const providerAudit = buildProviderAudit()

  let selected
  try {
    selected = await selectAccount(now, options)
  } catch (error) {
    const statusCode = error.statusCode || 503
    const explicitAccountId = trimString(options.accountId) || null

    if (error?.providerAudit && typeof error.providerAudit === 'object') {
      Object.assign(providerAudit, error.providerAudit)
    }

    await recordRequestAudit(
      explicitAccountId,
      'request_failed',
      buildRequestFailurePayload(req, providerAudit, statusCode, error.message),
      now
    )
    await captureFailedRequestDetail(
      req,
      explicitAccountId,
      providerAudit,
      statusCode,
      error.message
    )

    return res.status(statusCode).json(createApiErrorPayload(statusCode, error.message))
  }

  try {
    const admission = await kiroRuntimeAdmissionService.waitForTurn(selected.account.id)
    providerAudit.admissionWaitMs = admission?.waitedMs ?? 0
    providerAudit.admissionDailyRequests = admission?.dailyRequests ?? null
  } catch (error) {
    return handleExecutionFailure(req, res, selected.account.id, providerAudit, now, error)
  }

  if (webSearch.intercepted && webSearch.query) {
    return handleWebSearch(req, res, webSearch, selected.account, providerAudit, now, requestBody)
  }

  let execution
  try {
    execution = await executeWithAuthRecovery(
      selected.account,
      requestBody,
      requestBody.stream === true,
      providerAudit,
      now,
      req?.headers
    )
  } catch (error) {
    return handleExecutionFailure(req, res, selected.account.id, providerAudit, now, error)
  }

  if (execution.response.status < 200 || execution.response.status >= 300) {
    return handleUpstreamFailure(req, res, execution, providerAudit, now)
  }

  if (requestBody.stream === true) {
    return handleStreamingSuccess(req, res, execution, providerAudit, now, requestBody)
  }

  return handleNonStreamingSuccess(req, res, execution, providerAudit, now, requestBody)
}

async function countTokens(req, res, _options = {}) {
  const preparedRequest = await prepareConversationRequestBody(req?.body || {}, req?.apiKey?.id)
  const inputTokens = kiroPayloadBuilder.countTokens(preparedRequest.body)

  return res.json({
    input_tokens: inputTokens,
    count: inputTokens
  })
}

async function listModels(_req, res, _options = {}) {
  const models = kiroPayloadBuilder.buildModelObjects()

  return res.json({
    data: models,
    first_id: models[0]?.id || null,
    has_more: false,
    last_id: models[models.length - 1]?.id || null
  })
}

module.exports = {
  handleMessages,
  countTokens,
  listModels,
  handleModels: listModels,
  handleCountTokens: countTokens
}
