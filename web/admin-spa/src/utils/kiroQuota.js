const hasDisplayValue = (value) => value !== null && value !== undefined && value !== ''

const KIRO_QUOTA_RUNTIME_NOTE =
  '配额快照仅用于观测；CRS 不会仅因快照值提前停止调度，实际摘流以 Kiro 运行时拒绝/限流为准。'

const KIRO_QUOTA_EXHAUSTED_NOTE =
  '当前快照显示额度已用尽；若上游仍接受请求，CRS 仍会继续调度，直到运行时明确拒绝。'

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export const getKiroQuotaDisplayData = (quota) => {
  if (!quota || typeof quota !== 'object') {
    return null
  }

  const totalLimit = toNumber(quota.totalLimit ?? quota.total ?? quota.limit)
  const currentUsage = toNumber(quota.currentUsage ?? quota.used ?? quota.usage)
  const remainingQuota =
    toNumber(quota.remainingQuota ?? quota.remaining) ??
    (totalLimit !== null && currentUsage !== null ? totalLimit - currentUsage : null)
  const aggregateRemainingQuota = toNumber(quota.aggregateRemainingQuota)
  const aggregateTotalLimit = toNumber(quota.aggregateTotalLimit)
  const aggregateCurrentUsage = toNumber(quota.aggregateCurrentUsage)
  const hasAggregateRemaining =
    hasDisplayValue(aggregateRemainingQuota) &&
    (hasDisplayValue(aggregateTotalLimit) || hasDisplayValue(aggregateCurrentUsage))

  const displayTotalLimit = hasAggregateRemaining ? aggregateTotalLimit : totalLimit
  const displayCurrentUsage = hasAggregateRemaining ? aggregateCurrentUsage : currentUsage
  const displayRemainingQuota = hasAggregateRemaining ? aggregateRemainingQuota : remainingQuota
  const displayExhausted = hasAggregateRemaining
    ? displayRemainingQuota !== null
      ? displayRemainingQuota <= 0
      : false
    : (quota.exhausted ?? quota.isExhausted ?? false)

  return {
    ...quota,
    totalLimit: displayTotalLimit,
    currentUsage: displayCurrentUsage,
    remainingQuota: displayRemainingQuota,
    exhausted: displayExhausted,
    usesAggregateQuota: hasAggregateRemaining
  }
}

export const getKiroQuotaRoutingNotice = (quota) => {
  const displayQuota = getKiroQuotaDisplayData(quota)
  if (!displayQuota) {
    return null
  }

  return displayQuota.exhausted ? KIRO_QUOTA_EXHAUSTED_NOTE : KIRO_QUOTA_RUNTIME_NOTE
}
