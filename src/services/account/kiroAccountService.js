const axios = require('axios')

const redis = require('../../models/redis')
const upstreamErrorHelper = require('../../utils/upstreamErrorHelper')
const tokenRefreshService = require('../tokenRefreshService')

const REFRESH_LEAD_WINDOW_MS = 20 * 60 * 1000
const REFRESH_RETRY_BACKOFF_MS = 5 * 60 * 1000
const BUILDER_ID_OIDC_ENDPOINT = 'https://oidc.us-east-1.amazonaws.com/token'
const SOCIAL_REFRESH_ENDPOINT = 'https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken'
const KIRO_AUDIT_KEY_PREFIX = 'kiro:audit:'
const KIRO_AUDIT_TTL_SECONDS = 90 * 24 * 60 * 60
const KIRO_AUDIT_MAX_RECORDS = 100
const refreshInFlight = new Map()

function toBoolean(value, fallback = false) {
  if (value === true || value === 'true') {
    return true
  }
  if (value === false || value === 'false') {
    return false
  }
  return fallback
}

function parseTime(value) {
  if (!value) {
    return null
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function hasHardBlockingStatus(status) {
  return ['blocked', 'error', 'unauthorized'].includes(status)
}

function isRateLimited(rateLimitStatus) {
  if (!rateLimitStatus) {
    return false
  }

  if (typeof rateLimitStatus === 'string') {
    return rateLimitStatus === 'limited'
  }

  if (typeof rateLimitStatus === 'object') {
    return rateLimitStatus.status === 'limited' || rateLimitStatus.isRateLimited === true
  }

  return false
}

function isWithinRefreshLeadWindow(account, now = Date.now()) {
  const expiresAt = parseTime(account?.tokenExpiresAt)

  if (expiresAt === null) {
    return false
  }

  return expiresAt <= now + REFRESH_LEAD_WINDOW_MS
}

function toPublicAccount(raw = {}) {
  const subscriptionExpiresAt = raw.subscriptionExpiresAt || ''

  return {
    id: raw.id,
    name: raw.name,
    platform: 'kiro',
    status: raw.status,
    isActive: toBoolean(raw.isActive),
    schedulable: raw.schedulable !== false && raw.schedulable !== 'false',
    errorMessage: raw.errorMessage,
    lastRefreshAt: raw.lastRefreshAt,
    lastUsedAt: raw.lastUsedAt,
    rateLimitStatus: raw.rateLimitStatus,
    overloadStatus: raw.overloadStatus,
    tempUnavailable: toBoolean(raw.tempUnavailable),
    authenticationMethod: normalizeAuthenticationMethod(raw.authenticationMethod || raw.authMethod),
    tokenExpiresAt: raw.tokenExpiresAt || raw.expiresAt || '',
    subscriptionExpiresAt,
    expiresAt: subscriptionExpiresAt
  }
}

function normalizeAuthenticationMethod(value) {
  if (value === 'builder-id' || value === 'builder_id') {
    return 'builder_id'
  }
  if (value === 'idc') {
    return 'idc'
  }
  return 'manual'
}

function buildOidcHeaders() {
  return {
    'Content-Type': 'application/json',
    'x-amz-user-agent': 'aws-sdk-js/3.x KiroIDE',
    'User-Agent': 'aws-sdk-js/3.x ua/2.1 lang/js api/sso-oidc#3.x KiroIDE',
    'amz-sdk-request': 'attempt=1; max=4'
  }
}

function buildSocialHeaders() {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    'User-Agent': 'KiroIDE-CRS'
  }
}

function buildRefreshRequest(account) {
  const authenticationMethod = normalizeAuthenticationMethod(
    account.authenticationMethod || account.authMethod
  )
  const refreshToken = typeof account.refreshToken === 'string' ? account.refreshToken.trim() : ''
  const clientId = typeof account.clientId === 'string' ? account.clientId.trim() : ''
  const clientSecret =
    typeof account.clientSecret === 'string' ? account.clientSecret.trim() : ''
  const region =
    typeof account.region === 'string' && account.region.trim() ? account.region.trim() : 'us-east-1'

  if (!refreshToken) {
    throw new Error('Kiro account has no refresh token')
  }

  if (authenticationMethod === 'idc') {
    if (!clientId || !clientSecret) {
      throw new Error('Kiro IDC refresh requires clientId and clientSecret')
    }

    return {
      authenticationMethod,
      endpoint: `https://oidc.${region}.amazonaws.com/token`,
      body: {
        clientId,
        clientSecret,
        refreshToken,
        grantType: 'refresh_token'
      },
      headers: buildOidcHeaders()
    }
  }

  if (authenticationMethod === 'builder_id') {
    if (!clientId || !clientSecret) {
      throw new Error('Kiro Builder ID refresh requires clientId and clientSecret')
    }

    return {
      authenticationMethod,
      endpoint: BUILDER_ID_OIDC_ENDPOINT,
      body: {
        clientId,
        clientSecret,
        refreshToken,
        grantType: 'refresh_token'
      },
      headers: buildOidcHeaders()
    }
  }

  return {
    authenticationMethod,
    endpoint: SOCIAL_REFRESH_ENDPOINT,
    body: {
      refreshToken
    },
    headers: buildSocialHeaders()
  }
}

async function requestRefreshTokens({ endpoint, body, headers }) {
  const response = await axios.post(endpoint, body, {
    headers,
    timeout: 30000,
    validateStatus: () => true
  })

  if (response.status < 200 || response.status >= 300) {
    const detail =
      typeof response.data === 'string' ? response.data : JSON.stringify(response.data || {})
    const error = new Error(`token refresh failed (status ${response.status}): ${detail}`)
    error.statusCode = response.status
    throw error
  }

  return response.data || {}
}

function buildSuccessfulRefreshUpdates(account, tokenData, now) {
  const expiresInSeconds = Number(tokenData.expiresIn || tokenData.expires_in)
  const normalizedExpiresIn =
    Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600
  const tokenExpiresAt = new Date(now + normalizedExpiresIn * 1000).toISOString()
  const accessToken = tokenData.accessToken || tokenData.access_token || ''

  if (!accessToken) {
    throw new Error('Kiro refresh response did not include an access token')
  }

  return {
    accessToken,
    refreshToken: tokenData.refreshToken || tokenData.refresh_token || account.refreshToken || '',
    profileArn: tokenData.profileArn || account.profileArn || '',
    tokenExpiresAt,
    lastRefreshAt: new Date(now).toISOString(),
    lastRefreshError: '',
    nextRefreshAfter: '',
    errorMessage: '',
    authenticationMethod: normalizeAuthenticationMethod(
      tokenData.authenticationMethod ||
        tokenData.authMethod ||
        account.authenticationMethod ||
        account.authMethod
    ),
    status:
      account.status === 'created' || account.status === 'temp_error'
        ? 'active'
        : account.status || 'active',
    ...(account.status === 'created' ? { schedulable: 'true' } : {})
  }
}

function buildRefreshFailureMessage(error) {
  return `Kiro token refresh failed: ${error.message || String(error)}`
}

function classifyRefreshFailure(error) {
  const statusCode = Number(error?.statusCode || error?.response?.status)
  const message = String(error?.message || '').toLowerCase()

  const isPreparationFault =
    message.includes('has no refresh token') ||
    message.includes('requires clientid and clientsecret') ||
    message.includes('did not include an access token') ||
    message.includes('invalid client registration') ||
    message.includes('client secret') ||
    message.includes('clientid')

  if (isPreparationFault) {
    return {
      classification: 'error',
      reason: 'refresh_preparation_failed',
      targetStatus: 'error',
      reauthRequired: false
    }
  }

  const isAuthFailure =
    statusCode === 401 ||
    statusCode === 403 ||
    (statusCode === 400 && message.includes('invalid_grant')) ||
    message.includes('invalid refresh token') ||
    message.includes('token invalid') ||
    message.includes('unauthorized')

  if (isAuthFailure) {
    return {
      classification: 'auth',
      reason: 'refresh_unavailable',
      targetStatus: 'unauthorized',
      reauthRequired: true
    }
  }

  return {
    classification: 'transient',
    reason: 'refresh_unavailable',
    targetStatus: 'error',
    reauthRequired: false
  }
}

async function recordAuditEvent(
  accountId,
  eventType,
  payload = {},
  { now = Date.now(), client = null, maxRecords = KIRO_AUDIT_MAX_RECORDS, ttlSeconds = KIRO_AUDIT_TTL_SECONDS } = {}
) {
  try {
    const resolvedClient =
      client || (typeof redis.getClientSafe === 'function' ? redis.getClientSafe() : null)

    if (!resolvedClient) {
      return
    }

    const record = {
      accountId,
      eventType,
      timestamp: new Date(now).toISOString(),
      ...payload
    }
    const key = `${KIRO_AUDIT_KEY_PREFIX}${accountId}`

    await resolvedClient.lpush(key, JSON.stringify(record))
    await resolvedClient.ltrim(key, 0, Math.max(0, maxRecords - 1))
    await resolvedClient.expire(key, ttlSeconds)
  } catch {
    // Audit recording must not block refresh handling.
  }
}

async function persistGracefulDegradation(
  accountId,
  account,
  now,
  error,
  persistAccount,
  recordRefreshAuditEvent = recordAuditEvent
) {
  const tokenExpiresAt = parseTime(account.tokenExpiresAt || account.expiresAt)
  const failureMessage = buildRefreshFailureMessage(error)
  const failure = classifyRefreshFailure(error)

  if (failure.classification === 'error') {
    const updates = {
      status: 'error',
      schedulable: 'false',
      errorMessage: error.message || failureMessage,
      lastRefreshError: failureMessage,
      nextRefreshAfter: ''
    }

    await persistAccount(accountId, updates)
    await recordRefreshAuditEvent(accountId, 'refresh_failed', {
      classification: failure.classification,
      reason: failure.reason,
      status: updates.status,
      message: failureMessage
    })

    return {
      accountId,
      refreshed: false,
      failed: true,
      classification: failure.classification,
      reason: failure.reason,
      status: updates.status,
      error: error.message || String(error)
    }
  }

  if (tokenExpiresAt !== null && tokenExpiresAt > now && account.accessToken) {
    const nextRefreshAfter = new Date(now + REFRESH_RETRY_BACKOFF_MS).toISOString()
    const updates = {
      lastRefreshError: failureMessage,
      nextRefreshAfter,
      status: account.status || 'active'
    }

    await persistAccount(accountId, updates)
    await recordRefreshAuditEvent(accountId, 'refresh_failed', {
      classification: failure.classification,
      reason: failure.reason,
      deferred: true,
      status: updates.status,
      nextRefreshAfter,
      message: failureMessage
    })

    return {
      accountId,
      refreshed: false,
      deferred: true,
      usedExistingToken: true,
      classification: failure.classification,
      reason: failure.reason,
      nextRefreshAfter,
      error: error.message || String(error)
    }
  }

  const updates = {
    status: failure.targetStatus,
    schedulable: 'false',
    errorMessage: failure.reauthRequired
      ? 'Kiro credentials require re-authentication after refresh failure'
      : error.message || failureMessage,
    lastRefreshError: failureMessage,
    nextRefreshAfter: ''
  }

  await persistAccount(accountId, updates)
  await recordRefreshAuditEvent(accountId, 'refresh_failed', {
    classification: failure.classification,
    reason: failure.reason,
    status: updates.status,
    message: failureMessage
  })

  return {
    accountId,
    refreshed: false,
    unauthorized: failure.targetStatus === 'unauthorized',
    failed: true,
    classification: failure.classification,
    reason: failure.reason,
    status: updates.status,
    error: error.message || String(error)
  }
}

async function getAllAccounts() {
  const accounts = await redis.getAllKiroAccounts()
  return accounts.map((account) => toPublicAccount(account))
}

async function getTempUnavailableMap(tempUnavailableMap) {
  if (tempUnavailableMap !== undefined) {
    return { tempUnavailableMap, overlayStateKnown: true }
  }

  try {
    return {
      tempUnavailableMap: await upstreamErrorHelper.getAllTempUnavailable(),
      overlayStateKnown: true
    }
  } catch {
    return { tempUnavailableMap: {}, overlayStateKnown: false }
  }
}

async function probeRefreshLockState(accountId, platform = 'kiro') {
  const client = redis.getClientSafe()

  if (!client || typeof client.exists !== 'function') {
    throw new Error('refresh lock probe client unavailable')
  }

  const lockKey = `token_refresh_lock:${platform}:${accountId}`
  const exists = await client.exists(lockKey)

  if (exists === 1) {
    return { locked: true }
  }

  if (typeof client.ping === 'function') {
    await client.ping()
  }

  return { locked: false }
}

async function acquireKiroRefreshLock(accountId, lockService = tokenRefreshService) {
  const acquired = await lockService.acquireRefreshLock(accountId, 'kiro')

  if (acquired) {
    return true
  }

  try {
    const { locked } = await probeRefreshLockState(accountId, 'kiro')
    return locked ? false : false
  } catch (error) {
    const infraError = new Error(
      `Kiro refresh lock infrastructure unavailable: ${error.message || String(error)}`
    )
    infraError.code = 'KIRO_REFRESH_LOCK_UNAVAILABLE'
    throw infraError
  }
}

async function reconcileAccountState(
  accountOrId,
  {
    tempUnavailableMap,
    overlayStateKnown = true,
    now = Date.now(),
    loadAccount = redis.getKiroAccount,
    persistAccount = redis.setKiroAccount,
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent,
    clearTempUnavailable = upstreamErrorHelper.clearTempUnavailable
  } = {}
) {
  const rawAccount =
    typeof accountOrId === 'string' ? await loadAccount(accountOrId) : { ...accountOrId }

  if (!rawAccount || !rawAccount.id) {
    return null
  }

  const publicAccount = toPublicAccount(rawAccount)
  const tempOverlayKey = `kiro:${publicAccount.id}`
  const tempOverlayEntry = overlayStateKnown ? tempUnavailableMap?.[tempOverlayKey] : null
  const tempOverlayMarkedAt = parseTime(tempOverlayEntry?.markedAt)
  const lastUsedAt = parseTime(rawAccount.lastUsedAt)
  const successRecoveredTempUnavailable = Boolean(
    overlayStateKnown &&
      tempOverlayEntry &&
      tempOverlayMarkedAt !== null &&
      lastUsedAt !== null &&
      lastUsedAt > tempOverlayMarkedAt
  )
  const tempOverlayActive = overlayStateKnown
    ? Boolean(tempOverlayEntry) && !successRecoveredTempUnavailable
    : toBoolean(rawAccount.tempUnavailable)
  const cooldownEndsAt = parseTime(rawAccount.rateLimitEndAt)
  const cooldownActive = Boolean(
    isRateLimited(rawAccount.rateLimitStatus) && cooldownEndsAt !== null && cooldownEndsAt > now
  )
  const cooldownExpired = Boolean(
    isRateLimited(rawAccount.rateLimitStatus) &&
      rawAccount.rateLimitEndAt &&
      cooldownEndsAt !== null &&
      cooldownEndsAt <= now
  )
  const staleTempUnavailable =
    overlayStateKnown && !tempOverlayActive && toBoolean(rawAccount.tempUnavailable)
  const recoverableTempError =
    overlayStateKnown &&
    publicAccount.status === 'temp_error' &&
    staleTempUnavailable &&
    !isRateLimited(rawAccount.rateLimitStatus)
  const canAutoRecoverState = publicAccount.isActive && !hasHardBlockingStatus(publicAccount.status)
  const canAutoEnableSchedulable = canAutoRecoverState && publicAccount.status !== 'created'
  const updates = {}

  if (successRecoveredTempUnavailable) {
    await clearTempUnavailable(publicAccount.id, 'kiro').catch(() => {})
    if (tempUnavailableMap && Object.prototype.hasOwnProperty.call(tempUnavailableMap, tempOverlayKey)) {
      delete tempUnavailableMap[tempOverlayKey]
    }
  }

  if (publicAccount.status === 'created' && publicAccount.schedulable) {
    updates.schedulable = 'false'
  }

  if (tempOverlayActive) {
    if (!toBoolean(rawAccount.tempUnavailable)) {
      updates.tempUnavailable = 'true'
    }
    if (canAutoRecoverState && publicAccount.schedulable) {
      updates.schedulable = 'false'
    }
  } else if (staleTempUnavailable) {
    updates.tempUnavailable = ''
  }

  if (cooldownActive && publicAccount.schedulable) {
    updates.schedulable = 'false'
  }

  if (cooldownExpired) {
    updates.rateLimitStatus = ''
    updates.rateLimitedAt = ''
    updates.rateLimitEndAt = ''
    if (canAutoEnableSchedulable) {
      updates.schedulable = 'true'
    }
  }

  if (recoverableTempError && canAutoRecoverState) {
    updates.status = 'active'
    if (canAutoEnableSchedulable) {
      updates.schedulable = 'true'
    }
  }

  if (staleTempUnavailable && canAutoEnableSchedulable) {
    updates.schedulable = 'true'
  }

  if (!Object.keys(updates).length) {
    return publicAccount
  }

  const mergedAccount = {
    ...rawAccount,
    ...updates
  }

  await persistAccount(publicAccount.id, updates)

  const reconciledAccount = toPublicAccount(mergedAccount)
  const changedFields = []

  if ((updates.status || rawAccount.status) !== rawAccount.status) {
    changedFields.push('status')
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, 'schedulable') &&
    `${updates.schedulable}` !== `${rawAccount.schedulable}`
  ) {
    changedFields.push('schedulable')
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, 'tempUnavailable') &&
    `${updates.tempUnavailable}` !== `${rawAccount.tempUnavailable}`
  ) {
    changedFields.push('tempUnavailable')
  }

  if (cooldownExpired) {
    await recordAccountAuditEvent(publicAccount.id, 'cooldown_cleared', {
      status: reconciledAccount.status,
      schedulable: reconciledAccount.schedulable
    })
  }

  if (changedFields.length) {
    await recordAccountAuditEvent(publicAccount.id, 'state_changed', {
      fromStatus: rawAccount.status,
      toStatus: reconciledAccount.status,
      fromSchedulable: toBoolean(rawAccount.schedulable),
      toSchedulable: reconciledAccount.schedulable,
      changedFields
    })
  }

  return reconciledAccount
}

async function reconcileAllAccountStates(
  {
    tempUnavailableMap,
    now = Date.now(),
    loadAccounts = redis.getAllKiroAccounts,
    persistAccount = redis.setKiroAccount,
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent
  } = {}
) {
  const {
    tempUnavailableMap: currentTempUnavailableMap,
    overlayStateKnown
  } = await getTempUnavailableMap(tempUnavailableMap)
  const accounts = await loadAccounts()
  const reconciledAccounts = []

  for (const account of accounts) {
    const reconciled = await reconcileAccountState(account, {
      tempUnavailableMap: currentTempUnavailableMap,
      overlayStateKnown,
      now,
      persistAccount,
      recordAuditEvent: recordAccountAuditEvent
    })

    if (reconciled) {
      reconciledAccounts.push(reconciled)
    }
  }

  return reconciledAccounts
}

async function listRefreshableAccounts(options = {}) {
  const accounts = await reconcileAllAccountStates(options)

  return accounts
    .filter((account) => account.isActive)
    .filter((account) => ['active', 'created'].includes(account.status))
}

async function upsertFromAuthSession(sessionResult) {
  return {
    id: sessionResult.accountId || `kiro_${Date.now()}`,
    authenticationMethod: normalizeAuthenticationMethod(sessionResult.method)
  }
}

async function refreshAccountIfNeeded(
  accountId,
  {
    now = Date.now(),
    loadAccount = redis.getKiroAccount,
    performRefresh,
    requestRefresh = requestRefreshTokens,
    persistAccount = redis.setKiroAccount,
    lockService = tokenRefreshService,
    recordRefreshAuditEvent = recordAuditEvent
  } = {}
) {
  if (refreshInFlight.has(accountId)) {
    return refreshInFlight.get(accountId)
  }

  const refreshPromise = (async () => {
    const rawAccount = await loadAccount(accountId)

    if (!rawAccount || !rawAccount.id) {
      return { accountId, refreshed: false, reason: 'not_found' }
    }

    let lockAcquired = false
    let currentAccount = rawAccount

    try {
      lockAcquired = await acquireKiroRefreshLock(accountId, lockService)
      if (!lockAcquired) {
        return { accountId, refreshed: false, deferred: true, reason: 'refresh_locked' }
      }

      currentAccount = await loadAccount(accountId)
      if (!currentAccount || !currentAccount.id) {
        return { accountId, refreshed: false, reason: 'not_found' }
      }

      const publicAccount = toPublicAccount(currentAccount)
      if (!isWithinRefreshLeadWindow(publicAccount, now)) {
        return { accountId, refreshed: false, reason: 'outside_refresh_window' }
      }

      const nextRefreshAfter = parseTime(currentAccount.nextRefreshAfter)
      if (nextRefreshAfter !== null && nextRefreshAfter > now) {
        return {
          accountId,
          refreshed: false,
          deferred: true,
          reason: 'refresh_backoff_active',
          nextRefreshAfter: currentAccount.nextRefreshAfter
        }
      }

      if (typeof performRefresh === 'function') {
        const result = (await performRefresh({ account: currentAccount, publicAccount })) || {}
        if (result.updates) {
          await persistAccount(accountId, result.updates)
        }
        await recordRefreshAuditEvent(accountId, 'refresh_succeeded', {
          authenticationMethod: publicAccount.authenticationMethod,
          status: (result.updates && result.updates.status) || currentAccount.status || 'active'
        })
        return { accountId, refreshed: true, ...result }
      }

      const refreshRequest = buildRefreshRequest(currentAccount)
      const tokenData = await requestRefresh({ account: currentAccount, now, ...refreshRequest })
      const updates = buildSuccessfulRefreshUpdates(currentAccount, tokenData, now)
      await persistAccount(accountId, updates)
      await recordRefreshAuditEvent(accountId, 'refresh_succeeded', {
        authenticationMethod: refreshRequest.authenticationMethod,
        status: updates.status,
        tokenExpiresAt: updates.tokenExpiresAt
      })

      return {
        accountId,
        refreshed: true,
        authenticationMethod: refreshRequest.authenticationMethod,
        tokenExpiresAt: updates.tokenExpiresAt
      }
    } catch (error) {
      return persistGracefulDegradation(
        accountId,
        currentAccount,
        now,
        error,
        persistAccount,
        recordRefreshAuditEvent
      )
    } finally {
      if (lockAcquired) {
        await lockService.releaseRefreshLock(accountId, 'kiro')
      }
    }
  })()

  refreshInFlight.set(accountId, refreshPromise)

  const cleanupInFlight = () => {
    if (refreshInFlight.get(accountId) === refreshPromise) {
      refreshInFlight.delete(accountId)
    }
  }

  refreshPromise.then(cleanupInFlight, cleanupInFlight)

  return refreshPromise
}

module.exports = {
  REFRESH_LEAD_WINDOW_MS,
  REFRESH_RETRY_BACKOFF_MS,
  toPublicAccount,
  getAllAccounts,
  listRefreshableAccounts,
  normalizeAuthenticationMethod,
  upsertFromAuthSession,
  reconcileAccountState,
  reconcileAllAccountStates,
  isWithinRefreshLeadWindow,
  buildRefreshRequest,
  requestRefreshTokens,
  recordAuditEvent,
  refreshAccountIfNeeded,
  _test: {
    buildSuccessfulRefreshUpdates,
    buildRefreshFailureMessage,
    classifyRefreshFailure,
    persistGracefulDegradation
  }
}
