# Kiro Live Smoke And Metrics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a repeatable live CRS+Kiro smoke run on port `3011`, prove usage is non-zero under real traffic, verify request-detail/provider-audit payloads, and determine whether hit-rate or extra upstream token metrics are actually available.

**Architecture:** Keep live validation outside the request path itself: add tiny repeatable scripts that exercise `/kiro/api`, then read the existing admin APIs (`/admin/request-details`, `/admin/usage-stats`, `/admin/kiro-accounts/:id/quota`, `/admin/kiro-accounts/:id/audit-events`) for evidence. Any missing metric must be resolved by inspecting the live artifacts first, not by inventing a UI field.

**Tech Stack:** Bash, curl, jq, Node.js runtime already present in CRS, existing admin APIs, live Kiro account and CRS key

---

## File Structure Map

### Files to create
- `scripts/kiro-live-smoke.sh` - end-to-end live smoke harness for models, count-tokens, non-stream, stream, and multi-turn continuation.
- `scripts/kiro-admin-evidence.sh` - fetch usage/request-detail/quota/audit evidence for the latest Kiro traffic.
- `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md` - evidence report with outputs, blockers, and metric availability notes.

### Files to modify only if evidence proves a product gap
- `src/services/relay/kiroEventStreamParser.js`
- `src/services/relay/kiroRelayService.js`
- `src/services/requestDetailService.js`
- `web/admin-spa/src/components/admin/RequestDetailModal.vue`

## Task 1: Create a repeatable live smoke harness

**Files:**
- Create: `scripts/kiro-live-smoke.sh`

- [x] **Step 1: Write the smoke harness with explicit environment contracts**

```bash
#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${CRS_BASE_URL:-http://127.0.0.1:3011}"
KIRO_URL="${KIRO_URL:-${BASE_URL}/kiro/api}"
API_KEY="${CRS_KIRO_API_KEY:?set CRS_KIRO_API_KEY}"
ARTIFACT_DIR="${ARTIFACT_DIR:-artifacts/kiro-live/$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$ARTIFACT_DIR"

auth_header=(-H "x-api-key: ${API_KEY}" -H 'content-type: application/json')

curl -sS "${KIRO_URL}/v1/models" -H "x-api-key: ${API_KEY}" | tee "$ARTIFACT_DIR/models.json"

cat <<'JSON' > "$ARTIFACT_DIR/count_tokens_request.json"
{"model":"kiro-claude-sonnet-4-5","messages":[{"role":"user","content":[{"type":"text","text":"count these tokens"}]}]}
JSON
curl -sS "${KIRO_URL}/v1/messages/count_tokens" "${auth_header[@]}" --data @"$ARTIFACT_DIR/count_tokens_request.json" | tee "$ARTIFACT_DIR/count_tokens.json"

cat <<'JSON' > "$ARTIFACT_DIR/messages_non_stream.json"
{"model":"kiro-claude-sonnet-4-5","max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Reply with the single word parity."}]}]}
JSON
curl -sS "${KIRO_URL}/v1/messages" "${auth_header[@]}" --data @"$ARTIFACT_DIR/messages_non_stream.json" | tee "$ARTIFACT_DIR/messages_non_stream_response.json"

cat <<'JSON' > "$ARTIFACT_DIR/messages_stream.json"
{"model":"kiro-claude-sonnet-4-5","stream":true,"max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Stream the word parity and then stop."}]}]}
JSON
curl -sS -N "${KIRO_URL}/v1/messages" "${auth_header[@]}" --data @"$ARTIFACT_DIR/messages_stream.json" | tee "$ARTIFACT_DIR/messages_stream_response.txt"

cat <<'JSON' > "$ARTIFACT_DIR/messages_multiturn.json"
{"model":"kiro-claude-sonnet-4-5","max_tokens":256,"messages":[{"role":"user","additional_kwargs":{"conversationId":"conv_live_1","continuationId":"cont_live_1"},"content":[{"type":"text","text":"First turn."}]},{"role":"assistant","content":[{"type":"text","text":"Acknowledged."}]},{"role":"user","additional_kwargs":{"conversationId":"conv_live_2","continuationId":"cont_live_2"},"content":[{"type":"text","text":"Second turn should win."}]}]}
JSON
curl -sS "${KIRO_URL}/v1/messages" "${auth_header[@]}" --data @"$ARTIFACT_DIR/messages_multiturn.json" | tee "$ARTIFACT_DIR/messages_multiturn_response.json"
```

- [x] **Step 2: Make the script executable and dry-run its shell syntax**

Run: `bash -n scripts/kiro-live-smoke.sh && chmod +x scripts/kiro-live-smoke.sh`

Expected: no output from `bash -n`.

## Task 2: Create an admin evidence collector for the live run

**Files:**
- Create: `scripts/kiro-admin-evidence.sh`

- [x] **Step 1: Write the evidence collector against the current admin endpoints**

```bash
#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${CRS_BASE_URL:-http://127.0.0.1:3011}"
ADMIN_TOKEN="${CRS_ADMIN_TOKEN:-}"
ACCOUNT_ID="${KIRO_ACCOUNT_ID:?set KIRO_ACCOUNT_ID}"
ARTIFACT_DIR="${ARTIFACT_DIR:?reuse ARTIFACT_DIR from smoke harness}"
mkdir -p "$ARTIFACT_DIR"

admin_header=(-H "Authorization: Bearer ${ADMIN_TOKEN}")

curl -sS "${BASE_URL}/admin/request-details?pageSize=100&sortOrder=desc" "${admin_header[@]}" | tee "$ARTIFACT_DIR/request_details.json"
curl -sS "${BASE_URL}/admin/accounts/${ACCOUNT_ID}/usage-records?platform=kiro&limit=20" "${admin_header[@]}" | tee "$ARTIFACT_DIR/usage_records.json"
curl -sS "${BASE_URL}/admin/accounts/${ACCOUNT_ID}/usage-stats?platform=kiro" "${admin_header[@]}" | tee "$ARTIFACT_DIR/usage_stats.json"
curl -sS "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/quota" "${admin_header[@]}" | tee "$ARTIFACT_DIR/quota.json"
curl -sS "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/audit-events?limit=20" "${admin_header[@]}" | tee "$ARTIFACT_DIR/audit_events.json"
```

- [x] **Step 2: Make the script executable and syntax-check it**

Run: `bash -n scripts/kiro-admin-evidence.sh && chmod +x scripts/kiro-admin-evidence.sh`

Expected: no output from `bash -n`.

## Task 3: Execute the live smoke on port 3011 and validate evidence

**Files:**
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`

- [x] **Step 1: Start CRS on port 3011 if it is not already running**

Run: `PORT=3011 npm start`

Expected: server boot log showing it is listening on `3011`.

- [x] **Step 2: Run the smoke harness and capture the artifact directory path**

Run: `CRS_BASE_URL=http://127.0.0.1:3011 CRS_KIRO_API_KEY=... ./scripts/kiro-live-smoke.sh`

Expected: artifact files for models, count-tokens, non-stream, stream, and the multi-turn continuation probe.

- [x] **Step 3: Run the admin evidence collector against the same artifact directory**

Run: `ARTIFACT_DIR=... CRS_BASE_URL=http://127.0.0.1:3011 CRS_ADMIN_TOKEN=... KIRO_ACCOUNT_ID=... ./scripts/kiro-admin-evidence.sh`

Expected: `request_details.json`, `usage_records.json`, `usage_stats.json`, `quota.json`, and `audit_events.json` appear under the artifact directory.

- [x] **Step 4: Verify usage is non-zero and provider audit fields are populated**

Run: `jq '.data // .records // .' "$ARTIFACT_DIR/usage_records.json" "$ARTIFACT_DIR/request_details.json" | sed -n '1,120p'`

Expected: at least one Kiro usage record with non-zero token counts and request-detail/provider-audit values including `requestedModel`, `effectiveModel`, `targetEndpoint`, and `attemptCount`.

## Task 4: Determine whether hit-rate or extra upstream metrics are real

**Files:**
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`
- Modify only if supported: `src/services/relay/kiroEventStreamParser.js`
- Modify only if supported: `src/services/relay/kiroRelayService.js`
- Modify only if supported: `web/admin-spa/src/components/admin/RequestDetailModal.vue`

- [x] **Step 1: Inspect the live artifacts for metric-bearing upstream fields before writing any code**

Run: `rg -n "hit|rate|metering|context|usage|cache|quota|remaining|percentage" "$ARTIFACT_DIR" -S`

Expected: either clear evidence of a real upstream field or no usable hit-rate signal.

- [x] **Step 2: Confirm no new metric wiring is justified because no real upstream hit-rate field exists**

```js
test('surfaces upstream-provided hit-rate metadata when the event stream includes it', () => {
  const summary = summarizeFrames([
    createEventStreamFrame('messageMetadataEvent', {
      messageMetadataEvent: { tokenUsage: { totalTokens: 10 }, hitRate: 0.5 }
    })
  ])

  expect(summary.metering).toEqual(expect.objectContaining({ hitRate: 0.5 }))
})
```

- [x] **Step 3: If no real upstream field exists, record the negative finding instead of fabricating UI**

```md
## Metric availability
- Hit-rate: not exposed by the live Kiro runtime responses inspected on 2026-04-19.
- Additional token metrics: existing token usage, provider-audit `metering.usage`, provider-audit `contextUsagePercentage`, and quota snapshot fields such as `currentUsage`, `remainingQuota`, and `percentage`.
```

- [x] **Step 4: Carry the live smoke harness and evidence report forward without committing yet**

```bash
# Verified locally and kept uncommitted so the next parity slice can continue in the existing dirty worktree.
```
