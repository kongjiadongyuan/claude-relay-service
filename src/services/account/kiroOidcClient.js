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

function buildOidcHeaders() {
  return {
    'Content-Type': 'application/json',
    'x-amz-user-agent': 'aws-sdk-js/3.x KiroIDE',
    'User-Agent': 'aws-sdk-js/3.x ua/2.1 lang/js api/sso-oidc#3.x KiroIDE',
    'amz-sdk-request': 'attempt=1; max=4'
  }
}

function normalizeString(value) {
  if (typeof value !== 'string') {
    return ''
  }

  return value.trim()
}

function buildAuthorizationUrl({ region, clientId, redirectUri, scopes, state, codeChallenge } = {}) {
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
    clientName: 'KiroIDE device client',
    clientType: 'public',
    scopes: CODEWHISPERER_SCOPES,
    grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
  })

  ensureSuccessResponse(response, 'Device client registration')
  return response.data || {}
}

async function registerAuthCodeClient({ region, redirectUri, issuerUrl } = {}) {
  const body = {
    clientName: 'KiroIDE auth code client',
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

async function exchangeAuthCode({ region, clientId, clientSecret, code, codeVerifier, redirectUri } = {}) {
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
