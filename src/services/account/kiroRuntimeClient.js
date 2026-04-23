const crypto = require('crypto')

const DEFAULT_KIRO_API_REGION = 'us-east-1'
const DEFAULT_KIRO_RUNTIME_SDK_VERSION = '1.0.0'
const DEFAULT_KIRO_STREAMING_SDK_VERSION = '1.0.27'
const DEFAULT_KIRO_IDE_VERSION = '0.10.32'
const USAGE_LIMITS_PATH = 'getUsageLimits'
const LIST_AVAILABLE_PROFILES_PATH = 'ListAvailableProfiles'
const KIRO_RUNTIME_ORIGIN = 'AI_EDITOR'
const KIRO_RUNTIME_RESOURCE_TYPE = 'AGENTIC_REQUEST'

const ENDPOINT_ALIASES = {
  codewhisperer: 'codewhisperer',
  ide: 'codewhisperer',
  amazonq: 'amazonq',
  q: 'amazonq',
  cli: 'amazonq'
}

const OS_TYPES = ['darwin', 'windows', 'linux']
const OS_VERSIONS = {
  darwin: ['25.2.0', '25.1.0', '25.0.0', '24.5.0', '24.4.0', '24.3.0'],
  windows: ['10.0.26200', '10.0.26100', '10.0.22631', '10.0.22621', '10.0.19045'],
  linux: ['6.12.0', '6.11.0', '6.8.0', '6.6.0', '6.5.0', '6.1.0']
}
const NODE_VERSIONS = [
  '22.21.1',
  '22.21.0',
  '22.20.0',
  '22.19.0',
  '22.18.0',
  '20.18.0',
  '20.17.0',
  '20.16.0'
]
const KIRO_VERSIONS = [
  '0.10.32',
  '0.10.16',
  '0.10.10',
  '0.9.47',
  '0.9.40',
  '0.9.2',
  '0.8.206',
  '0.8.140',
  '0.8.135',
  '0.8.86'
]

const fingerprintCache = new Map()

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizePlatformName(platform = process.platform) {
  if (platform === 'win32') {
    return 'windows'
  }
  if (platform === 'darwin') {
    return 'darwin'
  }
  return 'linux'
}

function extractRegionFromProfileArn(profileArn) {
  const normalized = trimString(profileArn)
  if (!normalized) {
    return ''
  }

  const parts = normalized.split(':')
  if (parts.length < 6) {
    return ''
  }

  if (parts[0] !== 'arn' || parts[2] !== 'codewhisperer') {
    return ''
  }

  const region = trimString(parts[3])
  if (!region || !region.includes('-')) {
    return ''
  }

  return region
}

function resolveApiRegion({ profileArn, apiRegion } = {}) {
  return trimString(apiRegion) || extractRegionFromProfileArn(profileArn) || DEFAULT_KIRO_API_REGION
}

function getKiroApiEndpoint(options = {}) {
  return `https://q.${resolveApiRegion(options)}.amazonaws.com`
}

function buildAccountKey({ clientId, refreshToken, accountId } = {}) {
  const seed = trimString(clientId) || trimString(refreshToken) || trimString(accountId)
  const source = seed || crypto.randomUUID()
  return crypto.createHash('sha256').update(source).digest('hex').slice(0, 16)
}

function buildDeterministicHash(seed, scope) {
  return crypto.createHash('sha256').update(`${seed}:${scope}`).digest('hex')
}

function pickDeterministic(seed, scope, values = []) {
  if (!Array.isArray(values) || values.length === 0) {
    return ''
  }

  const hash = buildDeterministicHash(seed, scope)
  const index = Number.parseInt(hash.slice(0, 8), 16) % values.length
  return values[index]
}

function resolveFingerprint(accountKey) {
  const normalizedAccountKey = trimString(accountKey) || buildAccountKey()
  if (fingerprintCache.has(normalizedAccountKey)) {
    return fingerprintCache.get(normalizedAccountKey)
  }

  let osType = normalizePlatformName()
  if (!OS_TYPES.includes(osType)) {
    osType = pickDeterministic(normalizedAccountKey, 'osType', OS_TYPES)
  }

  const fingerprint = {
    osType,
    osVersion: pickDeterministic(normalizedAccountKey, 'osVersion', OS_VERSIONS[osType]),
    nodeVersion: pickDeterministic(normalizedAccountKey, 'nodeVersion', NODE_VERSIONS),
    kiroVersion: pickDeterministic(normalizedAccountKey, 'kiroVersion', KIRO_VERSIONS),
    machineId: crypto.createHash('sha256').update(normalizedAccountKey).digest('hex'),
    runtimeSdkVersion: DEFAULT_KIRO_RUNTIME_SDK_VERSION,
    streamingSdkVersion: DEFAULT_KIRO_STREAMING_SDK_VERSION
  }

  fingerprintCache.set(normalizedAccountKey, fingerprint)
  return fingerprint
}

function collectAttributeMaps(options = {}) {
  return [options.attributes, options.attrs].filter(
    (value) => value && typeof value === 'object' && !Array.isArray(value)
  )
}

function resolveCustomHeaders(options = {}) {
  const headers = {}

  for (const attributes of collectAttributeMaps(options)) {
    for (const [key, value] of Object.entries(attributes)) {
      const normalizedKey = trimString(key)
      if (!normalizedKey.toLowerCase().startsWith('header:')) {
        continue
      }

      const headerName = trimString(normalizedKey.slice('header:'.length))
      const headerValue = trimString(value)
      if (!headerName || !headerValue) {
        continue
      }

      headers[headerName] = headerValue
    }
  }

  return headers
}

function buildServiceHeaders(options = {}, { streaming = false } = {}) {
  const { accessToken, clientId, refreshToken, accountId, accountKey, invocationId } = options
  const normalizedAccessToken = trimString(accessToken)
  if (!normalizedAccessToken) {
    throw new Error('Kiro runtime request requires accessToken')
  }

  const resolvedAccountKey =
    trimString(accountKey) || buildAccountKey({ clientId, refreshToken, accountId })
  const fingerprint = resolveFingerprint(resolvedAccountKey)
  const sdkVersion = streaming ? fingerprint.streamingSdkVersion : fingerprint.runtimeSdkVersion
  const apiSegment = streaming
    ? `api/codewhispererstreaming#${sdkVersion}`
    : `api/codewhispererruntime#${sdkVersion}`
  const machineFlags = streaming ? 'm/E' : 'm/N,E'

  const baseHeaders = {
    Authorization: `Bearer ${normalizedAccessToken}`,
    Accept: 'application/json',
    'x-amz-user-agent': `aws-sdk-js/${sdkVersion} KiroIDE-${fingerprint.kiroVersion}-${fingerprint.machineId}`,
    'User-Agent': `aws-sdk-js/${sdkVersion} ua/2.1 os/${fingerprint.osType}#${fingerprint.osVersion} lang/js md/nodejs#${fingerprint.nodeVersion} ${apiSegment} ${machineFlags} KiroIDE-${fingerprint.kiroVersion}-${fingerprint.machineId}`,
    'amz-sdk-invocation-id': trimString(invocationId) || crypto.randomUUID(),
    'amz-sdk-request': streaming ? 'attempt=1; max=3' : 'attempt=1; max=1'
  }

  const customHeaders = resolveCustomHeaders(options)

  return {
    ...baseHeaders,
    ...customHeaders
  }
}

function buildRuntimeHeaders(options = {}) {
  return buildServiceHeaders(options, { streaming: false })
}

function buildStreamingHeaders(options = {}) {
  return buildServiceHeaders(options, { streaming: true })
}

function buildKiroEndpointConfigs(region) {
  const resolvedRegion = trimString(region) || DEFAULT_KIRO_API_REGION
  return [
    {
      url: `https://q.${resolvedRegion}.amazonaws.com/generateAssistantResponse`,
      origin: 'AI_EDITOR',
      amzTarget: '',
      name: 'AmazonQ'
    },
    {
      url: `https://codewhisperer.${resolvedRegion}.amazonaws.com/generateAssistantResponse`,
      origin: 'AI_EDITOR',
      amzTarget: 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse',
      name: 'CodeWhisperer'
    }
  ]
}

function getKiroEndpointConfigs({ profileArn, apiRegion, preferredEndpoint } = {}) {
  const region = resolveApiRegion({ profileArn, apiRegion })
  const configs = buildKiroEndpointConfigs(region)
  const normalizedPreference = ENDPOINT_ALIASES[trimString(preferredEndpoint).toLowerCase()]

  if (!normalizedPreference) {
    return configs
  }

  const preferred = []
  const others = []
  for (const config of configs) {
    if (config.name.toLowerCase() === normalizedPreference) {
      preferred.push(config)
    } else {
      others.push(config)
    }
  }

  return preferred.length > 0 ? [...preferred, ...others] : configs
}

function buildUsageLimitsRequest({ profileArn, apiRegion } = {}) {
  const params = {
    origin: KIRO_RUNTIME_ORIGIN,
    resourceType: KIRO_RUNTIME_RESOURCE_TYPE
  }

  const normalizedProfileArn = trimString(profileArn)
  if (normalizedProfileArn) {
    params.profileArn = normalizedProfileArn
  } else {
    params.isEmailRequired = 'true'
  }

  return {
    url: `${getKiroApiEndpoint({ profileArn: normalizedProfileArn, apiRegion })}/${USAGE_LIMITS_PATH}`,
    params
  }
}

function buildListAvailableProfilesRequest({ apiRegion } = {}) {
  return {
    url: `${getKiroApiEndpoint({ apiRegion })}/${LIST_AVAILABLE_PROFILES_PATH}`,
    data: {}
  }
}

function extractProfileArn(responseData = {}) {
  if (!responseData || typeof responseData !== 'object') {
    return ''
  }

  const directProfileArn = trimString(responseData.profileArn)
  if (directProfileArn) {
    return directProfileArn
  }

  const profiles = Array.isArray(responseData.profiles) ? responseData.profiles : []
  for (const profile of profiles) {
    const arn = trimString(profile?.arn)
    if (arn) {
      return arn
    }
  }

  return ''
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function round2(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return Math.round(value * 100) / 100
}

function normalizeResetTime(value) {
  const numeric = toNumber(value)
  if (numeric === null || numeric <= 0) {
    return null
  }

  const timestamp = numeric > 1e11 ? numeric : numeric * 1000
  return new Date(timestamp).toISOString()
}

function combinePrimaryQuota(rawBreakdown = {}) {
  const freeTrial = rawBreakdown?.freeTrialInfo || null
  const baseLimit = toNumber(rawBreakdown?.usageLimitWithPrecision ?? rawBreakdown?.usageLimit)
  const baseUsage = toNumber(rawBreakdown?.currentUsageWithPrecision ?? rawBreakdown?.currentUsage)
  const freeLimit = toNumber(freeTrial?.usageLimitWithPrecision ?? freeTrial?.usageLimit)
  const freeUsage = toNumber(freeTrial?.currentUsageWithPrecision ?? freeTrial?.currentUsage)

  let totalLimit = null
  if (baseLimit !== null || freeLimit !== null) {
    totalLimit = (baseLimit || 0) + (freeLimit || 0)
  }

  let currentUsage = null
  if (baseUsage !== null || freeUsage !== null) {
    currentUsage = (baseUsage || 0) + (freeUsage || 0)
  }

  let remainingQuota = null
  if (totalLimit !== null && currentUsage !== null) {
    remainingQuota = Math.max(0, totalLimit - currentUsage)
  }

  return {
    totalLimit,
    currentUsage,
    remainingQuota,
    resourceType: trimString(rawBreakdown?.resourceType) || null,
    displayName: trimString(rawBreakdown?.displayName) || null,
    freeTrialStatus: trimString(freeTrial?.freeTrialStatus) || null,
    nextReset: normalizeResetTime(rawBreakdown?.nextDateReset)
  }
}

function buildBucket(rawBreakdown = {}, sharedReset = null) {
  const primary = combinePrimaryQuota(rawBreakdown)
  return {
    ...primary,
    nextReset: primary.nextReset || sharedReset,
    raw: rawBreakdown
  }
}

function calculateAggregateQuota(buckets = []) {
  let hasAny = false
  let totalLimit = 0
  let currentUsage = 0

  for (const bucket of buckets) {
    if (bucket.totalLimit !== null) {
      totalLimit += bucket.totalLimit
      hasAny = true
    }
    if (bucket.currentUsage !== null) {
      currentUsage += bucket.currentUsage
      hasAny = true
    }
  }

  if (!hasAny) {
    return {
      totalLimit: null,
      currentUsage: null,
      remainingQuota: null
    }
  }

  return {
    totalLimit,
    currentUsage,
    remainingQuota: Math.max(0, totalLimit - currentUsage)
  }
}

function isQuotaExhausted(rawBreakdowns = []) {
  if (!Array.isArray(rawBreakdowns) || rawBreakdowns.length === 0) {
    return true
  }

  return rawBreakdowns.every((rawBreakdown) => {
    const primary = combinePrimaryQuota(rawBreakdown)
    return (
      primary.totalLimit !== null &&
      primary.currentUsage !== null &&
      primary.currentUsage >= primary.totalLimit
    )
  })
}

function mapUsageLimitsResponse(responseData = {}) {
  const rawBreakdowns = Array.isArray(responseData?.usageBreakdownList)
    ? responseData.usageBreakdownList.filter((item) => item && typeof item === 'object')
    : []
  const sharedReset = normalizeResetTime(responseData?.nextDateReset)
  const buckets = rawBreakdowns.map((rawBreakdown) => buildBucket(rawBreakdown, sharedReset))
  const primary = buckets[0] || null
  const aggregate = calculateAggregateQuota(buckets)
  const totalLimit = primary?.totalLimit ?? aggregate.totalLimit
  const currentUsage = primary?.currentUsage ?? aggregate.currentUsage
  const remainingQuota = primary?.remainingQuota ?? aggregate.remainingQuota
  const percentage =
    totalLimit !== null && currentUsage !== null && totalLimit > 0
      ? round2((currentUsage / totalLimit) * 100)
      : null

  return {
    balance: null,
    currency: 'USD',
    queryMethod: 'api',
    quota: {
      totalLimit,
      currentUsage,
      remainingQuota,
      exhausted: isQuotaExhausted(rawBreakdowns),
      nextReset: primary?.nextReset || sharedReset,
      resourceType: primary?.resourceType || null,
      displayName: primary?.displayName || null,
      percentage,
      buckets,
      aggregateTotalLimit: aggregate.totalLimit,
      aggregateCurrentUsage: aggregate.currentUsage,
      aggregateRemainingQuota: aggregate.remainingQuota,
      subscriptionInfo: responseData?.subscriptionInfo || null,
      userInfo: responseData?.userInfo || null
    },
    rawData: responseData
  }
}

module.exports = {
  DEFAULT_KIRO_API_REGION,
  DEFAULT_KIRO_RUNTIME_SDK_VERSION,
  DEFAULT_KIRO_STREAMING_SDK_VERSION,
  DEFAULT_KIRO_IDE_VERSION,
  KIRO_RUNTIME_ORIGIN,
  KIRO_RUNTIME_RESOURCE_TYPE,
  buildAccountKey,
  resolveCustomHeaders,
  buildRuntimeHeaders,
  buildStreamingHeaders,
  buildUsageLimitsRequest,
  buildListAvailableProfilesRequest,
  buildKiroEndpointConfigs,
  extractProfileArn,
  extractRegionFromProfileArn,
  getKiroApiEndpoint,
  getKiroEndpointConfigs,
  mapUsageLimitsResponse,
  resolveApiRegion
}
