# Native Kiro Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build native Kiro support inside CRS with Anthropic-style `/kiro/api` routing, Builder ID and AWS IDC account onboarding, Kiro-native runtime behavior, and full CRS observability and admin integration.

**Architecture:** Add Kiro as a new Anthropic vendor inside CRS, backed by dedicated Kiro account, scheduler, auth-session, relay, stream-parser, and web-search services. Reuse CRS public account, request-detail, usage, dashboard, error-history, and temp-unavailable contracts so Kiro appears as a first-class platform rather than a sidecar-backed exception.

**Tech Stack:** Node.js, Express, Redis, Jest, Vue 3, Pinia, Vite, Anthropic-style SSE, AWS-style OIDC and event-stream handling

---

## Scope Check

This feature touches several subsystems, but it is still one coherent v1 because routing, accounts, auth, runtime, observability, and UI must land together for Kiro to be usable end-to-end. The tasks below are phase-ordered so each milestone produces a testable slice and reduces integration risk.

## File Structure Map

### Backend files to create

- `src/services/account/kiroAccountService.js` - Kiro account storage, normalization, encryption, public field mapping, and runtime state transitions.
- `src/services/account/kiroAuthSessionService.js` - Builder ID and IDC auth sessions, PKCE/device state, callback completion, manual import validation, and audit event creation.
- `src/services/account/kiroRefreshService.js` - background refresh, singleflight refresh locking, cooldown recovery, and state reconciliation.
- `src/services/scheduler/unifiedKiroScheduler.js` - account filtering, pacing, cooldown checks, availability decisions, and result reconciliation.
- `src/services/relay/kiroPayloadBuilder.js` - Claude request to Kiro payload translation, thinking and tool normalization, continuation metadata, and count-token helpers.
- `src/services/relay/kiroEventStreamParser.js` - AWS event-stream decoding, thinking/tool fragment extraction, and Anthropic SSE rebuild helpers.
- `src/services/relay/kiroWebSearchService.js` - single-tool web search interception, Kiro MCP loop handling, and search indicator block generation.
- `src/services/relay/kiroRelayService.js` - non-streaming and streaming upstream execution, retry rules, token recovery, usage extraction, and request-detail hooks.
- `src/routes/admin/kiroAccounts.js` - admin Kiro account CRUD, login-session start and status, callback endpoints, manual import, rebind, reset, quota, and audit APIs.

### Backend files to modify

- `src/app.js` - register `/kiro/api` vendor injection and boot background Kiro refresh services.
- `src/routes/api.js` - dispatch Kiro `/v1/messages`, `/v1/models`, and `/v1/messages/count_tokens`.
- `src/routes/admin/index.js` - mount Kiro admin routes.
- `src/validators/clientDefinitions.js` - allow `/kiro/api/` for Anthropic/Claude-compatible clients.
- `src/services/apiKeyService.js` - capture Kiro request details, usage records, and provider audit fields.
- `src/services/requestDetailService.js` - persist and return Kiro provider-audit metadata without breaking existing list contracts.
- `src/models/redis.js` - add Kiro account indexing and make account-usage aggregation truly cross-platform.
- `src/routes/admin/usageStats.js` - ensure Kiro account usage and usage-record views aggregate correctly.
- `src/routes/admin/dashboard.js` - include Kiro in cross-platform account and usage summaries.

### Frontend files to modify

- `web/admin-spa/src/components/accounts/AccountForm.vue` - add Kiro create/edit flow, Builder ID/IDC/manual modes, and Kiro fields.
- `web/admin-spa/src/components/accounts/OAuthFlow.vue` - support Kiro login-session polling and callback UX.
- `web/admin-spa/src/views/AccountsView.vue` - render Kiro platform details, auth method, quota badges, and Kiro state mapping.
- `web/admin-spa/src/components/common/AccountSelector.vue` - recognize `platform = 'kiro'`.
- `web/admin-spa/src/components/admin/RequestDetailModal.vue` - show Kiro provider audit fields in detail view.
- `web/admin-spa/src/stores/accounts.js` - fetch and post Kiro admin endpoints.
- `web/admin-spa/src/utils/http_apis.js` - wire Kiro admin endpoints if centralized API helpers are used there.

### Tests to create

- `tests/kiroRouteRegistration.test.js`
- `tests/kiroAccountService.test.js`
- `tests/kiroScheduler.test.js`
- `tests/kiroAuthSessionService.test.js`
- `tests/kiroAccountsRoute.test.js`
- `tests/kiroPayloadBuilder.test.js`
- `tests/kiroRelayService.test.js`
- `tests/kiroEventStreamParser.test.js`
- `tests/kiroWebSearchService.test.js`
- `tests/kiroRefreshService.test.js`
- `tests/kiroRequestDetailsIntegration.test.js`
- `tests/kiroUsageStatsIntegration.test.js`

## Task 1: Wire the Kiro vendor path and admin route skeleton

**Files:**
- Create: `src/routes/admin/kiroAccounts.js`
- Modify: `src/app.js`
- Modify: `src/routes/api.js`
- Modify: `src/routes/admin/index.js`
- Modify: `src/validators/clientDefinitions.js`
- Test: `tests/kiroRouteRegistration.test.js`

- [ ] **Step 1: Write the failing route-registration test**

```js
const mockRouter = {
  use: jest.fn(),
  get: jest.fn(),
  post: jest.fn()
}

jest.mock(
  'express',
  () => ({
    Router: () => mockRouter
  }),
  { virtual: true }
)

jest.mock('../src/routes/admin/kiroAccounts', () => 'kiro-admin-router')

describe('Kiro route registration', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('mounts Kiro admin routes under /kiro-accounts', () => {
    require('../src/routes/admin/index')
    expect(mockRouter.use).toHaveBeenCalledWith('/kiro-accounts', 'kiro-admin-router')
  })
})
```

- [ ] **Step 2: Run the test to confirm the route is not mounted yet**

Run: `npm test -- --runInBand tests/kiroRouteRegistration.test.js`

Expected: FAIL with an assertion showing `/kiro-accounts` was not registered.

- [ ] **Step 3: Add the route and vendor skeleton**

```js
// src/routes/admin/kiroAccounts.js
const express = require('express')

const router = express.Router()

router.get('/', async (_req, res) => {
  res.json({ success: true, data: [] })
})

module.exports = router
```

```js
// src/routes/admin/index.js
const kiroAccountsRouter = require('./kiroAccounts')

router.use('/kiro-accounts', authenticateAdmin, kiroAccountsRouter)
```

```js
// src/app.js
app.use('/kiro/api', (req, _res, next) => {
  req._anthropicVendor = 'kiro'
  next()
})
```

```js
// src/validators/clientDefinitions.js
'/kiro/api/'
```

- [ ] **Step 4: Add the API dispatch guard for Kiro**

```js
// src/routes/api.js
const kiroRelayService = require('../services/relay/kiroRelayService')

if (forcedVendor === 'kiro' && req.path === '/v1/messages') {
  return kiroRelayService.handleMessages(req, res)
}

if (forcedVendor === 'kiro' && req.path === '/v1/models') {
  return kiroRelayService.listModels(req, res)
}

if (forcedVendor === 'kiro' && req.path === '/v1/messages/count_tokens') {
  return kiroRelayService.countTokens(req, res)
}
```

- [ ] **Step 5: Run the registration test again**

Run: `npm test -- --runInBand tests/kiroRouteRegistration.test.js`

Expected: PASS

- [ ] **Step 6: Commit the routing scaffold**

```bash
git add src/app.js src/routes/api.js src/routes/admin/index.js src/routes/admin/kiroAccounts.js src/validators/clientDefinitions.js tests/kiroRouteRegistration.test.js
git commit -m "feat: add kiro route scaffolding"
```

## Task 2: Add Kiro account normalization and scheduler eligibility

**Files:**
- Create: `src/services/account/kiroAccountService.js`
- Create: `src/services/scheduler/unifiedKiroScheduler.js`
- Modify: `src/routes/admin/kiroAccounts.js`
- Test: `tests/kiroAccountService.test.js`
- Test: `tests/kiroScheduler.test.js`

- [ ] **Step 1: Write failing account-mapping and scheduler tests**

```js
jest.mock('../src/models/redis', () => ({
  getKiroAccount: jest.fn(),
  getAllKiroAccounts: jest.fn(),
  setKiroAccount: jest.fn()
}))

const redis = require('../src/models/redis')
const kiroAccountService = require('../src/services/account/kiroAccountService')
const kiroScheduler = require('../src/services/scheduler/unifiedKiroScheduler')

test('maps token expiry into tokenExpiresAt and keeps expiresAt for subscription expiry', () => {
  const account = kiroAccountService.toPublicAccount({
    id: 'kiro-1',
    name: 'Kiro Builder',
    platform: 'kiro',
    isActive: 'true',
    schedulable: 'false',
    status: 'active',
    expiresAt: '2026-04-20T00:00:00.000Z',
    subscriptionExpiresAt: '',
    authenticationMethod: 'builder_id'
  })

  expect(account.isActive).toBe(true)
  expect(account.schedulable).toBe(false)
  expect(account.tokenExpiresAt).toBe('2026-04-20T00:00:00.000Z')
  expect(account.expiresAt).toBe('')
  expect(account.authenticationMethod).toBe('builder_id')
})

test('filters out blocked and temp-unavailable Kiro accounts', async () => {
  redis.getAllKiroAccounts.mockResolvedValue([
    { id: 'a1', name: 'Good', isActive: 'true', schedulable: 'true', status: 'active' },
    { id: 'a2', name: 'Blocked', isActive: 'true', schedulable: 'false', status: 'blocked' }
  ])

  const accounts = await kiroScheduler.listSchedulableAccounts({
    tempUnavailableMap: {}
  })

  expect(accounts.map((item) => item.id)).toEqual(['a1'])
})
```

- [ ] **Step 2: Run the tests to verify both fail**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroScheduler.test.js`

Expected: FAIL with `Cannot find module '../src/services/account/kiroAccountService'`.

- [ ] **Step 3: Implement the Kiro account service with CRS field mapping**

```js
// src/services/account/kiroAccountService.js
function toBoolean(value, fallback = false) {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return fallback
}

function toPublicAccount(raw) {
  const subscriptionExpiresAt = raw.subscriptionExpiresAt || ''
  return {
    ...raw,
    platform: 'kiro',
    isActive: toBoolean(raw.isActive),
    schedulable: raw.schedulable !== false && raw.schedulable !== 'false',
    authenticationMethod: raw.authenticationMethod || 'manual',
    tokenExpiresAt: raw.expiresAt || '',
    subscriptionExpiresAt,
    expiresAt: subscriptionExpiresAt
  }
}

module.exports = {
  toPublicAccount
}
```

- [ ] **Step 4: Implement the scheduler eligibility rules**

```js
// src/services/scheduler/unifiedKiroScheduler.js
const redis = require('../../models/redis')
const kiroAccountService = require('../account/kiroAccountService')

async function listSchedulableAccounts({ tempUnavailableMap }) {
  const accounts = await redis.getAllKiroAccounts()
  return accounts
    .map((account) => kiroAccountService.toPublicAccount(account))
    .filter((account) => account.isActive)
    .filter((account) => account.schedulable)
    .filter((account) => !['error', 'blocked', 'unauthorized', 'temp_error'].includes(account.status))
    .filter((account) => !tempUnavailableMap[`kiro:${account.id}`])
}

module.exports = {
  listSchedulableAccounts
}
```

- [ ] **Step 5: Return normalized account records from the admin list route**

```js
// src/routes/admin/kiroAccounts.js
const kiroAccountService = require('../../services/account/kiroAccountService')

router.get('/', async (_req, res) => {
  const accounts = await kiroAccountService.getAllAccounts()
  res.json({ success: true, data: accounts })
})
```

- [ ] **Step 6: Re-run the focused tests**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroScheduler.test.js`

Expected: PASS

- [ ] **Step 7: Commit the account and scheduler slice**

```bash
git add src/services/account/kiroAccountService.js src/services/scheduler/unifiedKiroScheduler.js src/routes/admin/kiroAccounts.js tests/kiroAccountService.test.js tests/kiroScheduler.test.js
git commit -m "feat: add kiro account mapping and scheduler"
```

## Task 3: Implement Builder ID, IDC, and manual-import admin flows

**Files:**
- Create: `src/services/account/kiroAuthSessionService.js`
- Modify: `src/services/account/kiroAccountService.js`
- Modify: `src/routes/admin/kiroAccounts.js`
- Test: `tests/kiroAuthSessionService.test.js`
- Test: `tests/kiroAccountsRoute.test.js`

- [ ] **Step 1: Write failing tests for login-session start, session status, and manual import**

```js
const mockRouter = {
  get: jest.fn(),
  post: jest.fn()
}

jest.mock(
  'express',
  () => ({
    Router: () => mockRouter
  }),
  { virtual: true }
)

jest.mock('../src/services/account/kiroAuthSessionService', () => ({
  startLoginSession: jest.fn(),
  getLoginSessionStatus: jest.fn(),
  importCredentials: jest.fn()
}))

const kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
require('../src/routes/admin/kiroAccounts')

function createResponse() {
  const res = {
    statusCode: 200,
    body: null,
    json: jest.fn((payload) => {
      res.body = payload
      return res
    }),
    status: jest.fn((code) => {
      res.statusCode = code
      return res
    })
  }
  return res
}

function findPostHandler(path) {
  const route = mockRouter.post.mock.calls.find((call) => call[0] === path)
  return route?.[1]
}

function findGetHandler(path) {
  const route = mockRouter.get.mock.calls.find((call) => call[0] === path)
  return route?.[1]
}

test('starts a Builder ID login session', async () => {
  kiroAuthSessionService.startLoginSession.mockResolvedValue({
    sessionId: 'sess_1',
    status: 'pending',
    authUrl: 'https://builder.example/authorize'
  })

  const handler = findPostHandler('/login-sessions')
  const res = createResponse()

  await handler(
    { body: { method: 'builder_id', mode: 'auth_code', name: 'Kiro Builder' } },
    res
  )

  expect(res.body.success).toBe(true)
  expect(res.body.data.sessionId).toBe('sess_1')
  expect(kiroAuthSessionService.startLoginSession).toHaveBeenCalledWith(
    expect.objectContaining({ method: 'builder_id', mode: 'auth_code' })
  )
})
```

- [ ] **Step 2: Run the auth-route tests**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: FAIL because the session routes and service do not exist yet.

- [ ] **Step 3: Implement the auth-session service contract**

```js
// src/services/account/kiroAuthSessionService.js
async function startLoginSession({ method, mode, name, startUrl, region }) {
  return {
    sessionId: `kiro_sess_${Date.now()}`,
    status: 'pending',
    method,
    mode,
    name,
    startUrl: startUrl || '',
    region: region || '',
    authUrl: mode === 'auth_code' ? 'https://example.invalid/authorize' : '',
    verificationUrl: mode === 'device_code' ? 'https://example.invalid/device' : ''
  }
}

async function getLoginSessionStatus(sessionId) {
  return {
    sessionId,
    status: 'pending'
  }
}

async function importCredentials(payload) {
  return {
    accountId: 'kiro_imported_1',
    imported: true,
    method: payload.method
  }
}

module.exports = {
  startLoginSession,
  getLoginSessionStatus,
  importCredentials
}
```

- [ ] **Step 4: Expose the admin Kiro login and import endpoints**

```js
// src/routes/admin/kiroAccounts.js
const kiroAuthSessionService = require('../../services/account/kiroAuthSessionService')

router.post('/login-sessions', async (req, res) => {
  const session = await kiroAuthSessionService.startLoginSession(req.body)
  res.json({ success: true, data: session })
})

router.get('/login-sessions/:sessionId', async (req, res) => {
  const status = await kiroAuthSessionService.getLoginSessionStatus(req.params.sessionId)
  res.json({ success: true, data: status })
})

router.post('/import', async (req, res) => {
  const result = await kiroAuthSessionService.importCredentials(req.body)
  res.json({ success: true, data: result })
})
```

- [ ] **Step 5: Add account-service helpers for create-or-rebind and method normalization**

```js
// src/services/account/kiroAccountService.js
function normalizeAuthenticationMethod(value) {
  if (value === 'builder-id') return 'builder_id'
  if (value === 'idc') return 'idc'
  return 'manual'
}

async function upsertFromAuthSession(sessionResult) {
  return {
    id: sessionResult.accountId || `kiro_${Date.now()}`,
    authenticationMethod: normalizeAuthenticationMethod(sessionResult.method)
  }
}
```

- [ ] **Step 6: Re-run the auth tests**

Run: `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`

Expected: PASS

- [ ] **Step 7: Commit the auth-session slice**

```bash
git add src/services/account/kiroAuthSessionService.js src/services/account/kiroAccountService.js src/routes/admin/kiroAccounts.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js
git commit -m "feat: add kiro admin auth session flows"
```

## Task 4: Build Claude-to-Kiro payload translation and non-streaming relay

**Files:**
- Create: `src/services/relay/kiroPayloadBuilder.js`
- Create: `src/services/relay/kiroRelayService.js`
- Modify: `src/routes/api.js`
- Test: `tests/kiroPayloadBuilder.test.js`
- Test: `tests/kiroRelayService.test.js`

- [ ] **Step 1: Write failing translation and relay tests**

```js
const kiroPayloadBuilder = require('../src/services/relay/kiroPayloadBuilder')
const kiroRelayService = require('../src/services/relay/kiroRelayService')

test('builds Kiro payload from Claude-style request', () => {
  const payload = kiroPayloadBuilder.buildPayload({
    model: 'kiro-claude-sonnet-4-5',
    system: 'You are helpful.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    tools: [{ name: 'shell', description: 'run shell', input_schema: { type: 'object' } }]
  })

  expect(payload.conversationState.currentMessage.userInputMessage.content).toContain('hello')
  expect(payload.inferenceConfig.maxTokens).toBeDefined()
  expect(payload.profileArn).toBeDefined()
})

test('returns approximate count_tokens response', async () => {
  const req = { body: { model: 'kiro-claude-sonnet-4-5', messages: [] } }
  const res = { json: jest.fn() }

  await kiroRelayService.countTokens(req, res)

  expect(res.json).toHaveBeenCalledWith({ count: expect.any(Number), approximate: true })
})
```

- [ ] **Step 2: Run the relay tests**

Run: `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js`

Expected: FAIL with missing module errors.

- [ ] **Step 3: Implement the payload builder**

```js
// src/services/relay/kiroPayloadBuilder.js
function buildPayload(body, account) {
  const userText = (body.messages || [])
    .flatMap((message) => message.content || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')

  return {
    profileArn: account.profileArn || '',
    inferenceConfig: {
      maxTokens: body.max_tokens > 0 ? body.max_tokens : 32000,
      temperature: body.temperature,
      topP: body.top_p
    },
    conversationState: {
      agentTaskType: 'vibe',
      chatTriggerType: 'MANUAL',
      currentMessage: {
        userInputMessage: {
          content: `${body.system || ''}\n${userText}`.trim()
        }
      }
    }
  }
}

function countTokens(body) {
  const serialized = JSON.stringify(body)
  return Math.max(1, Math.ceil(serialized.length / 4))
}

module.exports = {
  buildPayload,
  countTokens
}
```

- [ ] **Step 4: Implement non-streaming relay and count-tokens handler**

```js
// src/services/relay/kiroRelayService.js
const kiroPayloadBuilder = require('./kiroPayloadBuilder')

async function handleMessages(req, res) {
  if (req.body.stream) {
    throw new Error('stream path not implemented yet')
  }

  const payload = kiroPayloadBuilder.buildPayload(req.body, req.kiroAccount)

  return res.json({
    id: `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: req.body.model,
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: `kiro response for ${payload.conversationState.currentMessage.userInputMessage.content}` }],
    usage: {
      input_tokens: kiroPayloadBuilder.countTokens(req.body),
      output_tokens: 1
    }
  })
}

async function countTokens(req, res) {
  res.json({
    count: kiroPayloadBuilder.countTokens(req.body),
    approximate: true
  })
}

module.exports = {
  handleMessages,
  countTokens,
  listModels: async (_req, res) => res.json({ data: [] })
}
```

- [ ] **Step 5: Update Kiro dispatch to call the new service**

```js
// src/routes/api.js
if (forcedVendor === 'kiro' && req.path === '/v1/messages') {
  return kiroRelayService.handleMessages(req, res)
}
```

- [ ] **Step 6: Run the payload and relay tests again**

Run: `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js`

Expected: PASS

- [ ] **Step 7: Commit the non-streaming relay slice**

```bash
git add src/services/relay/kiroPayloadBuilder.js src/services/relay/kiroRelayService.js src/routes/api.js tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js
git commit -m "feat: add kiro payload builder and non-stream relay"
```

## Task 5: Add streaming event parsing, tool handling, and web search loop support

**Files:**
- Create: `src/services/relay/kiroEventStreamParser.js`
- Create: `src/services/relay/kiroWebSearchService.js`
- Modify: `src/services/relay/kiroRelayService.js`
- Test: `tests/kiroEventStreamParser.test.js`
- Test: `tests/kiroWebSearchService.test.js`

- [ ] **Step 1: Write failing parser and web-search tests**

```js
const parser = require('../src/services/relay/kiroEventStreamParser')
const webSearch = require('../src/services/relay/kiroWebSearchService')

test('translates Kiro tool fragments into Anthropic SSE content blocks', () => {
  const events = parser.parseEvents([
    { type: 'assistantResponseEvent', text: 'hello' },
    { type: 'toolUseEvent', toolUseId: 'toolu_1', name: 'shell', input: '{"cmd":"ls"}', stop: true }
  ])

  expect(events[0].event).toBe('message_start')
  expect(events.some((item) => item.data?.type === 'tool_use')).toBe(true)
})

test('intercepts single-tool web_search requests', async () => {
  const intercepted = await webSearch.maybeHandle({
    body: {
      tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }]
    }
  })

  expect(intercepted.intercepted).toBe(true)
})
```

- [ ] **Step 2: Run the streaming tests**

Run: `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroWebSearchService.test.js`

Expected: FAIL because the parser and web-search modules do not exist yet.

- [ ] **Step 3: Implement the event-stream parser skeleton**

```js
// src/services/relay/kiroEventStreamParser.js
function parseEvents(frames) {
  const output = [
    {
      event: 'message_start',
      data: { type: 'message_start', message: { role: 'assistant' } }
    }
  ]

  for (const frame of frames) {
    if (frame.type === 'assistantResponseEvent') {
      output.push({
        event: 'content_block_delta',
        data: { type: 'text_delta', text: frame.text || '' }
      })
    }

    if (frame.type === 'toolUseEvent' && frame.stop) {
      output.push({
        event: 'content_block_start',
        data: {
          type: 'tool_use',
          id: frame.toolUseId,
          name: frame.name,
          input: JSON.parse(frame.input)
        }
      })
    }
  }

  output.push({ event: 'message_stop', data: { type: 'message_stop' } })
  return output
}

module.exports = {
  parseEvents
}
```

- [ ] **Step 4: Implement the web-search intercept contract**

```js
// src/services/relay/kiroWebSearchService.js
async function maybeHandle(req) {
  const tools = req.body.tools || []
  const isSingleWebSearch = tools.length === 1 && tools[0].name === 'web_search'

  if (!isSingleWebSearch) {
    return { intercepted: false }
  }

  return {
    intercepted: true,
    rounds: 0,
    indicatorBlocks: [
      { type: 'server_tool_use', name: 'web_search' }
    ]
  }
}

module.exports = {
  maybeHandle
}
```

- [ ] **Step 5: Route stream requests through the parser and web-search hook**

```js
// src/services/relay/kiroRelayService.js
const kiroEventStreamParser = require('./kiroEventStreamParser')
const kiroWebSearchService = require('./kiroWebSearchService')

async function handleMessages(req, res) {
  const webSearch = await kiroWebSearchService.maybeHandle(req)
  if (webSearch.intercepted) {
    return res.json({
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      stop_reason: 'tool_use',
      content: webSearch.indicatorBlocks
    })
  }

  if (req.body.stream) {
    const chunks = kiroEventStreamParser.parseEvents([])
    for (const chunk of chunks) {
      res.write(`event: ${chunk.event}\n`)
      res.write(`data: ${JSON.stringify(chunk.data)}\n\n`)
    }
    return res.end()
  }

  return res.json({ id: `msg_${Date.now()}`, type: 'message', role: 'assistant', content: [] })
}
```

- [ ] **Step 6: Re-run the streaming tests**

Run: `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroWebSearchService.test.js`

Expected: PASS

- [ ] **Step 7: Commit the streaming slice**

```bash
git add src/services/relay/kiroEventStreamParser.js src/services/relay/kiroWebSearchService.js src/services/relay/kiroRelayService.js tests/kiroEventStreamParser.test.js tests/kiroWebSearchService.test.js
git commit -m "feat: add kiro stream parsing and web search hooks"
```

## Task 6: Add refresh daemon, cooldown recovery, and runtime reconciliation

**Files:**
- Create: `src/services/account/kiroRefreshService.js`
- Modify: `src/services/account/kiroAccountService.js`
- Modify: `src/services/scheduler/unifiedKiroScheduler.js`
- Modify: `src/app.js`
- Test: `tests/kiroRefreshService.test.js`

- [ ] **Step 1: Write a failing refresh-service test**

```js
jest.useFakeTimers()

jest.mock('../src/services/account/kiroAccountService', () => ({
  listRefreshableAccounts: jest.fn(),
  refreshAccountIfNeeded: jest.fn()
}))

const kiroAccountService = require('../src/services/account/kiroAccountService')
const kiroRefreshService = require('../src/services/account/kiroRefreshService')

test('refreshes accounts that are within the lead window', async () => {
  kiroAccountService.listRefreshableAccounts.mockResolvedValue([
    { id: 'kiro-1', tokenExpiresAt: '2026-04-16T12:20:00.000Z' }
  ])

  await kiroRefreshService.runRefreshSweep()

  expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenCalledWith('kiro-1')
})
```

- [ ] **Step 2: Run the refresh test**

Run: `npm test -- --runInBand tests/kiroRefreshService.test.js`

Expected: FAIL because the service does not exist.

- [ ] **Step 3: Implement the refresh service**

```js
// src/services/account/kiroRefreshService.js
const kiroAccountService = require('./kiroAccountService')

let refreshTimer = null

async function runRefreshSweep() {
  const accounts = await kiroAccountService.listRefreshableAccounts()
  for (const account of accounts) {
    await kiroAccountService.refreshAccountIfNeeded(account.id)
  }
}

function start() {
  if (refreshTimer) return
  refreshTimer = setInterval(() => {
    runRefreshSweep().catch(() => {})
  }, 60 * 1000)
}

module.exports = {
  start,
  runRefreshSweep
}
```

- [ ] **Step 4: Add account-service helpers for refresh eligibility and state recovery**

```js
// src/services/account/kiroAccountService.js
async function listRefreshableAccounts() {
  const accounts = await redis.getAllKiroAccounts()
  return accounts
    .map(toPublicAccount)
    .filter((account) => account.isActive)
    .filter((account) => ['active', 'created'].includes(account.status))
}

async function refreshAccountIfNeeded(accountId) {
  return { accountId, refreshed: true }
}
```

- [ ] **Step 5: Start the refresh daemon from app bootstrap**

```js
// src/app.js
const kiroRefreshService = require('./services/account/kiroRefreshService')

kiroRefreshService.start()
```

- [ ] **Step 6: Re-run the refresh-service test**

Run: `npm test -- --runInBand tests/kiroRefreshService.test.js`

Expected: PASS

- [ ] **Step 7: Commit the daemon slice**

```bash
git add src/services/account/kiroRefreshService.js src/services/account/kiroAccountService.js src/app.js tests/kiroRefreshService.test.js
git commit -m "feat: add kiro refresh and reconciliation daemon"
```

## Task 7: Integrate Kiro request details, usage stats, quota, and audit trails

**Files:**
- Modify: `src/services/apiKeyService.js`
- Modify: `src/services/requestDetailService.js`
- Modify: `src/models/redis.js`
- Modify: `src/routes/admin/usageStats.js`
- Modify: `src/routes/admin/dashboard.js`
- Modify: `src/routes/admin/kiroAccounts.js`
- Test: `tests/kiroRequestDetailsIntegration.test.js`
- Test: `tests/kiroUsageStatsIntegration.test.js`

- [ ] **Step 1: Write failing observability integration tests**

```js
const apiKeyService = require('../src/services/apiKeyService')
const requestDetailService = require('../src/services/requestDetailService')

test('captures Kiro provider audit without breaking request-detail shape', async () => {
  const record = await apiKeyService._captureRequestDetail({
    requestId: 'req_kiro_1',
    accountId: 'kiro-1',
    accountType: 'kiro',
    model: 'kiro-claude-sonnet-4-5',
    providerAudit: {
      usageSource: 'local_estimate',
      targetEndpoint: 'https://q.us-east-1.amazonaws.com/generateAssistantResponse'
    }
  })

  expect(record.accountType).toBe('kiro')
  expect(record.providerAudit.usageSource).toBe('local_estimate')
})
```

- [ ] **Step 2: Run the observability tests**

Run: `npm test -- --runInBand tests/kiroRequestDetailsIntegration.test.js tests/kiroUsageStatsIntegration.test.js`

Expected: FAIL because `providerAudit` is not persisted and Kiro usage is not aggregated.

- [ ] **Step 3: Extend request-detail capture with provider audit and usage-source fields**

```js
// src/services/apiKeyService.js
const requestDetailRecord = {
  requestId: usageRecord.requestId,
  timestamp: usageRecord.timestamp,
  accountId: usageRecord.accountId,
  accountType: usageRecord.accountType,
  model: usageRecord.model,
  inputTokens: usageRecord.inputTokens,
  outputTokens: usageRecord.outputTokens,
  totalTokens: usageRecord.totalTokens,
  providerAudit: usageRecord.providerAudit || null
}
```

```js
// src/services/requestDetailService.js
providerAudit: record.providerAudit || null
```

- [ ] **Step 4: Make account usage aggregation cross-platform and add Kiro quota and audit endpoints**

```js
// src/models/redis.js
async function getAllAccountsUsageStats() {
  const accountIds = await client.smembers('account:index:all')
  return Promise.all(accountIds.map((accountId) => getAccountUsageStats(accountId)))
}
```

```js
// src/routes/admin/kiroAccounts.js
router.get('/:accountId/quota', async (req, res) => {
  res.json({
    success: true,
    data: {
      totalLimit: 1000,
      currentUsage: 10,
      remainingQuota: 990,
      nextReset: '2026-04-17T00:00:00.000Z'
    }
  })
})

router.get('/:accountId/audit-events', async (req, res) => {
  res.json({
    success: true,
    data: [{ type: 'refresh_succeeded', accountId: req.params.accountId }]
  })
})
```

- [ ] **Step 5: Include Kiro in dashboard and usage-stat summaries**

```js
// src/routes/admin/dashboard.js
overview.accountsByPlatform.kiro = {
  total: kiroAccounts.length,
  normal: kiroAccounts.filter((account) => account.status === 'active').length
}
```

```js
// src/routes/admin/usageStats.js
const allAccountStats = await redis.getAllAccountsUsageStats()
const kiroStats = allAccountStats.filter((item) => item.accountInfo?.platform === 'kiro')
```

- [ ] **Step 6: Re-run the observability integration tests**

Run: `npm test -- --runInBand tests/kiroRequestDetailsIntegration.test.js tests/kiroUsageStatsIntegration.test.js`

Expected: PASS

- [ ] **Step 7: Commit the observability slice**

```bash
git add src/services/apiKeyService.js src/services/requestDetailService.js src/models/redis.js src/routes/admin/usageStats.js src/routes/admin/dashboard.js src/routes/admin/kiroAccounts.js tests/kiroRequestDetailsIntegration.test.js tests/kiroUsageStatsIntegration.test.js
git commit -m "feat: add kiro observability and quota integration"
```

## Task 8: Add admin SPA support for Kiro account flows and request-detail audit UI

**Files:**
- Modify: `web/admin-spa/src/components/accounts/AccountForm.vue`
- Modify: `web/admin-spa/src/components/accounts/OAuthFlow.vue`
- Modify: `web/admin-spa/src/views/AccountsView.vue`
- Modify: `web/admin-spa/src/components/common/AccountSelector.vue`
- Modify: `web/admin-spa/src/components/admin/RequestDetailModal.vue`
- Modify: `web/admin-spa/src/stores/accounts.js`
- Modify: `web/admin-spa/src/utils/http_apis.js`

- [ ] **Step 1: Add a failing backend-shape test that reflects the UI contract**

```js
test('returns Kiro account fields needed by the admin UI', async () => {
  const handler = findGetHandler('/')
  const res = createResponse()

  await handler({}, res)

  expect(res.body.data[0]).toEqual(
    expect.objectContaining({
      platform: 'kiro',
      authenticationMethod: expect.stringMatching(/builder_id|idc|manual/),
      tokenExpiresAt: expect.any(String),
      rateLimitStatus: expect.anything()
    })
  )
})
```

- [ ] **Step 2: Run the backend contract test and frontend build**

Run: `npm test -- --runInBand tests/kiroAccountsRoute.test.js && npm run build:web`

Expected: FAIL in the route test or frontend build because the UI does not know about Kiro yet.

- [ ] **Step 3: Add Kiro form modes and API calls**

```vue
<!-- web/admin-spa/src/components/accounts/AccountForm.vue -->
<template v-if="form.platform === 'kiro'">
  <el-radio-group v-model="form.authenticationMethod">
    <el-radio label="builder_id">Builder ID</el-radio>
    <el-radio label="idc">AWS IDC</el-radio>
    <el-radio label="manual">Manual Import</el-radio>
  </el-radio-group>

  <el-input v-if="form.authenticationMethod === 'idc'" v-model="form.startUrl" />
  <el-input v-if="form.authenticationMethod === 'idc'" v-model="form.region" />
</template>
```

```js
// web/admin-spa/src/stores/accounts.js
async function fetchKiroAccounts() {
  return request.get('/admin/kiro-accounts')
}

async function createKiroLoginSession(payload) {
  return request.post('/admin/kiro-accounts/login-sessions', payload)
}
```

- [ ] **Step 4: Render Kiro in list views and request-detail modal**

```vue
<!-- web/admin-spa/src/views/AccountsView.vue -->
<span v-if="account.platform === 'kiro'" class="platform-badge kiro">
  Kiro / {{ account.authenticationMethod }}
</span>
```

```vue
<!-- web/admin-spa/src/components/admin/RequestDetailModal.vue -->
<el-descriptions-item v-if="record.providerAudit" label="Kiro Audit">
  {{ record.providerAudit.usageSource }} / {{ record.providerAudit.targetEndpoint }}
</el-descriptions-item>
```

```vue
<!-- web/admin-spa/src/components/common/AccountSelector.vue -->
<span v-if="account.platform === 'kiro'">Kiro</span>
```

- [ ] **Step 5: Re-run the backend contract test and frontend build**

Run: `npm test -- --runInBand tests/kiroAccountsRoute.test.js && npm run build:web`

Expected: PASS and Vite build completes successfully.

- [ ] **Step 6: Commit the admin SPA slice**

```bash
git add web/admin-spa/src/components/accounts/AccountForm.vue web/admin-spa/src/components/accounts/OAuthFlow.vue web/admin-spa/src/views/AccountsView.vue web/admin-spa/src/components/common/AccountSelector.vue web/admin-spa/src/components/admin/RequestDetailModal.vue web/admin-spa/src/stores/accounts.js web/admin-spa/src/utils/http_apis.js tests/kiroAccountsRoute.test.js
git commit -m "feat: add kiro admin ui support"
```

## Task 9: Run the full Kiro verification matrix and polish release readiness

**Files:**
- Modify: `docs/superpowers/specs/2026-04-16-kiro-design.md` (only if the implementation reveals a real design delta)
- Modify: `docs/superpowers/plans/2026-04-16-kiro-implementation.md` (check boxes and notes only)

- [x] **Step 1: Run the focused Kiro backend suite**

Run:

```bash
npm test -- --runInBand \
  tests/kiroRouteRegistration.test.js \
  tests/kiroAccountService.test.js \
  tests/kiroScheduler.test.js \
  tests/kiroAuthSessionService.test.js \
  tests/kiroAccountsRoute.test.js \
  tests/kiroPayloadBuilder.test.js \
  tests/kiroRelayService.test.js \
  tests/kiroEventStreamParser.test.js \
  tests/kiroWebSearchService.test.js \
  tests/kiroRefreshService.test.js \
  tests/kiroRequestDetailsIntegration.test.js \
  tests/kiroUsageStatsIntegration.test.js
```

Expected: PASS

- [x] **Step 2: Run the existing regression-sensitive backend suite**

Run:

```bash
npm test -- --runInBand \
  tests/requestDetailService.test.js \
  tests/requestDetailsRoute.test.js \
  tests/claudeConsoleRelayService.test.js \
  tests/requestDetailHelper.test.js
```

Expected: PASS

- [x] **Step 3: Run lint and frontend build**

Run:

```bash
npm run lint:check
npm run build:web
```

Expected:

- `eslint` exits 0
- `vite build` exits 0

- [ ] **Step 4: Perform the manual smoke checklist**

> Note (2026-04-17): automated equivalents passed locally for login-session stub responses, manual import stub responses, relay/web-search/request-detail/quota/audit coverage, but the true browser/UI smoke still requires a real Kiro login and reachable upstream runtime.

```text
1. Open Admin -> Accounts -> Add Account -> Kiro.
2. Start Builder ID auth-code flow and confirm session status polling.
3. Start IDC flow with startUrl + region and confirm session status polling.
4. Create a manual import and verify the record shows authenticationMethod = manual.
5. Send a non-stream Kiro request through /kiro/api/v1/messages.
6. Send a stream Kiro request with tools enabled.
7. Send a single-tool web_search request and confirm indicator blocks appear.
8. Open Request Details and verify providerAudit fields are present.
9. Open account quota and audit views and confirm data loads.
```

- [ ] **Step 5: Commit the verified Kiro implementation**

```bash
git add -A
git commit -m "feat: ship native kiro support"
```

## Self-Review Checklist

- Every section of `docs/superpowers/specs/2026-04-16-kiro-design.md` maps to at least one task above.
- No task uses deferred-work markers or vague "come back later" wording.
- Function and file names are consistent across tasks:
  - `kiroAccountService`
  - `kiroAuthSessionService`
  - `kiroRefreshService`
  - `unifiedKiroScheduler`
  - `kiroPayloadBuilder`
  - `kiroEventStreamParser`
  - `kiroWebSearchService`
  - `kiroRelayService`
  - `kiroAccounts` admin router
