const crypto = require('crypto')

const redis = require('../../models/redis')
const logger = require('../../utils/logger')
const kiroAccountService = require('./kiroAccountService')
const kiroOidcClient = require('./kiroOidcClient')

const LOGIN_SESSION_TTL_SECONDS = 900
const DEFAULT_OIDC_REGION = 'us-east-1'
const BUILDER_ID_AUTH_CODE_SCOPES =
  'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations'
const IDC_AUTH_CODE_SCOPES =
  'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations,codewhisperer:transformations,codewhisperer:taskassist'

function createHttpError(message, statusCode = 400) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function parseTimestamp(value) {
  if (!value) {
    return null
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function normalizeStoredStatus(value, fallback = 'pending') {
  const normalized = trimString(value).toLowerCase()
  return normalized || fallback
}

function normalizeAuthenticationMethod(value) {
  const normalized = trimString(value).toLowerCase()
  if (normalized === 'builder-id' || normalized === 'builder_id') {
    return 'builder_id'
  }
  if (normalized === 'idc') {
    return 'idc'
  }
  return normalized || 'manual'
}

function isStoredSessionMissing(session) {
  return !session || typeof session !== 'object' || !trimString(session.sessionId)
}

function isSessionExpired(session, now = Date.now()) {
  const expiresAt = parseTimestamp(session?.expiresAt)
  return expiresAt !== null && expiresAt <= now
}

function buildAuthUrl(sessionId, mode) {
  void sessionId
  void mode
  return ''
}

function buildVerificationUrl(sessionId, mode) {
  void sessionId
  void mode
  return ''
}

function createOpaqueString(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url')
}

function createPkcePair() {
  const codeVerifier = createOpaqueString(32)
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

function resolveLoopbackCallbackBaseUrl(value) {
  const normalized = trimString(
    value || process.env.KIRO_OAUTH_BASE_URL || process.env.PUBLIC_BASE_URL
  )
  if (!normalized) {
    return 'http://127.0.0.1:3000'
  }

  try {
    const parsed = new URL(normalized)
    const explicitPort = trimString(parsed.port)
    if (explicitPort) {
      return `http://127.0.0.1:${explicitPort}`
    }

    if (parsed.protocol === 'http:') {
      return 'http://127.0.0.1:80'
    }

    if (parsed.protocol === 'https:') {
      return 'http://127.0.0.1:443'
    }
  } catch {
    // Fall through to the default loopback callback base URL.
  }

  return 'http://127.0.0.1:3000'
}

function buildAuthCodeRedirectUri(publicBaseUrl) {
  const resolvedBaseUrl = resolveLoopbackCallbackBaseUrl(publicBaseUrl)
  return `${resolvedBaseUrl}/oauth/callback`
}

function buildState(sessionId) {
  return `${sessionId}:${createOpaqueString(16)}`
}

function extractSessionIdFromState(state) {
  const normalized = trimString(state)
  if (!normalized) {
    return ''
  }

  const separatorIndex = normalized.indexOf(':')
  if (separatorIndex <= 0) {
    return ''
  }

  return normalized.slice(0, separatorIndex)
}

function computeTokenExpiresAt(expiresIn, now = Date.now()) {
  const expiresInSeconds = Number(expiresIn)
  if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
    return ''
  }

  return new Date(now + expiresInSeconds * 1000).toISOString()
}

function toPublicLoginSession(session, overrides = {}) {
  const payload = {
    sessionId: overrides.sessionId || session?.sessionId || '',
    status: normalizeStoredStatus(overrides.status || session?.status)
  }

  const merged = {
    ...(session || {}),
    ...overrides,
    sessionId: payload.sessionId,
    status: payload.status
  }

  const optionalFields = [
    'method',
    'mode',
    'name',
    'description',
    'accountType',
    'groupId',
    'groupIds',
    'startUrl',
    'region',
    'authUrl',
    'verificationUrl',
    'verificationUri',
    'verificationUriComplete',
    'userCode',
    'intervalSeconds',
    'lastPollAt',
    'lastPollStatus',
    'nextPollAt',
    'createdAt',
    'completedAt',
    'expiresAt',
    'accountId',
    'error',
    'tokenExpiresAt'
  ]

  for (const field of optionalFields) {
    if (merged[field] !== undefined) {
      if (field === 'intervalSeconds') {
        payload[field] = normalizePollIntervalSeconds(merged[field])
        continue
      }

      payload[field] = merged[field]
    }
  }

  return payload
}

function resolveUpdatedSession(storedSession, updatedSession, overrides = {}) {
  if (
    updatedSession &&
    typeof updatedSession === 'object' &&
    typeof updatedSession.sessionId === 'string' &&
    updatedSession.sessionId.trim() !== ''
  ) {
    return updatedSession
  }

  return {
    ...(storedSession || {}),
    ...overrides
  }
}

function normalizePollIntervalSeconds(value) {
  const fallback = Number(kiroOidcClient.DEFAULT_DEVICE_POLL_SECONDS) || 5
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback
  }

  return Math.max(fallback, Math.trunc(parsed))
}

function computeNextPollAt(now, intervalSeconds) {
  return new Date(now + normalizePollIntervalSeconds(intervalSeconds) * 1000).toISOString()
}

function buildPendingSession({
  method,
  mode,
  name,
  startUrl,
  region,
  now = Date.now(),
  sessionId
}) {
  const resolvedSessionId = sessionId || `kiro_sess_${now}`

  return {
    sessionId: resolvedSessionId,
    status: 'pending',
    method: trimString(method),
    mode: trimString(mode),
    name: trimString(name),
    startUrl: trimString(startUrl),
    region: trimString(region),
    authUrl: buildAuthUrl(resolvedSessionId, mode),
    verificationUrl: buildVerificationUrl(resolvedSessionId, mode),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LOGIN_SESSION_TTL_SECONDS * 1000).toISOString(),
    accountId: '',
    error: ''
  }
}

async function findAvailableSessionId(baseSessionId, loadSession) {
  let attempt = 0
  let candidate = baseSessionId

  while (attempt < 100) {
    const existingSession = await loadSession(candidate)
    if (isStoredSessionMissing(existingSession)) {
      return candidate
    }

    attempt += 1
    candidate = `${baseSessionId}_${attempt}`
  }

  return `${baseSessionId}_${Date.now()}`
}

async function createAuthCodeSession(
  payload = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    persistSession = (...args) => redis.setKiroLoginSession(...args)
  } = {}
) {
  const sessionId = await findAvailableSessionId(`kiro_sess_${now}`, loadSession)
  const method = normalizeAuthenticationMethod(payload.method)
  const region = trimString(payload.region) || DEFAULT_OIDC_REGION
  const startUrl =
    method === 'builder_id' ? kiroOidcClient.BUILDER_ID_START_URL : trimString(payload.startUrl)
  const issuerUrl = startUrl || kiroOidcClient.BUILDER_ID_START_URL
  const redirectUri = buildAuthCodeRedirectUri(payload.publicBaseUrl)
  const state = buildState(sessionId)
  const { codeVerifier, codeChallenge } = createPkcePair()
  const registration = await kiroOidcClient.registerAuthCodeClient({
    region,
    redirectUri,
    issuerUrl
  })
  const authUrl = kiroOidcClient.buildAuthorizationUrl({
    region,
    clientId: trimString(registration?.clientId),
    redirectUri,
    scopes: method === 'idc' ? IDC_AUTH_CODE_SCOPES : BUILDER_ID_AUTH_CODE_SCOPES,
    state,
    codeChallenge
  })

  const session = {
    sessionId,
    status: 'pending',
    method,
    mode: 'auth_code',
    name: trimString(payload.name),
    description: trimString(payload.description),
    accountType: trimString(payload.accountType) || 'shared',
    groupId: trimString(payload.groupId),
    groupIds: Array.isArray(payload.groupIds) ? payload.groupIds : [],
    startUrl: issuerUrl,
    region,
    authUrl,
    verificationUrl: '',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LOGIN_SESSION_TTL_SECONDS * 1000).toISOString(),
    accountId: '',
    error: '',
    state,
    codeVerifier,
    codeChallenge,
    redirectUri,
    issuerUrl,
    clientId: trimString(registration?.clientId),
    clientSecret: trimString(registration?.clientSecret),
    clientSecretExpiresAt: registration?.clientSecretExpiresAt || '',
    clientIdIssuedAt: registration?.clientIdIssuedAt || '',
    proxy: payload.proxy || null
  }

  await persistSession(sessionId, session, LOGIN_SESSION_TTL_SECONDS)
  return toPublicLoginSession(session)
}

async function createDeviceCodeSession(
  payload = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    persistSession = (...args) => redis.setKiroLoginSession(...args)
  } = {}
) {
  const sessionId = await findAvailableSessionId(`kiro_sess_${now}`, loadSession)
  const method = normalizeAuthenticationMethod(payload.method)
  const region = trimString(payload.region) || DEFAULT_OIDC_REGION
  const startUrl =
    method === 'builder_id' ? kiroOidcClient.BUILDER_ID_START_URL : trimString(payload.startUrl)

  if (!['builder_id', 'idc'].includes(method)) {
    throw createHttpError(
      'Kiro device-code login is only supported for Builder ID and IDC authentication'
    )
  }

  if (method === 'idc' && !startUrl) {
    throw createHttpError('startUrl is required for IDC device-code login')
  }

  const registration = await kiroOidcClient.registerDeviceClient({ region })
  const authorization = await kiroOidcClient.startDeviceAuthorization({
    region,
    clientId: trimString(registration?.clientId),
    clientSecret: trimString(registration?.clientSecret),
    startUrl
  })
  const intervalSeconds = normalizePollIntervalSeconds(authorization?.interval)
  const sessionExpirySeconds = Number(authorization?.expiresIn)
  const authUrl =
    trimString(authorization?.verificationUriComplete) || trimString(authorization?.verificationUri)
  const verificationUri = trimString(authorization?.verificationUri)

  const session = {
    sessionId,
    status: 'pending',
    method,
    mode: 'device_code',
    name: trimString(payload.name),
    description: trimString(payload.description),
    accountType: trimString(payload.accountType) || 'shared',
    groupId: trimString(payload.groupId),
    groupIds: Array.isArray(payload.groupIds) ? payload.groupIds : [],
    startUrl,
    region,
    authUrl,
    verificationUrl: verificationUri,
    verificationUri,
    verificationUriComplete: authUrl,
    userCode: trimString(authorization?.userCode),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(
      now +
        (Number.isFinite(sessionExpirySeconds) && sessionExpirySeconds > 0
          ? sessionExpirySeconds
          : LOGIN_SESSION_TTL_SECONDS) *
          1000
    ).toISOString(),
    accountId: '',
    error: '',
    deviceCode: trimString(authorization?.deviceCode),
    clientId: trimString(registration?.clientId),
    clientSecret: trimString(registration?.clientSecret),
    clientSecretExpiresAt: registration?.clientSecretExpiresAt || '',
    clientIdIssuedAt: registration?.clientIdIssuedAt || '',
    intervalSeconds,
    lastPollAt: '',
    lastPollStatus: '',
    nextPollAt: computeNextPollAt(now, intervalSeconds),
    proxy: payload.proxy || null
  }

  await persistSession(sessionId, session, LOGIN_SESSION_TTL_SECONDS)
  return toPublicLoginSession(session)
}

async function startLoginSession(
  payload = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    persistSession = (...args) => redis.setKiroLoginSession(...args)
  } = {}
) {
  const mode = trimString(payload.mode).toLowerCase()
  if (mode === 'auth_code') {
    return createAuthCodeSession(payload, { now, loadSession, persistSession })
  }

  if (mode === 'device_code') {
    return createDeviceCodeSession(payload, { now, loadSession, persistSession })
  }

  throw createHttpError(`Unsupported Kiro login mode: ${mode || 'unknown'}`)
}

async function finalizeDeviceCodeSessionSuccess(
  storedSession,
  {
    now = Date.now(),
    resolvedSessionId,
    tokenData = {},
    updateSession = (...args) => redis.updateKiroLoginSession(...args),
    upsertFromAuthSession = (...args) => kiroAccountService.upsertFromAuthSession(...args),
    recordAuditEvent = async (...args) => {
      if (typeof kiroAccountService.recordAuditEvent === 'function') {
        return kiroAccountService.recordAuditEvent(...args)
      }
      return undefined
    }
  } = {}
) {
  const tokenExpiresAt = computeTokenExpiresAt(tokenData?.expiresIn || tokenData?.expires_in, now)
  const enrichment = {}

  if (typeof kiroOidcClient.fetchUserEmail === 'function') {
    try {
      enrichment.ownerEmail =
        (await kiroOidcClient.fetchUserEmail({
          accessToken: tokenData?.accessToken || tokenData?.access_token || '',
          clientId: trimString(storedSession.clientId),
          refreshToken: tokenData?.refreshToken || tokenData?.refresh_token || '',
          region: trimString(storedSession.region) || DEFAULT_OIDC_REGION
        })) || ''
    } catch (error) {
      logger.warn(
        'Failed to enrich Kiro device-code session with owner email:',
        error.message || error
      )
    }
  }

  if (
    normalizeAuthenticationMethod(storedSession.method) === 'idc' &&
    typeof kiroOidcClient.fetchProfileArn === 'function'
  ) {
    try {
      enrichment.profileArn =
        (await kiroOidcClient.fetchProfileArn({
          accessToken: tokenData?.accessToken || tokenData?.access_token || '',
          clientId: trimString(storedSession.clientId),
          refreshToken: tokenData?.refreshToken || tokenData?.refresh_token || '',
          region: trimString(storedSession.region) || DEFAULT_OIDC_REGION
        })) || ''
    } catch (error) {
      logger.warn(
        'Failed to enrich Kiro device-code session with profile ARN:',
        error.message || error
      )
    }
  }

  const account = await upsertFromAuthSession({
    accountId: trimString(storedSession.accountId),
    name: trimString(storedSession.name),
    description: trimString(storedSession.description),
    accountType: trimString(storedSession.accountType) || 'shared',
    groupId: trimString(storedSession.groupId),
    groupIds: Array.isArray(storedSession.groupIds) ? storedSession.groupIds : [],
    authenticationMethod: normalizeAuthenticationMethod(storedSession.method),
    method: normalizeAuthenticationMethod(storedSession.method),
    status: 'active',
    schedulable: 'true',
    accessToken: trimString(tokenData?.accessToken || tokenData?.access_token),
    refreshToken: trimString(tokenData?.refreshToken || tokenData?.refresh_token),
    tokenExpiresAt,
    clientId: trimString(storedSession.clientId),
    clientSecret: trimString(storedSession.clientSecret),
    region: trimString(storedSession.region),
    startUrl: trimString(storedSession.startUrl),
    ...enrichment
  })

  const accountId = trimString(account?.id || account?.accountId || storedSession.accountId)
  if (!accountId) {
    throw createHttpError('device-code completion did not produce an accountId', 500)
  }

  const completedAt = new Date(now).toISOString()
  const completedSession = resolveUpdatedSession(
    storedSession,
    await updateSession(resolvedSessionId, {
      status: 'completed',
      accountId,
      completedAt,
      tokenExpiresAt,
      error: '',
      lastPollStatus: 'success',
      lastPollAt: completedAt,
      nextPollAt: '',
      clientSecret: ''
    }).catch(() => null),
    {
      status: 'completed',
      accountId,
      completedAt,
      tokenExpiresAt,
      error: '',
      lastPollStatus: 'success',
      lastPollAt: completedAt,
      nextPollAt: '',
      clientSecret: ''
    }
  )

  await recordAuditEvent(accountId, 'login_session_created', {
    sessionId: resolvedSessionId,
    method: storedSession.method,
    mode: storedSession.mode,
    sessionCreatedAt: storedSession.createdAt || ''
  })
  await recordAuditEvent(accountId, 'login_session_completed', {
    sessionId: resolvedSessionId,
    method: storedSession.method,
    mode: storedSession.mode,
    resultStatus: 'active'
  })

  return toPublicLoginSession(completedSession)
}

async function getLoginSessionStatus(
  sessionId,
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    updateSession = (...args) => redis.updateKiroLoginSession(...args),
    upsertFromAuthSession = (...args) => kiroAccountService.upsertFromAuthSession(...args),
    recordAuditEvent = async (...args) => {
      if (typeof kiroAccountService.recordAuditEvent === 'function') {
        return kiroAccountService.recordAuditEvent(...args)
      }
      return undefined
    }
  } = {}
) {
  const resolvedSessionId = trimString(sessionId)
  const storedSession = await loadSession(resolvedSessionId)
  if (isStoredSessionMissing(storedSession)) {
    return { sessionId: resolvedSessionId, status: 'expired' }
  }

  if (isSessionExpired(storedSession, now)) {
    try {
      await updateSession(resolvedSessionId, { status: 'expired' })
    } catch (error) {
      logger.warn('Failed to persist Kiro login-session expiry state:', error.message || error)
    }

    return toPublicLoginSession(storedSession, { status: 'expired' })
  }

  const currentStatus = normalizeStoredStatus(storedSession.status)
  if (
    currentStatus !== 'pending' ||
    trimString(storedSession.mode).toLowerCase() !== 'device_code'
  ) {
    return toPublicLoginSession(storedSession)
  }

  const nextPollAt = parseTimestamp(storedSession.nextPollAt)
  if (nextPollAt !== null && nextPollAt > now) {
    return toPublicLoginSession(storedSession)
  }

  try {
    const pollResult = await kiroOidcClient.exchangeDeviceCode({
      region: trimString(storedSession.region) || DEFAULT_OIDC_REGION,
      clientId: trimString(storedSession.clientId),
      clientSecret: trimString(storedSession.clientSecret),
      deviceCode: trimString(storedSession.deviceCode)
    })

    if (pollResult?.status === 'authorization_pending') {
      const lastPollAt = new Date(now).toISOString()
      const pendingSession = resolveUpdatedSession(
        storedSession,
        await updateSession(resolvedSessionId, {
          status: 'pending',
          error: '',
          lastPollStatus: 'authorization_pending',
          lastPollAt,
          nextPollAt: computeNextPollAt(now, storedSession.intervalSeconds)
        }).catch(() => null),
        {
          status: 'pending',
          error: '',
          lastPollStatus: 'authorization_pending',
          lastPollAt,
          nextPollAt: computeNextPollAt(now, storedSession.intervalSeconds)
        }
      )
      return toPublicLoginSession(pendingSession)
    }

    if (pollResult?.status === 'slow_down') {
      const nextIntervalSeconds =
        normalizePollIntervalSeconds(storedSession.intervalSeconds) +
        (Number(kiroOidcClient.DEFAULT_DEVICE_POLL_SECONDS) || 5)
      const lastPollAt = new Date(now).toISOString()
      const pendingSession = resolveUpdatedSession(
        storedSession,
        await updateSession(resolvedSessionId, {
          status: 'pending',
          error: '',
          intervalSeconds: nextIntervalSeconds,
          lastPollStatus: 'slow_down',
          lastPollAt,
          nextPollAt: computeNextPollAt(now, nextIntervalSeconds)
        }).catch(() => null),
        {
          status: 'pending',
          error: '',
          intervalSeconds: nextIntervalSeconds,
          lastPollStatus: 'slow_down',
          lastPollAt,
          nextPollAt: computeNextPollAt(now, nextIntervalSeconds)
        }
      )
      return toPublicLoginSession(pendingSession)
    }

    if (pollResult?.status === 'success') {
      return finalizeDeviceCodeSessionSuccess(storedSession, {
        now,
        resolvedSessionId,
        tokenData: pollResult?.data || {},
        updateSession,
        upsertFromAuthSession,
        recordAuditEvent
      })
    }

    return toPublicLoginSession(storedSession)
  } catch (error) {
    const message = error?.message || 'Kiro device-code polling failed'
    const failedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(resolvedSessionId, {
        status: 'failed',
        error: message,
        lastPollStatus: 'failed',
        lastPollAt: new Date(now).toISOString(),
        nextPollAt: '',
        clientSecret: ''
      }).catch(() => null),
      {
        status: 'failed',
        error: message,
        lastPollStatus: 'failed',
        lastPollAt: new Date(now).toISOString(),
        nextPollAt: '',
        clientSecret: ''
      }
    )
    return toPublicLoginSession(failedSession)
  }
}

async function importCredentials(
  payload = {},
  {
    now = Date.now(),
    createImportedAccount = (...args) => kiroAccountService.createImportedAccount(...args)
  } = {}
) {
  if (trimString(payload.method).toLowerCase() === 'manual' && !trimString(payload.refreshToken)) {
    throw createHttpError('refreshToken is required')
  }

  return createImportedAccount(payload, { now })
}

function buildFailedSessionUpdates(errorMessage) {
  return {
    status: 'failed',
    error: errorMessage,
    state: '',
    codeVerifier: '',
    codeChallenge: '',
    clientSecret: ''
  }
}

async function completeLoginSession(
  { sessionId, query = {} } = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    updateSession = (...args) => redis.updateKiroLoginSession(...args),
    upsertFromAuthSession = (...args) => kiroAccountService.upsertFromAuthSession(...args),
    recordAuditEvent = async (...args) => {
      if (typeof kiroAccountService.recordAuditEvent === 'function') {
        return kiroAccountService.recordAuditEvent(...args)
      }
      return undefined
    }
  } = {}
) {
  const callbackState = trimString(query.state)
  const resolvedSessionId = trimString(sessionId) || extractSessionIdFromState(callbackState)

  if (!resolvedSessionId) {
    throw createHttpError('sessionId or state is required')
  }

  const storedSession = await loadSession(resolvedSessionId)
  if (isStoredSessionMissing(storedSession)) {
    return { sessionId: resolvedSessionId, status: 'expired' }
  }

  if (isSessionExpired(storedSession, now)) {
    try {
      await updateSession(resolvedSessionId, { status: 'expired' })
    } catch (error) {
      logger.warn('Failed to persist expired Kiro login session:', error.message || error)
    }

    return toPublicLoginSession(storedSession, { status: 'expired' })
  }

  const currentStatus = normalizeStoredStatus(storedSession.status)
  if (currentStatus === 'completed' || currentStatus === 'failed') {
    return toPublicLoginSession(storedSession)
  }

  const callbackError = trimString(query.error_description) || trimString(query.error)
  if (callbackError) {
    const failedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(resolvedSessionId, buildFailedSessionUpdates(callbackError)).catch(
        () => null
      ),
      buildFailedSessionUpdates(callbackError)
    )
    return toPublicLoginSession(failedSession)
  }

  if (
    trimString(storedSession.mode).toLowerCase() === 'auth_code' &&
    trimString(storedSession.state) !== callbackState
  ) {
    const failedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(resolvedSessionId, buildFailedSessionUpdates('state mismatch')).catch(
        () => null
      ),
      buildFailedSessionUpdates('state mismatch')
    )
    return toPublicLoginSession(failedSession)
  }

  const code = trimString(query.code || query.authorizationCode)
  if (!code) {
    throw createHttpError('authorization code is required')
  }

  try {
    const tokenData = await kiroOidcClient.exchangeAuthCode({
      region: trimString(storedSession.region) || DEFAULT_OIDC_REGION,
      clientId: trimString(storedSession.clientId),
      clientSecret: trimString(storedSession.clientSecret),
      code,
      codeVerifier: trimString(storedSession.codeVerifier),
      redirectUri: trimString(storedSession.redirectUri)
    })
    const tokenExpiresAt = computeTokenExpiresAt(tokenData?.expiresIn || tokenData?.expires_in, now)
    const enrichment = {}

    if (typeof kiroOidcClient.fetchUserEmail === 'function') {
      try {
        enrichment.ownerEmail =
          (await kiroOidcClient.fetchUserEmail({
            accessToken: tokenData?.accessToken || tokenData?.access_token || '',
            clientId: trimString(storedSession.clientId),
            refreshToken: tokenData?.refreshToken || tokenData?.refresh_token || '',
            region: trimString(storedSession.region) || DEFAULT_OIDC_REGION
          })) || ''
      } catch (error) {
        logger.warn(
          'Failed to enrich Kiro auth-code session with owner email:',
          error.message || error
        )
      }
    }

    if (
      normalizeAuthenticationMethod(storedSession.method) === 'idc' &&
      typeof kiroOidcClient.fetchProfileArn === 'function'
    ) {
      try {
        enrichment.profileArn =
          (await kiroOidcClient.fetchProfileArn({
            accessToken: tokenData?.accessToken || tokenData?.access_token || '',
            clientId: trimString(storedSession.clientId),
            refreshToken: tokenData?.refreshToken || tokenData?.refresh_token || '',
            region: trimString(storedSession.region) || DEFAULT_OIDC_REGION
          })) || ''
      } catch (error) {
        logger.warn(
          'Failed to enrich Kiro auth-code session with profile ARN:',
          error.message || error
        )
      }
    }

    const account = await upsertFromAuthSession({
      accountId: trimString(storedSession.accountId),
      name: trimString(storedSession.name),
      accountType: trimString(storedSession.accountType) || 'shared',
      authenticationMethod: normalizeAuthenticationMethod(storedSession.method),
      method: normalizeAuthenticationMethod(storedSession.method),
      status: 'active',
      schedulable: 'true',
      accessToken: trimString(tokenData?.accessToken || tokenData?.access_token),
      refreshToken: trimString(tokenData?.refreshToken || tokenData?.refresh_token),
      tokenExpiresAt,
      clientId: trimString(storedSession.clientId),
      clientSecret: trimString(storedSession.clientSecret),
      region: trimString(storedSession.region),
      startUrl: trimString(storedSession.startUrl),
      ...enrichment
    })

    const accountId = trimString(account?.id || account?.accountId || storedSession.accountId)
    if (!accountId) {
      throw createHttpError('callback completion did not produce an accountId', 500)
    }

    const completedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(resolvedSessionId, {
        status: 'completed',
        accountId,
        completedAt: new Date(now).toISOString(),
        tokenExpiresAt,
        error: '',
        state: '',
        codeVerifier: '',
        codeChallenge: '',
        clientSecret: ''
      }).catch(() => null),
      {
        status: 'completed',
        accountId,
        completedAt: new Date(now).toISOString(),
        tokenExpiresAt,
        error: '',
        state: '',
        codeVerifier: '',
        codeChallenge: '',
        clientSecret: ''
      }
    )

    await recordAuditEvent(accountId, 'login_session_created', {
      sessionId: resolvedSessionId,
      method: storedSession.method,
      mode: storedSession.mode,
      sessionCreatedAt: storedSession.createdAt || ''
    })
    await recordAuditEvent(accountId, 'login_session_completed', {
      sessionId: resolvedSessionId,
      method: storedSession.method,
      mode: storedSession.mode,
      resultStatus: 'active'
    })

    return toPublicLoginSession(completedSession)
  } catch (error) {
    const message = error?.message || 'Kiro login callback failed'
    const failedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(resolvedSessionId, buildFailedSessionUpdates(message)).catch(() => null),
      buildFailedSessionUpdates(message)
    )

    return toPublicLoginSession(failedSession)
  }
}

module.exports = {
  LOGIN_SESSION_TTL_SECONDS,
  startLoginSession,
  getLoginSessionStatus,
  importCredentials,
  completeLoginSession,
  _test: {
    buildPendingSession,
    toPublicLoginSession,
    isSessionExpired,
    normalizeAuthenticationMethod,
    computeTokenExpiresAt,
    buildAuthCodeRedirectUri,
    resolvePublicBaseUrl: resolveLoopbackCallbackBaseUrl
  }
}
