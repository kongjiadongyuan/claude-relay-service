const kiroAccountService = require('../account/kiroAccountService')

function parseTime(value) {
  if (!value) {
    return null
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function hasUsableToken(account, now = Date.now()) {
  const expiresAt = parseTime(account?.tokenExpiresAt)

  if (expiresAt === null) {
    return false
  }

  return expiresAt > now
}

function compareByLastUsedAt(left, right) {
  const leftLastUsedAt = parseTime(left?.lastUsedAt)
  const rightLastUsedAt = parseTime(right?.lastUsedAt)

  if (leftLastUsedAt === null && rightLastUsedAt === null) {
    return String(left?.id || '').localeCompare(String(right?.id || ''))
  }

  if (leftLastUsedAt === null) {
    return -1
  }

  if (rightLastUsedAt === null) {
    return 1
  }

  if (leftLastUsedAt !== rightLastUsedAt) {
    return leftLastUsedAt - rightLastUsedAt
  }

  return String(left?.id || '').localeCompare(String(right?.id || ''))
}

function shouldReloadAfterRefresh(refreshResult) {
  if (!refreshResult) {
    return false
  }

  if (
    ['outside_refresh_window', 'not_found', 'refresh_locked', 'refresh_backoff_active'].includes(
      refreshResult.reason
    )
  ) {
    return false
  }

  return Boolean(
    refreshResult.refreshed ||
      refreshResult.failed ||
      refreshResult.unauthorized ||
      refreshResult.status
  )
}

async function reconcileRuntimeState({ tempUnavailableMap, now = Date.now() } = {}) {
  const accounts = await kiroAccountService.reconcileAllAccountStates({
    tempUnavailableMap,
    now
  })
  let shouldReloadAccounts = false

  for (const account of accounts) {
    if (!account.isActive || !['active', 'created', 'temp_error'].includes(account.status)) {
      continue
    }

    if (!kiroAccountService.isWithinRefreshLeadWindow(account, now)) {
      continue
    }

    try {
      const refreshResult = await kiroAccountService.refreshAccountIfNeeded(account.id, { now })

      if (shouldReloadAfterRefresh(refreshResult)) {
        shouldReloadAccounts = true
      }
    } catch {
      shouldReloadAccounts = true
    }
  }

  if (!shouldReloadAccounts) {
    return accounts
  }

  return kiroAccountService.reconcileAllAccountStates({
    tempUnavailableMap,
    now
  })
}

async function listSchedulableAccounts({ tempUnavailableMap, now = Date.now() } = {}) {
  const accounts = await reconcileRuntimeState({ tempUnavailableMap, now })

  return accounts
    .filter((account) => account.isActive)
    .filter((account) => account.schedulable)
    .filter((account) => !account.tempUnavailable)
    .filter((account) => hasUsableToken(account, now))
    .filter(
      (account) => !['error', 'blocked', 'unauthorized', 'temp_error'].includes(account.status)
    )
    .sort(compareByLastUsedAt)
}

module.exports = {
  listSchedulableAccounts,
  reconcileRuntimeState
}
