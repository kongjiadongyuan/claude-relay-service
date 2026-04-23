# Kiro Auth Shape Parity - 2026-04-21

Reference files re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/oauth_web.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/auth/kiro/sso_oidc.go`
- `/home/zbl/kiro/cliproxyapiplus/sdk/auth/kiro.go`

CRS files changed in this slice:
- `src/services/account/kiroOidcClient.js`
- `src/services/account/kiroAccountService.js`
- `src/services/account/kiroAuthSessionService.js`
- `src/services/relay/kiroPayloadBuilder.js`
- `src/services/relay/kiroEventStreamParser.js`
- `tests/kiroOidcClient.test.js`
- `tests/kiroAccountService.test.js`
- `tests/kiroAuthSessionService.test.js`
- `tests/kiroPayloadBuilder.test.js`
- `tests/kiroEventStreamParser.test.js`
- `web/admin-spa/src/components/accounts/AccountForm.vue`

## Parity conclusion

The reference project exposes a web-facing Kiro login shape that uses device-code polling for both:
- Builder ID
- IDC

That avoids depending on a browser successfully delivering a localhost loopback callback back into the running service.

Before this slice, native CRS still defaulted the admin Builder ID flow to `auth_code`, which meant the admin SPA copy claimed it would poll session status while the actual success path still depended on `/oauth/callback` reaching the CRS host.

This slice closes that mismatch for the normal admin onboarding path while keeping callback-based auth-code support intact as a compatibility path.

## Changes made

### 1. Builder ID now works through the same device-code session shape as IDC

`src/services/account/kiroAuthSessionService.js`
- `createDeviceCodeSession(...)` now accepts `method=builder_id` in addition to `idc`
- Builder ID device-code sessions default `startUrl` to `https://view.awsapps.com/start`
- The returned session now includes the same pollable fields already used by the SPA:
  - `verificationUri`
  - `verificationUriComplete`
  - `userCode`
  - `intervalSeconds`
  - `nextPollAt`

### 2. Builder ID device-code completion no longer tries to discover profile ARNs

`src/services/account/kiroAuthSessionService.js`
- device-code completion now only calls `fetchProfileArn(...)` for `method=idc`
- Builder ID device-code completion still enriches owner email when available
- This matches the broader parity decision already used elsewhere in CRS: Builder ID accounts do not depend on profile discovery

### 3. Admin SPA default flow now matches the poll-based web login shape

`web/admin-spa/src/components/accounts/AccountForm.vue`
- Builder ID now defaults to `mode=device_code` instead of `auth_code`
- Builder ID helper copy now explicitly says it does not depend on localhost callback delivery
- Existing `auth_code` callback support remains in backend code for compatibility and recovery scenarios, but it is no longer the primary admin/web path

### 4. OIDC registration and refresh requests now match the reference fingerprint/header shape more closely

`src/services/account/kiroOidcClient.js`
`src/services/account/kiroAccountService.js`
- OIDC `client/register` payloads now use the reference `clientName` value: `Kiro IDE`
- OIDC request headers now include:
  - fingerprinted `x-amz-user-agent`
  - fingerprinted `User-Agent`
  - `amz-sdk-invocation-id`
  - `amz-sdk-request: attempt=1; max=4`
- Builder ID / IDC token refresh requests now reuse the same OIDC header builder instead of a drifted local copy in `kiroAccountService`

### 5. Reloaded device-code sessions keep numeric poll intervals in the public CRS contract

`src/services/account/kiroAuthSessionService.js`
- `toPublicLoginSession(...)` now normalizes `intervalSeconds` with the same numeric coercion used when sessions are first created
- This closes a real live inconsistency where:
  - `POST /admin/kiro-accounts/login-sessions` returned `intervalSeconds: 5`
  - subsequent `GET /admin/kiro-accounts/login-sessions/:id` returned `intervalSeconds: "5"`

### 6. Agentic models now inject the reference chunked-write protocol instead of a CRS-only placeholder prompt

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/common/constants.go`

`src/services/relay/kiroPayloadBuilder.js`
- Replaced the short CRS-only agentic prompt with the full reference `KiroAgenticSystemPrompt`
- This restores the mandatory chunked-write guidance that the reference project uses to mitigate large-write timeouts
- The prior one-line placeholder was a real protocol-level drift and is now removed

### 7. Payload timestamp formatting and system-prompt concatenation now follow the reference translator shape

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_request.go`

`src/services/relay/kiroPayloadBuilder.js`
- Timestamp context now formats as local time in the reference style:
  - `YYYY-MM-DD HH:MM:SS TZ`
- `buildSystemPrompt(...)` now follows the reference concatenation order instead of generic `join("\n\n")` assembly
- This matters because the reference translator uses different separators for:
  - timestamp -> user system text
  - agentic protocol injection
  - tool-choice hints
  - thinking-tag prepends

### 8. Stream translation now suppresses truncated tool_use payloads instead of forwarding fake empty `{}` inputs

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/truncation_detector.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`

`src/services/relay/kiroEventStreamParser.js`
- Added reference-style truncated JSON detection for malformed `toolUseEvent` input buffers
- Added required-field suppression for the known write/edit command families that the reference marks as truncation-sensitive
- CRS now drops clearly truncated tool payloads rather than emitting a Claude `tool_use` block with `input: {}`
- This aligns with the reference executor behavior, which skips truncated tools on the stream path instead of sending fake marker calls downstream

### 9. Non-stream thinking blocks now include the reference Claude signature field

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_response.go`

`src/services/relay/kiroRelayService.js`
- Non-stream `thinking` blocks now carry the same SHA-256/base64 `signature` field that the reference translator generates
- Before this change, CRS returned `thinking` blocks without signatures in JSON responses
- Streaming behavior remains unchanged; this fix is specifically for the non-stream Claude-style response body

### 10. Public non-stream Claude responses now expose token-only usage fields, matching the reference contract

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_response.go`

`src/services/relay/kiroRelayService.js`
- Public JSON responses from `/kiro/api/v1/messages` now expose only:
  - `usage.input_tokens`
  - `usage.output_tokens`
- CRS no longer leaks zero-valued `cache_creation_input_tokens` / `cache_read_input_tokens` in the public non-stream response body
- Internal accounting still retains the richer normalized usage data for audit/billing paths

### 11. Stream/non-stream parser now deduplicates repeated `toolUseEvent` IDs like the reference translator

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_tools.go`

`src/services/relay/kiroEventStreamParser.js`
- Added `processedToolUseIds` state so repeated `toolUseEvent` frames with the same `toolUseId` are ignored after first completion
- This closes a real parity gap where CRS could previously emit the same `tool_use` block multiple times if upstream repeated the same tool event

### 12. Non-stream parser now extracts embedded `[Called ... with args: {...}]` tool calls from assistant text

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_tools.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`

`src/services/relay/kiroEventStreamParser.js`
- Added reference-style embedded tool-call extraction on the summary/finalization path
- Consecutive text blocks are coalesced, embedded tool markers are stripped from visible text, and corresponding Claude `tool_use` blocks are materialized
- Added minimal JSON repair for embedded tool-call arguments to align with the reference parser’s tolerance for minor JSON formatting damage

### 13. Tool-use deduplication now also removes content-duplicates with different IDs

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_tools.go`

`src/services/relay/kiroEventStreamParser.js`
- Finalized tool-use blocks are now deduplicated both by:
  - `toolUseId`
  - `name + input`
- This closes the remaining gap after ID-dedup: CRS no longer forwards duplicate tool calls that arrive with different IDs but identical payloads

### 14. Non-stream Claude `message.id` now uses the reference-style UUID fragment shape

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_response.go`

`src/services/relay/kiroRelayService.js`
- Public non-stream response IDs now use `msg_` + UUID-fragment style instead of `msg_` + timestamp
- This brings the non-stream response envelope closer to the reference and to the rest of the Claude-compatible relay surface

### 15. Streaming responses now emit reference-style `ping` usage updates for long outputs

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go`

`src/services/relay/kiroRelayService.js`
- Streaming SSE now emits `event: ping` / `type: ping` usage updates when the observed output token count grows enough to justify a real-time update
- The payload shape now matches the reference contract:
  - `usage.input_tokens`
  - `usage.output_tokens`
  - `usage.total_tokens`
  - `usage.estimated`
- This closes a live client-observable gap where CRS previously emitted only `message_start` and final `message_delta`, with no mid-stream usage updates
- Follow-up parity fix: parser state now pre-seeds tokenizer-backed `input_tokens` from the request body, so `ping` updates can be emitted even before any upstream metadata/usage frame arrives

### 16. Streaming assistant `toolUses` now suppress duplicate IDs before writing SSE blocks

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`

`src/services/relay/kiroEventStreamParser.js`
- Added streaming-state duplicate suppression for assistant `toolUses` with already-seen `toolUseId`
- This matters because post-hoc summary dedup is too late once duplicate `tool_use` blocks have already been written to the client stream

### 17. Streaming `message_start.message.id` now matches the reference UUID-fragment shape

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go`

`src/services/relay/kiroEventStreamParser.js`
- `message_start.message.id` now uses `msg_` + the first 24 chars of a standard UUID string, preserving dashes like the reference implementation
- This aligns the streaming envelope with both the reference and the non-stream response shape

### 18. `count_tokens` now returns the reference minimal contract

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`

`src/services/relay/kiroRelayService.js`
- `/kiro/api/v1/messages/count_tokens` now returns only:
  - `count`
- CRS no longer exposes the extra `approximate: true` field on this endpoint
- The tokenizer-backed local counting behavior remains unchanged; only the public response shape was tightened to match the reference

### 19. Streaming EOF now flushes incomplete `toolUseEvent` input through repaired JSON

Reference re-checked:
- `/home/zbl/kiro/cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `/home/zbl/kiro/cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_tools.go`

`src/services/relay/kiroEventStreamParser.js`
- `normalizeToolInput(...)` now falls back to repaired JSON parsing instead of collapsing malformed-but-repairable tool input to `{}` immediately
- This lets the final stream-summary/EOF flush path emit a usable Claude `tool_use` block when Kiro ends the stream before a `stop: true` tool event arrives
- It specifically closes the gap where partial inputs like `{"file_path":"..."` were previously lost instead of being repaired and forwarded

## Test evidence

Focused red-green verification:
- `npm test -- --runInBand tests/kiroAuthSessionService.test.js --testNamePattern='Builder ID device-code session|Builder ID device-code session without attempting profile discovery'`
  - result: pass

Broader auth/session verification:
- `npm test -- --runInBand tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js`
  - result: `2/2` suites passed, `38/38` tests passed

OIDC parity verification:
- `npm test -- --runInBand tests/kiroOidcClient.test.js tests/kiroAccountService.test.js`
  - result: pass

Payload parity verification:
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js --testNamePattern='injects the reference chunked-write protocol for agentic models'`
  - result: pass
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js --testNamePattern='formats the injected timestamp like the reference translator'`
  - result: pass

Response/stream truncation parity verification:
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js --testNamePattern='suppresses truncated tool payloads'`
  - result: pass

Non-stream thinking-signature parity verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='returns reference-style thinking signatures in non-stream responses'`
  - result: pass

Public usage-contract parity verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='forwards non-stream requests to Kiro upstream and records usage details|returns reference-style thinking signatures in non-stream responses'`
  - result: pass

Repeated tool-use dedupe verification:
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js --testNamePattern='deduplicates repeated toolUseEvent ids'`
  - result: pass

Embedded tool-call extraction verification:
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js --testNamePattern='extracts embedded tool calls from assistant text'`
  - result: pass

Content-duplicate tool-use verification:
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js --testNamePattern='deduplicates tool uses with different ids but identical name and input'`
  - result: pass

Streaming ping verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='emits streaming ping usage updates for long responses'`
  - result: pass
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='can emit streaming ping usage updates before any upstream metadata frame arrives'`
  - result: pass

Streaming duplicate assistant-tool verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='suppresses duplicate assistant tool_use ids during streaming'`
  - result: pass

`count_tokens` contract verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='returns reference-style count_tokens response'`
  - result: pass

EOF tool-use flush verification:
- `npm test -- --runInBand tests/kiroRelayService.test.js --testNamePattern='flushes incomplete toolUseEvent input at EOF using repaired JSON'`
  - result: pass

Broader backend regression verification after the OIDC parity follow-up:
- `npm test -- --runInBand tests/kiroOidcClient.test.js tests/kiroAuthSessionService.test.js tests/kiroAccountsRoute.test.js tests/kiroAccountService.test.js`
  - result: `4/4` suites passed, `112/112` tests passed

Broader relay regression verification after the payload/parser parity follow-up:
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js`
  - result: `2/2` suites passed, `55/55` tests passed
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result: `2/2` suites passed, `34/34` tests passed
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result: `3/3` suites passed, `63/63` tests passed
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result after the latest parser parity follow-up: `2/2` suites passed, `37/37` tests passed
- `npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result after the latest contract/parity follow-up: `3/3` suites passed, `68/68` tests passed
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result after the latest streaming-parity follow-up: `2/2` suites passed, `40/40` tests passed
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result after the latest ping/input-token follow-up: `2/2` suites passed, `41/41` tests passed
- `npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js`
  - result after the latest EOF/tool-use follow-up: `2/2` suites passed, `42/42` tests passed

Focused lint verification:
- `npx eslint src/services/account/kiroOidcClient.js src/services/account/kiroAccountService.js src/services/account/kiroAuthSessionService.js tests/kiroOidcClient.test.js tests/kiroAccountService.test.js tests/kiroAuthSessionService.test.js`
  - result: pass
- `npx eslint src/services/relay/kiroPayloadBuilder.js tests/kiroPayloadBuilder.test.js`
  - result: pass
- `npx eslint src/services/relay/kiroEventStreamParser.js tests/kiroEventStreamParser.test.js`
  - result: pass

Frontend build verification:
- `npm run build:web`
  - result: success
  - notes: build emitted pre-existing `no-console` warnings in unrelated admin SPA files, but no build errors

## Live verification on port 3011

A fresh `3011` process was started from the active worktree after the change.

Artifact directory:
- `artifacts/kiro-live/20260421-183306-oidc-parity-success`

### What was verified live

- Admin login still works on `3011`
- Builder ID device-code session creation now succeeds live via the native CRS admin route:
  - `POST /admin/kiro-accounts/login-sessions`
  - payload: `{"method":"builder_id","mode":"device_code","name":"Builder Device Live Smoke 2","accountType":"shared","region":"us-east-1"}`
  - observed result: HTTP `200` in ~`1.58s`
- Builder ID device-code status polling now succeeds live via the native CRS admin route:
  - `GET /admin/kiro-accounts/login-sessions/:sessionId`
  - observed result: HTTP `200` in ~`1.25s`
  - `lastPollStatus=authorization_pending`
  - `intervalSeconds=5` remained numeric after reload
- The current live session proves the CRS-managed device-code polling loop is usable without loopback callback dependence for the normal Builder ID admin path

### Notes on the earlier timeout

The earlier `500 timeout of 30000ms exceeded` against `https://oidc.us-east-1.amazonaws.com/client/register` was **not reproducible** on the current active worktree after re-running the same live admin path.

Because the same route now succeeds repeatedly in ~1.5s, the timeout should currently be treated as an intermittent environment/upstream event rather than as an unresolved deterministic CRS bug.

## Practical status

- Code-path parity for the admin/web Builder ID login shape is improved and test-backed.
- The normal admin flow no longer defaults to localhost-loopback dependency.
- Live session creation + polling proof on `3011` is now complete for the Builder ID device-code path.
- Full human authorization completion was not re-run in this pass, but the user had already manually validated successful login completion earlier in the session.
- Callback-based auth-code completion is still preserved in CRS for compatibility and manual recovery, but it is no longer the intended default admin path.

## Follow-up parity spot checks completed after the auth fix

- Public Kiro model-set parity:
  - reference `GetKiroModels()` count: `23`
  - CRS `buildModelObjects()` count: `23`
  - set diff result: no missing IDs, no extra IDs
- Explicit reference alias/runtime mapping parity:
  - checked `44` explicit entries from `internal/runtime/executor/kiro_executor.go`
  - CRS `resolveModelDescriptor()` matched every expected `runtimeId`
- Agentic request-prompt parity:
  - CRS now injects the full reference chunked-write protocol instead of a shortened CRS-only instruction
- Stream truncation parity:
  - CRS now suppresses malformed/truncated tool payloads rather than fabricating empty tool inputs for downstream Claude clients
- Non-stream thinking-block parity:
  - CRS now includes reference-compatible `signature` values on Claude thinking blocks
- Public usage parity:
  - CRS non-stream Claude responses now expose token-only usage fields like the reference translator
- Tool-event parity:
  - CRS now deduplicates repeated `toolUseEvent` IDs
  - CRS now extracts embedded `[Called ... with args: {...}]` tool calls from assistant text on the non-stream parser path
  - CRS now also deduplicates content-identical tool uses that arrive with different IDs
- Envelope parity:
  - CRS non-stream `message.id` now follows the reference-style UUID-fragment shape instead of a timestamp
- Streaming envelope parity:
  - CRS now emits reference-style mid-stream `ping` usage updates
  - CRS now suppresses duplicate assistant `tool_use` IDs before they hit the client stream
  - CRS streaming `message_start.message.id` now preserves the reference UUID-fragment shape
- Count-tokens parity:
  - CRS now returns the reference minimal `{"count": ...}` payload shape
