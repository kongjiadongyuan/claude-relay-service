# Kiro Login Persistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist Kiro login sessions and materialize imported or auth-completed Kiro accounts so `/admin/kiro-accounts` shows real records and the admin SPA can poll real onboarding state.

**Architecture:** Keep Kiro onboarding split across existing CRS boundaries: `src/models/redis.js` stores dedicated Kiro login-session records, `src/services/account/kiroAuthSessionService.js` owns session lifecycle and callback orchestration, and `src/services/account/kiroAccountService.js` owns account creation/update semantics. Routes in `src/routes/admin/kiroAccounts.js` remain thin and simply validate input, delegate to services, and expose a stable admin contract.

**Tech Stack:** Node.js, Express, Redis (ioredis), Jest, existing CRS admin routes and Kiro account services

---

## File Structure Map

### Existing files to modify

- `src/models/redis.js` - add Kiro login-session Redis helpers that mirror the existing OAuth session serialization style.
- `src/services/account/kiroAuthSessionService.js` - replace placeholder session and import behavior with persisted session lifecycle, manual-import validation, and callback completion orchestration.
- `src/services/account/kiroAccountService.js` - add focused account materialization helpers for manual import and auth-session completion.
- `src/routes/admin/kiroAccounts.js` - keep the route thin while wiring callback handling and stricter import validation.
- `tests/kiroAuthSessionService.test.js` - add failing tests for persisted session lifecycle, manual import, and callback completion.
- `tests/kiroAccountsRoute.test.js` - add failing route tests that prove import materializes a visible account and session polling returns persisted state.

### New tests are not split into new files

The existing Kiro auth-session and route test files already cover the right responsibility boundaries, so extend them instead of creating parallel test files.

## Task 1: Lock in the onboarding behavior with failing tests

**Files:**
- Modify: `tests/kiroAuthSessionService.test.js`
- Modify: `tests/kiroAccountsRoute.test.js`

- [ ] **Step 1: Replace the current Kiro auth-session test doubles with Redis-backed spies**

```js
jest.mock('../src/models/redis', () => ({
  setKiroLoginSession: jest.fn(),
  getKiroLoginSession: jest.fn(),
  updateKiroLoginSession: jest.fn(),
  deleteKiroLoginSession: jest.fn(),
  setKiroAccount: jest.fn(),
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  getClientSafe: jest.fn()
}))

jest.mock('../src/services/account/kiroAccountService', () => ({
  normalizeAuthenticationMethod: jest.fn((value) => {
    if (value === 'builder-id' || value === 'builder_id') return 'builder_id'
    if (value === 'idc') return 'idc'
    return 'manual'
  }),
  toPublicAccount: jest.fn((raw) => ({
    id: raw.id,
    name: raw.name,
    platform: 'kiro',
    status: raw.status,
    isActive: raw.isActive === 'true',
    schedulable: raw.schedulable === 'true',
    authenticationMethod: raw.authenticationMethod,
    tokenExpiresAt: raw.tokenExpiresAt || '',
    expiresAt: raw.subscriptionExpiresAt || ''
  }))
}))
```

- [ ] **Step 2: Add a failing unit test for persisted login-session creation**

```js
test('persists a pending Builder ID login session with expiresAt metadata', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(1712345678901)

  const session = await kiroAuthSessionService.startLoginSession({
    method: 'builder_id',
    mode: 'auth_code',
    name: 'Kiro Builder',
    region: 'us-east-1'
  })

  expect(redis.setKiroLoginSession).toHaveBeenCalledWith(
    'kiro_sess_1712345678901',
    expect.objectContaining({
      sessionId: 'kiro_sess_1712345678901',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Kiro Builder',
      region: 'us-east-1',
      authUrl: expect.any(String),
      expiresAt: expect.any(String)
    }),
    900
  )

  expect(session).toEqual(
    expect.objectContaining({
      sessionId: 'kiro_sess_1712345678901',
      status: 'pending',
      expiresAt: expect.any(String)
    })
  )
})
```

- [ ] **Step 3: Add a failing unit test for manual import materializing a Kiro account**

```js
test('imports manual credentials by creating a persisted created-state account', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(1712345678902)

  const result = await kiroAuthSessionService.importCredentials({
    method: 'manual',
    mode: 'manual_import',
    authenticationMethod: 'manual',
    name: 'Manual Smoke',
    refreshToken: 'refresh-token',
    accessToken: 'access-token',
    region: 'us-east-1',
    startUrl: 'https://example.awsapps.com/start'
  })

  expect(redis.setKiroAccount).toHaveBeenCalledWith(
    'kiro_1712345678902',
    expect.objectContaining({
      id: 'kiro_1712345678902',
      name: 'Manual Smoke',
      platform: 'kiro',
      authenticationMethod: 'manual',
      status: 'created',
      isActive: 'true',
      schedulable: 'false',
      refreshToken: 'refresh-token',
      accessToken: 'access-token',
      region: 'us-east-1',
      startUrl: 'https://example.awsapps.com/start'
    })
  )

  expect(result).toEqual({
    accountId: 'kiro_1712345678902',
    imported: true,
    method: 'manual',
    status: 'created'
  })
})
```

- [ ] **Step 4: Add a failing unit test for callback completion transitioning a session to completed**

```js
test('completes a login session and stores accountId for later polling', async () => {
  redis.getKiroLoginSession.mockResolvedValue({
    sessionId: 'sess_123',
    status: 'pending',
    method: 'builder_id',
    mode: 'auth_code',
    name: 'Browser Flow',
    expiresAt: '2099-01-01T00:00:00.000Z'
  })

  const result = await kiroAuthSessionService.completeLoginSession({
    sessionId: 'sess_123',
    query: { code: 'auth-code', state: 'opaque-state' },
    completeExchange: jest.fn().mockResolvedValue({
      accountId: 'kiro_completed_1',
      status: 'active'
    })
  })

  expect(redis.updateKiroLoginSession).toHaveBeenCalledWith(
    'sess_123',
    expect.objectContaining({
      status: 'completed',
      accountId: 'kiro_completed_1',
      error: ''
    })
  )
  expect(result).toEqual(
    expect.objectContaining({
      sessionId: 'sess_123',
      status: 'completed',
      accountId: 'kiro_completed_1'
    })
  )
})
```

- [ ] **Step 5: Add a failing unit test for expired session lookup returning a terminal state**

```js
test('returns expired when a stored session is missing or timed out', async () => {
  redis.getKiroLoginSession.mockResolvedValue(null)

  await expect(kiroAuthSessionService.getLoginSessionStatus('sess_missing')).resolves.toEqual({
    sessionId: 'sess_missing',
    status: 'expired'
  })
})
```

- [ ] **Step 6: Extend the route tests to prove import visibility and callback polling**

```js
jest.mock('../src/services/account/kiroAccountService', () => ({
  getAllAccounts: jest.fn()
}))

jest.mock('../src/services/account/kiroAuthSessionService', () => ({
  startLoginSession: jest.fn(),
  getLoginSessionStatus: jest.fn(),
  importCredentials: jest.fn(),
  completeLoginSession: jest.fn()
}))

test('imports manual credentials and then exposes the new account in the list route', async () => {
  kiroAuthSessionService.importCredentials.mockResolvedValue({
    accountId: 'kiro_imported_1',
    imported: true,
    method: 'manual',
    status: 'created'
  })
  kiroAccountService.getAllAccounts.mockResolvedValue([
    {
      id: 'kiro_imported_1',
      name: 'Manual Smoke',
      platform: 'kiro',
      status: 'created',
      isActive: true,
      schedulable: false,
      authenticationMethod: 'manual',
      tokenExpiresAt: '',
      expiresAt: ''
    }
  ])

  const importHandler = findPostHandler('/import')
  const listHandler = findGetHandler('/')
  const importRes = createResponse()
  const listRes = createResponse()

  await importHandler(
    {
      body: {
        method: 'manual',
        mode: 'manual_import',
        authenticationMethod: 'manual',
        name: 'Manual Smoke',
        refreshToken: 'refresh-token'
      }
    },
    importRes
  )
  await listHandler({}, listRes)

  expect(importRes.body.data.status).toBe('created')
  expect(listRes.body.data).toEqual([
    expect.objectContaining({ id: 'kiro_imported_1', status: 'created' })
  ])
})

test('returns completed session state after callback handling', async () => {
  kiroAuthSessionService.completeLoginSession.mockResolvedValue({
    sessionId: 'sess_123',
    status: 'completed',
    accountId: 'kiro_completed_1'
  })

  const callbackHandler = findGetHandler('/oauth/callback')
  const res = createResponse()

  await callbackHandler(
    { query: { sessionId: 'sess_123', code: 'auth-code', state: 'opaque-state' } },
    res
  )

  expect(res.body).toEqual({
    success: true,
    data: {
      sessionId: 'sess_123',
      status: 'completed',
      accountId: 'kiro_completed_1'
    }
  })
})
```

- [ ] **Step 7: Run the targeted auth-session and route tests to verify they fail for the expected reasons**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: FAIL because `setKiroLoginSession`, `setKiroAccount`, `completeLoginSession`, callback route registration, and stricter import semantics do not exist yet.

- [ ] **Step 8: Commit the failing test baseline**

```bash
git add tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js
git commit -m "test: cover kiro session persistence flows"
```

### Task 2: Add Redis helpers for persisted Kiro login sessions

**Files:**
- Modify: `src/models/redis.js`
- Test: `tests/kiroAuthSessionService.test.js`

- [ ] **Step 1: Add Kiro login-session Redis helpers near the existing OAuth session helpers**

```js
  async setKiroLoginSession(sessionId, sessionData, ttl = 900) {
    const key = `kiro:login_session:${sessionId}`
    const serializedData = {}

    for (const [dataKey, value] of Object.entries(sessionData)) {
      if (typeof value === 'object' && value !== null) {
        serializedData[dataKey] = JSON.stringify(value)
      } else {
        serializedData[dataKey] = value
      }
    }

    await this.client.hset(key, serializedData)
    await this.client.expire(key, ttl)
  }

  async getKiroLoginSession(sessionId) {
    const key = `kiro:login_session:${sessionId}`
    const data = await this.client.hgetall(key)

    if (!data || Object.keys(data).length === 0) {
      return null
    }

    for (const [dataKey, value] of Object.entries(data)) {
      if (typeof value !== 'string') {
        continue
      }

      if ((value.startsWith('{') && value.endsWith('}')) || (value.startsWith('[') && value.endsWith(']'))) {
        try {
          data[dataKey] = JSON.parse(value)
        } catch {
          data[dataKey] = value
        }
      }
    }

    return data
  }

  async updateKiroLoginSession(sessionId, partial, ttl = null) {
    const existing = await this.getKiroLoginSession(sessionId)
    if (!existing) {
      return null
    }

    const nextData = {
      ...existing,
      ...partial
    }

    await this.setKiroLoginSession(sessionId, nextData, ttl || Math.max(1, await this.client.ttl(`kiro:login_session:${sessionId}`)))
    return nextData
  }

  async deleteKiroLoginSession(sessionId) {
    return await this.client.del(`kiro:login_session:${sessionId}`)
  }
```

- [ ] **Step 2: Keep `updateKiroLoginSession` safe when TTL has already degraded to `-1` or `-2`**

```js
  async updateKiroLoginSession(sessionId, partial, ttl = null) {
    const existing = await this.getKiroLoginSession(sessionId)
    if (!existing) {
      return null
    }

    const nextData = {
      ...existing,
      ...partial
    }

    let effectiveTtl = ttl
    if (!Number.isFinite(effectiveTtl) || effectiveTtl <= 0) {
      const currentTtl = await this.client.ttl(`kiro:login_session:${sessionId}`)
      effectiveTtl = Number.isFinite(currentTtl) && currentTtl > 0 ? currentTtl : 900
    }

    await this.setKiroLoginSession(sessionId, nextData, effectiveTtl)
    return nextData
  }
```

- [ ] **Step 3: Run the targeted tests again to confirm the remaining failures moved up into service logic**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: FAIL, but failures should now point at missing Kiro auth-session service methods and route behavior rather than missing Redis helpers.

- [ ] **Step 4: Commit the Redis helper slice**

```bash
git add src/models/redis.js
git commit -m "feat: add kiro login session redis helpers"
```

### Task 3: Implement persisted Kiro login-session and import orchestration

**Files:**
- Modify: `src/services/account/kiroAuthSessionService.js`
- Modify: `src/services/account/kiroAccountService.js`
- Test: `tests/kiroAuthSessionService.test.js`

- [ ] **Step 1: Replace the placeholder `kiroAuthSessionService` with real session helpers and conservative import validation**

```js
const redis = require('../../models/redis')
const kiroAccountService = require('./kiroAccountService')

const LOGIN_SESSION_TTL_SECONDS = 15 * 60

function normalizeMethod(value) {
  return kiroAccountService.normalizeAuthenticationMethod(value)
}

function buildSessionResponse(session) {
  return {
    sessionId: session.sessionId,
    status: session.status,
    method: session.method,
    mode: session.mode,
    name: session.name || '',
    startUrl: session.startUrl || '',
    region: session.region || '',
    authUrl: session.authUrl || '',
    verificationUrl: session.verificationUrl || '',
    expiresAt: session.expiresAt || '',
    ...(session.accountId ? { accountId: session.accountId } : {}),
    ...(session.error ? { error: session.error } : {})
  }
}

function buildPendingSession({ sessionId, method, mode, name, startUrl, region }) {
  const expiresAt = new Date(Date.now() + LOGIN_SESSION_TTL_SECONDS * 1000).toISOString()

  return {
    sessionId,
    status: 'pending',
    method,
    mode,
    name: name || '',
    startUrl: startUrl || '',
    region: region || '',
    authUrl: mode === 'auth_code' ? 'https://example.invalid/authorize' : '',
    verificationUrl: mode === 'device_code' ? 'https://example.invalid/device' : '',
    expiresAt,
    accountId: '',
    error: ''
  }
}
```

- [ ] **Step 2: Implement `startLoginSession()` and `getLoginSessionStatus()` using Redis persistence**

```js
async function startLoginSession({ method, mode, name, startUrl, region } = {}) {
  const normalizedMethod = normalizeMethod(method)
  const sessionId = `kiro_sess_${Date.now()}`
  const session = buildPendingSession({
    sessionId,
    method: normalizedMethod,
    mode,
    name,
    startUrl,
    region
  })

  await redis.setKiroLoginSession(sessionId, session, LOGIN_SESSION_TTL_SECONDS)
  return buildSessionResponse(session)
}

async function getLoginSessionStatus(sessionId) {
  const session = await redis.getKiroLoginSession(sessionId)
  if (!session) {
    return { sessionId, status: 'expired' }
  }

  if (session.expiresAt && Date.parse(session.expiresAt) <= Date.now()) {
    await redis.updateKiroLoginSession(sessionId, { status: 'expired' })
    return {
      sessionId,
      status: 'expired'
    }
  }

  return buildSessionResponse(session)
}
```

- [ ] **Step 3: Add a focused account-materialization helper to `kiroAccountService`**

```js
async function createImportedAccount(
  payload,
  {
    now = Date.now(),
    persistAccount = (...args) => redis.setKiroAccount(...args),
    recordAccountAuditEvent = recordAuditEvent
  } = {}
) {
  const accountId = payload.accountId || `kiro_${now}`
  const authenticationMethod = normalizeAuthenticationMethod(
    payload.authenticationMethod || payload.method
  )

  const accountRecord = {
    id: accountId,
    name: payload.name || accountId,
    description: payload.description || '',
    accountType: payload.accountType || 'shared',
    platform: 'kiro',
    authenticationMethod,
    status: payload.status || 'created',
    isActive: 'true',
    schedulable: payload.schedulable === 'true' ? 'true' : 'false',
    createdAt: payload.createdAt || new Date(now).toISOString(),
    errorMessage: payload.errorMessage || '',
    accessToken: payload.accessToken || '',
    refreshToken: payload.refreshToken || '',
    tokenExpiresAt: payload.tokenExpiresAt || '',
    region: payload.region || '',
    startUrl: payload.startUrl || '',
    clientId: payload.clientId || '',
    clientSecret: payload.clientSecret || '',
    lastRefreshAt: payload.lastRefreshAt || ''
  }

  await persistAccount(accountId, accountRecord)
  await recordAccountAuditEvent(accountId, 'account_created', {
    source: payload.source || 'manual_import',
    status: accountRecord.status,
    authenticationMethod: accountRecord.authenticationMethod
  })

  return accountRecord
}
```

- [ ] **Step 4: Use `createImportedAccount()` from `importCredentials()` with strict refresh-token validation**

```js
async function importCredentials(payload = {}) {
  const method = normalizeMethod(payload.authenticationMethod || payload.method)
  const refreshToken = typeof payload.refreshToken === 'string' ? payload.refreshToken.trim() : ''

  if (!refreshToken) {
    const error = new Error('refreshToken is required for Kiro manual import')
    error.statusCode = 400
    throw error
  }

  const account = await kiroAccountService.createImportedAccount(
    {
      ...payload,
      method,
      authenticationMethod: method,
      status: 'created',
      schedulable: 'false',
      source: 'manual_import'
    },
    {}
  )

  return {
    accountId: account.id,
    imported: true,
    method,
    status: account.status
  }
}
```

- [ ] **Step 5: Add `completeLoginSession()` to mark callback success or failure in one place**

```js
async function completeLoginSession({ sessionId, query = {}, completeExchange } = {}) {
  const session = await redis.getKiroLoginSession(sessionId)
  if (!session) {
    return { sessionId, status: 'expired' }
  }

  if (session.expiresAt && Date.parse(session.expiresAt) <= Date.now()) {
    await redis.updateKiroLoginSession(sessionId, { status: 'expired', error: '' })
    return { sessionId, status: 'expired' }
  }

  try {
    const result = await completeExchange({ session, query })
    const updated = await redis.updateKiroLoginSession(sessionId, {
      status: 'completed',
      accountId: result.accountId,
      error: ''
    })

    return buildSessionResponse(updated)
  } catch (error) {
    const updated = await redis.updateKiroLoginSession(sessionId, {
      status: 'failed',
      error: error.message || String(error)
    })

    return buildSessionResponse(updated)
  }
}
```

- [ ] **Step 6: Export the new helpers from both services**

```js
module.exports = {
  startLoginSession,
  getLoginSessionStatus,
  importCredentials,
  completeLoginSession
}
```

```js
module.exports = {
  REFRESH_LEAD_WINDOW_MS,
  REFRESH_RETRY_BACKOFF_MS,
  toPublicAccount,
  getAllAccounts,
  listRefreshableAccounts,
  normalizeAuthenticationMethod,
  upsertFromAuthSession,
  createImportedAccount,
  reconcileAccountState,
  reconcileAllAccountStates,
  isWithinRefreshLeadWindow,
  buildRefreshRequest,
  requestRefreshTokens,
  recordAuditEvent,
  refreshAccountIfNeeded,
  _test: {
    buildSuccessfulRefreshUpdates,
    buildRefreshFailureMessage,
    classifyRefreshFailure,
    persistGracefulDegradation
  }
}
```

- [ ] **Step 7: Run the unit tests to verify the service layer passes**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js`

Expected: PASS

- [ ] **Step 8: Commit the service implementation slice**

```bash
git add src/services/account/kiroAuthSessionService.js src/services/account/kiroAccountService.js tests/kiroAuthSessionService.test.js
git commit -m "feat: persist kiro auth sessions and imports"
```

### Task 4: Wire the admin routes to the real session lifecycle

**Files:**
- Modify: `src/routes/admin/kiroAccounts.js`
- Test: `tests/kiroAccountsRoute.test.js`

- [ ] **Step 1: Tighten manual-import validation and preserve the current JSON envelope**

```js
router.post('/import', async (req, res) => {
  try {
    const payload = req.body || {}

    if (!isNonEmptyString(payload.method)) {
      return res.status(400).json({ success: false, error: 'method is required' })
    }

    if (!isNonEmptyString(payload.refreshToken)) {
      return res.status(400).json({ success: false, error: 'refreshToken is required' })
    }

    const result = await kiroAuthSessionService.importCredentials(payload)
    return res.json({ success: true, data: result })
  } catch (error) {
    logger.error('❌ Failed to import Kiro credentials:', error)
    return res.status(error.statusCode || 500).json({ success: false, error: error.message })
  }
})
```

- [ ] **Step 2: Add the callback route and delegate session completion to the service**

```js
router.get('/oauth/callback', async (req, res) => {
  try {
    const sessionId = req.query.sessionId

    if (!isNonEmptyString(sessionId)) {
      return res.status(400).json({ success: false, error: 'sessionId is required' })
    }

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId,
      query: req.query,
      completeExchange: async ({ session }) => ({
        accountId: `kiro_completed_${session.sessionId}`,
        status: 'active'
      })
    })

    return res.json({ success: true, data: result })
  } catch (error) {
    logger.error('❌ Failed to complete Kiro OAuth callback:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})
```

- [ ] **Step 3: Keep `GET /login-sessions/:sessionId` as a straight passthrough to the persisted service response**

```js
router.get('/login-sessions/:sessionId', async (req, res) => {
  try {
    const status = await kiroAuthSessionService.getLoginSessionStatus(req.params.sessionId)
    return res.json({ success: true, data: status })
  } catch (error) {
    logger.error('❌ Failed to get Kiro login session status:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})
```

- [ ] **Step 4: Run the route tests to verify callback and import visibility pass**

Run: `npm test -- --runInBand tests/kiroAccountsRoute.test.js`

Expected: PASS

- [ ] **Step 5: Commit the route wiring**

```bash
git add src/routes/admin/kiroAccounts.js tests/kiroAccountsRoute.test.js
git commit -m "feat: wire kiro onboarding admin routes"
```

### Task 5: Run focused regression checks and local smoke

**Files:**
- Verify: `tests/kiroAuthSessionService.test.js`
- Verify: `tests/kiroAccountsRoute.test.js`
- Verify: `tests/kiroAccountService.test.js`
- Verify: `tests/kiroRefreshService.test.js`
- Verify: `tests/kiroScheduler.test.js`

- [ ] **Step 1: Run the focused Kiro backend suite**

Run:

```bash
npm test -- --runInBand \
  tests/kiroAuthSessionService.test.js \
  tests/kiroAccountsRoute.test.js \
  tests/kiroAccountService.test.js \
  tests/kiroRefreshService.test.js \
  tests/kiroScheduler.test.js
```

Expected: PASS with zero failed suites.

- [ ] **Step 2: Start the local CRS instance on the dedicated smoke port**

Run:

```bash
PORT=3011 HOST=0.0.0.0 node src/app.js
```

Expected: startup log includes `Claude Relay Service started on 0.0.0.0:3011` and `Web interface: http://0.0.0.0:3011/admin-next/api-stats`.

- [ ] **Step 3: Verify admin login, import, and list visibility through the real local API**

Run:

```bash
LOGIN_JSON=$(curl -s http://127.0.0.1:3011/web/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"username":"kiro_admin","password":"KiroNative!2026"}')
TOKEN=$(node -e "const data=JSON.parse(process.argv[1]); process.stdout.write(data.token || '')" "$LOGIN_JSON")
curl -s http://127.0.0.1:3011/admin/kiro-accounts/import \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  --data '{"method":"manual","mode":"manual_import","authenticationMethod":"manual","name":"Manual Smoke","refreshToken":"fake-refresh-token"}'
curl -s http://127.0.0.1:3011/admin/kiro-accounts \
  -H "Authorization: Bearer $TOKEN"
```

Expected: import response contains `status: "created"`, and the subsequent list response contains a Kiro account record for `Manual Smoke`.

- [ ] **Step 4: Commit the verification-backed persistence slice**

```bash
git add src/models/redis.js src/services/account/kiroAuthSessionService.js src/services/account/kiroAccountService.js src/routes/admin/kiroAccounts.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js
git commit -m "feat: persist kiro onboarding state"
```
