const redis = require('../../models/redis')

function toBoolean(value, fallback = false) {
  if (value === true || value === 'true') {
    return true
  }
  if (value === false || value === 'false') {
    return false
  }
  return fallback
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
    tempUnavailable: raw.tempUnavailable,
    authenticationMethod: raw.authenticationMethod || 'manual',
    tokenExpiresAt: raw.expiresAt || '',
    subscriptionExpiresAt,
    expiresAt: subscriptionExpiresAt
  }
}

async function getAllAccounts() {
  const accounts = await redis.getAllKiroAccounts()
  return accounts.map((account) => toPublicAccount(account))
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

async function upsertFromAuthSession(sessionResult) {
  return {
    id: sessionResult.accountId || `kiro_${Date.now()}`,
    authenticationMethod: normalizeAuthenticationMethod(sessionResult.method)
  }
}

module.exports = {
  toPublicAccount,
  getAllAccounts,
  normalizeAuthenticationMethod,
  upsertFromAuthSession
}
