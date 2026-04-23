export const DEFAULT_UPSTREAM_UNAVAILABLE_TEXT = 'Not exposed by upstream'

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key)

const isPrimitive = (value) =>
  value === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)

export const hasKiroAuditFieldValue = (value) => {
  if (value === null || value === undefined || value === '') {
    return false
  }

  if (Array.isArray(value)) {
    return value.length > 0
  }

  if (typeof value === 'object') {
    return Object.keys(value).length > 0
  }

  return true
}

export const formatKiroAuditFieldValue = (value) => {
  if (value === null || value === undefined || value === '') {
    return '-'
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }

  if (Array.isArray(value)) {
    if (value.every((item) => isPrimitive(item))) {
      return value
        .map((item) => (typeof item === 'boolean' ? (item ? 'true' : 'false') : String(item)))
        .join(', ')
    }
    return JSON.stringify(value, null, 2)
  }

  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2)
  }

  return String(value)
}

const normalizeAuditFields = (items, upstreamUnavailableText) =>
  items
    .filter((item) => item.keepExplicitNull || hasKiroAuditFieldValue(item.rawValue))
    .map((item) => ({
      key: item.key,
      label: item.label,
      value:
        item.keepExplicitNull && item.rawValue === null
          ? upstreamUnavailableText
          : formatKiroAuditFieldValue(item.rawValue)
    }))

export const getKiroAuditEventFields = (
  event,
  { upstreamUnavailableText = DEFAULT_UPSTREAM_UNAVAILABLE_TEXT } = {}
) => {
  if (!event || typeof event !== 'object') {
    return []
  }

  return normalizeAuditFields(
    [
      { key: 'requestId', label: '请求 ID', rawValue: event.requestId },
      { key: 'model', label: '模型', rawValue: event.model },
      { key: 'requestedModel', label: '请求模型', rawValue: event.requestedModel },
      { key: 'exposedModel', label: '暴露模型', rawValue: event.exposedModel },
      { key: 'effectiveModel', label: '实际模型', rawValue: event.effectiveModel },
      { key: 'stream', label: '流式', rawValue: event.stream },
      { key: 'statusCode', label: '状态码', rawValue: event.statusCode },
      { key: 'blockedState', label: '阻断状态', rawValue: event.blockedState },
      {
        key: 'accountSelectionBlocked',
        label: '账户选择已阻断',
        rawValue: event.accountSelectionBlocked
      },
      {
        key: 'tempUnavailableReason',
        label: '暂停原因',
        rawValue: event.tempUnavailableReason
      },
      {
        key: 'tempUnavailableStatusCode',
        label: '暂停状态码',
        rawValue: event.tempUnavailableStatusCode
      },
      {
        key: 'tempUnavailableRecoveryAt',
        label: '暂停恢复时间',
        rawValue: event.tempUnavailableRecoveryAt
      },
      {
        key: 'suspendedCooldownReason',
        label: '封禁冷却原因',
        rawValue: event.suspendedCooldownReason
      },
      {
        key: 'suspendedCooldownSeconds',
        label: '封禁冷却秒数',
        rawValue: event.suspendedCooldownSeconds
      },
      {
        key: 'suspendedRecoveryAt',
        label: '封禁恢复时间',
        rawValue: event.suspendedRecoveryAt
      },
      { key: 'targetEndpoint', label: '目标端点', rawValue: event.targetEndpoint },
      { key: 'attemptCount', label: '尝试次数', rawValue: event.attemptCount },
      { key: 'refreshAttempted', label: '尝试刷新', rawValue: event.refreshAttempted },
      { key: 'refreshSucceeded', label: '刷新成功', rawValue: event.refreshSucceeded },
      { key: 'authRecovery', label: '鉴权恢复', rawValue: event.authRecovery },
      { key: 'authenticationMethod', label: '登录方式', rawValue: event.authenticationMethod },
      { key: 'nextRefreshAfter', label: '下次刷新', rawValue: event.nextRefreshAfter },
      { key: 'tokenExpiresAt', label: 'Token 到期', rawValue: event.tokenExpiresAt },
      { key: 'reauthRequired', label: '需要重登', rawValue: event.reauthRequired },
      { key: 'deferred', label: '延后处理', rawValue: event.deferred },
      { key: 'fromStatus', label: '原状态', rawValue: event.fromStatus },
      { key: 'toStatus', label: '新状态', rawValue: event.toStatus },
      { key: 'fromSchedulable', label: '原可调度', rawValue: event.fromSchedulable },
      { key: 'toSchedulable', label: '新可调度', rawValue: event.toSchedulable },
      { key: 'changedFields', label: '变更字段', rawValue: event.changedFields },
      { key: 'humanDelayMs', label: '人类延迟 ms', rawValue: event.humanDelayMs },
      { key: 'humanDelayBucket', label: '人类延迟桶', rawValue: event.humanDelayBucket },
      { key: 'admissionWaitMs', label: '准入等待 ms', rawValue: event.admissionWaitMs },
      {
        key: 'admissionDailyRequests',
        label: '准入日请求数',
        rawValue: event.admissionDailyRequests
      },
      { key: 'webSearchCount', label: '搜索次数', rawValue: event.webSearchCount },
      { key: 'webSearchQueries', label: '搜索词', rawValue: event.webSearchQueries },
      {
        key: 'webSearchResultCounts',
        label: '搜索结果数',
        rawValue: event.webSearchResultCounts
      },
      {
        key: 'contextUsagePercentage',
        label: '上下文占用',
        rawValue: event.contextUsagePercentage,
        keepExplicitNull: hasOwn(event, 'contextUsagePercentage')
      },
      {
        key: 'requestConversationState',
        label: '请求 continuation',
        rawValue: event.requestConversationState,
        keepExplicitNull: hasOwn(event, 'requestConversationState')
      },
      {
        key: 'responseConversationState',
        label: '响应 continuation',
        rawValue: event.responseConversationState,
        keepExplicitNull: hasOwn(event, 'responseConversationState')
      }
    ],
    upstreamUnavailableText
  )
}

export const getKiroProviderAuditFields = (
  audit,
  { isKiroRequest = false, upstreamUnavailableText = DEFAULT_UPSTREAM_UNAVAILABLE_TEXT } = {}
) => {
  if (!audit || typeof audit !== 'object') {
    return []
  }

  return normalizeAuditFields(
    [
      { key: 'requestedModel', label: 'Requested Model', rawValue: audit.requestedModel },
      { key: 'exposedModel', label: 'Exposed Model', rawValue: audit.exposedModel },
      { key: 'effectiveModel', label: 'Effective Model', rawValue: audit.effectiveModel },
      { key: 'usageSource', label: 'Usage Source', rawValue: audit.usageSource },
      { key: 'targetEndpoint', label: 'Target Endpoint', rawValue: audit.targetEndpoint },
      { key: 'attemptCount', label: 'Attempt Count', rawValue: audit.attemptCount },
      { key: 'refreshAttempted', label: 'Refresh Attempted', rawValue: audit.refreshAttempted },
      { key: 'refreshSucceeded', label: 'Refresh Succeeded', rawValue: audit.refreshSucceeded },
      { key: 'authRecovery', label: 'Auth Recovery', rawValue: audit.authRecovery },
      {
        key: 'accountSelectionBlocked',
        label: 'Account Selection Blocked',
        rawValue: audit.accountSelectionBlocked
      },
      { key: 'blockedState', label: 'Blocked State', rawValue: audit.blockedState },
      {
        key: 'tempUnavailableReason',
        label: 'Temp Unavailable Reason',
        rawValue: audit.tempUnavailableReason
      },
      {
        key: 'tempUnavailableStatusCode',
        label: 'Temp Unavailable Status Code',
        rawValue: audit.tempUnavailableStatusCode
      },
      {
        key: 'tempUnavailableRecoveryAt',
        label: 'Temp Unavailable Recovery At',
        rawValue: audit.tempUnavailableRecoveryAt
      },
      {
        key: 'suspendedCooldownReason',
        label: 'Suspended Cooldown Reason',
        rawValue: audit.suspendedCooldownReason
      },
      {
        key: 'suspendedCooldownSeconds',
        label: 'Suspended Cooldown Seconds',
        rawValue: audit.suspendedCooldownSeconds
      },
      {
        key: 'suspendedRecoveryAt',
        label: 'Suspended Recovery At',
        rawValue: audit.suspendedRecoveryAt
      },
      { key: 'humanDelayMs', label: 'Human Delay Ms', rawValue: audit.humanDelayMs },
      { key: 'humanDelayBucket', label: 'Human Delay Bucket', rawValue: audit.humanDelayBucket },
      { key: 'admissionWaitMs', label: 'Admission Wait Ms', rawValue: audit.admissionWaitMs },
      {
        key: 'admissionDailyRequests',
        label: 'Admission Daily Requests',
        rawValue: audit.admissionDailyRequests
      },
      { key: 'failureStatusCode', label: 'Failure Status Code', rawValue: audit.failureStatusCode },
      { key: 'failureMessage', label: 'Failure Message', rawValue: audit.failureMessage },
      { key: 'webSearchCount', label: 'Web Search Count', rawValue: audit.webSearchCount },
      { key: 'webSearchQueries', label: 'Web Search Queries', rawValue: audit.webSearchQueries },
      {
        key: 'webSearchResultCounts',
        label: 'Web Search Result Counts',
        rawValue: audit.webSearchResultCounts
      },
      { key: 'searchLoopRounds', label: 'Search Loop Rounds', rawValue: audit.searchLoopRounds },
      { key: 'providerRequestId', label: 'Provider Request ID', rawValue: audit.providerRequestId },
      {
        key: 'requestConversationState',
        label: 'Request Continuation',
        rawValue: audit.requestConversationState,
        keepExplicitNull: isKiroRequest && hasOwn(audit, 'requestConversationState')
      },
      {
        key: 'responseConversationState',
        label: 'Response Continuation',
        rawValue: audit.responseConversationState,
        keepExplicitNull: isKiroRequest && hasOwn(audit, 'responseConversationState')
      },
      {
        key: 'contextUsagePercentage',
        label: 'Context Usage Percentage',
        rawValue: audit.contextUsagePercentage,
        keepExplicitNull: isKiroRequest && hasOwn(audit, 'contextUsagePercentage')
      }
    ],
    upstreamUnavailableText
  )
}
