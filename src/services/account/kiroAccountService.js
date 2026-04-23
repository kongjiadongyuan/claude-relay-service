const axios = require('axios')

const redis = require('../../models/redis')
const upstreamErrorHelper = require('../../utils/upstreamErrorHelper')
const tokenRefreshService = require('../tokenRefreshService')
const { buildOidcHeaders } = require('./kiroOidcClient')

const REFRESH_LEAD_WINDOW_MS = 20 * 60 * 1000
const REFRESH_RETRY_BACKOFF_MS = 5 * 60 * 1000
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000
const MAX_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000
const SUSPENDED_COOLDOWN_MS = 24 * 60 * 60 * 1000
const SUSPENDED_COOLDOWN_REASON = 'account_suspended'
const BUILDER_ID_OIDC_ENDPOINT = 'https://oidc.us-east-1.amazonaws.com/token'
const SOCIAL_REFRESH_ENDPOINT = 'https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken'
const KIRO_AUDIT_KEY_PREFIX = 'kiro:audit:'
const KIRO_AUDIT_TTL_SECONDS = 90 * 24 * 60 * 60
const KIRO_AUDIT_MAX_RECORDS = 100
const refreshInFlight = new Map()

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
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

function parseTime(value) {
  if (!value) {
    return null
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function getExpiryState(value) {
  if (!value) {
    return {
      rawValue: value,
      timestamp: null,
      missing: true,
      invalid: false
    }
  }

  const timestamp = parseTime(value)
  if (timestamp === null) {
    return {
      rawValue: value,
      timestamp: null,
      missing: false,
      invalid: true
    }
  }

  return {
    rawValue: value,
    timestamp,
    missing: false,
    invalid: false
  }
}

function getTokenExpiryState(account = {}) {
  const rawValue =
    account.tokenExpiresAt !== undefined &&
    account.tokenExpiresAt !== null &&
    account.tokenExpiresAt !== ''
      ? account.tokenExpiresAt
      : account.expiresAt

  // Legacy Kiro records stored access-token expiry in raw `expiresAt` before CRS exposed `tokenExpiresAt`.
  return getExpiryState(rawValue)
}

function buildInvalidTokenExpiryError(rawValue) {
  return new Error(`Kiro token expiry metadata is invalid: ${rawValue}`)
}

function buildMissingTokenExpiryError() {
  return new Error('Kiro token expiry metadata is missing')
}

function requiresTokenExpiryMetadata(account = {}) {
  const hasAccessToken =
    typeof account.accessToken === 'string' && account.accessToken.trim() !== ''
  const hasRefreshToken =
    typeof account.refreshToken === 'string' && account.refreshToken.trim() !== ''
  const refreshRetryState =
    account.status === 'temp_error' &&
    (hasAccessToken ||
      hasRefreshToken ||
      (typeof account.nextRefreshAfter === 'string' && account.nextRefreshAfter.trim() !== '') ||
      (typeof account.lastRefreshError === 'string' && account.lastRefreshError.trim() !== ''))

  if (account.status === 'active') {
    return true
  }

  return account.status === 'temp_error' && (refreshRetryState || hasAccessToken || hasRefreshToken)
}

function getTokenExpiryValidationError(account = {}) {
  const tokenExpiryState = getTokenExpiryState(account)

  if (tokenExpiryState.invalid) {
    return buildInvalidTokenExpiryError(tokenExpiryState.rawValue)
  }

  if (tokenExpiryState.missing && requiresTokenExpiryMetadata(account)) {
    return buildMissingTokenExpiryError()
  }

  return null
}

function parseNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeKiroQuotaSnapshot(balanceData = {}) {
  if (!balanceData || typeof balanceData !== 'object') {
    return null
  }

  const rawQuota =
    balanceData.quota && typeof balanceData.quota === 'object' ? balanceData.quota : null
  const totalLimit = parseNumber(rawQuota?.totalLimit ?? rawQuota?.total ?? rawQuota?.limit)
  const currentUsage = parseNumber(rawQuota?.currentUsage ?? rawQuota?.used ?? rawQuota?.usage)
  const remainingQuota =
    parseNumber(rawQuota?.remainingQuota ?? rawQuota?.remaining) ??
    (totalLimit !== null && currentUsage !== null ? totalLimit - currentUsage : null)

  const snapshot = {
    status: balanceData.status || null,
    queryMethod: balanceData.queryMethod || null,
    lastRefreshAt: balanceData.lastRefreshAt || null,
    ttlSeconds: balanceData.ttlSeconds ?? null,
    balance:
      balanceData.balance !== undefined && balanceData.balance !== null
        ? {
            amount: balanceData.balance,
            currency: balanceData.currency || 'USD'
          }
        : null,
    quota: rawQuota
      ? {
          ...rawQuota,
          totalLimit,
          currentUsage,
          remainingQuota,
          exhausted: rawQuota.exhausted ?? rawQuota.isExhausted ?? false,
          nextReset: rawQuota.nextReset ?? rawQuota.resetAt ?? rawQuota.reset_time ?? null,
          resourceType: rawQuota.resourceType ?? rawQuota.resource ?? rawQuota.type ?? null
        }
      : null
  }

  if (
    !snapshot.balance &&
    !snapshot.quota &&
    !snapshot.status &&
    !snapshot.queryMethod &&
    !snapshot.lastRefreshAt &&
    snapshot.ttlSeconds === null
  ) {
    return null
  }

  return snapshot
}

function hasExplicitSoftPause(rawAccount = {}) {
  return toBoolean(rawAccount.adminSoftPaused)
}

function isAutoProtectionDisabled(account = {}) {
  return toBoolean(account.disableAutoProtection)
}

function isTempUnavailableOverlayActive(entry, now = Date.now()) {
  if (!entry) {
    return false
  }

  if (typeof entry !== 'object') {
    return Boolean(entry)
  }

  const expiresAt = parseTime(entry.expiresAt)
  if (expiresAt !== null) {
    return expiresAt > now
  }

  const remainingSeconds = parseNumber(entry.remainingSeconds)
  if (remainingSeconds !== null) {
    return remainingSeconds > 0
  }

  const ttl = parseNumber(entry.ttl)
  if (ttl !== null) {
    return ttl > 0
  }

  return true
}

function resolveTempUnavailableRecoveryAt(entry = {}) {
  const expiresAt = parseTime(entry?.expiresAt)
  if (expiresAt !== null) {
    return new Date(expiresAt).toISOString()
  }

  const markedAt = parseTime(entry?.markedAt)
  const cooldownSeconds = parseNumber(entry?.cooldownSeconds)
  if (markedAt !== null && cooldownSeconds !== null && cooldownSeconds > 0) {
    return new Date(markedAt + cooldownSeconds * 1000).toISOString()
  }

  return null
}

function buildPublicTempUnavailableDetail(entry, active = false) {
  if (!active || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null
  }

  const detail = {
    active: true
  }
  const reason = trimString(entry.reason || entry.errorType)
  const statusCode = parseNumber(entry.statusCode)
  const cooldownSeconds = parseNumber(entry.cooldownSeconds)
  const remainingSeconds = parseNumber(entry.remainingSeconds ?? entry.ttl)
  const recoveryAt = resolveTempUnavailableRecoveryAt(entry)

  if (reason) {
    detail.reason = reason
  }
  if (statusCode !== null) {
    detail.statusCode = statusCode
  }
  if (cooldownSeconds !== null) {
    detail.cooldownSeconds = cooldownSeconds
  }
  if (remainingSeconds !== null) {
    detail.remainingSeconds = remainingSeconds
  }
  if (recoveryAt) {
    detail.recoveryAt = recoveryAt
  }

  return detail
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
  const tokenExpiryValue =
    account?.tokenExpiresAt !== undefined &&
    account?.tokenExpiresAt !== null &&
    account?.tokenExpiresAt !== ''
      ? account.tokenExpiresAt
      : ''
  const { timestamp: expiresAt, invalid } = getExpiryState(tokenExpiryValue)

  if (invalid || expiresAt === null) {
    return false
  }

  return expiresAt <= now + REFRESH_LEAD_WINDOW_MS
}

function isKiroQuotaExhausted(account = {}) {
  const quota = account?.kiroQuota?.quota
  if (!quota || typeof quota !== 'object') {
    return false
  }

  if (quota.exhausted === true || quota.isExhausted === true) {
    return true
  }

  const aggregateRemainingQuota = parseNumber(quota.aggregateRemainingQuota)
  const aggregateTotalLimit = parseNumber(quota.aggregateTotalLimit)
  const aggregateCurrentUsage = parseNumber(quota.aggregateCurrentUsage)

  if (
    aggregateRemainingQuota !== null &&
    (aggregateTotalLimit !== null || aggregateCurrentUsage !== null)
  ) {
    return aggregateRemainingQuota <= 0
  }

  const remainingQuota = parseNumber(quota.remainingQuota ?? quota.remaining)
  const totalLimit = parseNumber(quota.totalLimit ?? quota.total ?? quota.limit)
  const currentUsage = parseNumber(quota.currentUsage ?? quota.used ?? quota.usage)

  if (
    remainingQuota !== null &&
    remainingQuota <= 0 &&
    (totalLimit !== null || currentUsage !== null)
  ) {
    return true
  }

  return totalLimit !== null && currentUsage !== null && currentUsage >= totalLimit
}

function buildStatusDetail(account = {}) {
  const isActive = toBoolean(account.isActive, false)
  const schedulable = account.schedulable !== false && account.schedulable !== 'false'
  const status = typeof account.status === 'string' ? account.status : ''
  const suspendedCooldown = account?.tempUnavailableDetail?.reason === SUSPENDED_COOLDOWN_REASON

  if (status === 'created') {
    return {
      state: 'created',
      label: '待验证',
      tone: 'neutral',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (status === 'blocked') {
    return {
      state: 'blocked',
      label: '已封锁',
      tone: 'danger',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (status === 'unauthorized') {
    return {
      state: 'unauthorized',
      label: '待重新登录',
      tone: 'danger',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (status === 'error') {
    return {
      state: 'error',
      label: '错误',
      tone: 'danger',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (status === 'temp_error') {
    return {
      state: 'temp_error',
      label: '临时异常',
      tone: 'warning',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (!isActive) {
    return {
      state: 'disabled',
      label: '已停用',
      tone: 'neutral',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (isRateLimited(account.rateLimitStatus)) {
    return {
      state: 'rate_limited',
      label: '限流中',
      tone: 'warning',
      bucket: 'rateLimited',
      routingBlocked: true
    }
  }

  if (isKiroQuotaExhausted(account)) {
    return {
      state: 'quota_exhausted',
      label: '配额耗尽',
      tone: 'warning',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (account.tempUnavailable || account.overloadStatus?.isOverloaded) {
    return {
      state: 'temp_unavailable',
      label: suspendedCooldown ? '暂停冷却' : '临时暂停',
      tone: 'warning',
      bucket: 'other',
      routingBlocked: true
    }
  }

  if (!schedulable) {
    return {
      state: 'paused',
      label: '已暂停',
      tone: 'neutral',
      bucket: 'unschedulable',
      routingBlocked: true
    }
  }

  return {
    state: 'active',
    label: '活跃',
    tone: 'success',
    bucket: 'normal',
    routingBlocked: false
  }
}

function attachStatusDetail(account = {}) {
  return {
    ...account,
    statusDetail: buildStatusDetail(account)
  }
}

function toPublicAccount(
  raw = {},
  { tempUnavailable = false, tempUnavailableDetail = null, usage = null } = {}
) {
  const subscriptionExpiresAt = raw.subscriptionExpiresAt || ''

  return attachStatusDetail({
    id: raw.id,
    name: raw.name,
    description: raw.description || '',
    accountType: raw.accountType || 'shared',
    platform: 'kiro',
    status: raw.status,
    isActive: toBoolean(raw.isActive),
    schedulable: raw.schedulable !== false && raw.schedulable !== 'false',
    errorMessage: raw.errorMessage,
    createdAt: raw.createdAt || '',
    lastRefreshAt: raw.lastRefreshAt,
    lastUsedAt: raw.lastUsedAt,
    ownerName: raw.ownerName || raw.ownerDisplayName || '',
    ownerDisplayName: raw.ownerDisplayName || raw.ownerName || '',
    ownerEmail: raw.ownerEmail || '',
    region: raw.region || '',
    startUrl: raw.startUrl || '',
    rateLimitStatus: raw.rateLimitStatus,
    overloadStatus: raw.overloadStatus,
    tempUnavailable: toBoolean(tempUnavailable),
    tempUnavailableDetail:
      tempUnavailableDetail && typeof tempUnavailableDetail === 'object'
        ? tempUnavailableDetail
        : null,
    authenticationMethod: normalizeAuthenticationMethod(raw.authenticationMethod || raw.authMethod),
    tokenExpiresAt: raw.tokenExpiresAt || raw.expiresAt || '',
    subscriptionExpiresAt,
    expiresAt: subscriptionExpiresAt,
    ...(usage && typeof usage === 'object' ? { usage } : {})
  })
}

async function attachUsageStats(
  accounts = [],
  {
    loadUsage = typeof redis.getAccountUsageStats === 'function'
      ? (...args) => redis.getAccountUsageStats(...args)
      : null
  } = {}
) {
  if (typeof loadUsage !== 'function') {
    return accounts
  }

  return Promise.all(
    accounts.map(async (account) => {
      try {
        const usage = await loadUsage(account.id, 'kiro')
        if (usage && typeof usage === 'object') {
          return { ...account, usage }
        }
      } catch {
        // Usage hydration is best-effort for the account list.
      }

      return account
    })
  )
}

async function attachQuotaSnapshots(
  accounts = [],
  {
    loadBalance = typeof redis.getAccountBalance === 'function'
      ? (...args) => redis.getAccountBalance(...args)
      : null
  } = {}
) {
  if (typeof loadBalance !== 'function') {
    return accounts
  }

  return Promise.all(
    accounts.map(async (account) => {
      try {
        const snapshot = normalizeKiroQuotaSnapshot(await loadBalance('kiro', account.id))
        if (snapshot) {
          return attachStatusDetail({ ...account, kiroQuota: snapshot })
        }
      } catch {
        // Quota hydration is best-effort for the account list.
      }

      return account
    })
  )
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
  const clientSecret = typeof account.clientSecret === 'string' ? account.clientSecret.trim() : ''
  const region =
    typeof account.region === 'string' && account.region.trim()
      ? account.region.trim()
      : 'us-east-1'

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
  const runtimeProtectionActive =
    toBoolean(account.tempUnavailableAutoStopped) || isRateLimited(account.rateLimitStatus)
  const canAutoResumeScheduling = !hasExplicitSoftPause(account) && !runtimeProtectionActive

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
    ...((account.status === 'created' || account.status === 'temp_error') && canAutoResumeScheduling
      ? { schedulable: 'true' }
      : {})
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
    message.includes('token expiry metadata is invalid') ||
    message.includes('token expiry metadata is missing') ||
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

  const isBlocked403 =
    statusCode === 403 &&
    [
      'account_suspended',
      'temporarily_suspended',
      'suspended',
      'banned',
      'disabled',
      'account has been',
      'entitlement',
      'subscription entitlement',
      'revoked'
    ].some((keyword) => message.includes(keyword))

  if (isBlocked403) {
    return {
      classification: 'suspended',
      reason: SUSPENDED_COOLDOWN_REASON,
      targetStatus: 'active',
      reauthRequired: false
    }
  }

  const isAuthFailure =
    statusCode === 401 ||
    (statusCode === 403 &&
      [
        'invalid refresh token',
        'refresh token invalid',
        'refresh token expired',
        'token invalid',
        'token expired',
        'token has expired',
        'expired token',
        'unauthorized'
      ].some((keyword) => message.includes(keyword))) ||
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
    targetStatus: 'temp_error',
    reauthRequired: false
  }
}

async function recordAuditEvent(
  accountId,
  eventType,
  payload = {},
  {
    now = Date.now(),
    client = null,
    maxRecords = KIRO_AUDIT_MAX_RECORDS,
    ttlSeconds = KIRO_AUDIT_TTL_SECONDS
  } = {}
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

function calculateRateLimitCooldownMs(attempt = 0) {
  const normalizedAttempt = Number.isFinite(Number(attempt))
    ? Math.max(0, Math.floor(Number(attempt)))
    : 0
  return Math.min(
    DEFAULT_RATE_LIMIT_COOLDOWN_MS * 2 ** normalizedAttempt,
    MAX_RATE_LIMIT_COOLDOWN_MS
  )
}

async function markAccountRateLimited(
  accountId,
  {
    now = Date.now(),
    attempt = 0,
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent
  } = {}
) {
  const account = await loadAccount(accountId)
  if (!account || !account.id) {
    return { accountId, rateLimited: false, reason: 'not_found' }
  }

  if (isAutoProtectionDisabled(account)) {
    return { accountId, rateLimited: false, skipped: true, reason: 'auto_protection_disabled' }
  }

  const cooldownMs = calculateRateLimitCooldownMs(attempt)
  const limitedAt = new Date(now).toISOString()
  const rateLimitEndAt = new Date(now + cooldownMs).toISOString()
  const updates = {
    rateLimitStatus: 'limited',
    rateLimitedAt: limitedAt,
    rateLimitEndAt,
    rateLimitAutoStopped: 'true',
    schedulable: 'false',
    errorMessage: 'Kiro runtime rate limited (429)'
  }

  await persistAccount(accountId, updates)
  await recordAccountAuditEvent(accountId, 'rate_limited', {
    status: account.status || 'active',
    cooldownSeconds: Math.floor(cooldownMs / 1000),
    rateLimitEndAt,
    attempt: Number.isFinite(Number(attempt)) ? Math.max(0, Math.floor(Number(attempt))) : 0
  })

  return {
    accountId,
    rateLimited: true,
    cooldownSeconds: Math.floor(cooldownMs / 1000),
    rateLimitEndAt
  }
}

async function markAccountUsed(
  accountId,
  {
    now = Date.now(),
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args)
  } = {}
) {
  const account = await loadAccount(accountId)
  if (!account || !account.id) {
    return { accountId, marked: false, reason: 'not_found' }
  }

  const lastUsedAt = new Date(now).toISOString()
  await persistAccount(accountId, { lastUsedAt })

  return {
    accountId,
    marked: true,
    lastUsedAt
  }
}

async function markAccountBlocked(
  accountId,
  reason = 'Kiro runtime reported the account as suspended',
  {
    now = Date.now(),
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent
  } = {}
) {
  const account = await loadAccount(accountId)
  if (!account || !account.id) {
    return { accountId, blocked: false, reason: 'not_found' }
  }

  if (isAutoProtectionDisabled(account)) {
    return { accountId, blocked: false, skipped: true, reason: 'auto_protection_disabled' }
  }

  const message =
    typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Kiro runtime reported the account as suspended'
  const updates = {
    status: 'blocked',
    schedulable: 'false',
    errorMessage: message,
    rateLimitStatus: '',
    rateLimitedAt: '',
    rateLimitEndAt: '',
    rateLimitAutoStopped: ''
  }

  await persistAccount(accountId, updates)
  await recordAccountAuditEvent(accountId, 'account_blocked', {
    status: 'blocked',
    message,
    timestamp: new Date(now).toISOString()
  })

  return {
    accountId,
    blocked: true,
    status: 'blocked'
  }
}

async function markAccountSuspended(
  accountId,
  reason = 'Kiro runtime reported the account as suspended',
  {
    now = Date.now(),
    cooldownMs = SUSPENDED_COOLDOWN_MS,
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent,
    markTempUnavailable = (...args) => upstreamErrorHelper.markTempUnavailable(...args),
    additionalUpdates = {}
  } = {}
) {
  const account = await loadAccount(accountId)
  if (!account || !account.id) {
    return { accountId, suspended: false, reason: 'not_found' }
  }

  if (isAutoProtectionDisabled(account)) {
    return { accountId, suspended: false, skipped: true, reason: 'auto_protection_disabled' }
  }

  const message =
    typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Kiro runtime reported the account as suspended'
  const normalizedCooldownMs =
    Number.isFinite(Number(cooldownMs)) && Number(cooldownMs) > 0
      ? Math.floor(Number(cooldownMs))
      : SUSPENDED_COOLDOWN_MS
  const cooldownSeconds = Math.max(1, Math.floor(normalizedCooldownMs / 1000))
  const recoveryAt = new Date(now + normalizedCooldownMs).toISOString()
  const nextStatus = account.status === 'created' ? 'created' : 'active'
  const updates = {
    status: nextStatus,
    schedulable: 'false',
    tempUnavailableAutoStopped: 'true',
    errorMessage: message,
    nextRefreshAfter: recoveryAt,
    rateLimitStatus: '',
    rateLimitedAt: '',
    rateLimitEndAt: '',
    rateLimitAutoStopped: '',
    ...additionalUpdates
  }

  await persistAccount(accountId, updates)
  await markTempUnavailable(accountId, 'kiro', 403, cooldownSeconds, {
    reason: SUSPENDED_COOLDOWN_REASON,
    message,
    cooldownSeconds,
    recoveryAt
  }).catch(() => {})
  await recordAccountAuditEvent(accountId, 'account_suspended', {
    status: nextStatus,
    message,
    cooldownReason: SUSPENDED_COOLDOWN_REASON,
    cooldownSeconds,
    recoveryAt
  })

  return {
    accountId,
    suspended: true,
    status: nextStatus,
    cooldownReason: SUSPENDED_COOLDOWN_REASON,
    cooldownSeconds,
    recoveryAt,
    nextRefreshAfter: recoveryAt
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
  const { timestamp: tokenExpiresAt } = getTokenExpiryState(account)
  const failureMessage = buildRefreshFailureMessage(error)
  const failure = classifyRefreshFailure(error)

  if (tokenExpiresAt !== null && tokenExpiresAt > now && account.accessToken) {
    const nextRefreshAfter = new Date(now + REFRESH_RETRY_BACKOFF_MS).toISOString()
    const runtimeProtectionActive =
      toBoolean(account.tempUnavailableAutoStopped) || isRateLimited(account.rateLimitStatus)
    const canAutoResumeScheduling = !hasExplicitSoftPause(account) && !runtimeProtectionActive
    const shouldAutoResumeScheduling = account.status === 'temp_error' && canAutoResumeScheduling
    const updates = {
      lastRefreshError: failureMessage,
      nextRefreshAfter,
      status: account.status === 'temp_error' ? 'active' : account.status || 'active',
      ...(shouldAutoResumeScheduling ? { schedulable: 'true', errorMessage: '' } : {})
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

    const stateChanged =
      updates.status !== account.status ||
      (Object.prototype.hasOwnProperty.call(updates, 'schedulable') &&
        updates.schedulable !== account.schedulable)

    return {
      accountId,
      refreshed: false,
      deferred: true,
      usedExistingToken: true,
      classification: failure.classification,
      reason: failure.reason,
      ...(stateChanged ? { status: updates.status } : {}),
      ...(Object.prototype.hasOwnProperty.call(updates, 'schedulable')
        ? { schedulable: updates.schedulable }
        : {}),
      nextRefreshAfter,
      error: error.message || String(error)
    }
  }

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

  if (failure.classification === 'suspended') {
    const suspendedResult = await markAccountSuspended(accountId, error.message || failureMessage, {
      now,
      loadAccount: async () => account,
      persistAccount,
      recordAuditEvent: recordRefreshAuditEvent,
      additionalUpdates: {
        lastRefreshError: failureMessage
      }
    })

    await recordRefreshAuditEvent(accountId, 'refresh_failed', {
      classification: failure.classification,
      reason: failure.reason,
      status: suspendedResult.status,
      nextRefreshAfter: suspendedResult.nextRefreshAfter,
      cooldownSeconds: suspendedResult.cooldownSeconds,
      message: failureMessage
    })

    return {
      accountId,
      refreshed: false,
      failed: true,
      classification: failure.classification,
      reason: failure.reason,
      status: suspendedResult.status,
      nextRefreshAfter: suspendedResult.nextRefreshAfter,
      cooldownSeconds: suspendedResult.cooldownSeconds,
      error: error.message || String(error)
    }
  }

  const nextRefreshAfter =
    failure.targetStatus === 'temp_error'
      ? new Date(now + REFRESH_RETRY_BACKOFF_MS).toISOString()
      : ''
  const updates = {
    status: failure.targetStatus,
    schedulable: 'false',
    errorMessage: failure.reauthRequired
      ? 'Kiro credentials require re-authentication after refresh failure'
      : error.message || failureMessage,
    lastRefreshError: failureMessage,
    nextRefreshAfter
  }

  await persistAccount(accountId, updates)
  await recordRefreshAuditEvent(accountId, 'refresh_failed', {
    classification: failure.classification,
    reason: failure.reason,
    status: updates.status,
    nextRefreshAfter,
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
    nextRefreshAfter,
    error: error.message || String(error)
  }
}

async function getAllAccounts(options = {}) {
  const { loadUsage, loadBalance, ...reconcileOptions } = options || {}
  const accounts = await reconcileAllAccountStates(reconcileOptions)
  const accountsWithUsage = await attachUsageStats(accounts, { loadUsage })
  return attachQuotaSnapshots(accountsWithUsage, { loadBalance })
}

async function getAccount(accountId) {
  const account = await redis.getKiroAccount(accountId)
  if (!account || !account.id) {
    return null
  }
  return account
}

async function getPublicAccount(accountId, options = {}) {
  const account = await getAccount(accountId)
  if (!account) {
    return null
  }

  const {
    loadUsage,
    loadBalance,
    overlayStateKnown: overlayStateKnownOption,
    ...reconcileOptions
  } = options || {}
  let resolvedTempUnavailableMap = reconcileOptions.tempUnavailableMap
  let resolvedOverlayStateKnown = overlayStateKnownOption

  if (resolvedTempUnavailableMap === undefined && resolvedOverlayStateKnown === undefined) {
    const resolvedOverlayState = await getTempUnavailableMap()
    resolvedTempUnavailableMap = resolvedOverlayState.tempUnavailableMap
    resolvedOverlayStateKnown = resolvedOverlayState.overlayStateKnown
  } else if (resolvedTempUnavailableMap !== undefined && resolvedOverlayStateKnown === undefined) {
    resolvedOverlayStateKnown = true
  }

  const reconciledAccount = await reconcileAccountState(account, {
    ...reconcileOptions,
    ...(resolvedTempUnavailableMap !== undefined
      ? { tempUnavailableMap: resolvedTempUnavailableMap }
      : {}),
    ...(resolvedOverlayStateKnown !== undefined
      ? { overlayStateKnown: resolvedOverlayStateKnown }
      : {})
  })
  let publicAccount = reconciledAccount

  if (!publicAccount) {
    return null
  }

  if (typeof loadUsage === 'function') {
    ;[publicAccount] = await attachUsageStats([publicAccount], { loadUsage })
  }

  if (typeof loadBalance === 'function') {
    ;[publicAccount] = await attachQuotaSnapshots([publicAccount], { loadBalance })
  }

  return publicAccount
}

async function getAllBalanceSourceAccounts() {
  const accounts = await redis.getAllKiroAccounts()
  if (!Array.isArray(accounts)) {
    return []
  }
  return accounts.filter((account) => account && account.id)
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

function buildRefreshLockKey(accountId, platform = 'kiro', lockService = tokenRefreshService) {
  if (lockService && typeof lockService.buildRefreshLockKey === 'function') {
    return lockService.buildRefreshLockKey(accountId, platform)
  }

  if (platform === 'kiro') {
    return `kiro:refresh_lock:${accountId}`
  }

  return `token_refresh_lock:${platform}:${accountId}`
}

async function probeRefreshLockState(
  accountId,
  platform = 'kiro',
  lockService = tokenRefreshService
) {
  const client = redis.getClientSafe()

  if (!client || typeof client.exists !== 'function') {
    throw new Error('refresh lock probe client unavailable')
  }

  const lockKey = buildRefreshLockKey(accountId, platform, lockService)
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
  const acquired = await lockService.acquireRefreshLock(accountId, 'kiro', { strict: true })

  if (acquired || typeof lockService.buildRefreshLockKey === 'function') {
    return acquired
  }

  try {
    const { locked } = await probeRefreshLockState(accountId, 'kiro', lockService)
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
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordAuditEvent: recordAccountAuditEvent = recordAuditEvent,
    clearTempUnavailable = upstreamErrorHelper.clearTempUnavailable
  } = {}
) {
  const rawAccount =
    typeof accountOrId === 'string' ? await loadAccount(accountOrId) : { ...accountOrId }

  if (!rawAccount || !rawAccount.id) {
    return null
  }

  const legacyCreatedPromotion = canAutoPromoteLegacyCreatedOidcAccount(rawAccount, now)
    ? {
        status: 'active',
        schedulable: 'true'
      }
    : {}
  const effectiveRawAccount =
    Object.keys(legacyCreatedPromotion).length > 0
      ? {
          ...rawAccount,
          ...legacyCreatedPromotion
        }
      : rawAccount

  const tempOverlayKey = `kiro:${rawAccount.id}`
  let tempOverlayEntry = overlayStateKnown ? tempUnavailableMap?.[tempOverlayKey] : null
  const tempUnavailableAutoStopped = toBoolean(rawAccount.tempUnavailableAutoStopped)
  const initialTempUnavailable = overlayStateKnown
    ? isTempUnavailableOverlayActive(tempOverlayEntry, now)
    : tempUnavailableAutoStopped
  const publicAccount = toPublicAccount(effectiveRawAccount, {
    tempUnavailable: initialTempUnavailable,
    tempUnavailableDetail: buildPublicTempUnavailableDetail(
      tempOverlayEntry,
      initialTempUnavailable
    )
  })
  const tokenExpiryValidationError = getTokenExpiryValidationError(rawAccount)
  const tokenExpiryErrorMessage = tokenExpiryValidationError?.message
  const alreadyPersistedTokenExpiryError =
    rawAccount.status === 'error' &&
    !publicAccount.schedulable &&
    rawAccount.errorMessage === tokenExpiryErrorMessage

  const tempOverlayMarkedAt = parseTime(tempOverlayEntry?.markedAt)
  const lastUsedAt = parseTime(rawAccount.lastUsedAt)
  const successRecoveredTempUnavailable = Boolean(
    overlayStateKnown &&
      tempOverlayEntry &&
      tempOverlayMarkedAt !== null &&
      lastUsedAt !== null &&
      lastUsedAt > tempOverlayMarkedAt
  )
  const expiredTempUnavailable = Boolean(
    overlayStateKnown && tempOverlayEntry && !isTempUnavailableOverlayActive(tempOverlayEntry, now)
  )
  let tempOverlayCleared = false
  let tempOverlayActive = initialTempUnavailable

  if (successRecoveredTempUnavailable || expiredTempUnavailable) {
    const cleared = await clearTempUnavailable(publicAccount.id, 'kiro').catch(() => false)

    if (cleared === true) {
      tempOverlayEntry = null
      tempOverlayCleared = true
      tempOverlayActive = false

      if (
        tempUnavailableMap &&
        Object.prototype.hasOwnProperty.call(tempUnavailableMap, tempOverlayKey)
      ) {
        delete tempUnavailableMap[tempOverlayKey]
      }
    } else {
      tempOverlayActive = true
      // Keep the authoritative overlay active for this reconciliation pass.
    }
  }

  const rateLimited = isRateLimited(rawAccount.rateLimitStatus)
  const cooldownEndState = getExpiryState(rawAccount.rateLimitEndAt)
  const cooldownEndsAt = cooldownEndState.timestamp
  const cooldownMetadataBlocking = Boolean(
    rateLimited && (cooldownEndState.missing || cooldownEndState.invalid)
  )
  const cooldownActive = Boolean(
    rateLimited && (cooldownMetadataBlocking || (cooldownEndsAt !== null && cooldownEndsAt > now))
  )
  const cooldownExpired = Boolean(
    rateLimited &&
      !cooldownMetadataBlocking &&
      rawAccount.rateLimitEndAt &&
      cooldownEndsAt !== null &&
      cooldownEndsAt <= now
  )
  const rateLimitBlockingAfterRecovery = rateLimited && !cooldownExpired
  const explicitSoftPause = hasExplicitSoftPause(rawAccount)
  const staleActiveTempProtection =
    overlayStateKnown &&
    !tempOverlayActive &&
    publicAccount.status === 'active' &&
    !publicAccount.schedulable &&
    !explicitSoftPause &&
    !rateLimitBlockingAfterRecovery
  const tempUnavailableRecovered =
    overlayStateKnown &&
    !tempOverlayActive &&
    (tempOverlayCleared ||
      tempUnavailableAutoStopped ||
      staleActiveTempProtection ||
      publicAccount.status === 'temp_error')
  const canAutoRecoverState = publicAccount.isActive && !hasHardBlockingStatus(publicAccount.status)
  const canAutoEnableSchedulable =
    canAutoRecoverState && !['created', 'temp_error'].includes(publicAccount.status)
  const rateLimitAutoStopped = toBoolean(rawAccount.rateLimitAutoStopped)
  const canAutoEnableAfterCooldown =
    canAutoEnableSchedulable &&
    !explicitSoftPause &&
    !tempOverlayActive &&
    (rateLimitAutoStopped || cooldownExpired)
  const canAutoEnableAfterTempUnavailable =
    canAutoEnableSchedulable &&
    publicAccount.status !== 'temp_error' &&
    !explicitSoftPause &&
    !rateLimitBlockingAfterRecovery &&
    tempUnavailableRecovered
  const updates = {
    ...legacyCreatedPromotion
  }

  if (explicitSoftPause && publicAccount.schedulable) {
    updates.schedulable = 'false'
  }

  if (publicAccount.status === 'created' && publicAccount.schedulable) {
    updates.schedulable = 'false'
  }

  if (tempOverlayActive) {
    if (canAutoRecoverState && publicAccount.schedulable) {
      updates.schedulable = 'false'
      updates.tempUnavailableAutoStopped = 'true'
    }
  } else if (tempUnavailableRecovered && tempUnavailableAutoStopped) {
    updates.tempUnavailableAutoStopped = ''
  }

  if (cooldownActive && publicAccount.schedulable) {
    updates.schedulable = 'false'
    updates.rateLimitAutoStopped = 'true'
  }

  if (cooldownExpired) {
    updates.rateLimitStatus = ''
    updates.rateLimitedAt = ''
    updates.rateLimitEndAt = ''
    if (rateLimitAutoStopped) {
      updates.rateLimitAutoStopped = ''
    }
    if (canAutoEnableAfterCooldown) {
      updates.schedulable = 'true'
    }
  }

  if (tempUnavailableRecovered && canAutoEnableAfterTempUnavailable) {
    updates.schedulable = 'true'
  }

  if (tokenExpiryValidationError && !alreadyPersistedTokenExpiryError) {
    updates.status = 'error'
    updates.schedulable = 'false'
    updates.errorMessage = tokenExpiryErrorMessage
  }

  const runtimeRecovered = cooldownExpired || tempUnavailableRecovered
  const finalStatus = updates.status || rawAccount.status
  const finalTempUnavailable = overlayStateKnown ? tempOverlayActive : tempUnavailableAutoStopped
  const finalRateLimited = cooldownActive || rateLimitBlockingAfterRecovery

  if (
    !tokenExpiryValidationError &&
    runtimeRecovered &&
    finalStatus === 'active' &&
    !finalTempUnavailable &&
    !finalRateLimited
  ) {
    updates.errorMessage = ''
  }

  if (!Object.keys(updates).length) {
    return toPublicAccount(rawAccount, {
      tempUnavailable: finalTempUnavailable,
      tempUnavailableDetail: buildPublicTempUnavailableDetail(
        tempOverlayEntry,
        finalTempUnavailable
      )
    })
  }

  const mergedAccount = {
    ...rawAccount,
    ...updates
  }

  await persistAccount(publicAccount.id, updates)

  const reconciledAccount = toPublicAccount(mergedAccount, {
    tempUnavailable: finalTempUnavailable,
    tempUnavailableDetail: buildPublicTempUnavailableDetail(tempOverlayEntry, finalTempUnavailable)
  })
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

  if (initialTempUnavailable !== finalTempUnavailable) {
    changedFields.push('tempUnavailable')
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, 'errorMessage') &&
    `${updates.errorMessage}` !== `${rawAccount.errorMessage}`
  ) {
    changedFields.push('errorMessage')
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

async function reconcileAllAccountStates({
  tempUnavailableMap,
  now = Date.now(),
  loadAccounts = (...args) => redis.getAllKiroAccounts(...args),
  persistAccount = (...args) => redis.setKiroAccount(...args),
  recordAuditEvent: recordAccountAuditEvent = recordAuditEvent
} = {}) {
  const { tempUnavailableMap: currentTempUnavailableMap, overlayStateKnown } =
    await getTempUnavailableMap(tempUnavailableMap)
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
    .filter((account) => ['active', 'created', 'temp_error'].includes(account.status))
}

function pickFirstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }

  return ''
}

function hasUsableAuthSessionTokens(sessionResult = {}) {
  return Boolean(
    pickFirstNonEmptyString(sessionResult.accessToken) &&
      pickFirstNonEmptyString(sessionResult.tokenExpiresAt)
  )
}

function canAutoPromoteLegacyCreatedOidcAccount(account = {}, now = Date.now()) {
  if (account.status !== 'created' || !toBoolean(account.isActive, false)) {
    return false
  }

  const authenticationMethod = normalizeAuthenticationMethod(
    account.authenticationMethod || account.authMethod
  )
  if (!['idc', 'builder_id'].includes(authenticationMethod)) {
    return false
  }

  const accessToken = pickFirstNonEmptyString(account.accessToken)
  const refreshToken = pickFirstNonEmptyString(account.refreshToken)
  const clientId = pickFirstNonEmptyString(account.clientId)
  const clientSecret = pickFirstNonEmptyString(account.clientSecret)
  const tokenExpiryState = getTokenExpiryState(account)

  if (!accessToken || !refreshToken || !clientId || !clientSecret) {
    return false
  }

  if (tokenExpiryState.invalid || tokenExpiryState.timestamp === null) {
    return false
  }

  return tokenExpiryState.timestamp > now
}

function deriveOnboardingStatus(sessionResult = {}, existingAccount = {}) {
  const requestedStatus = pickFirstNonEmptyString(
    sessionResult.status,
    existingAccount.status
  ).toLowerCase()

  if (['blocked', 'error', 'temp_error', 'unauthorized'].includes(requestedStatus)) {
    return requestedStatus
  }

  if (requestedStatus === 'active' && hasUsableAuthSessionTokens(sessionResult)) {
    return 'active'
  }

  return existingAccount.status || 'created'
}

function deriveOnboardingSchedulable(status, sessionResult = {}, existingAccount = {}) {
  if (status !== 'active') {
    return 'false'
  }

  if (sessionResult.schedulable === true || sessionResult.schedulable === 'true') {
    return 'true'
  }

  if (sessionResult.schedulable === false || sessionResult.schedulable === 'false') {
    return 'false'
  }

  if (existingAccount.schedulable === 'true' || existingAccount.schedulable === true) {
    return 'true'
  }

  return hasUsableAuthSessionTokens(sessionResult) ? 'true' : 'false'
}

function buildOnboardingAccountRecord(
  accountId,
  source = {},
  existingAccount = {},
  now = Date.now()
) {
  const authenticationMethod = normalizeAuthenticationMethod(
    source.authenticationMethod ||
      source.authMethod ||
      source.method ||
      existingAccount.authenticationMethod
  )
  const status = deriveOnboardingStatus(source, existingAccount)
  const accessToken = pickFirstNonEmptyString(source.accessToken, existingAccount.accessToken)
  const refreshToken = pickFirstNonEmptyString(source.refreshToken, existingAccount.refreshToken)
  const tokenExpiresAt = pickFirstNonEmptyString(
    source.tokenExpiresAt,
    existingAccount.tokenExpiresAt
  )
  const errorMessage = ['blocked', 'error', 'temp_error', 'unauthorized'].includes(status)
    ? pickFirstNonEmptyString(source.errorMessage, existingAccount.errorMessage)
    : ''

  return {
    ...existingAccount,
    id: accountId,
    name: pickFirstNonEmptyString(source.name, existingAccount.name, accountId),
    platform: 'kiro',
    accountType: pickFirstNonEmptyString(source.accountType, existingAccount.accountType, 'shared'),
    authenticationMethod,
    status,
    isActive: existingAccount.isActive || 'true',
    schedulable: deriveOnboardingSchedulable(status, source, existingAccount),
    createdAt: existingAccount.createdAt || new Date(now).toISOString(),
    errorMessage,
    accessToken,
    refreshToken,
    tokenExpiresAt,
    subscriptionExpiresAt: pickFirstNonEmptyString(
      source.subscriptionExpiresAt,
      existingAccount.subscriptionExpiresAt
    ),
    region: pickFirstNonEmptyString(source.region, existingAccount.region),
    startUrl: pickFirstNonEmptyString(source.startUrl, existingAccount.startUrl),
    clientId: pickFirstNonEmptyString(source.clientId, existingAccount.clientId),
    clientSecret: pickFirstNonEmptyString(source.clientSecret, existingAccount.clientSecret),
    lastRefreshAt: pickFirstNonEmptyString(source.lastRefreshAt, existingAccount.lastRefreshAt)
  }
}

async function createImportedAccount(
  payload = {},
  {
    now = Date.now(),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordOnboardingAuditEvent = recordAuditEvent
  } = {}
) {
  const accountId = payload.accountId || `kiro_${now}`
  const rawAccount = buildOnboardingAccountRecord(
    accountId,
    {
      ...payload,
      method: payload.authenticationMethod || payload.method || 'manual',
      status: 'created',
      schedulable: 'false'
    },
    {},
    now
  )

  await persistAccount(accountId, rawAccount)
  await recordOnboardingAuditEvent(accountId, 'credentials_imported', {
    authenticationMethod: rawAccount.authenticationMethod,
    status: rawAccount.status
  })
  await recordOnboardingAuditEvent(accountId, 'account_created', {
    authenticationMethod: rawAccount.authenticationMethod,
    status: rawAccount.status
  })

  return {
    accountId,
    imported: true,
    method: payload.method || 'manual',
    status: rawAccount.status
  }
}

async function upsertFromAuthSession(
  sessionResult,
  {
    now = Date.now(),
    loadAccount = (...args) => redis.getKiroAccount(...args),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordOnboardingAuditEvent = recordAuditEvent
  } = {}
) {
  const accountId = sessionResult.accountId || `kiro_${now}`
  const existingAccount = (await loadAccount(accountId)) || {}
  const rawAccount = buildOnboardingAccountRecord(accountId, sessionResult, existingAccount, now)

  await persistAccount(accountId, rawAccount)

  if (!existingAccount.id) {
    await recordOnboardingAuditEvent(accountId, 'account_created', {
      authenticationMethod: rawAccount.authenticationMethod,
      status: rawAccount.status
    })
  }

  return {
    id: accountId,
    authenticationMethod: rawAccount.authenticationMethod
  }
}

async function refreshAccountIfNeeded(
  accountId,
  {
    now = Date.now(),
    force = false,
    loadAccount = (...args) => redis.getKiroAccount(...args),
    performRefresh,
    requestRefresh = requestRefreshTokens,
    persistAccount = (...args) => redis.setKiroAccount(...args),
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
      const tokenExpiryValidationError = getTokenExpiryValidationError(currentAccount)
      if (tokenExpiryValidationError) {
        throw tokenExpiryValidationError
      }
      if (!force && !isWithinRefreshLeadWindow(publicAccount, now)) {
        return { accountId, refreshed: false, reason: 'outside_refresh_window' }
      }

      const nextRefreshAfter = parseTime(currentAccount.nextRefreshAfter)
      const hasStoredRefreshBackoff =
        typeof currentAccount.nextRefreshAfter === 'string' &&
        currentAccount.nextRefreshAfter.trim() !== ''
      if (
        !force &&
        ((hasStoredRefreshBackoff && nextRefreshAfter === null) || nextRefreshAfter > now)
      ) {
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
  getAccount,
  getPublicAccount,
  getAllAccounts,
  getAllBalanceSourceAccounts,
  listRefreshableAccounts,
  normalizeAuthenticationMethod,
  createImportedAccount,
  upsertFromAuthSession,
  reconcileAccountState,
  reconcileAllAccountStates,
  isWithinRefreshLeadWindow,
  buildRefreshRequest,
  requestRefreshTokens,
  recordAuditEvent,
  markAccountUsed,
  markAccountRateLimited,
  markAccountBlocked,
  markAccountSuspended,
  refreshAccountIfNeeded,
  _test: {
    buildSuccessfulRefreshUpdates,
    buildRefreshFailureMessage,
    classifyRefreshFailure,
    persistGracefulDegradation
  }
}
