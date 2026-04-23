# Kiro Runtime Parity Closure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the remaining native CRS-vs-CLIProxyAPIPlus runtime parity gaps for Kiro model resolution, auth-aware payload construction, endpoint/header behavior, and refresh/recovery semantics.

**Architecture:** Keep Kiro native inside CRS and align behavior at the existing boundaries: `kiroPayloadBuilder` owns model and payload parity, `kiroRuntimeClient` owns endpoint/header parity, and `kiroRelayService` owns auth recovery and fallback semantics. Use focused Jest regressions copied from the reference behavior so every parity fix is locked before touching production code.

**Tech Stack:** Node.js, Express, Redis-backed account services, Jest, ESLint, Anthropic-style message APIs, AWS/Kiro runtime conventions

---

## File Structure Map

### Files to modify
- `src/services/relay/kiroPayloadBuilder.js` - auth-aware `profileArn` inclusion, alias table parity, continuation metadata parity.
- `src/services/relay/kiroRelayService.js` - profile discovery guards, auth-like 403 refresh behavior, endpoint fallback parity.
- `src/services/account/kiroRuntimeClient.js` - endpoint/header regression coverage and any minimal parity helpers.
- `tests/kiroPayloadBuilder.test.js` - payload parity regressions copied from reference semantics.
- `tests/kiroRelayService.test.js` - auth recovery, profile discovery, and endpoint fallback regressions.
- `tests/kiroRuntimeClient.test.js` - endpoint/header/alias regression matrix.
- `tests/kiroAccountService.test.js` - status/quota semantics only if a runtime parity fix changes public-account behavior.

### Files to read but not modify unless the tests force it
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/registry/model_definitions.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_request.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/openai/kiro_openai_request.go`

## Task 1: Lock the remaining runtime parity gaps in failing tests

**Files:**
- Modify: `tests/kiroPayloadBuilder.test.js`
- Modify: `tests/kiroRelayService.test.js`
- Modify: `tests/kiroRuntimeClient.test.js`

- [x] **Step 1: Add a failing payload test proving Builder ID accounts must omit `profileArn`**

```js
test('omits profileArn for builder_id accounts even when one is present on the stored account', () => {
  const payload = kiroPayloadBuilder.buildPayload(
    {
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    },
    {
      authenticationMethod: 'builder_id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/should-not-send'
    }
  )

  expect(payload).not.toHaveProperty('profileArn')
})
```

- [x] **Step 2: Add a failing relay test proving Builder ID accounts skip `ListAvailableProfiles` discovery entirely**

```js
test('does not call ListAvailableProfiles for builder_id accounts that do not use profiles', async () => {
  kiroAccountService.getAccount.mockResolvedValueOnce({
    id: 'kiro-builder',
    name: 'Builder',
    status: 'active',
    isActive: 'true',
    schedulable: 'true',
    accessToken: 'builder-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    profileArn: '',
    authenticationMethod: 'builder_id',
    apiRegion: 'us-east-1'
  })

  axios.post.mockResolvedValueOnce({
    status: 200,
    data: createBinaryResponse(
      createAssistantFrame('builder path'),
      createMetadataFrame({ outputTokens: 5, totalTokens: 15, uncachedInputTokens: 10 }),
      createStopFrame({ stop_reason: 'end_turn' })
    )
  })

  await kiroRelayService.handleMessages(createBaseReq(), createJsonRes())

  expect(axios.post).toHaveBeenCalledTimes(1)
  expect(axios.post.mock.calls[0][0]).toBe('https://q.us-east-1.amazonaws.com/generateAssistantResponse')
})
```

- [x] **Step 3: Add a failing relay test for auth-like 403 refresh parity**

```js
test('forces one refresh retry when a token-like 403 is returned by Kiro', async () => {
  axios.post
    .mockResolvedValueOnce({
      status: 403,
      data: Buffer.from(JSON.stringify({ message: 'token expired or invalid' }))
    })
    .mockResolvedValueOnce({
      status: 200,
      data: createBinaryResponse(
        createAssistantFrame('recovered after 403'),
        createMetadataFrame({ outputTokens: 6, totalTokens: 18, uncachedInputTokens: 12 }),
        createStopFrame({ stop_reason: 'end_turn' })
      )
    })

  kiroAccountService.refreshAccountIfNeeded
    .mockResolvedValueOnce({ accountId: 'kiro-1', refreshed: false, reason: 'outside_refresh_window' })
    .mockResolvedValueOnce({ accountId: 'kiro-1', refreshed: true })

  kiroAccountService.getAccount
    .mockResolvedValueOnce({
      id: 'kiro-1',
      name: 'Kiro One',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'initial-access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
      apiRegion: 'us-east-1'
    })
    .mockResolvedValueOnce({
      id: 'kiro-1',
      name: 'Kiro One',
      status: 'active',
      isActive: 'true',
      schedulable: 'true',
      accessToken: 'refreshed-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test',
      apiRegion: 'us-east-1'
    })

  await kiroRelayService.handleMessages(createBaseReq(), createJsonRes())

  expect(kiroAccountService.refreshAccountIfNeeded).toHaveBeenNthCalledWith(
    2,
    'kiro-1',
    expect.objectContaining({ force: true })
  )
})
```

- [x] **Step 4: Add a failing runtime-client alias matrix test copied from the reference model names you still need to support**

```js
test('keeps the remaining reference-compatible endpoint aliases and exposed model ids stable', () => {
  const supported = [
    ['amazonq-claude-opus-4.6', 'claude-opus-4.6'],
    ['amazonq-claude-sonnet-4.6', 'claude-sonnet-4.6'],
    ['claude-opus-4-6', 'claude-opus-4.6'],
    ['claude-sonnet-4-6', 'claude-sonnet-4.6']
  ]

  for (const [requested, runtimeId] of supported) {
    expect(kiroPayloadBuilder.resolveModelDescriptor(requested)).toMatchObject({ runtimeId })
  }
})
```

- [x] **Step 5: Run the focused tests and confirm they fail for the expected reasons**

Run: `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js tests/kiroRuntimeClient.test.js`

Expected: FAIL with assertions showing `profileArn` is still included for Builder ID and/or the forced-refresh 403 path is not aligned yet.

## Task 2: Implement auth-aware `profileArn` parity and discovery guards

**Files:**
- Modify: `src/services/relay/kiroPayloadBuilder.js`
- Modify: `src/services/relay/kiroRelayService.js`
- Modify: `tests/kiroPayloadBuilder.test.js`
- Modify: `tests/kiroRelayService.test.js`

- [x] **Step 1: Add a small helper in the payload builder to decide whether `profileArn` is allowed**

```js
function normalizeAuthMethod(value) {
  const normalized = trimString(value).toLowerCase()
  if (normalized === 'builder-id' || normalized === 'builder_id') {
    return 'builder_id'
  }
  return normalized
}

function shouldSuppressProfileArn(account = {}) {
  const authMethod = normalizeAuthMethod(
    account.authenticationMethod || account.authMethod || account.method
  )
  const authType = trimString(account.authType || account.auth_type).toLowerCase()
  return authMethod === 'builder_id' || authType === 'aws_sso_oidc'
}
```

- [x] **Step 2: Use the helper when resolving the outgoing payload `profileArn`**

```js
function resolveProfileArn(account = {}) {
  if (shouldSuppressProfileArn(account)) {
    return ''
  }

  return trimString(account.profileArn || account.profile_arn)
}
```

- [x] **Step 3: Reuse the same guard before profile discovery in the relay service**

```js
function shouldSkipProfileDiscovery(account = {}) {
  const method = String(
    account.authenticationMethod || account.authMethod || account.method || ''
  )
    .trim()
    .toLowerCase()

  return ['builder_id', 'builder-id'].includes(method)
}

async function discoverProfileArn(account = {}) {
  if (trimString(account.profileArn) || shouldSkipProfileDiscovery(account)) {
    return account
  }

  // existing discovery logic remains here
}
```

- [x] **Step 4: Run the focused suite again and confirm the `profileArn` tests pass**

Run: `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js --testNamePattern="profileArn|Builder ID|ListAvailableProfiles"`

Expected: PASS

## Task 3: Finish request/recovery parity for auth-like 403s and endpoint fallback

**Files:**
- Modify: `src/services/relay/kiroRelayService.js`
- Modify: `tests/kiroRelayService.test.js`

- [x] **Step 1: Add a tiny predicate for token-like 403s and keep blocked-account 403s separate**

```js
function isTokenLikeForbidden(statusCode, bodyText) {
  if (statusCode !== 403) {
    return false
  }

  const normalized = String(bodyText || '').toLowerCase()
  return ['token', 'expired', 'invalid', 'unauthorized'].some((keyword) =>
    normalized.includes(keyword)
  )
}
```

- [x] **Step 2: Ensure `executeWithAuthRecovery()` only does one forced refresh on token-like 403s and does not treat blocked/suspended 403s as refreshable**

```js
const shouldAttemptRefresh =
  currentExecution.response.status === 401 ||
  isTokenLikeForbidden(currentExecution.response.status, errorInfo.text)

if (isSuspendedResponse(currentExecution.response.status, errorInfo.text)) {
  return currentExecution
}
```

- [x] **Step 3: Keep 429/502/503/504 fallback unchanged and prove it still works after the auth-path change**

Run: `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern="403|429|falls back|refresh"`

Expected: PASS

- [x] **Step 4: Run the full focused runtime parity suite**

Run: `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js tests/kiroRuntimeClient.test.js tests/kiroAccountService.test.js`

Expected: PASS

## Task 4: Verify, lint, and capture the runtime parity closure state

**Files:**
- Modify: `docs/superpowers/plans/2026-04-19-kiro-runtime-parity-closure.md`

- [x] **Step 1: Run eslint on the touched runtime files**

Run: `npx eslint src/services/relay/kiroPayloadBuilder.js src/services/relay/kiroRelayService.js src/services/account/kiroRuntimeClient.js tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js tests/kiroRuntimeClient.test.js`

Expected: PASS with no new lint errors.

- [x] **Step 2: Re-run the broad Kiro suite once to ensure no collateral regressions**

Run: `npm test -- --runInBand tests/kiro*.test.js tests/*Kiro*.test.js`

Expected: PASS

- [x] **Step 3: Mark the finished items inline in this plan file before moving to the live-validation plan**

```md
- [x] Builder ID / imported AWS SSO OIDC `profileArn` suppression aligned with reference
- [x] Builder ID `ListAvailableProfiles` discovery suppression aligned with reference
- [x] Token-like 403 refresh path aligned with reference
- [x] Remaining alias matrix locked by regression tests
```

- [x] **Step 4: Carry the runtime parity closure forward without committing yet**

```bash
# Verified locally and kept uncommitted so the broader Kiro work can continue in the existing dirty worktree.
```
