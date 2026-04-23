# Kiro Live Smoke Report

Date: 2026-04-19

## Environment

- Worktree: `/home/zbl/kiro/crs/.worktrees/kiro-native`
- CRS base URL: `http://127.0.0.1:3011`
- Final artifact directory: `artifacts/kiro-live/20260419-190452`
- Live Kiro account used by the smoke run:
  - `accountId`: `kiro_1776503337943`
  - `name`: `test`
  - `authenticationMethod`: `idc`
  - `status`: `active`
  - `schedulable`: `true`

## Live account inventory

From `artifacts/kiro-live/20260419-201112-inventory-run/kiro_auth_matrix.json`:

- Total Kiro accounts discovered through admin APIs: `2`
- Auth-method breakdown:
  - `idc`: `1` account, `1` schedulable
  - `manual`: `1` account, `0` schedulable
- Live-runnable auth methods currently available on this machine: `["idc"]`
- Preferred parity-auth methods still missing from the live environment:
  - `builder_id`
  - `aws_sso_oidc`

Account-level details:

- `kiro_1776503337943`
  - `name`: `test`
  - `authenticationMethod`: `idc`
  - `status`: `active`
  - `schedulable`: `true`
- `kiro_1776437885804`
  - `name`: `Smoke Import 1776437885`
  - `authenticationMethod`: `manual`
  - `status`: `created`
  - `schedulable`: `false`

## Endpoint results

| Endpoint | Status | Evidence |
| --- | --- | --- |
| `/kiro/api/v1/models` | 200 | `models.json` returned 23 public model ids and did not advertise any `-chat` aliases. |
| `/kiro/api/v1/messages/count_tokens` | 200 | `count_tokens.json` returned `{ "count": 30, "approximate": true }`. |
| `/kiro/api/v1/messages` non-stream | 200 | `messages_non_stream_response.json` returned `stop_reason: "end_turn"` with usage `input_tokens: 2098`, `output_tokens: 2`. |
| `/kiro/api/v1/messages` stream | 200 | `messages_stream_response.txt` contained Anthropic-style SSE events (`message_start`, `content_block_delta`, `message_delta`, `message_stop`) and the request detail recorded `stream: true`. |
| synthetic multi-turn continuation probe | 400 | `messages_multiturn_response.json` returned `Improperly formed request.` and `multiturn_probe.txt` recorded `MULTITURN_STATUS=400`. |

## Live usage evidence

The smoke-specific API key rows were non-zero.

From `artifacts/kiro-live/20260419-190452/usage_records.json`:

- Latest streamed request:
  - `apiKeyName`: `kiro-live-smoke-20260419-190452`
  - `inputTokens`: `2099`
  - `outputTokens`: `2`
  - `totalTokens`: `2101`
  - `cost`: `0.006327`
- Latest non-stream request:
  - `apiKeyName`: `kiro-live-smoke-20260419-190452`
  - `inputTokens`: `2098`
  - `outputTokens`: `2`
  - `totalTokens`: `2100`
  - `cost`: `0.006324`

From `artifacts/kiro-live/20260419-190452/request_detail_latest.json`:

- `requestId`: `3hmm1r5fhdj`
- `accountId`: `kiro_1776503337943`
- `accountType`: `kiro`
- `statusCode`: `200`
- `stream`: `true`
- `providerAudit.requestedModel`: `kiro-claude-sonnet-4-5`
- `providerAudit.effectiveModel`: `claude-sonnet-4.5`
- `providerAudit.targetEndpoint`: `https://q.us-east-1.amazonaws.com/generateAssistantResponse`
- `providerAudit.attemptCount`: `1`
- `providerAudit.usageSource`: `context_usage_estimate`
- `providerAudit.metering`: `{ "usage": 0.009295535737976784, "unit": "credit" }`
- `providerAudit.contextUsagePercentage`: `1.0494999885559082`

From `artifacts/kiro-live/20260419-190452/audit_events.json`:

- Successful non-stream and stream requests were recorded as `request_succeeded`.
- The synthetic continuation probe was recorded as `request_failed` with `statusCode: 400`.
- The failure message was `{"message":"Improperly formed request.","reason":null}`.

## Quota evidence

From `artifacts/kiro-live/20260419-190452/quota.json`:

- `status`: `success`
- `queryMethod`: `api`
- `ttlSeconds`: `3600`
- `quota.totalLimit`: `1000`
- `quota.currentUsage`: `195.36`
- `quota.remainingQuota`: `804.64`
- `quota.exhausted`: `false`
- `quota.nextReset`: `2026-05-01T00:00:00.000Z`
- `quota.resourceType`: `CREDIT`
- `quota.percentage`: `19.54`
- `quota.subscriptionInfo.subscriptionTitle`: `KIRO PRO`

## Metric availability

- Hit-rate: no upstream-provided Kiro hit-rate field was found in the live smoke artifacts on 2026-04-19.
- Additional upstream/runtime metrics confirmed live:
  - request token usage (`input_tokens`, `output_tokens`, cache fields when present)
  - provider-audit `metering.usage`
  - provider-audit `contextUsagePercentage`
  - quota snapshot fields (`currentUsage`, `remainingQuota`, `percentage`, `nextReset`, subscription metadata)
- `cacheHitRate` appears in request-detail list responses, but the inspected live Kiro records only showed `0`, and no dedicated upstream hit-rate field was present in the captured Kiro runtime responses.

### Direct prefix-reuse probe (`2026-04-20`)

Artifact directories:

- `artifacts/kiro-live/20260420021739-prefix-cache-probe-variant`
- `artifacts/kiro-live/20260420021905-prefix-cache-probe-neutral`

To test whether Kiro behaves like it has any real prompt-prefix reuse, the live IDC account `kiro_1776503337943` was used to call the upstream Kiro runtime directly with repeated long prompts under new `conversationId` values. These probes intentionally bypassed browser flow and captured the raw event-stream frames from `https://q.us-east-1.amazonaws.com/generateAssistantResponse`.

The cleaner neutral probe used two prompt families (`A` and `B`) with:

- identical prompt length per family: `37833` chars
- identical output text across all four requests: `I can't discuss that.`
- identical estimated input/output usage across all four requests:
  - `input_tokens`: `9380`
  - `output_tokens`: `6`
  - `cache_creation_input_tokens`: `0`
  - `cache_read_input_tokens`: `0`
- identical frame shapes across all four requests:
  - `assistantResponseEvent` × `6`
  - `contextUsageEvent`
  - `meteringEvent`

Observed metering pattern:

- `A1`: `0.03925939247097844` credits
- `A2`: `0.021129243217247094` credits
- `B1`: `0.03925939247097844` credits
- `B2`: `0.021129243217247094` credits

What this means:

- The runtime still did **not** expose any explicit cache accounting fields:
  - no `cacheReadInputTokens`
  - no `cacheWriteInputTokens`
  - no `cacheHitRate`
  - no upstream token-usage metadata frame that would let CRS map cache reads/writes cleanly
- But the repeated per-family metering drop (`first call high`, `second call low`) is consistent with some hidden upstream reuse or warm-prefix behavior keyed to repeated prompt content.
- So the current evidence is stronger than “definitely no prefix reuse”, but still weaker than “Kiro exposes a productized prompt-cache contract”.

Current best conclusion:

- Kiro does **not** currently expose prompt caching in a Claude/Anthropic-style, fully observable, contract-stable way.
- The live upstream runtime **does** show repeatable metering behavior that suggests some internal prompt-prefix reuse may exist.
- CRS should therefore treat Kiro cache/hit-rate as **not directly observable**, while acknowledging that upstream may still be doing opaque internal reuse behind the scenes.

## Admin parity follow-up

- `web/admin-spa/src/components/admin/RequestDetailModal.vue` now renders Kiro cache-hit-rate as `Not exposed by upstream` instead of implying that the live runtime reported a real `0.00%`.
- The same modal now keeps explicit Kiro `providerAudit.contextUsagePercentage = null` and `providerAudit.metering = null` visible as `Not exposed by upstream` instead of hiding the fields or collapsing them to `-`.

### Public API token-only billing follow-up (`2026-04-20`)

Artifact directory:

- `artifacts/kiro-live/20260420-105044-token-only-billing`

This follow-up used a freshly created admin API key against the public CRS Kiro surface (`/kiro/api`) instead of the admin-side validation endpoints. The goal was to verify that the token-only billing path works under real API-key-backed traffic after Kiro cache billing was intentionally simplified.

Observed public API results:

- `GET /kiro/api/v1/models` → `200`
  - `models.json` returned `23` public model ids.
- `POST /kiro/api/v1/messages/count_tokens` → `200`
  - `count_tokens.json` returned `{ "count": 30, "approximate": true }`.
- `POST /kiro/api/v1/messages` non-stream → `200`
  - `messages_non_stream_response.json` returned usage:
    - `input_tokens`: `2098`
    - `output_tokens`: `2`
    - `cache_creation_input_tokens`: `0`
    - `cache_read_input_tokens`: `0`
- `POST /kiro/api/v1/messages` stream → `200`
  - `messages_stream_response.txt` completed with Anthropic-style SSE events and the persisted request detail recorded:
    - `requestId`: `s7jqvg0u8ak`
    - `apiKeyId`: `02e4be97-4141-4238-b4dc-89e14cfb0cbb`
    - `accountId`: `kiro_1776503337943`
    - `accountType`: `kiro`
    - `inputTokens`: `2099`
    - `outputTokens`: `2`
    - `cacheReadTokens`: `0`
    - `cacheCreateTokens`: `0`
    - `totalTokens`: `2101`
    - `cost`: `0.006327`
    - `realCost`: `0.006327`
    - `realCostBreakdown.cacheCreate`: `0`
    - `realCostBreakdown.cacheRead`: `0`
    - `providerAudit.metering`: `{ "usage": 0.009295535737976784, "unit": "credit" }`

Cost and usage aggregation evidence:

- `request_details_list.json` summary for the fresh smoke key:
  - `totalRequests`: `2`
  - `inputTokens`: `4197`
  - `outputTokens`: `4`
  - `cacheReadTokens`: `0`
  - `cacheCreateTokens`: `0`
  - `totalCost`: `0.012651`
- `key_usage_records.json` showed the same two API-key-backed Kiro rows with:
  - non-zero `inputTokens` / `outputTokens`
  - zero `cacheCreateTokens` / `cacheReadTokens`
  - non-zero `cost`
- `key_cost_debug.json` confirmed the same token-only total was persisted into Redis cost indexes:
  - `dailyCost`: `0.012651`
  - `costStats.total`: `0.012651`

Conclusion:

- Public `/kiro/api` traffic is now verified end-to-end with a real API key after the Kiro billing simplification.
- Live persisted usage and cost rows bill Kiro on `inputTokens + outputTokens` only.
- Kiro cache fields remain `0` in public request-detail and usage-record surfaces.
- Upstream `metering` is still preserved under `providerAudit` for audit/observability, but it is no longer treated as cache billing input.
- `web/admin-spa/src/views/RequestDetailsView.vue` was updated so Kiro-only list contexts now render cache hit-rate as `Not exposed by upstream` in the summary card, row list, mobile cards, and CSV export instead of implying a meaningful `0.00%`.

## API-only account matrix

The follow-up validation no longer relied on the browser or a generic public API key. Instead, it used the new admin-side Kiro validation endpoints and the repeatable shell harnesses:

- `scripts/kiro-validation-inventory.sh`
- `scripts/kiro-account-matrix.sh`
- `scripts/kiro-admin-evidence.sh`

### IDC account (`kiro_1776503337943`)

Artifact directory: `artifacts/kiro-live/20260419-202513-matrix-audit2-kiro_1776503337943`

- `GET /admin/kiro-accounts/:accountId/test/models` → `200`
- `POST /admin/kiro-accounts/:accountId/test/count_tokens` → `200`
- `POST /admin/kiro-accounts/:accountId/test/messages` non-stream → `200`
- `POST /admin/kiro-accounts/:accountId/test/messages` stream → `200`
- Continuation replay → skipped because the latest `request_succeeded` audit event still had `responseConversationState: null`

Observed live admin-audit evidence:

- `providerAudit.targetEndpoint`: `https://q.us-east-1.amazonaws.com/generateAssistantResponse`
- `providerAudit.requestedModel`: `kiro-claude-sonnet-4-5`
- `providerAudit.effectiveModel`: `claude-sonnet-4.5`
- `providerAudit.metering.usage`: `0.009295535737976784`
- `providerAudit.contextUsagePercentage`: `1.0494999885559082`
- `requestConversationState.conversationId`: present and auto-generated for each admin validation request
- `responseConversationState`: `null` in the captured live audit events

Important distinction:

- Public `/kiro/api` traffic still writes request-detail rows with provider-audit data.
- Admin-side targeted validation requests do **not** currently create API-key-backed request-detail rows because they bypass `req.apiKey`; their authoritative evidence is in `audit_events.json`.

### Manual account (`kiro_1776437885804`)

Artifact directory: `artifacts/kiro-live/20260419-202404-matrix-audit-kiro_1776437885804`

- `GET /admin/kiro-accounts/:accountId/test/models` → `200`
- `POST /admin/kiro-accounts/:accountId/test/count_tokens` → `200`
- `POST /admin/kiro-accounts/:accountId/test/messages` non-stream → `403`
- `POST /admin/kiro-accounts/:accountId/test/messages` stream → `403`
- Error body: `The bearer token included in the request is invalid.`
- No fresh `request_detail_latest.json` was captured for this account, which is consistent with the request never succeeding

### Matrix conclusion

- The new API-only validation surface works for targeted Kiro-account testing.
- The live `idc` account passes the full endpoint matrix except for continuation replay, which remains blocked by missing upstream response continuation metadata.
- The live `manual` account is visible and targetable through admin APIs, but its runtime credentials are not usable yet, producing a concrete `403` instead of a browser-only mystery state.
- Builder ID and imported `aws_sso_oidc` still remain environment gaps, not code-path gaps, on this machine as of `2026-04-19`.

## IDC callback recovery via pasted URL

The user then completed another live IDC login in the browser and pasted the resulting callback URL back into the session instead of relying on the browser to finish the local loopback redirect.

Observed behavior:

- The admin login session `kiro_sess_1776602356797` stayed `pending` after the user browser landed on `http://127.0.0.1:3011/oauth/callback?...`.
- The pasted authorization code was still unused at that point.
- Replaying the token exchange locally from the CRS host against `https://oidc.ap-southeast-1.amazonaws.com/token` succeeded in about `0.56s`, which confirmed that the AWS OIDC token exchange itself was healthy.

Practical conclusion:

- The failure in this setup was not the IDC token exchange.
- The mismatch was the browser-to-loopback callback hop: the user-visible browser flow reached a `127.0.0.1:3011` URL that did not complete the callback on the CRS host as exercised from this session.

Recovery actions taken:

- Imported the recovered live IDC tokens into a new Kiro account `kiro_1776602610520` named `IDC Login Recovery 2026-04-19`.
- Forced one Kiro refresh for that imported account so it moved from `created` to `active` and became schedulable.
- Re-ran the targeted admin-side account matrix against the recovered IDC account.

Recovered IDC account evidence:

- Matrix artifact directory: `artifacts/kiro-live/20260419-204337-matrix-idc-import-kiro_1776602610520`
- Inventory artifact directory after recovery: `artifacts/kiro-live/20260419-204503-inventory-after-idc-recovery`
- Recovered account matrix statuses:
  - `models`: `200`
  - `countTokens`: `200`
  - `messagesNonStream`: `200`
  - `messagesStream`: `200`
  - `continuation`: `skipped`
- Post-recovery live inventory summary:
  - total accounts: `3`
  - active accounts: `3`
  - schedulable accounts: `2`
  - auth-method breakdown: `idc=2`, `manual=1`

## Extended live validation: scheduler and recovery

Artifact directory: `artifacts/kiro-live/20260419-205336-deep-validation`

### Public scheduler behavior

Using a fresh API key and the real public `/kiro/api/v1/messages` path:

- Baseline public request selected `kiro_1776503337943` and returned `200`.
- After disabling `kiro_1776503337943` through `PUT /admin/kiro-accounts/:accountId/toggle`, the next public request selected `kiro_1776602610520` and still returned `200`.
- After restoring `kiro_1776503337943`, the next public request returned to `kiro_1776503337943` and still returned `200`.

What this proves:

- Public Kiro routing is using the native scheduler path, not a hard-bound single account.
- Unschedulable / disabled accounts are skipped correctly.
- Scheduler failover and restoration both worked with fresh live traffic and request-detail evidence.

### Expired-token refresh recovery

Using the recovered IDC account `kiro_1776602610520`:

- Its stored access token was deliberately replaced with an expired placeholder and its `tokenExpiresAt` was forced into the past.
- A targeted admin validation call to `POST /admin/kiro-accounts/:accountId/test/messages` still returned `200`.
- The corresponding account audit timeline then showed:
  - `refresh_succeeded`
  - followed by `request_succeeded`
- The refreshed expiry captured in audit evidence became `2026-04-19T13:53:45.453Z`.

What this proves:

- CRS successfully recovers an expired IDC runtime token by refreshing before the request.
- The post-refresh account returned to an `active` / schedulable runtime state without manual intervention.

### Broken-credential recovery path

Using the known-bad manual account `kiro_1776437885804`:

- `POST /admin/kiro-accounts/:accountId/test/messages` returned `403`.
- The latest failure audit event recorded:
  - `statusCode: 403`
  - `refreshAttempted: true`
  - `refreshSucceeded: false`
  - `authRecovery: true`
  - message `The bearer token included in the request is invalid.`

What this proves:

- The failure is now concretely classified as broken runtime credentials, not an ambiguous browser/login issue.
- The auth-recovery path is being attempted and surfaced in audit evidence when a broken account is exercised.

## Runtime parity spot-check

Focused comparison against `CLIProxyAPIPlus` did not reveal a new high-risk runtime contract mismatch in the paths exercised by the live validation.

- Auth-code token exchange shape still matches the reference `CreateTokenWithAuthCodeAndRegion` flow: JSON body with `clientId`, `clientSecret`, `code`, `codeVerifier`, `redirectUri`, and `grantType: authorization_code`.
- Live IDC requests still targeted `https://q.us-east-1.amazonaws.com/generateAssistantResponse` even though the IDC OIDC region was `ap-southeast-1`, which matches the reference behavior that OIDC region is for token refresh while Kiro API region falls back to `us-east-1` unless overridden by profile/API region metadata.
- Profile-ARN suppression semantics remain aligned with the reference for `builder_id` and imported `aws_sso_oidc` flows.

Observed nuance:

- The reference implementation eagerly fetches `profileArn` for IDC auth-code logins, while the live CRS-recovered IDC account still succeeded without a stored `profileArn`.
- Current live evidence says this is not blocking in this environment, but it remains worth watching in case some IDC tenants still require `ListAvailableProfiles` enrichment for future calls.

## Multi-turn continuation note

The live runtime accepted the core endpoints but rejected the synthetic continuation probe with `400 Improperly formed request.` when arbitrary `conversationId` / `continuationId` values were supplied from the client request.

What this means:

- CRS-side metadata resolution is still covered by unit tests.
- The live Kiro runtime does not accept made-up continuation identifiers as a valid smoke probe.
- A fully realistic live continuation smoke will require CRS to surface real upstream continuation identifiers from a prior Kiro response before replaying them.

### Raw-stream continuation forensics (`2026-04-20`)

Artifact directory: `artifacts/kiro-live/20260420-092219-continuation-forensics`

To close the remaining ambiguity, the live IDC account `kiro_1776503337943` was used to call the upstream Kiro runtime directly and capture the raw AWS event-stream bytes before any CRS SSE reshaping.

Observed raw result:

- Upstream status: `200`
- Captured raw length: `781` bytes
- Decoded frame count: `5`
- Frame types present:
  - `assistantResponseEvent`
  - `assistantResponseEvent`
  - `assistantResponseEvent`
  - `contextUsageEvent`
  - `meteringEvent`
- `responseConversationState`: `null`
- `interestingFrameCount`: `0`

The raw binary itself contained only those frame payloads; string extraction from `raw_stream.bin` showed no response-side `conversationState`, `responseConversationState`, `conversationId`, or `agentContinuationId` fields in the upstream stream body.

What this proves:

- The current live continuation gap is **not** that CRS fails to parse response continuation metadata from the observed upstream stream.
- The current live Kiro runtime traffic exercised in this environment simply did not emit any response continuation metadata to capture.
- CRS unit coverage for that path still exists and already verifies that if upstream does emit a response-side conversation-state frame, CRS preserves it into relay/audit output.

Current conclusion:

- CRS can originate request-side continuation state and can retain response-side continuation state when upstream provides it.
- A true end-to-end live continuation replay is still blocked on upstream protocol behavior in the observed runtime path, because there are no real response continuation identifiers to replay yet.
- So this is currently a protocol-evidence gap, not a confirmed CRS parser/relay bug.

### Conversation replay matrix (`2026-04-20`)

Artifact directories:

- manual admin-side matrix: `artifacts/kiro-live/20260420-111133-continuation-matrix`
- updated public smoke harness run: `artifacts/kiro-live/20260420-111418-smoke-script-continuation/smoke`

To answer whether live Kiro continuation can be closed from the CRS side without real upstream continuation identifiers, a second matrix was run against the active IDC account and then encoded into `scripts/kiro-live-smoke.sh`.

Observed behavior:

- First turn with explicit `conversationId` and no `continuationId` → `200`
  - prompt stored the codeword `ALBATROSS`
  - reply: `stored`
- Second request with the **same** `conversationId`, but **no prior history replayed** → `200`
  - reply explicitly said it had no record of the previous turn and that this looked like the start of the conversation
- Second request with the same `conversationId` **and full prior history replayed in `messages[]`** → `200`
  - reply: `ALBATROSS`
- Second request with same `conversationId` plus an invented `continuationId` → `400`
  - error: `Improperly formed request.`

What this proves:

- In the currently observed live runtime path, `conversationId` alone does **not** give CRS a usable server-side continuation primitive.
- Ordinary multi-turn chat still works because CRS already sends explicit `history` derived from `messages[]`.
- Inventing `continuationId` values is rejected by the upstream runtime.
- So the real closed-loop state machine today is:
  - **supported:** explicit-history replay
  - **not supported from current upstream evidence:** response-issued continuation-id replay

Practical implication for CRS:

- CRS does **not** need a framework rewrite to support normal multi-turn Kiro usage; that path already works through explicit history replay.
- CRS also cannot honestly advertise opaque server-side continuation replay until the upstream runtime emits real response continuation metadata.
- `scripts/kiro-live-smoke.sh` now captures this distinction directly instead of only running the older fake-continuation probe.

## Script corrections made during validation

- `scripts/kiro-admin-evidence.sh` now logs in through `/web/auth/login`, which is the actual admin login route.
- `scripts/kiro-live-smoke.sh` now records three continuation-related probes:
  - conversation turn-1 seed
  - same-`conversationId` replay without history
  - same-`conversationId` replay with explicit history
  - plus the non-fatal fake-`continuationId` rejection probe
- `scripts/kiro-admin-evidence.sh` now prefers `schedulable=true` Kiro accounts before falling back to merely active ones.
- `scripts/kiro-live-smoke.sh` keeps the fake-`continuationId` rejection as a non-fatal probe so the repeatable smoke run still completes when the upstream runtime rejects invented continuation ids.
