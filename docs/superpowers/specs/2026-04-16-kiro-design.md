# Native Kiro Support in CRS

Date: 2026-04-16
Status: Approved design, ready for implementation planning

## Context

CRS already supports Anthropic-style vendor injection for non-default upstreams. The existing routing shape in `src/app.js` and `src/routes/api.js` allows a request prefix to force a specific Anthropic vendor while preserving the public Anthropic API surface. The goal of this work is to add native Kiro support into CRS using that pattern, without adding an external sidecar service and without exposing an OpenAI-compatible API surface.

The design is constrained by the current CRS contracts for account state, scheduling, request details, usage aggregation, dashboard metrics, error history, and temp-unavailable overlays. It is also constrained by the Kiro runtime behavior already proven in CLIProxyAPIPlus, especially around auth flows, token refresh, retry and cooldown behavior, Claude request translation, AWS event stream parsing, Claude SSE reconstruction, tool handling, web search interception, and token accounting.

This design intentionally treats CLIProxyAPIPlus as a behavior reference, not as a runtime dependency. CRS will expose Kiro as a native CRS capability and reuse the mature Kiro behavior where that behavior is necessary for correctness.

## Goals

- Add native Kiro support to CRS behind a new Anthropic vendor prefix: `/kiro/api`.
- Preserve a public Anthropic-style API surface for Kiro:
  - `/kiro/api/v1/messages`
  - `/kiro/api/v1/models`
  - `/kiro/api/v1/messages/count_tokens`
- Support web-first admin login for both Kiro primary auth modes:
  - Builder ID
  - AWS IDC
- Keep manual credential import as an admin fallback, not the primary workflow.
- Preserve end-to-end Kiro runtime behavior required for real use:
  - request translation
  - non-streaming execution
  - streaming SSE
  - tool use and tool results
  - thinking passthrough
  - web search special loop
  - refresh, retry, cooldown, and endpoint fallback guardrails
- Reuse CRS account, scheduling, request-detail, usage, dashboard, temp-unavailable, and error-history contracts so Kiro appears as a first-class CRS platform.
- Provide token statistics, cache-related metrics when they are real, quota visibility, and request and account audit interfaces.

## Non-Goals

- No OpenAI-compatible public API for Kiro.
- No CLIProxyAPIPlus sidecar, subprocess, or runtime dependency.
- No Kiro IDE import as the primary login path.
- No fabricated cache hit rate or fabricated upstream token precision when Kiro cannot provide it.
- No second Kiro-specific admin console that duplicates CRS account and observability views.

## Chosen Approach

The chosen design is:

- Externally: native CRS Anthropic vendor support for Kiro.
- Internally: behavior-level port of the proven Kiro runtime patterns from CLIProxyAPIPlus, mapped into CRS contracts.

This is intentionally a hybrid of two ideas:

- The public and architectural shape follows native CRS patterns.
- The Kiro runtime semantics follow the mature Kiro behavior already validated elsewhere.

This approach avoids both extremes:

- It does not introduce a fake native facade backed by another service.
- It does not force CRS to adopt CLIProxyAPIPlus management APIs or data contracts wholesale.

## Architecture

### Public Routing

CRS will add a new Anthropic vendor prefix:

- `/kiro/api`

Requests under that prefix will set `req._anthropicVendor = 'kiro'` and route through the existing Anthropic-compatible API entrypoints. The public API remains Anthropic-style and no OpenAI-facing surface is added.

### Internal Modules

The implementation will be split into focused CRS modules:

- `src/services/account/kiroAccountService.js`
  - Kiro account persistence, normalization, encryption, refresh orchestration, and public account mapping.
- `src/services/account/kiroAuthSessionService.js`
  - Browser auth sessions, PKCE/device-code session state, callback completion, cleanup, and audit events.
- `src/services/scheduler/unifiedKiroScheduler.js`
  - Account selection, availability filtering, cooldown enforcement, and success or failure reconciliation.
- `src/services/relay/kiroRelayService.js`
  - Claude request translation, non-streaming Kiro execution, retry policy, auth recovery, and usage extraction.
- `src/services/relay/kiroStreamService.js`
  - AWS event stream parsing, Claude SSE reconstruction, thinking handling, tool streaming, and usage ping generation.
- `src/services/relay/kiroWebSearchService.js`
  - Single-tool `web_search` interception and multi-round search-loop handling.
- `src/routes/admin/kiroAccounts.js`
  - Admin Kiro login, callback state, manual import, credential rebind, runtime reset, quota view, and audit APIs.

### Internal Provider Dimension

CRS will treat Kiro as a distinct internal provider dimension with `platform = 'kiro'`. Public requests still use Anthropic-compatible endpoints, but permissions, scheduling, account filtering, and observability aggregation must treat Kiro as its own platform rather than reusing Claude's internal provider bucket.

### Request Flow

The normal Kiro request path is:

1. Client sends a request to `/kiro/api/v1/messages`.
2. CRS performs normal API key validation and request identity handling.
3. Vendor dispatch chooses the Kiro runtime.
4. Kiro scheduler selects an eligible Kiro account.
5. Kiro relay performs preflight checks:
   - cooldown and temp-unavailable
   - rate limiter and pacing
   - token expiry and refresh
6. CRS sends the Kiro upstream request using the Kiro transport contract.
7. CRS parses the upstream response and emits Anthropic-compatible JSON or SSE.
8. CRS records request details, usage aggregation, audit events, and error overlays.

## Public API Contract

### `/kiro/api/v1/messages`

This endpoint is Anthropic-compatible externally and Kiro-backed internally. It supports:

- streaming and non-streaming
- tools
- tool results
- thinking
- web search interception
- conversation continuity metadata

### `/kiro/api/v1/models`

Model listing will be routeable-model-first:

- Prefer runtime-fetched Kiro models when available.
- Merge with static metadata for names, limits, and display details.
- Filter out models that CRS cannot actually route end-to-end.
- Generate `-agentic` variants only for base models whose runtime behavior is explicitly supported.

CRS will not expose a broad static Kiro model list that it cannot truly execute.

### `/kiro/api/v1/messages/count_tokens`

This endpoint will exist in v1, but it is explicitly approximate. Kiro does not expose a native upstream token counting endpoint in the reference runtime, so CRS will use local tokenization and payload-size fallback behavior. The admin-facing documentation and response semantics will make it clear that the result is approximate rather than upstream-exact.

## Account Model and State Mapping

### Public CRS Fields

Kiro accounts must reuse the existing CRS public field family instead of inventing a parallel state model:

- `status`
- `isActive`
- `schedulable`
- `errorMessage`
- `expiresAt`
- `tokenExpiresAt`
- `subscriptionExpiresAt`
- `lastRefreshAt`
- `lastUsedAt`
- `rateLimitStatus`
- `overloadStatus`
- `tempUnavailable`

`isActive` and `schedulable` will be returned to the frontend as real booleans. Kiro must not repeat the current Gemini and Droid inconsistency where some routes leak string values for `isActive`.

### Kiro Private Fields

Kiro will also store encrypted or internal-only fields not exposed directly to normal list views:

- `authMethod`
- `authenticationMethod`
- `refreshToken`
- `accessToken`
- `profileArn`
- `clientId`
- `clientSecret`
- `region`
- `startUrl`
- `nextRefreshAfter`
- `lastRefreshError`
- `quotaSnapshot`

Sensitive values are stored encrypted and never returned through standard account list APIs.

### Authentication Method Naming

CRS will use a public `authenticationMethod` field with these normalized values:

- `builder_id`
- `idc`
- `manual`

Internally, Kiro-specific logic may still use the upstream-style form such as `builder-id`, but the CRS-facing public account contract uses the normalized names above.

### Main Status Mapping

Kiro runtime state maps to CRS public state as follows:

| Kiro condition | CRS `status` | `isActive` | `schedulable` | Notes |
|---|---|---:|---:|---|
| Account record created, login not finished, or credentials not verified | `created` | `true` | `false` | Account exists but is not ready for scheduling |
| Healthy credentials, usable token, normal runtime | `active` | `true` | `true` | Normal ready state |
| Refresh failed but current token remains usable | `active` | `true` | `true` | Record audit and retry later; do not downgrade too early |
| Token invalid after reload and refresh recovery | `unauthorized` | `true` | `false` | Retry requires admin re-auth or valid refresh |
| Explicit suspension, entitlement block, or unrecoverable account-level 403 | `blocked` | `true` | `false` | Hard routing stop |
| Internal account data corruption or unrecoverable account-side runtime preparation error | `error` | `true` | `false` | Data-level or account-runtime fault |
| Temporary automatic stop after consecutive transient failures | `temp_error` | `true` | `false` | Auto-recoverable protective stop |
| Admin hard disable | preserved | `false` | preserved | Routing is blocked by `isActive = false`; runtime status is not rewritten |
| Admin soft pause | preserved | preserved | `false` | Routing is blocked by `schedulable = false`; runtime status is not rewritten |

### Overlay States

These conditions must not be encoded by inventing new main `status` values:

- rate limit or quota cooldown
- temp-unavailable
- overload

They map as follows:

- `429` or quota reset window:
  - `rateLimitStatus`
  - `schedulable = false`
  - `status` unchanged unless a separate hard fault also exists
- `503`, `504`, retryable `5xx`, or short-lived network outages:
  - `tempUnavailable` overlay through the existing Redis helper
  - `status` unchanged
- overload-like conditions:
  - `overloadStatus`
  - optional `tempUnavailable`
  - `status` unchanged

### Expiry Semantics

`expiresAt` remains business or subscription expiry for the frontend. It must never be repurposed to mean access-token expiry. Kiro token expiry is exposed through `tokenExpiresAt`. If Kiro has no true subscription expiry concept for a given account, then `subscriptionExpiresAt` and frontend `expiresAt` remain blank.

## Admin Login, Import, and Credential Management

### Account Entry Points

Kiro will appear inside the existing CRS account management system as a new platform. The admin UI will offer exactly three creation entry points:

- Builder ID
- AWS IDC
- Manual Import

### Builder ID

Primary flow:

- Web-first auth-code flow with PKCE.
- CRS starts a login session, stores PKCE and state, and redirects the admin browser to the Builder ID authorization page.
- CRS handles the callback, exchanges the code, validates the token set, fetches account identity details, and creates or updates the Kiro account.

Fallback flow:

- Device-code login when callback-based auth is not viable.

### AWS IDC

Primary flow:

- Web-first auth-code flow with `startUrl` and `region`.
- CRS starts a login session that captures both values and persists the login context.
- CRS handles callback completion, exchanges the code against the correct regional OIDC endpoint, resolves `profileArn`, validates the token set, and creates or updates the Kiro account.

Fallback flow:

- Device-code login when callback-based auth is not viable.

### Manual Import

Manual import is a break-glass admin path, not the mainline flow.

- Builder ID import accepts a valid refresh-token-centric credential bundle.
- IDC import accepts a complete credential bundle or auth JSON, including region-specific information when required.
- CRS must validate the structure first, then perform a dry-run refresh or identity validation before persisting the account.

### Credential Rebind

Existing Kiro accounts can be re-bound without changing `accountId`. Rebind preserves:

- usage history
- request details
- error history
- audit history

It replaces:

- credentials
- token expiry
- profile and auth metadata that should follow the new credentials

### Admin Detail Fields

Kiro account detail views may expose non-secret provider metadata:

- `authenticationMethod`
- `ownerEmail`
- `ownerName`
- `region`
- redacted `startUrl`
- `tokenExpiresAt`
- `lastRefreshAt`
- current quota snapshot
- recent audit summary

Secret values such as refresh tokens, client secrets, and raw auth bundles are never returned through normal detail routes.

## Runtime Compatibility Contract

### Request Translation

The Kiro runtime must support full Claude-to-Kiro translation rather than a narrow text-only bridge. V1 includes:

- system prompt embedding into the current user message content
- current-time context injection
- `tool_choice` hinting in the system prompt where required
- `thinking` enablement tags
- message merging and history or current-message splitting
- tool declarations
- tool results
- image content translation
- orphan tool-result dropping when no corresponding tool use exists
- empty-content placeholders required by the Kiro API
- conversation continuity via conversation and continuation identifiers

Kiro `-agentic` behavior is prompt-driven. `-chat` behavior disables tools. These distinctions remain runtime semantics rather than purely cosmetic model aliases.

### Transport Contract

The Kiro transport layer is a first-class part of the runtime contract. CRS must preserve:

- region-aware dual upstream endpoints
- the `AI_EDITOR` origin semantics used by the reference runtime
- Kiro-specific headers, including agent mode and SDK-style request headers
- fingerprint-driven user-agent and related runtime headers
- bearer-token auth
- `profileArn` injection or suppression rules based on auth method

These are treated as required runtime behavior, not optional decoration.

### Non-Streaming Execution

Non-streaming execution must preserve the proven Kiro recovery behavior:

- check cooldown and pacing before sending
- reload tokens from storage before active refresh when token expiry is near
- recover from `401` with reload, refresh, and retry
- recover from token-related `403` with refresh and retry when appropriate
- treat explicit suspension separately and map it to `blocked`
- treat `429` as cooldown plus rate-limit overlay and allow endpoint fallback
- retry retryable socket failures and `5xx` responses with backoff and jitter
- clear transient failure state on success
- map client disconnect to immediate request cancellation and resource release

### Streaming Execution

Streaming must parse AWS event stream frames and rebuild Anthropic-compatible SSE. V1 includes:

- event stream frame parsing
- `message_start`
- `content_block_start`
- `content_block_delta`
- `content_block_stop`
- `message_delta`
- `message_stop`
- streaming thinking blocks
- streaming tool JSON fragments with buffering and repair
- estimated usage ping events when exact upstream streaming usage is incomplete

CRS cannot simply proxy Kiro upstream bytes to the client because the upstream wire format is not Anthropic SSE.

### Thinking

The runtime must support both thinking channels already seen in the Kiro reference behavior:

- explicit reasoning events from upstream
- fallback extraction from `<thinking>...</thinking>` content tags

### Tool Handling

Tool handling must support all Kiro runtime behaviors required for practical Claude compatibility:

- explicit upstream tool-use events
- text-embedded tool calls
- JSON fragment repair
- duplicate suppression
- truncation detection
- omission of clearly truncated tool inputs rather than exposing corrupted tool blocks

### Web Search

Single-tool `web_search` is a v1 feature, not a later enhancement. It remains a special path:

- intercept only when the request contains exactly one tool and that tool is `web_search`
- fetch or reuse the search tool description cache
- run the search loop against the Kiro MCP search endpoint
- inject tool-use and tool-result turns into the Kiro conversation
- emit the expected Claude-compatible web-search indicator blocks
- allow repeated search rounds up to a strict limit

### Token Counting

Kiro token counting in v1 is local and approximate. Runtime usage extraction may be exact, hybrid, or estimated depending on what the upstream response provides.

## Guardrails and Background Daemons

Kiro requires internal CRS background management. These daemons run inside CRS, not as external helpers.

### Refresh Daemon

- scans Kiro accounts on a fixed interval
- enters the refresh window twenty minutes before token expiry
- uses singleflight behavior per account
- records refresh success and failure audit events
- leaves the account `active` when refresh fails but the current token is still valid

### Cooldown and Recovery Daemon

- clears expired rate-limit overlays
- clears expired temp-unavailable overlays
- restores `schedulable` after short-lived automatic protection states expire
- reconciles success-based recovery when an account has already resumed normal traffic

### Auth Session Daemon

- expires abandoned login sessions
- removes stale PKCE and callback state
- records failed or expired auth-session outcomes

### State Reconciler

- repairs mismatches between account state and overlay state
- clears stale `schedulable = false` when the only blocking overlay has expired
- keeps Kiro runtime status, CRS overlays, and audit state coherent

## Observability, Usage, and Audit

### Request Details

All Kiro requests must feed the existing CRS request-detail pipeline. Kiro request records must populate the existing request-detail contract:

- `requestId`
- `timestamp`
- `requestStartedAt`
- `endpoint`
- `method`
- `statusCode`
- `stream`
- `apiKeyId`
- `accountId`
- `accountType`
- `model`
- `inputTokens`
- `outputTokens`
- `cacheReadTokens`
- `cacheCreateTokens`
- `totalTokens`
- `cost`
- `realCost`
- `costBreakdown`
- `realCostBreakdown`
- `durationMs`
- `isLongContextRequest`
- `reasoningDisplay`
- `reasoningSource`
- `requestBodySnapshot`

Kiro request details also gain an optional provider-specific audit object in the single-record detail view:

- `usageSource`
- `targetEndpoint`
- `attemptCount`
- `refreshAttempted`
- `refreshSucceeded`
- `searchLoopRounds`
- `providerRequestId`
- `contextUsagePercentage`
- `metering`

This provider-specific data must not break the existing request-detail list contract.

### Usage Source Semantics

Kiro usage values are labeled internally as one of:

- `upstream_exact`
- `upstream_hybrid`
- `local_estimate`

This labeling appears in provider audit views so operators can distinguish real usage from approximations.

### Token and Cache Metrics

Kiro token metrics follow these rules:

- exact upstream numbers win when available
- hybrid extraction is allowed when only part of the usage is explicit upstream data
- local estimates are allowed when no better source exists

Cache-related metrics follow stricter rules:

- write `cacheReadTokens` and `cacheCreateTokens` only when Kiro provides values that can be cleanly mapped
- do not fabricate cache hit rate from unrelated quota or context signals
- if Kiro cannot provide a stable cache basis, leave cache metrics empty and let the UI show them as unavailable

### Usage Aggregation

Kiro requests must update the existing CRS aggregation paths:

- API key usage totals
- account usage totals
- usage records timeline
- request-detail capture
- dashboard metrics
- trend endpoints

Supporting change: CRS account usage aggregation must become truly cross-platform rather than remaining Claude-only in places where the current implementation still uses a Claude-specific account index.

### Error History and Temp-Unavailable

Kiro runtime errors will reuse the existing CRS mapping:

- `529` -> `overload`
- `503` -> `service_unavailable`
- `504` -> `timeout`
- `401` or `403` -> `auth_error`
- `429` -> `rate_limit`
- other `5xx` -> `server_error`

Kiro should record provider-specific context in error-history entries where available:

- `targetEndpoint`
- `authMethod`
- `retryAttempt`
- `refreshAttempted`
- `searchLoopRound`

`tempUnavailable` remains a separate overlay layer and must not be duplicated as a boolean inside the account record.

### Quota and Usage-Limits

Kiro has provider-level usage limit data that should be exposed through a dedicated CRS admin account view. The account-level quota view will surface:

- total limit
- current usage
- remaining quota
- exhaustion status
- next reset
- resource type

This is an account-centric admin view, not a replacement for normal request or usage stats.

### Audit Events

CRS will add Kiro account audit events with a stable vocabulary:

- `auth_session_started`
- `auth_session_completed`
- `auth_session_failed`
- `credentials_rotated`
- `refresh_succeeded`
- `refresh_failed`
- `state_changed`
- `quota_updated`
- `cooldown_started`
- `cooldown_cleared`

Audit events are available per account and may be summarized in account detail views. Request-level provider audit remains attached to request details.

## Data Storage

### Account Storage

Kiro account records live in CRS account storage using CRS field naming conventions. Private credential material is encrypted at rest. List and detail routes expose only normalized public fields and selected non-secret metadata.

### Kiro-Specific Redis Keys

Kiro-specific runtime support requires a limited set of additional Redis keys:

- auth sessions:
  - `kiro:auth_session:${sessionId}`
- refresh lock or singleflight state:
  - `kiro:refresh_lock:${accountId}`
- quota snapshot cache:
  - `kiro:quota:${accountId}`
- account audit timeline:
  - `kiro:audit:${accountId}`

Kiro reuses existing generic CRS overlays for:

- `temp_unavailable:*`
- `error_history:*`
- request details
- usage aggregation

## Security and Secret Handling

- Refresh tokens, access tokens, client secrets, and any full auth bundle are encrypted before persistence.
- Request-body snapshots continue to flow through the existing CRS masking and preview logic.
- No secret material is returned through standard account list APIs.
- Manual import always performs validation before commit.
- Callback and device-code sessions expire automatically and are auditable.

## V1 Scope

V1 includes:

- native `/kiro/api` vendor support
- `/v1/messages`
- `/v1/models`
- `/v1/messages/count_tokens`
- Builder ID auth-code and device-code login
- AWS IDC auth-code and device-code login
- manual import fallback
- credential rebind
- non-streaming and streaming execution
- thinking
- tools and tool results
- `web_search` special loop
- proactive refresh
- retry, cooldown, and endpoint fallback guardrails
- request details integration
- usage aggregation and dashboard integration
- error history and temp-unavailable integration
- quota and usage-limits admin view
- account audit timeline
- usage-source labeling for exact vs estimated metrics

## Post-V1 Enhancements

These are intentionally out of the initial scope:

- richer dynamic model registry administration
- stricter active enforcement of first-token and stream-read timeout policies beyond baseline transport behavior
- deeper visualization for metering and context usage percentage
- bulk account operations
- richer provider-specific drill-down dashboards

## Risks and Mitigations

### Behavior Parity Risk

Risk:

- Native CRS Kiro support may regress compared with CLIProxyAPIPlus if only the obvious request or response translation is ported.

Mitigation:

- Treat transport, retry, refresh, event-stream parse, tool handling, and web search as first-class runtime requirements, not optional extras.

### Model Registry Drift

Risk:

- Exposing models CRS cannot actually route will create a broken public contract.

Mitigation:

- Routeable-model-first filtering for `/v1/models`, with `-agentic` variants only where runtime support is verified.

### Metric Misrepresentation

Risk:

- Operators may misread estimated Kiro usage as exact usage.

Mitigation:

- Provider audit stores `usageSource`; cache metrics are emitted only when real and mappable.

### Zombie Stream or Occupancy Leaks

Risk:

- Client disconnects or stalled streams may hold accounts in use too long.

Mitigation:

- Explicit cancellation propagation, cleanup on disconnect, and recovery daemon reconciliation.

### Cross-Platform Usage Gaps

Risk:

- Existing CRS account-usage code paths remain partially Claude-specific.

Mitigation:

- As part of Kiro integration, normalize account usage aggregation to a true multi-platform account index where needed.

## Verification Strategy

Implementation must be validated with automated coverage in these categories:

- account creation and normalization tests
- Builder ID auth-session tests
- AWS IDC auth-session tests
- manual import validation tests
- request translation fixture tests
- non-streaming retry and refresh tests
- AWS event stream parse fixture tests
- Claude SSE reconstruction tests
- tool fragment repair and truncation tests
- web search loop tests
- scheduler state-mapping tests
- request-detail capture tests
- usage aggregation and dashboard integration tests
- error-history and temp-unavailable tests

Manual verification must also cover:

- admin login completion for Builder ID
- admin login completion for AWS IDC
- request details display
- account status badges and filtering
- quota display
- request-detail provider audit visibility

## Source Contract References

Key CRS reference points used for this design:

- `src/app.js`
- `src/routes/api.js`
- `src/utils/commonHelper.js`
- `src/utils/upstreamErrorHelper.js`
- `src/utils/requestDetailHelper.js`
- `src/services/requestDetailService.js`
- `src/services/apiKeyService.js`
- `src/models/redis.js`
- `src/services/account/claudeAccountService.js`
- `src/services/account/geminiAccountService.js`
- `src/services/account/droidAccountService.js`
- `src/services/scheduler/unifiedClaudeScheduler.js`
- `src/services/scheduler/unifiedGeminiScheduler.js`
- `src/routes/admin/claudeAccounts.js`
- `src/routes/admin/geminiAccounts.js`
- `src/routes/admin/droidAccounts.js`
- `src/routes/admin/requestDetails.js`
- `src/routes/admin/usageStats.js`
- `src/routes/admin/errorHistory.js`
- `web/admin-spa/src/views/AccountsView.vue`
- `web/admin-spa/src/views/RequestDetailsView.vue`
- `web/admin-spa/src/components/admin/RequestDetailModal.vue`
- `web/admin-spa/src/components/common/AccountSelector.vue`
- `web/admin-spa/src/components/accounts/AccountForm.vue`

Key CLIProxyAPIPlus Kiro reference points used for this design:

- `internal/runtime/executor/kiro_executor.go`
- `internal/runtime/executor/helps/usage_helpers.go`
- `internal/runtime/executor/helps/token_helpers.go`
- `internal/translator/kiro/claude/kiro_claude_request.go`
- `internal/translator/kiro/claude/kiro_claude_response.go`
- `internal/translator/kiro/claude/kiro_claude_stream.go`
- `internal/translator/kiro/claude/kiro_claude_stream_parser.go`
- `internal/translator/kiro/claude/kiro_claude_tools.go`
- `internal/translator/kiro/claude/kiro_websearch.go`
- `internal/translator/kiro/claude/truncation_detector.go`
- `internal/auth/kiro/sso_oidc.go`
- `internal/auth/kiro/oauth_web.go`
- `internal/auth/kiro/background_refresh.go`
- `internal/auth/kiro/refresh_manager.go`
- `internal/auth/kiro/token_repository.go`
- `internal/auth/kiro/aws_auth.go`
- `internal/auth/kiro/aws.go`
- `internal/auth/kiro/fingerprint.go`
- `sdk/auth/kiro.go`
- `sdk/cliproxy/auth/types.go`
- `sdk/cliproxy/auth/conductor.go`
- `sdk/cliproxy/auth/selector.go`
