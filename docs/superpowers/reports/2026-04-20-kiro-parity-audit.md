# Kiro Native CRS Parity Audit - 2026-04-20

Reference:
- `/home/zbl/kiro/cliproxyapiplus/internal/registry/model_definitions.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/registry/kiro_model_converter.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_request.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/*.go`

Latest live CRS evidence:
- `artifacts/kiro-live/20260420-230900-post-parity-fixes`
- `artifacts/kiro-live/20260421-104607-retry-parity`

## 1. Model definitions and public exposure

### Aligned
- Base Kiro catalog is present in CRS: auto, Claude 4/4.5/4.6, Haiku 4.5, DeepSeek 3.2, MiniMax M2.1, Qwen3 Coder Next, GPT-4/4o/4-turbo/3.5-turbo.
- Agentic variants are exposed for the same model families as the reference.
- Compatibility aliases still resolve correctly, including `amazonq-*`, native Claude dotted IDs, versioned Sonnet/Opus aliases, and hidden `-chat` inputs.
- Public `/v1/models` no longer advertises `-chat` aliases, matching the intended compatibility-only semantics.

### Fixed in this pass
- CRS public Kiro model objects now surface reference-style metadata instead of bare `{id, object, owned_by}` only.
- Public model ownership now reports `aws`, not `kiro`.
- Public model objects now include `created`, `type`, `display_name`, `description`, `context_length`, `max_completion_tokens`, and `thinking` metadata where applicable.

### Remaining delta
- CRS still serves the Kiro model list from local static definitions only. The reference repo also contains dynamic Kiro model conversion/merge helpers (`ConvertKiroAPIModels`, `MergeWithStaticMetadata`), though the static catalog is the main compatibility surface today.

## 2. Request translation and payload construction

### Aligned
- Claude-style request translation is present natively in CRS.
- System prompt wrapping, tool_choice hinting, thinking-tag injection, and `web_search -> remote_web_search` renaming match the reference behavior.
- Tool descriptions are truncated to the same effective limit and use the same suffix.
- Tool-only assistant history entries use the neutral `.` fallback, matching the reference fix path.
- Orphaned tool results are filtered so compaction artifacts do not break Kiro requests.
- Conversation metadata extraction and CRS-managed continuation replay now close the continuation loop even when the client only resubmits `conversationId`.

### Fixed in this pass
- CRS now merges adjacent same-role messages before building Kiro history, matching the reference translator's pre-processing step.
- CRS now omits `inferenceConfig` entirely when the caller did not specify inference overrides, instead of always forcing `maxTokens: 32000`.

### Remaining delta
- CRS timestamp context uses ISO-8601 (`toISOString()`), while the reference translator formats a local timestamp string (`YYYY-MM-DD HH:MM:SS MST`).
- CRS `count_tokens` is still a local approximation based on serialized request size. The reference executor tries tokenizer-based counting first and only falls back to size estimation.

## 3. Runtime endpoint and header behavior

### Aligned
- CRS uses Q endpoint first and CodeWhisperer fallback second.
- CRS sets Kiro runtime headers/fingerprint fields, Kiro agent mode, and opt-out headers.
- CRS retries once with a forced refresh on 401 and token-like 403, matching the reference recovery path.
- CRS falls back to the next runtime endpoint on 429.
- CRS marks suspended/entitlement-style 403 responses as blocked and unschedulable.
- Request detail persistence includes target endpoint, requested/exposed/effective model, auth-recovery, usage source, metering, and conversation state.

### Fixed in this pass
- CRS region resolution now honors explicit `apiRegion` overrides before the region embedded in `profileArn`, matching the reference priority order.
- CRS now retries retryable socket/network failures on the same endpoint with exponential backoff and jitter before surfacing the error.
- CRS now retries retryable 5xx runtime statuses (`502/503/504`) on the same endpoint instead of incorrectly switching quota pools.
- CRS now uses pooled keep-alive HTTP/S agents for direct runtime requests and profile discovery when no proxy is configured.

### Remaining delta
- No currently confirmed runtime-visible delta remains in this section after the `2026-04-22` timeout-guard closure. The remaining differences are implementation-shape differences rather than live request/header mismatches.

## 4. Account lifecycle, cooldown, refresh, and scheduler semantics

### Aligned
- Native CRS account materialization exists for Builder ID, IDC auth-code, IDC device-code, and manual import.
- Refresh is persisted in CRS storage and guarded by singleflight locking.
- 429 runtime responses now map to a short cooldown (`rateLimitStatus=limited`, `rateLimitedAt`, `rateLimitEndAt`, `rateLimitAutoStopped=true`, `schedulable=false`).
- Suspended runtime 403 responses now map to blocked status instead of temporary-unavailable state.
- Quota snapshots are normalized and surfaced on the account record and quota endpoint.
- Reconciliation clears expired cooldown/temp-unavailable overlays and records audit events.

### Remaining delta
- CRS refresh sweep is persisted/account-centric, not file-repository/batch-concurrency based like the reference background refresher.
  - This is an architecture difference, not a correctness bug, and the live/runtime-observable pacing behavior now matches the reference path that is actually exercised by `kiro_executor.go`.

## 5. Admin surface, audit trail, and live validation

### Aligned
- Native CRS admin routes now cover login sessions, import, test/models, test/messages, test/count_tokens, quota snapshot, and audit events.
- Request detail modal already shows Kiro-specific audit fields and live request detail persistence is populated.
- Live smoke proved the following through CRS:
  - `/kiro/api/v1/models`
  - `/kiro/api/v1/messages/count_tokens`
  - non-stream `/kiro/api/v1/messages`
  - stream `/kiro/api/v1/messages`
  - continuation replay closure
  - populated request detail provider audit

### Remaining delta
- Response-side continuation metadata still appears unavailable in live upstream traffic, so CRS can only persist request-side continuation state and close the loop through conversation replay rather than upstream-provided response continuation IDs.

## 6. Overall judgement

### Ready now
- Native CRS Kiro support is usable for real traffic.
- Login, relay, model exposure, count_tokens, streaming, continuation closure, usage capture, quota snapshot, and request-detail audit are all working end to end.
- Runtime transport resiliency is now substantially closer to the reference: same-endpoint socket retry, retryable 5xx backoff, and pooled keep-alive runtime clients are in place.

### Biggest remaining risks
1. Upstream still does not appear to expose response-side `conversationState` in live traffic, so response continuation remains a documented upstream limitation instead of a closed parity item.
2. CRS still computes token counts locally rather than receiving authoritative upstream token-usage metadata for `count_tokens`.
3. Scheduler/refresh internals are not architecturally identical to the reference, even though the runtime-visible behavior now lines up in the validated paths.

## 2026-04-22 Addendum

This report is now partially stale. Follow-up code and live validation after `2026-04-20` changed three of the remaining-risk items above:

- Streaming first-token and stream-stall timeout guards now exist in `src/services/relay/kiroRelayService.js` via `iterateResponseStreamWithTimeout()`, `readStreamChunkWithTimeout()`, `KIRO_STREAM_FIRST_TOKEN_TIMEOUT_MS`, and `KIRO_STREAM_READ_TIMEOUT_MS`.
- `count_tokens` is now tokenizer-backed locally through `src/services/relay/kiroTokenCounter.js` and `kiroPayloadBuilder.countTokens()`, with size-estimate fallback only when tokenization is not viable.
- Explicit-account blocked-state parity closed on `2026-04-22`: `kiroAccountService.getPublicAccount()` now loads temp-unavailable overlays by default, so admin/self-test explicit-account requests see the same cooldown state as the account list.

Fresh validation completed on a clean `3013` CRS process backed by Docker Redis:

- suspended cooldown overlay -> `POST /admin/kiro-accounts/:accountId/test/messages` returns `403`
- generic temp-unavailable overlay -> the same endpoint returns `503`
- clearing the overlay restores `test/messages` and `test/count_tokens` to `200`
- broad Kiro suite: `21/21` suites passed, `296/296` tests passed
- fresh-config bootstrap now enables request-detail capture by default while leaving request-body previews disabled, so isolated smoke runs persist audit rows without a manual admin toggle
- fresh account-list payloads now include `tempUnavailableDetail` and expose suspended overlays as `statusDetail.label: 暂停冷却`, closing the prior front-end wording mismatch between fixture tests and live data

Additional closure work completed later on `2026-04-22`:

- Admin SPA quota rendering now normalizes Kiro aggregate totals/current/remaining together instead of mixing aggregate remaining with primary-bucket totals.
- Admin SPA Kiro audit timeline now surfaces blocked-state, cooldown, pacing, admission, refresh, and continuation fields directly instead of requiring raw JSON inspection for those branches.
- Request detail modal now surfaces the same Kiro audit fields directly, including blocked-state, temp-unavailable metadata, pacing/admission metrics, failure metadata, and explicit "Not exposed by upstream" placeholders for missing continuation/context metrics.
- Fresh targeted frontend/unit coverage now passes for:
  - `web/admin-spa/src/utils/accountStatus.test.js`
  - `web/admin-spa/src/utils/kiroQuota.test.js`
  - `web/admin-spa/src/utils/kiroAudit.test.js`

Fresh live evidence on `http://127.0.0.1:3013`:

- Admin isolated matrix artifact: `artifacts/kiro-live/20260422-211421-matrix-kiro_1776688001523`
  - `GET /admin/kiro-accounts/:accountId/test/models` -> `200`
  - `POST /admin/kiro-accounts/:accountId/test/count_tokens` -> `200`
  - `POST /admin/kiro-accounts/:accountId/test/messages` non-stream -> `200`
  - `POST /admin/kiro-accounts/:accountId/test/messages` stream -> `200`
  - latest audit rows and request details now contain non-zero token/cost data plus populated Kiro provider-audit fields
- Public CRS API smoke artifact: `artifacts/kiro-live/20260422-211704-public-smoke`
  - `GET /kiro/api/v1/models` -> `200`
  - `POST /kiro/api/v1/messages/count_tokens` -> `200`
  - `POST /kiro/api/v1/messages` non-stream -> `200`
  - `POST /kiro/api/v1/messages` stream -> `200`
  - conversation-only continuation replay -> `200` and correctly recalls `ALBATROSS`
  - history replay continuation -> `200` and correctly recalls `ALBATROSS`
  - fake explicit continuation probe -> `400`, which is now captured as negative-path evidence instead of an untested branch
- The latest public smoke request details show non-zero token totals (`42`, `42`, `16`, `12`, `10`) and populated provider-audit fields including:
  - `requestedModel`, `exposedModel`, `effectiveModel`
  - `targetEndpoint`
  - `metering`
  - `requestConversationState`
  - `humanDelayMs` / `humanDelayBucket`
  - `admissionWaitMs` / `admissionDailyRequests`
- `responseConversationState` remains `null` in live traffic, so that limitation is now evidenced rather than merely suspected.

So the highest-confidence remaining deltas are now:

1. Response-side `conversationState` still appears unavailable in live upstream traffic unless the upstream runtime changes.
2. Scheduler/refresh internals are still not byte-for-byte identical to the reference implementation, even though the validated observable behavior now matches.
