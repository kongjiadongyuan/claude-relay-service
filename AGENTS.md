# AGENTS.md

Session handoff for the native Kiro-in-CRS work.

## Read First
- Active implementation path: `/home/zbl/kiro/crs/.worktrees/kiro-native`
- Continue work in that worktree, not in `/home/zbl/kiro/cliproxyapiplus`
- This file is duplicated into the active CRS worktree as `AGENTS.md` so either entry point is fine
- Last updated: `2026-04-22`

## User Intent And Non-Negotiables
- Build **native Kiro support inside CRS**. Do **not** ship a sidecar / adapter architecture based on CLIProxyAPIPlus.
- CLIProxyAPIPlus is the **reference implementation for parity**, not the runtime dependency.
- The user explicitly rejected the "Kiro IDE import" direction because the remote environment does not have Kiro IDE.
- The user explicitly said Kiro support does **not** need OpenAI. Do not introduce OpenAI dependencies into the Kiro path.
- Runtime strategies are acceptable only when they are directly required for compatibility with the remote Kiro API.
- The user wants parity to be **extremely careful**: compare CRS contracts and CLIProxyAPIPlus behavior line-by-line where needed, not grep-only shortcuts.
- The user wants direct action and minimal discussion. Ask only when truly blocked.
- The user wants front-end account state / status behavior to align with the reference project semantics, mapped into CRS contracts.
- Preserve the real callback/login behavior. Earlier placeholder behavior like `https://example.invalid/...` was a bug and must not reappear.
- The user was testing locally through port `3011`; if you run the stack manually, do not casually change that expectation.
- The user cares about:
  - model mapping parity
  - token statistics / usage
  - hit rate if actually obtainable from upstream/runtime
  - audit trails and request detail visibility
  - refresh / recovery / guard / scheduler behavior, not just happy-path relay

## Reference Material
- Reference repo root: `/home/zbl/kiro/cliproxyapiplus`
- Most important reference files:
  - `/home/zbl/kiro/cliproxyapiplus/internal/registry/model_definitions.go`
  - `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- Existing CRS implementation plans:
  - `/home/zbl/kiro/crs/.worktrees/kiro-native/docs/superpowers/plans/2026-04-16-kiro-implementation.md`
  - `/home/zbl/kiro/crs/.worktrees/kiro-native/docs/superpowers/plans/2026-04-17-kiro-login-persistence.md`

## Current Implementation Status

### Implemented End-To-End Areas
- Native Kiro vendor path exists under `/kiro/api` inside CRS.
- Native Kiro admin routes exist in `src/routes/admin/kiroAccounts.js`.
- Kiro onboarding supports:
  - persisted login sessions
  - Builder ID auth-code flow
  - callback completion
  - manual credential import
  - account materialization into CRS account storage
- Native Kiro account service exists in `src/services/account/kiroAccountService.js` with:
  - public account normalization
  - token expiry normalization (`tokenExpiresAt` vs legacy/raw fields)
  - refresh locking / singleflight behavior
  - temp-unavailable recovery integration
  - audit event recording
  - quota snapshot normalization
- Native Kiro refresh sweep exists in `src/services/account/kiroRefreshService.js`.
- Native Kiro scheduler exists in `src/services/scheduler/unifiedKiroScheduler.js`.
- Native Kiro runtime client exists in `src/services/account/kiroRuntimeClient.js`.
- Native Kiro balance provider exists in `src/services/balanceProviders/kiroBalanceProvider.js`.
- Relay stack exists and is wired:
  - `src/services/relay/kiroPayloadBuilder.js`
  - `src/services/relay/kiroEventStreamParser.js`
  - `src/services/relay/kiroWebSearchService.js`
  - `src/services/relay/kiroRelayService.js`
- Admin / observability wiring exists:
  - usage stats integration
  - dashboard/account aggregation
  - request detail persistence and Kiro-specific audit fields
  - Kiro quota endpoint
  - Kiro audit endpoint
- Admin SPA has Kiro UI wiring in:
  - `web/admin-spa/src/components/accounts/AccountForm.vue`
  - `web/admin-spa/src/components/accounts/OAuthFlow.vue`
  - `web/admin-spa/src/views/AccountsView.vue`
  - `web/admin-spa/src/stores/accounts.js`
  - `web/admin-spa/src/utils/http_apis.js`
  - `web/admin-spa/src/components/admin/RequestDetailModal.vue`

### Kiro Relay / Protocol Features Already Added
- Anthropic-style `/v1/messages`, `/v1/models`, and `/v1/messages/count_tokens` path support for the Kiro vendor.
- Streaming and non-streaming relay paths.
- AWS event-stream decoding and Anthropic SSE reconstruction.
- Kiro request detail capture enriched with provider audit metadata.
- Thinking / `Anthropic-Beta` / `reasoning_effort` translation logic.
- Web-search MCP handling path.
- Stream parsing that extracts metering/context usage where available.
- Kiro runtime endpoint fallback and streaming fingerprint/header behavior.
- Authentication recovery information and model exposure details propagated into request detail payloads.

### Latest Finished Slice On 2026-04-22
- Added `src/utils/timerHelper.js` with detached `setInterval(...).unref()` behavior.
- Switched long-lived cleanup intervals in legacy account services to detached timers so Jest and Node can exit cleanly.
- Hid Kiro `-chat` compatibility aliases from the **public model list** while preserving compatibility in model resolution.
- Verified that the resolver still accepts `...-chat` inputs, but `/v1/models` no longer advertises them.
- Fixed the live explicit-account cooldown parity bug: `kiroAccountService.getPublicAccount()` now loads temp-unavailable overlays by default, so admin/self-test requests see the same blocked state as account lists.
- Verified live blocked semantics on a fresh `3013` process:
  - suspended cooldown overlay -> `403`
  - generic temp-unavailable overlay -> `503`
  - clearing the overlay restores `test/messages` and `test/count_tokens` to `200`
- Enabled request-detail capture by default for fresh Claude relay config bootstrap while keeping request-body previews disabled by default.
- Verified on a fresh `3013` restart after deleting `claude_relay_config` from Redis:
  - `GET /admin/claude-relay-config` returns `requestDetailCaptureEnabled: true`
  - `requestDetailBodyPreviewEnabled` remains `false`
- Kiro public account payloads now expose `tempUnavailableDetail` metadata and label suspended overlays as `暂停冷却` instead of the generic `临时暂停`.
- Verified live on `3013` with a suspended overlay:
  - `GET /admin/kiro-accounts` returns `tempUnavailableDetail.reason: account_suspended`
  - the same payload now surfaces `statusDetail.label: 暂停冷却`
- Admin SPA Kiro quota rendering now uses a normalized display quota object that keeps aggregate total/current/remaining values on the same semantic basis.
- Admin SPA Kiro audit timeline now surfaces blocked-state, cooldown, pacing, admission, refresh, and continuation fields directly instead of hiding them only in raw JSON.
- Request detail modal now surfaces the same richer Kiro audit fields directly, including explicit upstream-unavailable placeholders for response-side continuation/context fields when Kiro omits them.
- Added/updated focused frontend Kiro utilities and tests:
  - `web/admin-spa/src/utils/kiroQuota.js`
  - `web/admin-spa/src/utils/kiroAudit.js`
  - `web/admin-spa/src/utils/kiroQuota.test.js`
  - `web/admin-spa/src/utils/kiroAudit.test.js`
- Ran a fresh isolated admin matrix on `3013`:
  - artifact: `artifacts/kiro-live/20260422-211421-matrix-kiro_1776688001523`
  - `test/models`, `test/count_tokens`, non-stream `test/messages`, and stream `test/messages` all returned `200`
  - quota snapshot and audit/request-detail evidence were captured from the same run
- Ran a fresh public CRS Kiro smoke on `3013` using a temporary API key:
  - artifact: `artifacts/kiro-live/20260422-211704-public-smoke`
  - `/kiro/api/v1/models`, `/v1/messages/count_tokens`, non-stream `/v1/messages`, and stream `/v1/messages` all returned `200`
  - conversation-only continuation replay returned `200` and correctly recalled `ALBATROSS`
  - history replay continuation returned `200` and correctly recalled `ALBATROSS`
  - fake explicit continuation probe returned `400`, which is now preserved as negative-path evidence
- The temporary API key used for the public smoke was deleted after validation.

## Important Current Behavior
- Public Kiro model listing now exposes base models and agentic variants only.
- `-chat` model suffixes are still accepted as compatibility inputs by `resolveModelDescriptor()`.
- Request detail modal now displays richer Kiro audit data such as requested/exposed/effective model, blocked-state/cooldown metadata, pacing/admission fields, failure metadata, and upstream-unavailable placeholders where Kiro omits response-side continuation/context data.
- Kiro login callback is expected to use a real public base URL derived from the request. If `example.invalid` shows up again, inspect `resolveRequestPublicBaseUrl()` in `src/routes/admin/kiroAccounts.js` first.
- The user previously confirmed these local UI behaviors worked in manual testing:
  - login completed successfully
  - enable/disable worked
  - delete worked
- Live smoke has already proven usage, request details, models, streaming, and `count_tokens` through CRS.
- Fresh public smoke on `3013` also proved conversation-only replay closure without relying on explicit upstream continuation IDs.
- Latest public smoke request details show non-zero token/cost rows for Kiro traffic instead of the earlier all-zero symptom.
- Fresh isolated validation no longer needs a manual admin toggle just to persist request-detail audit rows.
- Fresh account-list data now carries enough suspended-cooldown metadata for the admin SPA to render the intended Kiro status wording without fixture-only assumptions.
- Live Kiro quota and audit panels are now backed by the same real payloads validated in the new `3013` artifacts, not only by fixtures.
- Response-side `conversationState` still appears unavailable from live upstream traffic; treat that as an upstream limitation unless future captures prove otherwise.

## Verification Status
The following commands were run successfully in `/home/zbl/kiro/crs/.worktrees/kiro-native` after the latest frontend parity and live-smoke closure:

```bash
npx eslint \
  web/admin-spa/src/utils/kiroQuota.js \
  web/admin-spa/src/utils/kiroQuota.test.js \
  web/admin-spa/src/utils/kiroAudit.js \
  web/admin-spa/src/utils/kiroAudit.test.js \
  web/admin-spa/src/views/AccountsView.vue \
  web/admin-spa/src/components/admin/RequestDetailModal.vue \
  src/services/account/kiroAccountService.js \
  tests/kiroAccountService.test.js \
  src/utils/timerHelper.js \
  src/services/relay/kiroPayloadBuilder.js \
  src/services/account/claudeAccountService.js \
  src/services/account/claudeConsoleAccountService.js \
  src/services/account/geminiAccountService.js \
  src/services/account/geminiApiAccountService.js \
  src/services/account/openaiAccountService.js \
  src/services/account/openaiResponsesAccountService.js \
  src/services/account/azureOpenaiAccountService.js \
  src/services/account/bedrockAccountService.js \
  src/services/account/droidAccountService.js \
  src/services/account/ccrAccountService.js \
  tests/timerHelper.test.js \
  tests/kiroPayloadBuilder.test.js \
  tests/kiroRelayService.test.js

npx eslint \
  web/admin-spa/src/utils/kiroQuota.js \
  web/admin-spa/src/utils/kiroQuota.test.js \
  web/admin-spa/src/utils/kiroAudit.js \
  web/admin-spa/src/utils/kiroAudit.test.js \
  web/admin-spa/src/views/AccountsView.vue \
  web/admin-spa/src/components/admin/RequestDetailModal.vue

node --test \
  web/admin-spa/src/utils/accountStatus.test.js \
  web/admin-spa/src/utils/kiroQuota.test.js \
  web/admin-spa/src/utils/kiroAudit.test.js

npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroRelayService.test.js
npm test -- --runInBand tests/timerHelper.test.js tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js
npm test -- --runInBand \
  tests/kiroRuntimeAdmissionService.test.js \
  tests/kiroScheduler.test.js \
  tests/kiroRelayService.test.js \
  tests/kiroRequestDetailsIntegration.test.js \
  tests/kiroUsageStatsIntegration.test.js
npm test -- --runInBand --detectOpenHandles tests/kiro*.test.js tests/*Kiro*.test.js
npm test -- --runInBand tests/kiro*.test.js tests/*Kiro*.test.js

CRS_BASE_URL=http://127.0.0.1:3013 \
  KIRO_ACCOUNT_ID=kiro_1776688001523 \
  ARTIFACT_DIR=artifacts/kiro-live/20260422-211421-matrix-kiro_1776688001523 \
  bash scripts/kiro-account-matrix.sh

CRS_BASE_URL=http://127.0.0.1:3013 \
  CRS_KIRO_API_KEY=<temporary smoke key> \
  ARTIFACT_DIR=artifacts/kiro-live/20260422-211704-public-smoke \
  bash scripts/kiro-live-smoke.sh
```

Results:
- Frontend Kiro utility tests: `7/7` passed
- Focused Kiro account/relay tests: `115/115` passed
- Runtime admission / scheduler / request-detail / usage integration tests: `95/95` passed
- Broad Kiro suites: `21` suites passed, `296` tests passed
- `--detectOpenHandles` run completed cleanly without the prior leaked interval report
- Live API verification on `http://127.0.0.1:3013` passed for:
  - `POST /admin/kiro-accounts/:accountId/test/messages` -> `403` during suspended cooldown
  - `POST /admin/kiro-accounts/:accountId/test/messages` -> `503` during generic temp-unavailable overlay
  - `POST /admin/kiro-accounts/:accountId/test/messages` -> `200` after clearing the overlay
  - `POST /admin/kiro-accounts/:accountId/test/count_tokens` -> `200` after clearing the overlay
  - `GET /admin/kiro-accounts/:accountId/test/models` -> `200`
  - `POST /admin/kiro-accounts/:accountId/test/count_tokens` -> `200`
  - non-stream `POST /admin/kiro-accounts/:accountId/test/messages` -> `200`
  - stream `POST /admin/kiro-accounts/:accountId/test/messages` -> `200`
  - `GET /kiro/api/v1/models` -> `200`
  - `POST /kiro/api/v1/messages/count_tokens` -> `200`
  - non-stream `POST /kiro/api/v1/messages` -> `200`
  - stream `POST /kiro/api/v1/messages` -> `200`
  - conversation-only replay via `conversationId` -> `200` and correct recall of `ALBATROSS`
  - history replay continuation -> `200` and correct recall of `ALBATROSS`
  - fake explicit continuation probe -> `400`

## Highest-Priority Remaining Work
1. Watch upstream for new Kiro runtime metadata.
   - If response-side `conversationState`, cache hit-rate, or additional token metrics start appearing, surface them
   - Until then, keep documenting them as upstream-not-exposed instead of fabricating values
2. Preserve native CRS parity.
   - Do not regress to a sidecar model
   - Do not reintroduce placeholder callback URLs
3. If new parity regressions appear, start from the captured `3013` artifacts before refactoring anything.

## Suggested First Steps For The Next Session
- Read this file first.
- `cd /home/zbl/kiro/crs/.worktrees/kiro-native`
- Inspect `git status --short`
- Open the key files listed below
- Reuse the `3013` artifact directories before rerunning smoke:
  - `artifacts/kiro-live/20260422-211421-matrix-kiro_1776688001523`
  - `artifacts/kiro-live/20260422-211704-public-smoke`
- If you need a fresh confidence check, rerun the focused Kiro suites or the two smoke scripts above
- Treat response-side continuation and hit-rate as upstream-limitation investigations, not assumed CRS bugs, unless new evidence appears

## Key Files To Open First
- `src/services/account/kiroAccountService.js`
- `src/services/account/kiroAuthSessionService.js`
- `src/services/account/kiroRuntimeClient.js`
- `src/services/account/kiroRefreshService.js`
- `src/services/scheduler/unifiedKiroScheduler.js`
- `src/services/relay/kiroPayloadBuilder.js`
- `src/services/relay/kiroEventStreamParser.js`
- `src/services/relay/kiroRelayService.js`
- `src/services/balanceProviders/kiroBalanceProvider.js`
- `src/routes/admin/kiroAccounts.js`
- `src/routes/admin/usageStats.js`
- `src/services/requestDetailService.js`
- `web/admin-spa/src/components/admin/RequestDetailModal.vue`

## Dirty Worktree Warning
- The active CRS worktree is intentionally dirty and contains many modified/untracked Kiro-related files.
- Do **not** reset, discard, or "clean up" the worktree.
- Continue from the existing state.

## Practical Notes For Live Testing
- Do not store live CRS keys or user secrets in this file.
- The user previously created a CRS key for testing during the session, but secrets should be obtained from the running environment or re-requested if needed.
- The user explicitly said they can help with interactive login when needed. Ask only when actually blocked on browser auth.
- The long-running `3011` process can lag behind fresh code if it is not restarted; the latest explicit-account cooldown closure was verified on a fresh `3013` process backed by Docker Redis.
