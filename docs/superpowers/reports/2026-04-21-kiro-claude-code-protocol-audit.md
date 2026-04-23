# Kiro Claude Code Protocol Audit - 2026-04-21

## Scope

This audit tracks the remaining Claude-compatible protocol gaps between native CRS Kiro
and the reference implementation in `cliproxyapiplus`, with live validation against the
local CRS stack on `http://127.0.0.1:3011/kiro/api`.

Reference files re-checked in this slice:

- `cliproxyapiplus/internal/runtime/executor/kiro_executor.go`
- `cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go`

## Fixed In This Session

### 1. Ordinary `tool_use` now streams `input_json_delta`

Reference:

- `cliproxyapiplus/internal/runtime/executor/kiro_executor.go:3140`
- `cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go:78`

Native CRS now mirrors the reference `content_block_start -> input_json_delta -> content_block_stop`
shape for ordinary `tool_use` blocks instead of embedding final tool input only in the start event.

### 2. `message_start` and `message_delta` envelopes now match the reference shape

Reference:

- `cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go:13`
- `cliproxyapiplus/internal/translator/kiro/claude/kiro_claude_stream.go:112`

Native CRS now includes the fields strict Claude clients expect:

- `message_start.message.id`
- `message_start.message.model`
- `message_start.message.stop_reason`
- `message_start.message.stop_sequence`
- `message_start.message.usage.input_tokens`
- `message_start.message.usage.output_tokens`
- `message_delta.delta.stop_sequence`
- `message_delta.usage.input_tokens`
- `message_delta.usage.output_tokens`

### 3. Streaming text continuity now stays on one content block

Native CRS previously fragmented consecutive text chunks into repeated start/stop pairs.
It now keeps consecutive text deltas on the same block, matching the reference streaming pattern.

### 4. Public input-token accounting no longer explodes on context percentage

Reference Kiro runtime sometimes derives input usage from `contextUsagePercentage * 200000`.
That can produce absurd public token counts for Claude-compatible clients when upstream does
not return real token usage.

CRS now deliberately prefers tokenizer-backed request counts for public-facing token accounting
when the original request body is available. The raw `contextUsagePercentage` is still preserved
inside audit metadata.

### 5. `<thinking>...</thinking>` from `assistantResponseEvent` is no longer leaked as visible text

Reference logic in `kiro_executor.go` parses Kiro's `<thinking>` tags and emits Claude-compatible
`thinking` / `thinking_delta` blocks.

Native CRS previously passed those tags through as plain `text_delta`, which caused Claude Code to
see hidden reasoning as normal assistant text. That was a real protocol mismatch.

Native CRS now converts tag-based thinking content into Claude-compatible thinking blocks during both:

- summary parsing
- live streaming relay

## TDD Coverage Added

Updated tests:

- `tests/kiroEventStreamParser.test.js`
- `tests/kiroRelayService.test.js`

New assertions added in this slice:

- assistantResponseEvent thinking tags are parsed into `thinking` blocks instead of visible text
- streamed thinking tags become `thinking_delta` events before `tool_use`
- no literal `<thinking>` / `</thinking>` tag leakage remains in streamed text deltas

Focused verification command:

```bash
npm test -- --runInBand tests/kiroEventStreamParser.test.js tests/kiroRelayService.test.js
```

Result:

- `32/32` tests passed

Broader Kiro regression command:

```bash
npm test -- --runInBand tests/kiro*.test.js tests/*Kiro*.test.js
```

Result:

- `20/20` suites passed
- `242/242` tests passed

## Live Claude Code Verification

### Reproduction command

Validated with local Claude Code using:

- `HOME=/tmp/cc-empty-home`
- `ANTHROPIC_BASE_URL=http://127.0.0.1:3011/kiro/api`
- local CRS Kiro API key
- clean temp workdir containing only `./package.json`

Artifacts:

- pre-restart stale-process run: `/tmp/claude-read.after-thinking.stream`
- post-restart live run: `/tmp/claude-read.after-restart.stream`
- post-restart debug log: `/tmp/claude-read.after-restart.debug`

### Important finding during verification

The first live rerun still leaked `<thinking>` tags because port `3011` was serving an older Node
process. After restarting the local CRS service from the active worktree, the new behavior appeared
immediately in live traffic.

### Post-restart evidence

In `/tmp/claude-read.after-restart.stream`:

- first assistant turn now starts with `content_block_start` of type `thinking`
- `thinking_delta` count is `13`
- text-tag leakage count is `0`
- ordinary `Read` tool use still carries `input_json_delta` with `file_path`
- final turn completes successfully with `stop_reason = end_turn`

Observed live result:

```text
Based on the file contents from the earlier read:

```json
{"packageName": "kiro-live-read-test", "version": "9.8.7"}
```
```

Observed live aggregate usage:

- `input_tokens: 12484`
- `output_tokens: 73`
- `cache_*_input_tokens: 0`

### Interpretation

The original protocol blocker is closed:

- Claude Code now receives proper tool arguments
- hidden reasoning is no longer leaked as visible assistant text
- the live task completes instead of collapsing into `I can't discuss that.`

There is still non-perfect prompt obedience from the model itself:

- Claude Code performed a second `Read`
- final answer included explanatory prose plus fenced JSON instead of a bare JSON object

That remaining behavior no longer looks like the earlier protocol breakage. It is currently better
explained as model behavior rather than a hard Claude-compatibility failure.

## API Smoke Evidence

Full API smoke script:

```bash
CRS_KIRO_API_KEY='<redacted>' ./scripts/kiro-live-smoke.sh
```

Artifacts:

- `artifacts/kiro-live/20260421-153421`

Key results:

### `/v1/models`

- returned `23` public Kiro models
- first id: `kiro-auto`
- last id: `kiro-gpt-3-5-turbo`

### `/v1/messages/count_tokens`

Request:

- single short user message

Result:

- `{"count":5,"approximate":true}`

### Non-stream `/v1/messages`

Prompt asked for the single word `parity`.

Result:

- response text: `parity`

### Stream `/v1/messages`

Prompt asked to stream `parity`.

Result SSE contained:

- `message_start`
- one text content block with two deltas: `p` and `arity`
- `message_delta`
- `message_stop`

### Conversation replay / continuation behavior

Conversation-only follow-up using the same stored `conversationId` returned:

- `ALBATROSS`

History-replay follow-up also returned:

- `ALBATROSS`

Fake continuation probe returned:

- HTTP `400`
- `{"message":"Improperly formed request."}`

Interpretation:

- CRS-managed conversation replay is working for the smoke scenario
- fake upstream continuation ids are rejected by Kiro as expected
- explicit upstream `responseConversationState` was still `null` in these live smoke records, so
  deeper parity around upstream-native continuation ids is not yet evidenced by this run

## Admin / Observability Evidence

Admin evidence script:

```bash
ARTIFACT_DIR='artifacts/kiro-live/20260421-153421/admin' \
CRS_ADMIN_USERNAME='kiro_admin' \
CRS_ADMIN_PASSWORD='KiroNative!2026' \
./scripts/kiro-admin-evidence.sh
```

Artifacts:

- `artifacts/kiro-live/20260421-153421/admin`

### Usage stats are no longer zero

`usage_stats.json` shows non-zero live values for the active Kiro account, including:

- daily requests: `112`
- daily input tokens: `9419419`
- daily output tokens: `888`

### Usage records capture live Claude Code traffic

Request-detail listing includes Claude Code live records such as:

- `el3126yd6ps` → stream `true`, model `claude-sonnet-4.6`, input `4037`, output `42`
- `4p56yv6kmyr` → stream `true`, model `claude-sonnet-4.6`, input `4174`, output `0`
- `qpfnni158wh` → stream `true`, model `claude-sonnet-4.6`, input `4273`, output `31`

### Request detail audit payload is populated

Example request detail (`el3126yd6ps`) includes:

- `providerAudit.targetEndpoint`
- `providerAudit.attemptCount`
- `providerAudit.usageSource`
- `providerAudit.metering`
- `providerAudit.requestConversationState`
- `providerAudit.contextUsagePercentage`
- `providerAudit.requestedModel`
- `providerAudit.exposedModel`
- `providerAudit.effectiveModel`

### Quota endpoint is populated

`quota.json` returned a live Kiro quota snapshot including:

- subscription title: `KIRO PRO`
- total limit: `1000`
- current usage: `356.92`
- remaining quota: `643.08`
- exhausted: `false`

## Current Assessment

### Closed blockers

- Claude Code `tool_use` argument transport is fixed
- thinking-tag leakage is fixed
- public token inflation from raw context percentage is fixed
- streaming / non-streaming / model-list / count_tokens smoke paths all work
- live usage rows and request-detail audit fields are populated with non-zero values

### Remaining parity work

1. Re-check whether any remaining reference-only nuances exist around official reasoning events
   vs. tag-based thinking, especially mixed cases.
2. Audit whether upstream-native `responseConversationState` / continuation ids can be surfaced on
   more request shapes, or whether CRS should continue to rely primarily on stored conversation replay.
3. Decide whether final public usage should remain `usageSource = local_estimate` when upstream does
   not supply real token usage, or whether output-side tokenizer counting should replace the current
   text-length fallback for even tighter accounting.
4. Continue header/payload parity review against the reference executor for any subtle runtime fields
   that do not yet show up in the smoke scenarios.

## Late 2026-04-21 Follow-Up: Request-Detail Failure Closure And Translator Parity

Additional closure work completed after the earlier audit pass:

### Failure request-details are now persisted

Root cause from the earlier live audit:

- `request_failed` audit events existed for Kiro failures
- but standalone request-detail records were only created on the success-side `recordUsageWithDetails(...)` path
- result: `/admin/request-details/<failed-request-id>` returned 404 for failed Kiro requests

This is now fixed by capturing failed Kiro request details directly inside relay failure paths.

Code paths updated:

- `src/services/relay/kiroRelayService.js`
  - `handleExecutionFailure(...)`
  - `handleUpstreamFailure(...)`
  - streaming failure branches in `handleStreamingSuccess(...)`
  - streaming failure branches in `handleStreamingWebSearch(...)`

Regression coverage added/updated:

- `tests/kiroRelayService.test.js`
- `tests/kiroRequestDetailsIntegration.test.js`

Fresh verification evidence:

```bash
npx eslint src/services/relay/kiroPayloadBuilder.js src/services/relay/kiroRelayService.js tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js
npm test -- --runInBand tests/kiroPayloadBuilder.test.js tests/kiroRelayService.test.js tests/kiroEventStreamParser.test.js tests/kiroRequestDetailsIntegration.test.js
npm test -- --runInBand tests/kiro*.test.js tests/*Kiro*.test.js
```

Observed results:

- focused suites: `62/62` passed
- broad Kiro suites: `20/20` suites, `245/245` tests passed

### Live failure evidence

After restarting CRS on port `3011`, I ran:

```bash
CRS_KIRO_API_KEY='***' ./scripts/kiro-live-smoke.sh
ARTIFACT_DIR='artifacts/kiro-live/20260421-155919/admin' \
CRS_ADMIN_USERNAME='kiro_admin' \
CRS_ADMIN_PASSWORD='***' \
./scripts/kiro-admin-evidence.sh
```

Artifacts:

- `artifacts/kiro-live/20260421-155919`
- `artifacts/kiro-live/20260421-155919/admin`

Observed live results:

- `messages_fake_continuation_response.json.status = 400`
- fake continuation body returned `Improperly formed request.`
- latest failed Kiro request detail now resolves successfully:
  - request id: `zdgb2gleqzi`
  - detail endpoint: `/admin/request-details/zdgb2gleqzi`
- the persisted failed request detail includes:
  - `statusCode: 400`
  - `model: claude-sonnet-4.5`
  - zero token/cost accounting
  - `providerAudit.requestConversationState`
  - `providerAudit.requestedModel`
  - `providerAudit.exposedModel`
  - `providerAudit.effectiveModel`
  - `providerAudit.failureStatusCode`
  - `providerAudit.failureMessage`

This closes the earlier admin-observability gap.

### Additional translator parity fixes completed

While comparing `src/services/relay/kiroPayloadBuilder.js` against the reference translator
(`internal/translator/kiro/claude/kiro_claude_request.go`), the following real parity deltas were
found and fixed:

1. tool-result fallback content now matches reference semantics:
   - from: `Continue with the available context.`
   - to: `Tool results provided.`
2. overlong MCP tool names now follow reference shortening behavior:
   - preserve `mcp__` prefix and final tool segment where possible
   - truncate to 64 chars only after that reduction
3. multiple `text` blocks within a single message are concatenated without synthetic newlines,
   matching the reference translator
4. missing tool `input_schema` now defaults to:
   - `{ "type": "object", "properties": {} }`

These translator parity fixes are covered in `tests/kiroPayloadBuilder.test.js` and included in the
fresh test counts above.

### Post-parity Claude Code live check

Fresh Claude Code run on the latest CRS process:

```bash
HOME='/tmp/cc-empty-home' \
ANTHROPIC_BASE_URL='http://127.0.0.1:3011/kiro/api' \
ANTHROPIC_API_KEY='***' \
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
ENABLE_TOOL_SEARCH=0 \
timeout 90s node .../claude-code/cli.js ...
```

Artifacts:

- `/tmp/claude-kiro-post-parity.stream`
- `/tmp/claude-kiro-post-parity.debug`

Observed behavior:

- Claude Code completed successfully against the latest CRS build
- exactly one `Read` tool use was emitted in the stream
- no literal `<thinking>` / `</thinking>` tag leaks appeared
- streamed thinking blocks and `input_json_delta` were preserved correctly
- final answer still came back wrapped in a fenced JSON block instead of a bare object

Interpretation:

- protocol transport is working for this Claude Code tool-use path
- the remaining output-shape imperfection looks model-behavioral / instruction-following, not like a relay protocol break
