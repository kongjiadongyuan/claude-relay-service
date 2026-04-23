# Kiro Native CRS Parity Closure - 2026-04-21

Reference:
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/fingerprint.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/sso_oidc.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/codewhisperer_client.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/usage_checker.go`

Files changed in this pass:
- `src/services/relay/kiroRelayService.js`
- `src/services/relay/kiroWebSearchService.js`
- `src/services/balanceProviders/kiroBalanceProvider.js`
- `tests/kiroRelayService.test.js`
- `tests/kiroPayloadBuilder.test.js`
- `tests/kiroWebSearchService.test.js`
- `tests/kiroBalanceProvider.test.js`

## Confirmed parity gaps closed

### 1. MCP/web-search requests now use streaming fingerprint headers
- Reference behavior:
  - `webSearchHandler.setMcpHeaders()` calls `applyDynamicFingerprint()`.
  - That uses streaming-style headers (`api/codewhispererstreaming#...`, `x-amz-user-agent` with streaming SDK version, `amz-sdk-request=attempt=1; max=3`).
- CRS bug before fix:
  - `kiroWebSearchService.buildMcpHeaders()` reused runtime headers (`api/codewhispererruntime#1.0.0`), only overriding `amz-sdk-request`.
- CRS fix:
  - MCP headers now come from `kiroRuntimeClient.buildStreamingHeaders(...)`.
- Regression coverage:
  - `tests/kiroWebSearchService.test.js`

### 2. Builder ID quota lookups now skip profile discovery
- Reference behavior:
  - `fetchAndSaveProfileArn()` explicitly skips Builder ID because these accounts do not have profiles.
- CRS bug before fix:
  - `KiroBalanceProvider.fetchProfileArn()` still attempted `ListAvailableProfiles` when a Builder ID account had no `profileArn`.
- CRS fix:
  - `KiroBalanceProvider.fetchProfileArn()` now returns early for `authenticationMethod=builder_id`.
- Regression coverage:
  - `tests/kiroBalanceProvider.test.js`

### 3. Public Kiro model exposure intentionally keeps `amazonq-*` as compatibility-only aliases
- Reference behavior:
  - `sdk/cliproxy/service.go` registers Kiro models via `registerModelsForAuth() -> fetchKiroModels()`.
  - `fetchKiroModels()` falls back to `registry.GetKiroModels()`, not `registry.GetAmazonQModels()`.
  - Separate compatibility handling lives in `internal/runtime/executor/kiro_executor.go` where `mapModelToKiro()` still accepts `amazonq-*` inputs.
- CRS parity conclusion:
  - Public `/kiro/api/v1/models` should continue exposing only `kiro-*` IDs.
  - `amazonq-*` aliases should remain accepted by model resolution, but not advertised.
- Regression coverage:
  - `tests/kiroPayloadBuilder.test.js`

### 4. Admin Kiro self-test success traffic now lands in request-details even without an API key
- Root cause before fix:
  - Successful Kiro request-detail capture was coupled to `apiKeyService.recordUsageWithDetails(...)`.
  - Admin self-test traffic (`/admin/kiro-accounts/:accountId/test/messages`) does not populate `req.apiKey`, so successful requests skipped request-detail persistence entirely.
- CRS fix:
  - Added a Kiro-only success capture path for requests without `req.apiKey`.
  - Public `/kiro/api` traffic still uses the existing usage-linked capture path, so no duplicate request-details are created for normal API-key requests.
- Regression coverage:
  - `tests/kiroRelayService.test.js`

## Verification completed

### Focused verification
- `npx eslint src/services/relay/kiroWebSearchService.js src/services/balanceProviders/kiroBalanceProvider.js tests/kiroWebSearchService.test.js tests/kiroBalanceProvider.test.js`
- `npx eslint src/services/relay/kiroRelayService.js tests/kiroRelayService.test.js`
- `npx eslint tests/kiroPayloadBuilder.test.js`
- `npm test -- --runInBand tests/kiroWebSearchService.test.js tests/kiroBalanceProvider.test.js`
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js`
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='captures successful request details for admin self-test requests without an apiKey|captures request details for failed upstream responses|forwards non-stream requests to Kiro upstream and records usage details'`

### Broad Kiro verification
- `npm test -- --runInBand tests/kiro*.test.js tests/*Kiro*.test.js`
- Result:
  - `20/20` suites passed
  - `248/248` tests passed

## Live CRS evidence on port 3011

CRS API key used:
- `f2d8b398-dfea-40a2-a890-8128750f1544`

Successful live requests:
- `/kiro/api/v1/models`
- `/kiro/api/v1/messages/count_tokens`
- non-stream `/kiro/api/v1/messages`
- stream `/kiro/api/v1/messages`
- non-stream `/kiro/api/v1/messages` with single-tool `web_search` interception

Important request IDs:
- non-stream message: `rbzltp84ikn`
- stream message: `2u3sty560k1`
- web-search message: `jbzs96nvyva`

Observed live request-detail facts:
- `providerAudit.targetEndpoint` populated as `https://q.us-east-1.amazonaws.com/generateAssistantResponse`
- `providerAudit.requestedModel`, `exposedModel`, and `effectiveModel` all populated
- `providerAudit.metering` populated
- `providerAudit.webSearchCount`, `webSearchQueries`, and `webSearchResultCounts` populated for the web-search request
- `providerAudit.requestConversationState.conversationId` populated
- `providerAudit.responseConversationState` still `null`

Observed live model-list facts:
- `/kiro/api/v1/models` currently returns only `kiro-*` IDs in public output.
- No `amazonq-*` or hidden `-chat` compatibility aliases were advertised during the live smoke.

Observed live usage facts:
- Account `kiro_1776688001523` usage moved from `222` total requests to `224` after the non-stream + stream smoke calls
- The same account then handled the live web-search request successfully
- Count-token estimate for the exact live prompt matched the real request-detail input token count:
  - `/v1/messages/count_tokens` returned `{"count":11,"approximate":true}`
  - matching live request detail `inputTokens: 11`

## Live auth-recovery evidence

- A controlled refresh smoke was completed against account `kiro_1776688001523`.
- The stored runtime `accessToken` was intentionally replaced with an invalid value while leaving the refresh token intact.
- `POST /admin/kiro-accounts/kiro_1776688001523/test/messages` still succeeded and returned the expected response body `RECOVERED.`.
- Recovery request ID:
  - `u1914fdnjqr`
- Corresponding audit evidence showed a real retry-and-refresh path:
  - `attemptCount: 2`
  - `refreshAttempted: true`
  - `refreshSucceeded: true`
  - `authRecovery: true`
- A fresh `refresh_succeeded` audit event was also recorded with an updated `tokenExpiresAt`.
- Before/after account snapshots were saved to:
  - `artifacts/kiro-refresh-smoke/account-before.json`
  - `artifacts/kiro-refresh-smoke/account-after.json`

## Live admin self-test request-detail verification

- A temporary fresh CRS process was started on `http://127.0.0.1:3012` to verify the new code path.
  - This was necessary because the long-running `3011` process is a plain `node src/app.js` instance and does not hot-reload source changes.
- Admin login succeeded with the existing local admin credentials.
- `POST /admin/kiro-accounts/kiro_1776688001523/test/messages` returned `200` with request ID:
  - `rxqo3qo84uk`
- `GET /admin/request-details/rxqo3qo84uk` then returned `200` with a persisted record containing:
  - `endpoint: /admin/kiro-accounts/kiro_1776688001523/test/messages`
  - `apiKeyId: null`
  - `accountId: kiro_1776688001523`
  - `accountType: kiro`
  - `model: claude-sonnet-4.5`
  - populated Kiro `providerAudit` fields
- This closes the earlier observability gap where admin self-test successes were invisible in request-details.

## Current remaining deltas / open risks

1. `responseConversationState` still appears unavailable in practice.
   - Reference translator accepts request-side `conversationId` / `continuationId`.
   - Reference executor does not appear to surface response-side conversation state in a stable way.
   - Current working conclusion: `null` is the expected live behavior unless upstream changes.

2. `count_tokens` remains local and approximate by design.
   - This matches the reference direction better than fabricated upstream metrics.
   - It is good enough for CRS token display, but it is not an upstream-authoritative meter.

3. Compatibility aliases are deliberately asymmetric.
   - CRS currently exposes base Kiro IDs plus agentic variants.
   - Compatibility aliases still resolve (`amazonq-*`, dotted Claude IDs, hidden `-chat` inputs), but alias-only IDs are not advertised publicly because the reference service registers only Kiro catalog IDs for provider `kiro`.

4. The long-running `3011` process must be restarted before this request-detail fix is visible there.
   - The fix is verified in tests and on a fresh `3012` process.
   - But the already-running `3011` instance is a non-reloading Node process, so it will still show the old `404` behavior until restarted.
