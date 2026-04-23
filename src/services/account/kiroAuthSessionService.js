const crypto = require('crypto')

const redis = require('../../models/redis')
const logger = require('../../utils/logger')
const kiroAccountService = require('./kiroAccountService')
const kiroOidcClient = require('./kiroOidcClient')

const LOGIN_SESSION_TTL_SECONDS = 900
const DEFAULT_PUBLIC_BASE_URL = 'http://localhost:3000'
const DEFAULT_KIRO_REGION = 'us-east-1'
const KIRO_OAUTH_CALLBACK_PATH = '/admin/kiro-accounts/oauth/callback'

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

function isStoredSessionMissing(session) {
  return !session || typeof session !== 'object' || !trimString(session.sessionId)
}

function isSessionExpired(session, now = Date.now()) {
  const expiresAt = parseTimestamp(session?.expiresAt)
  return expiresAt !== null && expiresAt <= now
}

function buildAuthUrl(sessionId, mode) {
  if (mode === 'device_code') {
    return ''
  }

  return `https://example.invalid/authorize?sessionId=${encodeURIComponent(sessionId)}`
}

function buildVerificationUrl(sessionId, mode) {
  if (mode !== 'device_code') {
    return ''
  }

  return `https://example.invalid/device?sessionId=${encodeURIComponent(sessionId)}`
}

function buildTransientSessionClears() {
  return {
    state: '',
    codeVerifier: '',
    codeChallenge: '',
    clientSecret: ''
  }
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
    'startUrl',
    'region',
    'authUrl',
    'verificationUrl',
    'expiresAt',
    'accountId',
    'error'
  ]

  for (const field of optionalFields) {
    if (merged[field] !== undefined) {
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

function buildPendingSession(
  {
    method,
    mode,
    name,
    startUrl,
    region,
    authUrl,
    verificationUrl,
    now = Date.now(),
    sessionId,
    ...privateFields
  },
  overrides = {}
) {
  const resolvedSessionId = sessionId || `kiro_sess_${now}`

  return {
    sessionId: resolvedSessionId,
    status: 'pending',
    method: trimString(method),
    mode: trimString(mode),
    name: trimString(name),
    startUrl: trimString(startUrl),
    region: trimString(region),
    authUrl: typeof authUrl === 'string' ? authUrl : buildAuthUrl(resolvedSessionId, mode),
    verificationUrl:
      typeof verificationUrl === 'string' ? verificationUrl : buildVerificationUrl(resolvedSessionId, mode),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LOGIN_SESSION_TTL_SECONDS * 1000).toISOString(),
    accountId: '',
    error: '',
    ...privateFields,
    ...overrides
  }
}

function normalizePublicBaseUrl(publicBaseUrl) {
  const explicitBaseUrl = trimString(publicBaseUrl)
  if (explicitBaseUrl) {
    return explicitBaseUrl.replace(/\/+$/, '')
  }

  const configuredBaseUrl = trimString(process.env.PUBLIC_BASE_URL)
  if (configuredBaseUrl) {
    return configuredBaseUrl.replace(/\/+$/, '')
  }

  return DEFAULT_PUBLIC_BASE_URL
}

function buildRedirectUri(publicBaseUrl, sessionId = '') {
  const redirectUri = `${normalizePublicBaseUrl(publicBaseUrl)}${KIRO_OAUTH_CALLBACK_PATH}`
  if (!trimString(sessionId)) {
    return redirectUri
  }

  const redirectUrl = new URL(redirectUri)
  redirectUrl.searchParams.set('sessionId', trimString(sessionId))
  return redirectUrl.toString()
}

function generateOpaqueValue(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url')
}

function buildCodeChallenge(codeVerifier) {
  return crypto.createHash('sha256').update(codeVerifier).digest('base64url')
}

function normalizeAuthenticationMethod(value) {
  if (typeof kiroAccountService.normalizeAuthenticationMethod === 'function') {
    return kiroAccountService.normalizeAuthenticationMethod(value)
  }

  const normalized = trimString(value)
  return normalized || 'manual'
}

function resolveAuthCodeIssuerUrl(method, startUrl) {
  if (normalizeAuthenticationMethod(method) === 'builder_id') {
    return trimString(kiroOidcClient.BUILDER_ID_START_URL) || 'https://view.awsapps.com/start'
  }

  return trimString(startUrl)
}

function resolveStartUrl(method, startUrl) {
  const issuerUrl = resolveAuthCodeIssuerUrl(method, startUrl)
  return issuerUrl || trimString(startUrl)
}

function resolveRegion(region) {
  return trimString(region) || DEFAULT_KIRO_REGION
}

function parseExpiresInSeconds(value) {
  const parsedValue = Number(value)
  return Number.isFinite(parsedValue) && parsedValue > 0 ? parsedValue : null
}

function computeTokenExpiresAt(tokenResponse, now) {
  const expiresInSeconds = parseExpiresInSeconds(tokenResponse?.expiresIn ?? tokenResponse?.expires_in)
  if (expiresInSeconds === null) {
    return ''
  }

  return new Date(now + expiresInSeconds * 1000).toISOString()
}

function extractAuthorizationCode(query = {}) {
  return trimString(query.code || query.authorizationCode)
}

async function persistFailedSession(sessionId, storedSession, errorMessage, updateSession) {
  const failureUpdates = {
    status: 'failed',
    error: errorMessage,
    ...buildTransientSessionClears()
  }

  const failedSession = resolveUpdatedSession(
    storedSession,
    await updateSession(sessionId, failureUpdates).catch(() => null),
    failureUpdates
  )

  return toPublicLoginSession(failedSession)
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

async function startLoginSession(
  { method, mode, name, startUrl, region, publicBaseUrl } = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    persistSession = (...args) => redis.setKiroLoginSession(...args),
    registerAuthCodeClient = (...args) => kiroOidcClient.registerAuthCodeClient(...args),
    buildAuthorizationUrl = (...args) => kiroOidcClient.buildAuthorizationUrl(...args)
  } = {}
) {
  const baseSessionId = `kiro_sess_${now}`
  const sessionId = await findAvailableSessionId(baseSessionId, loadSession)
  const normalizedMode = trimString(mode)
  const normalizedMethod = normalizeAuthenticationMethod(method)
  const resolvedRegion = resolveRegion(region)
  const resolvedStartUrl = resolveStartUrl(normalizedMethod, startUrl)

  if (normalizedMode === 'auth_code') {
    const redirectUri = buildRedirectUri(publicBaseUrl, sessionId)
    const issuerUrl = resolveAuthCodeIssuerUrl(normalizedMethod, startUrl)
    const state = generateOpaqueValue(24)
    const codeVerifier = generateOpaqueValue(48)
    const codeChallenge = buildCodeChallenge(codeVerifier)
    const clientRegistration = (await registerAuthCodeClient({
      region: resolvedRegion,
      redirectUri,
      issuerUrl
    })) || {}
    const authUrl = buildAuthorizationUrl({
      region: resolvedRegion,
      clientId: trimString(clientRegistration.clientId),
      redirectUri,
      state,
      codeChallenge
    })

    const session = buildPendingSession({
      method: normalizedMethod,
      mode: normalizedMode,
      name,
      startUrl: resolvedStartUrl,
      region: resolvedRegion,
      authUrl,
      verificationUrl: '',
      now,
      sessionId,
      state,
      codeVerifier,
      codeChallenge,
      redirectUri,
      clientId: trimString(clientRegistration.clientId),
      clientSecret: trimString(clientRegistration.clientSecret),
      clientSecretExpiresAt: clientRegistration.clientSecretExpiresAt || '',
      clientIdIssuedAt: clientRegistration.clientIdIssuedAt || '',
      issuerUrl
    })

    await persistSession(session.sessionId, session, LOGIN_SESSION_TTL_SECONDS)
    return toPublicLoginSession(session)
  }

  const session = buildPendingSession({
    method: normalizedMethod,
    mode: normalizedMode,
    name,
    startUrl: resolvedStartUrl,
    region: resolvedRegion,
    now,
    sessionId
  })

  await persistSession(session.sessionId, session, LOGIN_SESSION_TTL_SECONDS)
  return toPublicLoginSession(session)
}

async function getLoginSessionStatus(
  sessionId,
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    updateSession = (...args) => redis.updateKiroLoginSession(...args)
  } = {}
) {
  const storedSession = await loadSession(sessionId)
  if (isStoredSessionMissing(storedSession)) {
    return { sessionId, status: 'expired' }
  }

  if (isSessionExpired(storedSession, now)) {
    try {
      await updateSession(sessionId, { status: 'expired' })
    } catch (error) {
      logger.warn('Failed to persist Kiro login-session expiry state:', error.message || error)
    }

    return toPublicLoginSession(storedSession, { status: 'expired' })
  }

  return toPublicLoginSession(storedSession)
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

async function completeLoginSession(
  { sessionId, query = {} } = {},
  {
    now = Date.now(),
    loadSession = (...args) => redis.getKiroLoginSession(...args),
    updateSession = (...args) => redis.updateKiroLoginSession(...args),
    exchangeAuthCode = (...args) => kiroOidcClient.exchangeAuthCode(...args),
    upsertFromAuthSession = (...args) => kiroAccountService.upsertFromAuthSession(...args),
    recordAuditEvent = (...args) => kiroAccountService.recordAuditEvent(...args)
  } = {}
) {
  if (!trimString(sessionId)) {
    throw createHttpError('sessionId is required')
  }

  const storedSession = await loadSession(sessionId)
  if (isStoredSessionMissing(storedSession)) {
    return { sessionId, status: 'expired' }
  }

  if (isSessionExpired(storedSession, now)) {
    try {
      await updateSession(sessionId, { status: 'expired' })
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
    return persistFailedSession(sessionId, storedSession, callbackError, updateSession)
  }

  const normalizedMode = trimString(storedSession.mode)
  if (normalizedMode !== 'auth_code') {
    return persistFailedSession(sessionId, storedSession, 'unsupported login session mode', updateSession)
  }

  const expectedState = trimString(storedSession.state)
  const providedState = trimString(query.state)
  if (!expectedState || !providedState || expectedState !== providedState) {
    return persistFailedSession(sessionId, storedSession, 'state mismatch', updateSession)
  }

  const authorizationCode = extractAuthorizationCode(query)
  if (!authorizationCode) {
    return persistFailedSession(sessionId, storedSession, 'authorization code is required', updateSession)
  }

  try {
    const tokenResponse =
      (await exchangeAuthCode({
        region: resolveRegion(storedSession.region),
        clientId: trimString(storedSession.clientId),
        clientSecret: trimString(storedSession.clientSecret),
        code: authorizationCode,
        codeVerifier: trimString(storedSession.codeVerifier),
        redirectUri: trimString(storedSession.redirectUri)
      })) || {}

    const account = await upsertFromAuthSession({
      accountId: trimString(storedSession.accountId),
      authenticationMethod: normalizeAuthenticationMethod(storedSession.method),
      method: normalizeAuthenticationMethod(storedSession.method),
      name: trimString(storedSession.name),
      accountType: trimString(storedSession.accountType) || 'shared',
      status: 'created',
      schedulable: 'false',
      accessToken: trimString(tokenResponse.accessToken || tokenResponse.access_token),
      refreshToken: trimString(tokenResponse.refreshToken || tokenResponse.refresh_token),
      tokenExpiresAt: computeTokenExpiresAt(tokenResponse, now),
      clientId: trimString(storedSession.clientId),
      clientSecret: trimString(storedSession.clientSecret),
      region: resolveRegion(storedSession.region),
      startUrl: resolveStartUrl(storedSession.method, storedSession.startUrl || storedSession.issuerUrl)
    })

    const accountId = trimString(account?.id || account?.accountId)
    if (!accountId) {
      throw createHttpError('callback completion did not produce an accountId', 500)
    }

    const completionUpdates = {
      status: 'completed',
      accountId,
      error: '',
      ...buildTransientSessionClears()
    }
    const completedSession = resolveUpdatedSession(
      storedSession,
      await updateSession(sessionId, completionUpdates),
      completionUpdates
    )

    await recordAuditEvent(accountId, 'login_session_created', {
      sessionId,
      method: storedSession.method,
      mode: storedSession.mode,
      sessionCreatedAt: storedSession.createdAt || ''
    })
    await recordAuditEvent(accountId, 'login_session_completed', {
      sessionId,
      method: storedSession.method,
      mode: storedSession.mode,
      resultStatus: 'created'
    })

    return toPublicLoginSession(completedSession)
  } catch (error) {
    const message = error?.message || 'Kiro login callback failed'
    const failedSession = await persistFailedSession(sessionId, storedSession, message, updateSession)

    if (trimString(storedSession.accountId)) {
      await recordAuditEvent(trimString(storedSession.accountId), 'login_session_failed', {
        sessionId,
        method: storedSession.method,
        mode: storedSession.mode,
        error: message
      })
    }

    return failedSession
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
    buildRedirectUri,
    computeTokenExpiresAt
  }
}
