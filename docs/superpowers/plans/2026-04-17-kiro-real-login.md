# Kiro Real Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the placeholder Kiro login flow with real Builder ID and AWS IDC auth-code and device-code onboarding, plus a durable background guardian that keeps pending sessions progressing and expiring correctly.

**Architecture:** Keep CRS's current outer admin contract intact while splitting real Kiro auth into focused backend units: a Kiro OIDC client for upstream HTTP details, Redis-backed session persistence in `kiroAuthSessionService`, a dedicated `kiroLoginSessionWorker` for device-code progress, and `kiroAccountService` for conservative account materialization and refresh fallback. The admin SPA remains session-driven and continues polling `GET /admin/kiro-accounts/login-sessions/:sessionId`, while the browser callback is converted into an HTML success or failure page that only updates server-side session state.

**Tech Stack:** Node.js, Express, Redis (`ioredis`), Axios, Jest, Vue 3, Pinia, existing CRS app lifecycle and Kiro services

---

## File Structure Map

### Backend files to create

- `src/services/account/kiroOidcClient.js` - isolated upstream Builder ID and IDC helpers for client registration, auth-code URL building, device authorization, token exchange, user email lookup, and profile ARN lookup.
- `src/services/account/kiroDeviceRegistrationService.js` - safe loader for `~/.aws/sso/cache/<clientIdHash>.json` credentials used to backfill missing OIDC refresh inputs.
- `src/services/account/kiroLoginSessionWorker.js` - background guardian that scans active Kiro login sessions, advances pending device-code sessions, and expires stale sessions.
- `tests/kiroOidcClient.test.js` - unit tests for OIDC endpoint selection, auth URL building, token exchange error mapping, and profile lookup behavior.
- `tests/kiroDeviceRegistrationService.test.js` - unit tests for safe `clientIdHash` loading and path traversal rejection.
- `tests/kiroLoginSessionWorker.test.js` - unit tests for worker sweep logic, pending polling, slow-down handling, and expiry behavior.
- `tests/redisKiroLoginSession.test.js` - low-level Redis helper tests for Kiro login-session storage, indexing, and locking.

### Backend files to modify

- `src/models/redis.js` - add Kiro login-session index and lock helpers, plus list primitives used by the worker.
- `src/services/account/kiroAuthSessionService.js` - replace placeholder URLs with real auth-code and device-code session creation, strict callback completion, pending device-session advancement, and session secret cleanup.
- `src/services/account/kiroAccountService.js` - preserve richer auth metadata during onboarding and use device-registration fallback during refresh.
- `src/services/account/kiroRefreshService.js` - no contract change, but extend tests to prove refresh still behaves after `clientIdHash` fallback.
- `src/routes/admin/kiroAccounts.js` - keep thin route validation, wire HTML callback rendering, and pass richer import inputs through unchanged.
- `src/app.js` - start and stop the new Kiro login-session worker during normal app lifecycle.
- `tests/kiroAuthSessionService.test.js` - extend to cover real Builder ID and IDC session creation and callback completion.
- `tests/kiroAccountsRoute.test.js` - extend to cover callback HTML responses and stable admin JSON envelopes.
- `tests/kiroAccountService.test.js` - extend onboarding and refresh fallback coverage.
- `tests/kiroRefreshService.test.js` - prove refresh sweep still works after account-service fallback changes.
- `tests/appLifecycle.test.js` - verify the new worker boots and shuts down with the app.

### Frontend files to modify

- `web/admin-spa/src/components/accounts/OAuthFlow.vue` - remove placeholder wording, surface additive Kiro session details, and guard against false-positive success toasts when session creation returns null.
- `web/admin-spa/src/components/accounts/AccountForm.vue` - keep current payload shape but ensure Kiro auth mode labels continue matching the backend contract.
- `web/admin-spa/src/stores/accounts.js` - keep envelope handling stable and make Kiro session create/get failures surface consistent error messages.

## Task 1: Build the upstream Kiro auth primitives

**Files:**
- Create: `src/services/account/kiroOidcClient.js`
- Create: `src/services/account/kiroDeviceRegistrationService.js`
- Test: `tests/kiroOidcClient.test.js`
- Test: `tests/kiroDeviceRegistrationService.test.js`

- [ ] **Step 1: Write the failing unit tests for OIDC behavior and device-registration loading**

```js
const axios = require('axios')
const fs = require('fs/promises')

jest.mock('axios')
jest.mock('fs/promises', () => ({
  readFile: jest.fn()
}))

describe('kiroOidcClient', () => {
  afterEach(() => jest.resetModules())

  test('buildAuthorizationUrl uses region-specific endpoints and PKCE query parameters', () => {
    const client = require('../src/services/account/kiroOidcClient')

    const url = client.buildAuthorizationUrl({
      region: 'eu-central-1',
      clientId: 'client-123',
      redirectUri: 'http://127.0.0.1:3011/admin/kiro-accounts/oauth/callback?sessionId=sess_1',
      scopes:
        'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations',
      state: 'opaque-state',
      codeChallenge: 'pkce-challenge'
    })

    expect(url).toContain('https://oidc.eu-central-1.amazonaws.com/authorize?')
    expect(url).toContain('client_id=client-123')
    expect(url).toContain('code_challenge=pkce-challenge')
    expect(url).toContain('code_challenge_method=S256')
    expect(url).toContain('state=opaque-state')
  })

  test('exchangeDeviceCode maps slow_down and authorization_pending into typed results', async () => {
    const client = require('../src/services/account/kiroOidcClient')

    axios.post
      .mockResolvedValueOnce({ status: 400, data: { error: 'authorization_pending' } })
      .mockResolvedValueOnce({ status: 400, data: { error: 'slow_down' } })

    await expect(
      client.exchangeDeviceCode({
        region: 'us-east-1',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        deviceCode: 'device-code'
      })
    ).resolves.toEqual({ status: 'authorization_pending' })

    await expect(
      client.exchangeDeviceCode({
        region: 'us-east-1',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        deviceCode: 'device-code'
      })
    ).resolves.toEqual({ status: 'slow_down' })
  })
})

describe('kiroDeviceRegistrationService', () => {
  afterEach(() => jest.resetModules())

  test('loads client credentials from ~/.aws/sso/cache/<clientIdHash>.json', async () => {
    const service = require('../src/services/account/kiroDeviceRegistrationService')

    fs.readFile.mockResolvedValue(
      JSON.stringify({
        clientId: 'loaded-client-id',
        clientSecret: 'loaded-client-secret'
      })
    )

    await expect(
      service.loadCredentialsFromClientIdHash({
        clientIdHash: 'abc123hash',
        homeDir: '/tmp/test-home'
      })
    ).resolves.toEqual({
      clientId: 'loaded-client-id',
      clientSecret: 'loaded-client-secret'
    })
  })

  test('rejects path traversal in clientIdHash', async () => {
    const service = require('../src/services/account/kiroDeviceRegistrationService')

    await expect(
      service.loadCredentialsFromClientIdHash({
        clientIdHash: '../escape',
        homeDir: '/tmp/test-home'
      })
    ).rejects.toThrow('invalid clientIdHash')
  })
})
```

- [ ] **Step 2: Run the new helper tests and confirm they fail because the files do not exist yet**

Run: `npm test -- --runInBand tests/kiroOidcClient.test.js tests/kiroDeviceRegistrationService.test.js`

Expected: FAIL with module resolution errors for `src/services/account/kiroOidcClient.js` and `src/services/account/kiroDeviceRegistrationService.js`.

- [ ] **Step 3: Implement `src/services/account/kiroOidcClient.js` with the shared upstream Kiro auth helpers**

```js
const axios = require('axios')

const DEFAULT_OIDC_REGION = 'us-east-1'
const BUILDER_ID_START_URL = 'https://view.awsapps.com/start'
const DEFAULT_DEVICE_POLL_SECONDS = 5

function getOidcEndpoint(region = DEFAULT_OIDC_REGION) {
  return `https://oidc.${region || DEFAULT_OIDC_REGION}.amazonaws.com`
}

function buildOidcHeaders() {
  return {
    'Content-Type': 'application/json',
    'x-amz-user-agent': 'aws-sdk-js/3.x KiroIDE',
    'User-Agent': 'aws-sdk-js/3.x ua/2.1 lang/js api/sso-oidc#3.x KiroIDE',
    'amz-sdk-request': 'attempt=1; max=4'
  }
}

function buildAuthorizationUrl({ region, clientId, redirectUri, scopes, state, codeChallenge }) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scopes,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  })

  return `${getOidcEndpoint(region)}/authorize?${params.toString()}`
}

async function postJson(url, body) {
  return axios.post(url, body, {
    headers: buildOidcHeaders(),
    timeout: 30000,
    validateStatus: () => true
  })
}

async function registerDeviceClient({ region = DEFAULT_OIDC_REGION }) {
  const response = await postJson(`${getOidcEndpoint(region)}/client/register`, {
    clientName: 'Kiro IDE',
    clientType: 'public',
    scopes: [
      'codewhisperer:completions',
      'codewhisperer:analysis',
      'codewhisperer:conversations',
      'codewhisperer:transformations',
      'codewhisperer:taskassist'
    ],
    grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
  })

  if (response.status !== 200) {
    throw new Error(`register client failed (status ${response.status})`)
  }

  return response.data
}

async function registerAuthCodeClient({ region = DEFAULT_OIDC_REGION, redirectUri, issuerUrl }) {
  const response = await postJson(`${getOidcEndpoint(region)}/client/register`, {
    clientName: 'Kiro IDE',
    clientType: 'public',
    scopes: [
      'codewhisperer:completions',
      'codewhisperer:analysis',
      'codewhisperer:conversations',
      'codewhisperer:transformations',
      'codewhisperer:taskassist'
    ],
    grantTypes: ['authorization_code', 'refresh_token'],
    redirectUris: [redirectUri],
    issuerUrl: issuerUrl || BUILDER_ID_START_URL
  })

  if (response.status !== 200) {
    throw new Error(`register client failed (status ${response.status})`)
  }

  return response.data
}

async function startDeviceAuthorization({ region = DEFAULT_OIDC_REGION, clientId, clientSecret, startUrl }) {
  const response = await postJson(`${getOidcEndpoint(region)}/device_authorization`, {
    clientId,
    clientSecret,
    startUrl: startUrl || BUILDER_ID_START_URL
  })

  if (response.status !== 200) {
    throw new Error(`start device auth failed (status ${response.status})`)
  }

  return response.data
}

async function exchangeDeviceCode({ region = DEFAULT_OIDC_REGION, clientId, clientSecret, deviceCode }) {
  const response = await postJson(`${getOidcEndpoint(region)}/token`, {
    clientId,
    clientSecret,
    deviceCode,
    grantType: 'urn:ietf:params:oauth:grant-type:device_code'
  })

  if (response.status === 400 && response.data && response.data.error === 'authorization_pending') {
    return { status: 'authorization_pending' }
  }

  if (response.status === 400 && response.data && response.data.error === 'slow_down') {
    return { status: 'slow_down' }
  }

  if (response.status !== 200) {
    throw new Error(`create token failed (status ${response.status})`)
  }

  return { status: 'success', data: response.data || {} }
}

async function exchangeAuthCode({ region = DEFAULT_OIDC_REGION, clientId, clientSecret, code, codeVerifier, redirectUri }) {
  const response = await postJson(`${getOidcEndpoint(region)}/token`, {
    clientId,
    clientSecret,
    code,
    codeVerifier,
    redirectUri,
    grantType: 'authorization_code'
  })

  if (response.status !== 200) {
    throw new Error(`create token failed (status ${response.status})`)
  }

  return response.data || {}
}

module.exports = {
  BUILDER_ID_START_URL,
  DEFAULT_DEVICE_POLL_SECONDS,
  DEFAULT_OIDC_REGION,
  buildAuthorizationUrl,
  buildOidcHeaders,
  exchangeAuthCode,
  exchangeDeviceCode,
  getOidcEndpoint,
  registerAuthCodeClient,
  registerDeviceClient,
  startDeviceAuthorization
}
```

- [ ] **Step 4: Implement `src/services/account/kiroDeviceRegistrationService.js` with safe `clientIdHash` loading**

```js
const fs = require('fs/promises')
const os = require('os')
const path = require('path')

function validateClientIdHash(clientIdHash) {
  if (!clientIdHash || typeof clientIdHash !== 'string') {
    throw new Error('clientIdHash is required')
  }

  if (clientIdHash.includes('/') || clientIdHash.includes('\\') || clientIdHash.includes('..')) {
    throw new Error('invalid clientIdHash')
  }

  return clientIdHash.trim()
}

async function loadCredentialsFromClientIdHash({ clientIdHash, homeDir = os.homedir() }) {
  const normalizedHash = validateClientIdHash(clientIdHash)
  const filePath = path.join(homeDir, '.aws', 'sso', 'cache', `${normalizedHash}.json`)
  const raw = await fs.readFile(filePath, 'utf8')
  const parsed = JSON.parse(raw)

  if (!parsed.clientId || !parsed.clientSecret) {
    throw new Error('device registration missing clientId or clientSecret')
  }

  return {
    clientId: parsed.clientId,
    clientSecret: parsed.clientSecret
  }
}

module.exports = {
  loadCredentialsFromClientIdHash,
  validateClientIdHash
}
```

- [ ] **Step 5: Run the helper tests again and confirm they now pass**

Run: `npm test -- --runInBand tests/kiroOidcClient.test.js tests/kiroDeviceRegistrationService.test.js`

Expected: PASS

- [ ] **Step 6: Commit the low-level auth helpers**

```bash
git add src/services/account/kiroOidcClient.js src/services/account/kiroDeviceRegistrationService.js tests/kiroOidcClient.test.js tests/kiroDeviceRegistrationService.test.js
git commit -m "feat: add kiro auth helper modules"
```

## Task 2: Add Redis-backed Kiro login-session indexing and locking

**Files:**
- Modify: `src/models/redis.js`
- Test: `tests/redisKiroLoginSession.test.js`

- [ ] **Step 1: Write the failing Redis helper tests for session persistence, index membership, and per-session locks**

```js
jest.mock('../src/models/redis', () => jest.requireActual('../src/models/redis'))

const redis = require('../src/models/redis')

describe('redis Kiro login-session helpers', () => {
  const store = new Map()
  const sets = new Map()

  beforeEach(() => {
    store.clear()
    sets.clear()

    redis.getClientSafe = jest.fn(() => ({
      set: jest.fn(async (key, value) => store.set(key, value)),
      get: jest.fn(async (key) => store.get(key) || null),
      del: jest.fn(async (key) => store.delete(key)),
      expire: jest.fn(async () => 1),
      sadd: jest.fn(async (key, value) => {
        if (!sets.has(key)) sets.set(key, new Set())
        sets.get(key).add(value)
      }),
      srem: jest.fn(async (key, value) => {
        if (sets.has(key)) sets.get(key).delete(value)
      }),
      smembers: jest.fn(async (key) => Array.from(sets.get(key) || [])),
      setnx: jest.fn(async (key, value) => {
        if (store.has(key)) return 0
        store.set(key, value)
        return 1
      })
    }))
  })

  test('setKiroLoginSession stores the session and adds it to the active-session index', async () => {
    await redis.setKiroLoginSession('sess_1', { sessionId: 'sess_1', status: 'pending' }, 900)

    await expect(redis.getKiroLoginSession('sess_1')).resolves.toEqual({
      sessionId: 'sess_1',
      status: 'pending'
    })
    await expect(redis.listKiroLoginSessionIds()).resolves.toEqual(['sess_1'])
  })

  test('acquireKiroLoginSessionLock returns false when the lock is already held', async () => {
    await expect(redis.acquireKiroLoginSessionLock('sess_1', 30)).resolves.toBe(true)
    await expect(redis.acquireKiroLoginSessionLock('sess_1', 30)).resolves.toBe(false)
  })
})
```

- [ ] **Step 2: Run the Redis helper tests and confirm the new helper API does not exist yet**

Run: `npm test -- --runInBand tests/redisKiroLoginSession.test.js`

Expected: FAIL with `redis.setKiroLoginSession is not a function` and similar missing-helper errors.

- [ ] **Step 3: Add Kiro login-session helpers, index management, and locks to `src/models/redis.js`**

```js
const KIRO_LOGIN_SESSION_KEY_PREFIX = 'kiro:login_session:'
const KIRO_LOGIN_SESSION_INDEX_KEY = 'kiro:login_session:index'
const KIRO_LOGIN_SESSION_LOCK_KEY_PREFIX = 'kiro:login_session:lock:'

function getKiroLoginSessionKey(sessionId) {
  return `${KIRO_LOGIN_SESSION_KEY_PREFIX}${sessionId}`
}

function getKiroLoginSessionLockKey(sessionId) {
  return `${KIRO_LOGIN_SESSION_LOCK_KEY_PREFIX}${sessionId}`
}

async function setKiroLoginSession(sessionId, data, ttlSeconds = 900) {
  const client = getClientSafe()
  const key = getKiroLoginSessionKey(sessionId)
  await client.set(key, JSON.stringify(data))
  await client.expire(key, ttlSeconds)
  await client.sadd(KIRO_LOGIN_SESSION_INDEX_KEY, sessionId)
}

async function getKiroLoginSession(sessionId) {
  const client = getClientSafe()
  const raw = await client.get(getKiroLoginSessionKey(sessionId))
  return raw ? JSON.parse(raw) : null
}

async function updateKiroLoginSession(sessionId, partial, ttlSeconds) {
  const current = (await getKiroLoginSession(sessionId)) || {}
  const merged = { ...current, ...partial }
  await setKiroLoginSession(sessionId, merged, ttlSeconds || 900)
  return merged
}

async function deleteKiroLoginSession(sessionId) {
  const client = getClientSafe()
  await client.del(getKiroLoginSessionKey(sessionId))
  await client.srem(KIRO_LOGIN_SESSION_INDEX_KEY, sessionId)
}

async function listKiroLoginSessionIds() {
  return getClientSafe().smembers(KIRO_LOGIN_SESSION_INDEX_KEY)
}

async function acquireKiroLoginSessionLock(sessionId, ttlSeconds = 30) {
  const client = getClientSafe()
  const key = getKiroLoginSessionLockKey(sessionId)
  const acquired = await client.setnx(key, '1')
  if (!acquired) {
    return false
  }
  await client.expire(key, ttlSeconds)
  return true
}

async function releaseKiroLoginSessionLock(sessionId) {
  return getClientSafe().del(getKiroLoginSessionLockKey(sessionId))
}
```

- [ ] **Step 4: Export the new Redis helpers from the module footer so service code can consume them**

```js
module.exports = {
  // existing exports...
  setKiroLoginSession,
  getKiroLoginSession,
  updateKiroLoginSession,
  deleteKiroLoginSession,
  listKiroLoginSessionIds,
  acquireKiroLoginSessionLock,
  releaseKiroLoginSessionLock
}
```

- [ ] **Step 5: Run the Redis helper tests again**

Run: `npm test -- --runInBand tests/redisKiroLoginSession.test.js`

Expected: PASS

- [ ] **Step 6: Commit the Redis session primitives**

```bash
git add src/models/redis.js tests/redisKiroLoginSession.test.js
git commit -m "feat: add kiro login session redis primitives"
```

## Task 3: Replace placeholder Kiro auth-code login with real session creation and callback completion

**Files:**
- Modify: `src/services/account/kiroAuthSessionService.js`
- Modify: `src/routes/admin/kiroAccounts.js`
- Modify: `tests/kiroAuthSessionService.test.js`
- Modify: `tests/kiroAccountsRoute.test.js`

- [ ] **Step 1: Add failing service and route tests for Builder ID auth-code, IDC auth-code, strict state validation, and HTML callback rendering**

```js
jest.mock('../src/services/account/kiroOidcClient', () => ({
  BUILDER_ID_START_URL: 'https://view.awsapps.com/start',
  buildAuthorizationUrl: jest.fn(),
  registerAuthCodeClient: jest.fn(),
  exchangeAuthCode: jest.fn(),
  fetchProfileArn: jest.fn(),
  fetchUserEmail: jest.fn()
}))

const kiroOidcClient = require('../src/services/account/kiroOidcClient')

test('startLoginSession creates a real Builder ID auth-code session', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(1712500000000)
  kiroOidcClient.registerAuthCodeClient.mockResolvedValue({
    clientId: 'registered-client',
    clientSecret: 'registered-secret',
    clientSecretExpiresAt: 1712510000,
    clientIdIssuedAt: 1712500000
  })
  kiroOidcClient.buildAuthorizationUrl.mockReturnValue(
    'https://oidc.us-east-1.amazonaws.com/authorize?client_id=registered-client'
  )

  const result = await kiroAuthSessionService.startLoginSession({
    method: 'builder_id',
    mode: 'auth_code',
    name: 'Builder browser login'
  })

  expect(result).toEqual(
    expect.objectContaining({
      sessionId: 'kiro_sess_1712500000000',
      status: 'pending',
      authUrl: 'https://oidc.us-east-1.amazonaws.com/authorize?client_id=registered-client'
    })
  )
})

test('completeLoginSession fails when callback state does not match the stored state', async () => {
  redis.getKiroLoginSession.mockResolvedValue({
    sessionId: 'sess_auth_code',
    status: 'pending',
    method: 'builder_id',
    mode: 'auth_code',
    state: 'expected-state',
    codeVerifier: 'verifier',
    redirectUri: 'http://127.0.0.1:3011/admin/kiro-accounts/oauth/callback?sessionId=sess_auth_code',
    expiresAt: '2099-01-01T00:00:00.000Z'
  })

  const result = await kiroAuthSessionService.completeLoginSession({
    sessionId: 'sess_auth_code',
    query: { code: 'returned-code', state: 'wrong-state' }
  })

  expect(result.status).toBe('failed')
  expect(result.error).toContain('state')
})
```

```js
test('oauth callback returns HTML and not a JSON body', async () => {
  kiroAuthSessionService.completeLoginSession.mockResolvedValue({
    sessionId: 'sess_auth_code',
    status: 'completed',
    accountId: 'kiro_1'
  })

  const handler = findGetHandler('/oauth/callback')
  const res = createResponse()

  await handler(
    { query: { sessionId: 'sess_auth_code', code: 'returned-code', state: 'expected-state' } },
    res
  )

  expect(res.headers['content-type']).toContain('text/html')
  expect(res.body).toContain('Kiro login complete')
})
```

- [ ] **Step 2: Run the auth-session and route tests to confirm the current placeholder implementation fails**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: FAIL with mismatches around `example.invalid`, missing `state` validation, and JSON callback responses.

- [ ] **Step 3: Replace placeholder session creation in `src/services/account/kiroAuthSessionService.js` with real auth-code session creation**

```js
const crypto = require('crypto')
const kiroOidcClient = require('./kiroOidcClient')

function createOpaqueString(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url')
}

function createPkcePair() {
  const codeVerifier = createOpaqueString(32)
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

async function createAuthCodeSession(payload, { now = Date.now() } = {}) {
  const sessionId = await findAvailableSessionId(`kiro_sess_${now}`, redis.getKiroLoginSession)
  const state = createOpaqueString(16)
  const { codeVerifier, codeChallenge } = createPkcePair()
  const region = trimString(payload.region) || 'us-east-1'
  const redirectUri = `${resolvePublicBaseUrl()}/admin/kiro-accounts/oauth/callback?sessionId=${encodeURIComponent(sessionId)}`
  const issuerUrl =
    normalizeAuthenticationMethod(payload.method) === 'idc'
      ? trimString(payload.startUrl)
      : kiroOidcClient.BUILDER_ID_START_URL

  const registration = await kiroOidcClient.registerAuthCodeClient({
    region,
    redirectUri,
    issuerUrl
  })

  const authUrl = kiroOidcClient.buildAuthorizationUrl({
    region,
    clientId: registration.clientId,
    redirectUri,
    scopes:
      normalizeAuthenticationMethod(payload.method) === 'idc'
        ? 'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations,codewhisperer:transformations,codewhisperer:taskassist'
        : 'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations',
    state,
    codeChallenge
  })

  const session = {
    sessionId,
    status: 'pending',
    method: normalizeAuthenticationMethod(payload.method),
    mode: 'auth_code',
    name: trimString(payload.name),
    description: trimString(payload.description),
    accountType: trimString(payload.accountType) || 'shared',
    groupId: trimString(payload.groupId),
    groupIds: Array.isArray(payload.groupIds) ? payload.groupIds : [],
    startUrl: trimString(payload.startUrl),
    region,
    authUrl,
    verificationUrl: '',
    state,
    codeVerifier,
    codeChallenge,
    redirectUri,
    clientId: registration.clientId,
    clientSecret: registration.clientSecret,
    clientSecretExpiresAt: registration.clientSecretExpiresAt,
    clientIdIssuedAt: registration.clientIdIssuedAt,
    issuerUrl,
    proxy: payload.proxy || null,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LOGIN_SESSION_TTL_SECONDS * 1000).toISOString(),
    accountId: '',
    error: ''
  }

  await redis.setKiroLoginSession(sessionId, session, LOGIN_SESSION_TTL_SECONDS)
  return toPublicLoginSession(session)
}
```

- [ ] **Step 4: Implement strict callback completion and HTML rendering**

```js
async function completeLoginSession({ sessionId, query = {} }, deps = {}) {
  const loadSession = deps.loadSession || redis.getKiroLoginSession
  const updateSession = deps.updateSession || redis.updateKiroLoginSession
  const storedSession = await loadSession(sessionId)

  if (isStoredSessionMissing(storedSession)) {
    return { sessionId, status: 'expired', error: 'session not found' }
  }

  const callbackError = trimString(query.error_description) || trimString(query.error)
  if (callbackError) {
    return updateSession(sessionId, { status: 'failed', error: callbackError })
  }

  if (storedSession.mode === 'auth_code' && trimString(storedSession.state) !== trimString(query.state)) {
    return updateSession(sessionId, { status: 'failed', error: 'state mismatch' })
  }

  const tokenData = await kiroOidcClient.exchangeAuthCode({
    region: storedSession.region || 'us-east-1',
    clientId: storedSession.clientId,
    clientSecret: storedSession.clientSecret,
    code: trimString(query.code),
    codeVerifier: storedSession.codeVerifier,
    redirectUri: storedSession.redirectUri
  })

  const ownerEmail = await kiroOidcClient.fetchUserEmail({
    accessToken: tokenData.accessToken,
    clientId: storedSession.clientId,
    refreshToken: tokenData.refreshToken,
    region: storedSession.region || 'us-east-1'
  })

  const profileArn =
    storedSession.method === 'idc'
      ? await kiroOidcClient.fetchProfileArn({
          accessToken: tokenData.accessToken,
          clientId: storedSession.clientId,
          refreshToken: tokenData.refreshToken,
          region: storedSession.region || 'us-east-1'
        })
      : ''

  const account = await kiroAccountService.upsertFromAuthSession({
    accountId: storedSession.accountId || '',
    name: storedSession.name,
    description: storedSession.description,
    accountType: storedSession.accountType,
    groupId: storedSession.groupId,
    groupIds: storedSession.groupIds,
    authenticationMethod: storedSession.method,
    status: 'created',
    schedulable: 'false',
    ownerEmail,
    accessToken: tokenData.accessToken,
    refreshToken: tokenData.refreshToken,
    tokenExpiresAt: computeTokenExpiresAt(tokenData.expiresIn),
    clientId: storedSession.clientId,
    clientSecret: storedSession.clientSecret,
    region: storedSession.region,
    startUrl: storedSession.startUrl,
    profileArn
  })

  return updateSession(sessionId, {
    status: 'completed',
    accountId: account.id,
    completedAt: new Date().toISOString(),
    tokenExpiresAt: account.tokenExpiresAt,
    error: '',
    state: '',
    codeVerifier: '',
    codeChallenge: '',
    clientSecret: ''
  })
}
```

```js
function renderKiroCallbackHtml({ status, error }) {
  if (status === 'completed') {
    return `<!DOCTYPE html><html><body><h1>Kiro login complete</h1><p>You can close this window and return to the admin console.</p></body></html>`
  }

  return `<!DOCTYPE html><html><body><h1>Kiro login failed</h1><p>${escapeHtml(error || 'Unknown error')}</p></body></html>`
}

router.get('/oauth/callback', async (req, res) => {
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : ''
  if (!sessionId) {
    return res.status(400).send(renderKiroCallbackHtml({ status: 'failed', error: 'sessionId is required' }))
  }

  const result = await kiroAuthSessionService.completeLoginSession({ sessionId, query: req.query })
  const statusCode = result.status === 'completed' ? 200 : result.status === 'expired' ? 410 : 400
  return res.status(statusCode).type('html').send(renderKiroCallbackHtml(result))
})
```

- [ ] **Step 5: Run the auth-code tests again**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: PASS

- [ ] **Step 6: Commit the real auth-code login flow**

```bash
git add src/services/account/kiroAuthSessionService.js src/routes/admin/kiroAccounts.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js
git commit -m "feat: add real kiro auth-code login flow"
```

## Task 4: Add device-code session advancement and the background guardian worker

**Files:**
- Create: `src/services/account/kiroLoginSessionWorker.js`
- Modify: `src/services/account/kiroAuthSessionService.js`
- Modify: `src/app.js`
- Test: `tests/kiroLoginSessionWorker.test.js`
- Modify: `tests/appLifecycle.test.js`

- [ ] **Step 1: Write failing tests for device-code polling, slow-down handling, expiry, and app lifecycle boot/shutdown**

```js
jest.mock('../src/services/account/kiroOidcClient', () => ({
  exchangeDeviceCode: jest.fn(),
  fetchProfileArn: jest.fn(),
  fetchUserEmail: jest.fn()
}))

jest.mock('../src/models/redis', () => ({
  listKiroLoginSessionIds: jest.fn(),
  getKiroLoginSession: jest.fn(),
  updateKiroLoginSession: jest.fn(),
  acquireKiroLoginSessionLock: jest.fn(),
  releaseKiroLoginSessionLock: jest.fn()
}))

const kiroLoginSessionWorker = require('../src/services/account/kiroLoginSessionWorker')
const kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
const redis = require('../src/models/redis')
const kiroOidcClient = require('../src/services/account/kiroOidcClient')

test('worker advances a pending device-code session to completed', async () => {
  redis.listKiroLoginSessionIds.mockResolvedValue(['sess_device'])
  redis.getKiroLoginSession.mockResolvedValue({
    sessionId: 'sess_device',
    status: 'pending',
    method: 'builder_id',
    mode: 'device_code',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    deviceCode: 'device-code',
    region: 'us-east-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
    nextPollAt: '2000-01-01T00:00:00.000Z'
  })
  redis.acquireKiroLoginSessionLock.mockResolvedValue(true)
  redis.releaseKiroLoginSessionLock.mockResolvedValue(1)
  kiroOidcClient.exchangeDeviceCode.mockResolvedValue({
    status: 'success',
    data: { accessToken: 'access', refreshToken: 'refresh', expiresIn: 3600 }
  })
  jest.spyOn(kiroAuthSessionService, 'advancePendingDeviceCodeSession').mockResolvedValue({
    sessionId: 'sess_device',
    status: 'completed',
    accountId: 'kiro_1'
  })

  await kiroLoginSessionWorker.runSweep({ now: Date.parse('2026-04-17T12:00:00.000Z') })

  expect(kiroAuthSessionService.advancePendingDeviceCodeSession).toHaveBeenCalledWith(
    'sess_device',
    expect.objectContaining({ now: Date.parse('2026-04-17T12:00:00.000Z') })
  )
})

test('advancePendingDeviceCodeSession pushes nextPollAt forward when upstream says slow_down', async () => {
  redis.getKiroLoginSession.mockResolvedValue({
    sessionId: 'sess_slow',
    status: 'pending',
    method: 'idc',
    mode: 'device_code',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    deviceCode: 'device-code',
    region: 'eu-central-1',
    pollIntervalSeconds: 5,
    expiresAt: '2099-01-01T00:00:00.000Z'
  })
  kiroOidcClient.exchangeDeviceCode.mockResolvedValue({ status: 'slow_down' })

  await kiroAuthSessionService.advancePendingDeviceCodeSession('sess_slow', {
    now: Date.parse('2026-04-17T12:00:00.000Z')
  })

  expect(redis.updateKiroLoginSession).toHaveBeenCalledWith(
    'sess_slow',
    expect.objectContaining({
      pollIntervalSeconds: 10,
      nextPollAt: '2026-04-17T12:00:10.000Z'
    })
  )
})
```

```js
test('app lifecycle starts and stops the kiro login session worker', async () => {
  const kiroLoginSessionWorker = { start: jest.fn(), stop: jest.fn().mockResolvedValue(undefined) }
  jest.doMock('../src/services/account/kiroLoginSessionWorker', () => kiroLoginSessionWorker)

  const appModule = require('../src/app')
  await appModule.start()

  expect(kiroLoginSessionWorker.start).toHaveBeenCalledTimes(1)
})
```

- [ ] **Step 2: Run the worker and lifecycle tests to prove the device-code guardian does not exist yet**

Run: `npm test -- --runInBand tests/kiroLoginSessionWorker.test.js tests/appLifecycle.test.js`

Expected: FAIL because the worker file does not exist and `app.js` does not reference it.

- [ ] **Step 3: Add device-code advancement to `src/services/account/kiroAuthSessionService.js`**

```js
async function advancePendingDeviceCodeSession(sessionId, { now = Date.now() } = {}) {
  const session = await redis.getKiroLoginSession(sessionId)
  if (isStoredSessionMissing(session)) {
    return { sessionId, status: 'expired' }
  }

  if (normalizeStoredStatus(session.status) !== 'pending' || session.mode !== 'device_code') {
    return toPublicLoginSession(session)
  }

  if (isSessionExpired(session, now)) {
    return redis.updateKiroLoginSession(sessionId, { status: 'expired', error: 'login session expired' })
  }

  const tokenResult = await kiroOidcClient.exchangeDeviceCode({
    region: session.region || 'us-east-1',
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    deviceCode: session.deviceCode
  })

  if (tokenResult.status === 'authorization_pending') {
    return redis.updateKiroLoginSession(sessionId, {
      lastPollAt: new Date(now).toISOString(),
      nextPollAt: new Date(now + (session.pollIntervalSeconds || 5) * 1000).toISOString(),
      statusDescription: 'authorization pending'
    })
  }

  if (tokenResult.status === 'slow_down') {
    const nextInterval = (session.pollIntervalSeconds || 5) + 5
    return redis.updateKiroLoginSession(sessionId, {
      pollIntervalSeconds: nextInterval,
      lastPollAt: new Date(now).toISOString(),
      nextPollAt: new Date(now + nextInterval * 1000).toISOString(),
      statusDescription: 'slow down requested by upstream'
    })
  }

  const ownerEmail = await kiroOidcClient.fetchUserEmail({
    accessToken: tokenResult.data.accessToken,
    clientId: session.clientId,
    refreshToken: tokenResult.data.refreshToken,
    region: session.region || 'us-east-1'
  })
  const profileArn =
    session.method === 'idc'
      ? await kiroOidcClient.fetchProfileArn({
          accessToken: tokenResult.data.accessToken,
          clientId: session.clientId,
          refreshToken: tokenResult.data.refreshToken,
          region: session.region || 'us-east-1'
        })
      : ''

  const account = await kiroAccountService.upsertFromAuthSession({
    accountId: session.accountId || '',
    name: session.name,
    description: session.description,
    accountType: session.accountType,
    groupId: session.groupId,
    groupIds: session.groupIds,
    authenticationMethod: session.method,
    status: 'created',
    schedulable: 'false',
    ownerEmail,
    accessToken: tokenResult.data.accessToken,
    refreshToken: tokenResult.data.refreshToken,
    tokenExpiresAt: computeTokenExpiresAt(tokenResult.data.expiresIn),
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    region: session.region,
    startUrl: session.startUrl,
    profileArn
  })

  return redis.updateKiroLoginSession(sessionId, {
    status: 'completed',
    accountId: account.id,
    completedAt: new Date(now).toISOString(),
    tokenExpiresAt: account.tokenExpiresAt,
    deviceCode: '',
    clientSecret: '',
    error: '',
    statusDescription: 'device-code login completed'
  })
}
```

- [ ] **Step 4: Create `src/services/account/kiroLoginSessionWorker.js` and wire it into `src/app.js`**

```js
const redis = require('../../models/redis')
const logger = require('../../utils/logger')
const kiroAuthSessionService = require('./kiroAuthSessionService')

const SWEEP_INTERVAL_MS = 5000
let sweepTimer = null
let activeSweep = null

async function runSweep({ now = Date.now() } = {}) {
  if (activeSweep) {
    return { skipped: true, reason: 'sweep_in_progress' }
  }

  const sweepPromise = (async () => {
    const sessionIds = await redis.listKiroLoginSessionIds()

    for (const sessionId of sessionIds) {
      const session = await redis.getKiroLoginSession(sessionId)
      if (!session) {
        continue
      }

      if (session.status !== 'pending' || session.mode !== 'device_code') {
        continue
      }

      const nextPollAt = Date.parse(session.nextPollAt || '')
      if (Number.isFinite(nextPollAt) && nextPollAt > now) {
        continue
      }

      const acquired = await redis.acquireKiroLoginSessionLock(sessionId, 30)
      if (!acquired) {
        continue
      }

      try {
        await kiroAuthSessionService.advancePendingDeviceCodeSession(sessionId, { now })
      } catch (error) {
        logger.error(`Kiro login session sweep failed for ${sessionId}`, error)
      } finally {
        await redis.releaseKiroLoginSessionLock(sessionId)
      }
    }

    return { skipped: false }
  })()

  activeSweep = sweepPromise
  return sweepPromise.finally(() => {
    if (activeSweep === sweepPromise) {
      activeSweep = null
    }
  })
}

function start() {
  if (sweepTimer) {
    return
  }

  runSweep().catch((error) => {
    logger.error('Kiro login session worker failed during startup', error)
  })

  sweepTimer = setInterval(() => {
    runSweep().catch((error) => {
      logger.error('Kiro login session worker failed during interval run', error)
    })
  }, SWEEP_INTERVAL_MS)

  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref()
  }
}

async function stop() {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }

  if (activeSweep) {
    await activeSweep.catch(() => {})
  }
}

module.exports = {
  SWEEP_INTERVAL_MS,
  runSweep,
  start,
  stop
}
```

```js
const kiroLoginSessionWorker = require('./services/account/kiroLoginSessionWorker')

// after kiroRefreshService.start()
kiroLoginSessionWorker.start()

// during graceful shutdown
await kiroLoginSessionWorker.stop()
```

- [ ] **Step 5: Run the worker and lifecycle tests again**

Run: `npm test -- --runInBand tests/kiroLoginSessionWorker.test.js tests/appLifecycle.test.js`

Expected: PASS

- [ ] **Step 6: Commit the guardian worker**

```bash
git add src/services/account/kiroLoginSessionWorker.js src/services/account/kiroAuthSessionService.js src/app.js tests/kiroLoginSessionWorker.test.js tests/appLifecycle.test.js
git commit -m "feat: guard kiro device login sessions"
```

## Task 5: Preserve richer Kiro auth metadata and add refresh fallback

**Files:**
- Modify: `src/services/account/kiroAccountService.js`
- Modify: `tests/kiroAccountService.test.js`
- Modify: `tests/kiroRefreshService.test.js`

- [ ] **Step 1: Add failing tests for richer onboarding records and `clientIdHash` refresh fallback**

```js
jest.mock('../src/services/account/kiroDeviceRegistrationService', () => ({
  loadCredentialsFromClientIdHash: jest.fn()
}))

const kiroDeviceRegistrationService = require('../src/services/account/kiroDeviceRegistrationService')

test('upsertFromAuthSession preserves client credentials, region, startUrl, and profileArn while keeping created status', async () => {
  const account = await kiroAccountService.upsertFromAuthSession({
    name: 'IDC browser login',
    description: 'regional login',
    accountType: 'shared',
    authenticationMethod: 'idc',
    status: 'created',
    schedulable: 'false',
    ownerEmail: 'idc@example.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    tokenExpiresAt: '2026-04-18T00:00:00.000Z',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    region: 'eu-central-1',
    startUrl: 'https://company.awsapps.com/start',
    profileArn: 'arn:aws:codewhisperer:eu-central-1:123456789012:profile/ABC'
  })

  expect(account).toEqual(
    expect.objectContaining({
      authenticationMethod: 'idc',
      status: 'created',
      schedulable: false,
      region: 'eu-central-1',
      startUrl: 'https://company.awsapps.com/start'
    })
  )
})

test('refreshAccountIfNeeded backfills clientId and clientSecret from clientIdHash before refreshing', async () => {
  redis.getKiroAccount.mockResolvedValue({
    id: 'kiro_refresh_1',
    name: 'IDC imported',
    platform: 'kiro',
    status: 'temp_error',
    isActive: 'true',
    schedulable: 'false',
    authenticationMethod: 'idc',
    clientId: '',
    clientSecret: '',
    clientIdHash: 'abc123hash',
    refreshToken: 'refresh-token',
    region: 'us-west-2',
    tokenExpiresAt: '2026-04-17T11:30:00.000Z'
  })
  kiroDeviceRegistrationService.loadCredentialsFromClientIdHash.mockResolvedValue({
    clientId: 'loaded-client-id',
    clientSecret: 'loaded-client-secret'
  })

  await kiroAccountService.refreshAccountIfNeeded('kiro_refresh_1', {
    now: Date.parse('2026-04-17T11:20:00.000Z')
  })

  expect(redis.setKiroAccount).toHaveBeenCalledWith(
    'kiro_refresh_1',
    expect.objectContaining({
      clientId: 'loaded-client-id',
      clientSecret: 'loaded-client-secret'
    })
  )
})
```

- [ ] **Step 2: Run the account-service and refresh tests to confirm the current service does not preserve or backfill enough metadata**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroRefreshService.test.js`

Expected: FAIL because `clientIdHash` is ignored and onboarding records do not carry all auth metadata through consistently.

- [ ] **Step 3: Extend `src/services/account/kiroAccountService.js` so onboarding preserves the real login metadata**

```js
const kiroDeviceRegistrationService = require('./kiroDeviceRegistrationService')

function buildOnboardingAccountRecord(source, existingAccount = {}) {
  const authenticationMethod = normalizeAuthenticationMethod(
    source.authenticationMethod || source.authMethod || source.method || existingAccount.authenticationMethod
  )
  const status = deriveOnboardingStatus(source, existingAccount)

  return {
    ...existingAccount,
    id: existingAccount.id || source.accountId || `kiro_${Date.now()}`,
    name: pickFirstNonEmptyString(source.name, existingAccount.name, 'Kiro Account'),
    description: pickFirstNonEmptyString(source.description, existingAccount.description),
    accountType: pickFirstNonEmptyString(source.accountType, existingAccount.accountType, 'shared'),
    platform: 'kiro',
    authenticationMethod,
    status,
    isActive: 'true',
    schedulable: deriveOnboardingSchedulable(status, source, existingAccount),
    ownerEmail: pickFirstNonEmptyString(source.ownerEmail, existingAccount.ownerEmail),
    ownerName: pickFirstNonEmptyString(source.ownerName, existingAccount.ownerName, source.ownerEmail),
    ownerDisplayName: pickFirstNonEmptyString(
      source.ownerDisplayName,
      existingAccount.ownerDisplayName,
      source.ownerEmail
    ),
    accessToken: pickFirstNonEmptyString(source.accessToken, existingAccount.accessToken),
    refreshToken: pickFirstNonEmptyString(source.refreshToken, existingAccount.refreshToken),
    tokenExpiresAt: pickFirstNonEmptyString(source.tokenExpiresAt, existingAccount.tokenExpiresAt),
    clientId: pickFirstNonEmptyString(source.clientId, existingAccount.clientId),
    clientSecret: pickFirstNonEmptyString(source.clientSecret, existingAccount.clientSecret),
    clientIdHash: pickFirstNonEmptyString(source.clientIdHash, existingAccount.clientIdHash),
    region: pickFirstNonEmptyString(source.region, existingAccount.region),
    startUrl: pickFirstNonEmptyString(source.startUrl, existingAccount.startUrl),
    profileArn: pickFirstNonEmptyString(source.profileArn, existingAccount.profileArn),
    createdAt: existingAccount.createdAt || new Date().toISOString(),
    lastRefreshAt: pickFirstNonEmptyString(source.lastRefreshAt, existingAccount.lastRefreshAt)
  }
}
```

- [ ] **Step 4: Backfill missing refresh credentials from `clientIdHash` before building the refresh request**

```js
async function loadRefreshCredentialsForAccount(account) {
  if (
    ['builder_id', 'idc'].includes(normalizeAuthenticationMethod(account.authenticationMethod)) &&
    (!account.clientId || !account.clientSecret) &&
    account.clientIdHash
  ) {
    const loaded = await kiroDeviceRegistrationService.loadCredentialsFromClientIdHash({
      clientIdHash: account.clientIdHash
    })

    return {
      ...account,
      clientId: account.clientId || loaded.clientId,
      clientSecret: account.clientSecret || loaded.clientSecret
    }
  }

  return account
}

async function refreshAccountIfNeeded(accountId, { now = Date.now() } = {}) {
  const rawAccount = await redis.getKiroAccount(accountId)
  const account = await loadRefreshCredentialsForAccount(rawAccount)

  if (account !== rawAccount) {
    await redis.setKiroAccount(accountId, account)
    await recordAuditEvent(accountId, 'login_credentials_backfilled', {
      authenticationMethod: account.authenticationMethod
    })
  }

  try {
    const refreshRequest = buildRefreshRequest(account)
    const tokenData = await requestRefreshTokens(refreshRequest)
    const updates = buildSuccessfulRefreshUpdates(account, tokenData, now)
    const mergedAccount = { ...account, ...updates }

    await redis.setKiroAccount(accountId, mergedAccount)
    await recordAuditEvent(accountId, 'refresh_succeeded', {
      authenticationMethod: mergedAccount.authenticationMethod,
      tokenExpiresAt: mergedAccount.tokenExpiresAt
    })

    return {
      accountId,
      refreshed: true,
      account: toPublicAccount(mergedAccount),
      updates
    }
  } catch (error) {
    return persistGracefulDegradation(
      accountId,
      account,
      now,
      error,
      (id, updates) => redis.setKiroAccount(id, { ...account, ...updates })
    )
  }
}
```

- [ ] **Step 5: Run the account and refresh tests again**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroRefreshService.test.js`

Expected: PASS

- [ ] **Step 6: Commit the metadata and refresh fallback changes**

```bash
git add src/services/account/kiroAccountService.js tests/kiroAccountService.test.js tests/kiroRefreshService.test.js
git commit -m "feat: preserve kiro auth metadata and refresh fallback"
```

## Task 6: Remove placeholder Kiro UI wording and run full regression

**Files:**
- Modify: `web/admin-spa/src/components/accounts/OAuthFlow.vue`
- Modify: `web/admin-spa/src/components/accounts/AccountForm.vue`
- Modify: `web/admin-spa/src/stores/accounts.js`
- Modify: `web/admin-spa/src/utils/http_apis.js`
- Modify: `tests/kiroAccountsRoute.test.js`
- Modify: `tests/kiroAuthSessionService.test.js`
- Modify: `tests/kiroAccountService.test.js`
- Modify: `tests/kiroRefreshService.test.js`
- Modify: `tests/appLifecycle.test.js`
- Modify: `tests/kiroRouteRegistration.test.js`

- [ ] **Step 1: Remove placeholder copy and guard against false-positive success toasts in the Kiro OAuth UI**

```vue
<!-- web/admin-spa/src/components/accounts/OAuthFlow.vue -->
<p class="mb-3 text-sm text-lime-700 dark:text-lime-300">
  先向后端申请一个真实的 Kiro 登录会话。Builder ID 会返回浏览器授权地址，AWS IDC 会根据 Start URL 与 Region 生成对应登录流程。
</p>
```

```js
// web/admin-spa/src/components/accounts/OAuthFlow.vue
} else if (props.platform === 'kiro') {
  const result = await accountsStore.createKiroLoginSession({
    ...proxyConfig,
    ...(props.authConfig || {})
  })

  if (!result || !result.sessionId) {
    throw new Error('Kiro 登录会话创建失败')
  }

  applyKiroSessionState(result)
  showToast('Kiro 登录会话已创建，请在浏览器完成授权后检查状态。', 'info')
}
```

```js
// web/admin-spa/src/stores/accounts.js
const createKiroLoginSession = async (payload) => {
  const res = await httpApis.createKiroLoginSessionApi(payload)
  if (!res.success || !res.data || !res.data.sessionId) {
    error.value = res.message || res.error || 'Kiro 登录会话创建失败'
    return null
  }
  return res.data
}
```

- [ ] **Step 2: Keep the Kiro form payload stable and make sure label text still matches backend values**

```js
// web/admin-spa/src/components/accounts/AccountForm.vue
const normalizedKiroAuthMethod = computed(() => {
  const rawValue =
    typeof form.value.authenticationMethod === 'string'
      ? form.value.authenticationMethod.trim().toLowerCase()
      : ''

  if (rawValue === 'builder-id') return 'builder_id'
  if (['builder_id', 'idc', 'manual'].includes(rawValue)) return rawValue
  return 'builder_id'
})

const kiroAuthConfig = computed(() => ({
  method: normalizedKiroAuthMethod.value,
  mode: form.value.kiroLoginMode || 'auth_code',
  name: form.value.name?.trim() || '',
  description: form.value.description?.trim() || '',
  accountType: form.value.accountType,
  groupId: form.value.accountType === 'group' ? form.value.groupId : undefined,
  groupIds: form.value.accountType === 'group' ? form.value.groupIds : undefined,
  region: form.value.region?.trim() || '',
  startUrl: form.value.startUrl?.trim() || '',
  expiresAt: form.value.expiresAt || undefined
}))
```

- [ ] **Step 3: Run the full backend regression suite that protects the real-login migration**

Run: `npm test -- --runInBand tests/kiroOidcClient.test.js tests/kiroDeviceRegistrationService.test.js tests/redisKiroLoginSession.test.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js tests/kiroLoginSessionWorker.test.js tests/kiroAccountService.test.js tests/kiroRefreshService.test.js tests/appLifecycle.test.js tests/kiroRouteRegistration.test.js`

Expected: PASS

- [ ] **Step 4: Restart the local CRS server and verify the real flow manually in the admin UI**

Run: `node src/app.js`

Expected: server starts cleanly, `/health` returns `200`, and the Kiro admin page on `http://127.0.0.1:3011/admin-next` can:
- create a Builder ID auth-code session
- create an IDC auth-code session when Start URL and Region are filled
- show a real authorization URL instead of `example.invalid`
- complete callback into a terminal session state
- continue to advance pending device-code sessions even while the browser tab sits idle

- [ ] **Step 5: Commit the UI polish and regression-verified final slice**

```bash
git add web/admin-spa/src/components/accounts/OAuthFlow.vue web/admin-spa/src/components/accounts/AccountForm.vue web/admin-spa/src/stores/accounts.js web/admin-spa/src/utils/http_apis.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js tests/kiroAccountService.test.js tests/kiroRefreshService.test.js tests/appLifecycle.test.js tests/kiroRouteRegistration.test.js tests/kiroOidcClient.test.js tests/kiroDeviceRegistrationService.test.js tests/redisKiroLoginSession.test.js tests/kiroLoginSessionWorker.test.js
git commit -m "feat: finish real kiro login flow"
```
