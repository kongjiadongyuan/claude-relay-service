const STATUS_CLASS_MAP = {
  success: 'bg-green-100 text-green-800',
  neutral: 'bg-gray-100 text-gray-800',
  warning: 'bg-orange-100 text-orange-800',
  danger: 'bg-red-100 text-red-800'
}

const STATUS_DOT_CLASS_MAP = {
  success: 'bg-green-500',
  neutral: 'bg-gray-500',
  warning: 'bg-orange-500',
  danger: 'bg-red-500'
}

const toBoolean = (value, fallback = false) => {
  if (value === true || value === 'true') {
    return true
  }
  if (value === false || value === 'false') {
    return false
  }
  return fallback
}

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const getStatusDetail = (account) => {
  if (account?.statusDetail && typeof account.statusDetail === 'object') {
    return account.statusDetail
  }
  return null
}

const isAccountRateLimitedRaw = (account) => {
  if (!account) {
    return false
  }

  if (account.rateLimitStatus) {
    if (typeof account.rateLimitStatus === 'string' && account.rateLimitStatus === 'limited') {
      return true
    }
    if (
      typeof account.rateLimitStatus === 'object' &&
      account.rateLimitStatus.isRateLimited === true
    ) {
      return true
    }
  }

  return false
}

const isQuotaExceededFallback = (account) => {
  if (!account || typeof account !== 'object') {
    return false
  }

  if (
    account.quotaAutoStopped === 'true' ||
    account.quotaAutoStopped === true ||
    account.quotaStoppedAt
  ) {
    return true
  }

  const quota = account.kiroQuota?.quota
  if (!quota || typeof quota !== 'object') {
    return false
  }

  if (quota.exhausted === true || quota.isExhausted === true) {
    return true
  }

  const aggregateRemainingQuota = toNumber(quota.aggregateRemainingQuota)
  const aggregateTotalLimit = toNumber(quota.aggregateTotalLimit)
  const aggregateCurrentUsage = toNumber(quota.aggregateCurrentUsage)

  if (
    aggregateRemainingQuota !== null &&
    (aggregateTotalLimit !== null || aggregateCurrentUsage !== null)
  ) {
    return aggregateRemainingQuota <= 0
  }

  const remainingQuota = toNumber(quota.remainingQuota ?? quota.remaining)
  const totalLimit = toNumber(quota.totalLimit ?? quota.total ?? quota.limit)
  const currentUsage = toNumber(quota.currentUsage ?? quota.used ?? quota.usage)

  if (
    remainingQuota !== null &&
    remainingQuota <= 0 &&
    (totalLimit !== null || currentUsage !== null)
  ) {
    return true
  }

  return totalLimit !== null && currentUsage !== null && currentUsage >= totalLimit
}

const getResolvedStatusDetail = (account) => {
  const detail = getStatusDetail(account)
  const isActive = toBoolean(account?.isActive, true)
  const isRateLimited = isAccountRateLimitedRaw(account) || detail?.state === 'rate_limited'
  const isKiroAccount = account?.platform === 'kiro'
  const isSuspendedCooldown =
    account?.tempUnavailableDetail?.reason === 'account_suspended' ||
    account?.tempUnavailable?.reason === 'account_suspended'

  if (account?.status === 'created') {
    return (
      detail || {
        state: 'created',
        label: '待验证',
        tone: 'neutral',
        bucket: 'other'
      }
    )
  }

  if (account?.status === 'blocked') {
    return (
      detail || {
        state: 'blocked',
        label: '已封锁',
        tone: 'danger',
        bucket: 'other'
      }
    )
  }

  if (account?.status === 'unauthorized') {
    return (
      detail || {
        state: 'unauthorized',
        label: isKiroAccount ? '待重新登录' : '未授权',
        tone: 'danger',
        bucket: 'other'
      }
    )
  }

  if (account?.status === 'error') {
    return (
      detail || {
        state: 'error',
        label: '错误',
        tone: 'danger',
        bucket: 'other'
      }
    )
  }

  if (account?.status === 'temp_error') {
    return (
      detail || {
        state: 'temp_error',
        label: '临时异常',
        tone: 'warning',
        bucket: 'other'
      }
    )
  }

  if (!isActive) {
    return detail?.state === 'disabled'
      ? detail
      : {
          state: 'disabled',
          label: '已停用',
          tone: 'neutral',
          bucket: 'other'
        }
  }

  if (isRateLimited) {
    return detail?.state === 'rate_limited'
      ? detail
      : {
          state: 'rate_limited',
          label: '限流中',
          tone: 'warning',
          bucket: 'rateLimited'
        }
  }

  if (isQuotaExceededFallback(account)) {
    return {
      ...(detail && typeof detail === 'object' ? detail : {}),
      state: 'quota_exhausted',
      label: '快照显示耗尽',
      tone: detail?.tone || 'warning',
      bucket: detail?.bucket || 'other'
    }
  }

  if (
    account?.tempUnavailable ||
    account?.tempUnavailableDetail ||
    account?.overloadStatus?.isOverloaded
  ) {
    return detail?.state === 'temp_unavailable'
      ? {
          ...detail,
          ...(isSuspendedCooldown ? { label: '暂停冷却' } : {})
        }
      : {
          state: 'temp_unavailable',
          label: isSuspendedCooldown ? '暂停冷却' : '临时暂停',
          tone: 'warning',
          bucket: 'other'
        }
  }

  if (account?.schedulable === false) {
    return detail?.state === 'paused'
      ? detail
      : {
          state: 'paused',
          label: '已暂停',
          tone: 'neutral',
          bucket: 'unschedulable'
        }
  }

  return (
    detail || {
      state: 'active',
      label: isKiroAccount ? '活跃' : '正常',
      tone: 'success',
      bucket: 'normal'
    }
  )
}

export const isAccountRateLimited = (account) =>
  getResolvedStatusDetail(account).bucket === 'rateLimited'

export const getAccountOverviewBucket = (account) => getResolvedStatusDetail(account).bucket

export const getAccountStatusText = (account) => getResolvedStatusDetail(account).label

export const getAccountStatusClass = (account) => {
  const tone = getResolvedStatusDetail(account).tone
  return STATUS_CLASS_MAP[tone] || STATUS_CLASS_MAP.neutral
}

export const getAccountStatusDotClass = (account) => {
  const tone = getResolvedStatusDetail(account).tone
  return STATUS_DOT_CLASS_MAP[tone] || STATUS_DOT_CLASS_MAP.neutral
}
