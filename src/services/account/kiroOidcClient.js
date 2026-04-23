const crypto = require('crypto')
const axios = require('axios')

const DEFAULT_OIDC_REGION = 'us-east-1'
const BUILDER_ID_START_URL = 'https://view.awsapps.com/start'
const DEFAULT_DEVICE_POLL_SECONDS = 5
const AWS_REGION_PATTERN = /^[a-z]{2}(?:-[a-z0-9]+){1,}-\d+$/
const CODEWHISPERER_SCOPES = [
  'codewhisperer:completions',
  'codewhisperer:analysis',
  'codewhisperer:conversations',
  'codewhisperer:transformations',
  'codewhisperer:taskassist'
]
const OIDC_FINGERPRINT_SEED = 'oidc-session'
const OIDC_SDK_VERSIONS = [
  '3.980.0',
  '3.975.0',
  '3.972.0',
  '3.808.0',
  '3.738.0',
  '3.737.0',
  '3.736.0',
  '3.735.0'
]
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

function normalizePlatformName(platform = process.platform) {
  if (platform === 'win32') {
    return 'windows'
  }
  if (platform === 'darwin') {
    return 'darwin'
  }
  return 'linux'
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

function resolveOidcFingerprint(seed = OIDC_FINGERPRINT_SEED) {
  let osType = normalizePlatformName()
  if (!OS_TYPES.includes(osType)) {
    osType = pickDeterministic(seed, 'osType', OS_TYPES)
  }

  return {
    oidcSdkVersion: pickDeterministic(seed, 'oidcSdkVersion', OIDC_SDK_VERSIONS),
    osType,
    osVersion: pickDeterministic(seed, 'osVersion', OS_VERSIONS[osType]),
    nodeVersion: pickDeterministic(seed, 'nodeVersion', NODE_VERSIONS)
  }
}

function normalizeRegion(region) {
  if (typeof region !== 'string') {
    return DEFAULT_OIDC_REGION
  }

  const trimmedRegion = region.trim()
  if (!trimmedRegion) {
    return DEFAULT_OIDC_REGION
  }

  if (!AWS_REGION_PATTERN.test(trimmedRegion)) {
    throw new Error(`Invalid AWS region: ${trimmedRegion}`)
  }

  return trimmedRegion
}

function getOidcEndpoint(region = DEFAULT_OIDC_REGION) {
  return `https://oidc.${normalizeRegion(region)}.amazonaws.com`
}

function buildOidcHeaders({ invocationId } = {}) {
  const fingerprint = resolveOidcFingerprint()

  return {
    'Content-Type': 'application/json',
    'x-amz-user-agent': `aws-sdk-js/${fingerprint.oidcSdkVersion} KiroIDE`,
    'User-Agent': `aws-sdk-js/${fingerprint.oidcSdkVersion} ua/2.1 os/${fingerprint.osType}#${fingerprint.osVersion} lang/js md/nodejs#${fingerprint.nodeVersion} api/sso-oidc#${fingerprint.oidcSdkVersion} m/E KiroIDE`,
    'amz-sdk-invocation-id': normalizeString(invocationId) || crypto.randomUUID(),
    'amz-sdk-request': 'attempt=1; max=4'
  }
}

function normalizeString(value) {
  if (typeof value !== 'string') {
    return ''
  }

  return value.trim()
}

function buildAuthorizationUrl({
  region,
  clientId,
  redirectUri,
  scopes,
  state,
  codeChallenge
} = {}) {
  const params = new URLSearchParams()

  params.set('response_type', 'code')

  const normalizedClientId = normalizeString(clientId)
  if (normalizedClientId) {
    params.set('client_id', normalizedClientId)
  }

  const normalizedRedirectUri = normalizeString(redirectUri)
  if (normalizedRedirectUri) {
    params.set('redirect_uri', normalizedRedirectUri)
  }

  let normalizedScopes = ''
  if (Array.isArray(scopes)) {
    normalizedScopes = scopes
      .map((scope) => normalizeString(scope))
      .filter((scope) => scope)
      .join(',')
  } else {
    normalizedScopes = normalizeString(scopes)
  }

  if (normalizedScopes) {
    params.set('scopes', normalizedScopes)
  }

  const normalizedState = normalizeString(state)
  if (normalizedState) {
    params.set('state', normalizedState)
  }

  const normalizedCodeChallenge = normalizeString(codeChallenge)
  if (normalizedCodeChallenge) {
    params.set('code_challenge', normalizedCodeChallenge)
    params.set('code_challenge_method', 'S256')
  }

  return `${getOidcEndpoint(region)}/authorize?${params.toString()}`
}

async function postJson(url, body) {
  return axios.post(url, body, {
    headers: buildOidcHeaders(),
    timeout: 30000,
    validateStatus: () => true
  })
}

function buildErrorDetail(data) {
  if (typeof data === 'string') {
    return data
  }

  try {
    return JSON.stringify(data || {})
  } catch (error) {
    return String(data)
  }
}

function ensureSuccessResponse(response, operationName) {
  const status = Number(response?.status)
  if (status >= 200 && status < 300) {
    return response
  }

  const error = new Error(
    `${operationName} failed (status ${status || 'unknown'}): ${buildErrorDetail(response?.data)}`
  )
  error.statusCode = status || 500
  error.responseData = response?.data
  throw error
}

function buildUnexpectedTokenError(response, operationName) {
  const status = Number(response?.status)
  const error = new Error(
    `${operationName} failed (status ${status || 'unknown'}): ${buildErrorDetail(response?.data)}`
  )
  error.statusCode = status || 500
  error.responseData = response?.data
  return error
}

async function registerDeviceClient({ region } = {}) {
  const response = await postJson(`${getOidcEndpoint(region)}/client/register`, {
    clientName: 'Kiro IDE',
    clientType: 'public',
    scopes: CODEWHISPERER_SCOPES,
    grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
  })

  ensureSuccessResponse(response, 'Device client registration')
  return response.data || {}
}

async function registerAuthCodeClient({ region, redirectUri, issuerUrl } = {}) {
  const body = {
    clientName: 'Kiro IDE',
    clientType: 'public',
    scopes: CODEWHISPERER_SCOPES,
    grantTypes: ['authorization_code', 'refresh_token']
  }

  const normalizedRedirectUri = normalizeString(redirectUri)
  if (normalizedRedirectUri) {
    body.redirectUris = [normalizedRedirectUri]
  }

  const normalizedIssuerUrl = normalizeString(issuerUrl)
  body.issuerUrl = normalizedIssuerUrl || BUILDER_ID_START_URL

  const response = await postJson(`${getOidcEndpoint(region)}/client/register`, body)

  ensureSuccessResponse(response, 'Auth code client registration')
  return response.data || {}
}

async function startDeviceAuthorization({ region, clientId, clientSecret, startUrl } = {}) {
  const response = await postJson(`${getOidcEndpoint(region)}/device_authorization`, {
    clientId: normalizeString(clientId),
    clientSecret: normalizeString(clientSecret),
    startUrl: normalizeString(startUrl) || BUILDER_ID_START_URL
  })

  ensureSuccessResponse(response, 'Device authorization start')
  return response.data || {}
}

async function exchangeDeviceCode({ region, clientId, clientSecret, deviceCode } = {}) {
  const response = await postJson(`${getOidcEndpoint(region)}/token`, {
    clientId: normalizeString(clientId),
    clientSecret: normalizeString(clientSecret),
    deviceCode: normalizeString(deviceCode),
    grantType: 'urn:ietf:params:oauth:grant-type:device_code'
  })

  const status = Number(response?.status)
  const errorCode = normalizeString(response?.data?.error)
  if (status === 400 && errorCode === 'authorization_pending') {
    return { status: 'authorization_pending' }
  }

  if (status === 400 && errorCode === 'slow_down') {
    return { status: 'slow_down' }
  }

  ensureSuccessResponse(response, 'Device code exchange')

  if (errorCode) {
    throw buildUnexpectedTokenError(response, 'Device code exchange')
  }

  return {
    status: 'success',
    data: response.data || {}
  }
}

async function exchangeAuthCode({
  region,
  clientId,
  clientSecret,
  code,
  codeVerifier,
  redirectUri
} = {}) {
  const response = await postJson(`${getOidcEndpoint(region)}/token`, {
    clientId: normalizeString(clientId),
    clientSecret: normalizeString(clientSecret),
    code: normalizeString(code),
    codeVerifier: normalizeString(codeVerifier),
    redirectUri: normalizeString(redirectUri),
    grantType: 'authorization_code'
  })

  ensureSuccessResponse(response, 'Auth code exchange')
  return response.data || {}
}

module.exports = {
  DEFAULT_OIDC_REGION,
  BUILDER_ID_START_URL,
  DEFAULT_DEVICE_POLL_SECONDS,
  getOidcEndpoint,
  buildOidcHeaders,
  buildAuthorizationUrl,
  postJson,
  registerDeviceClient,
  registerAuthCodeClient,
  startDeviceAuthorization,
  exchangeDeviceCode,
  exchangeAuthCode
}
