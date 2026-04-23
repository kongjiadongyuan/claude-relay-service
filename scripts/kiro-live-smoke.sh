#!/usr/bin/env bash
set -euo pipefail

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing required command: $1" >&2
    exit 1
  fi
}

request_status_ok() {
  local status="$1"
  [[ "$status" =~ ^2[0-9][0-9]$ ]]
}

run_get() {
  local url="$1"
  local output_file="$2"
  local status

  status="$(
    curl -sS -o "$output_file" -w '%{http_code}' -H "x-api-key: ${API_KEY}" "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"

  if ! request_status_ok "$status"; then
    echo "GET ${url} failed with status ${status}" >&2
    cat "$output_file" >&2
    exit 1
  fi
}

run_post() {
  local url="$1"
  local request_file="$2"
  local output_file="$3"
  local status

  status="$(
    curl -sS \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "x-api-key: ${API_KEY}" \
      -H 'content-type: application/json' \
      --data @"$request_file" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"

  if ! request_status_ok "$status"; then
    echo "POST ${url} failed with status ${status}" >&2
    cat "$output_file" >&2
    exit 1
  fi
}

run_post_probe() {
  local url="$1"
  local request_file="$2"
  local output_file="$3"
  local status

  status="$(
    curl -sS \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "x-api-key: ${API_KEY}" \
      -H 'content-type: application/json' \
      --data @"$request_file" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"
}

run_stream_post() {
  local url="$1"
  local request_file="$2"
  local output_file="$3"
  local status

  status="$(
    curl -sS -N \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "x-api-key: ${API_KEY}" \
      -H 'content-type: application/json' \
      --data @"$request_file" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"

  if ! request_status_ok "$status"; then
    echo "stream POST ${url} failed with status ${status}" >&2
    cat "$output_file" >&2
    exit 1
  fi
}

require_cmd curl
require_cmd jq

BASE_URL="${CRS_BASE_URL:-http://127.0.0.1:3011}"
KIRO_URL="${KIRO_URL:-${BASE_URL}/kiro/api}"
API_KEY="${CRS_KIRO_API_KEY:?set CRS_KIRO_API_KEY}"
ARTIFACT_DIR="${ARTIFACT_DIR:-artifacts/kiro-live/$(date +%Y%m%d-%H%M%S)}"
CONTINUATION_CONVERSATION_ID="conv_live_smoke_$(date +%s)"
CONTINUATION_MEMORY_WORD="ALBATROSS"

mkdir -p "$ARTIFACT_DIR"
printf '%s\n' "$ARTIFACT_DIR" >"${ARTIFACT_DIR}/artifact_dir.txt"

run_get "${KIRO_URL}/v1/models" "${ARTIFACT_DIR}/models.json"

cat >"${ARTIFACT_DIR}/count_tokens_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","messages":[{"role":"user","content":[{"type":"text","text":"count these tokens"}]}]}
JSON
run_post \
  "${KIRO_URL}/v1/messages/count_tokens" \
  "${ARTIFACT_DIR}/count_tokens_request.json" \
  "${ARTIFACT_DIR}/count_tokens.json"

cat >"${ARTIFACT_DIR}/messages_non_stream_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Reply with the single word parity."}]}]}
JSON
run_post \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/messages_non_stream_request.json" \
  "${ARTIFACT_DIR}/messages_non_stream_response.json"

cat >"${ARTIFACT_DIR}/messages_stream_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","stream":true,"max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Stream the word parity and then stop."}]}]}
JSON
run_stream_post \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/messages_stream_request.json" \
  "${ARTIFACT_DIR}/messages_stream_response.txt"

cat >"${ARTIFACT_DIR}/continuation_turn1_request.json" <<JSON
{"model":"kiro-claude-sonnet-4-5","max_tokens":64,"messages":[{"role":"user","additional_kwargs":{"conversationId":"${CONTINUATION_CONVERSATION_ID}"},"content":[{"type":"text","text":"Remember the word ${CONTINUATION_MEMORY_WORD}. Reply with exactly: stored"}]}]}
JSON
run_post \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/continuation_turn1_request.json" \
  "${ARTIFACT_DIR}/continuation_turn1_response.json"

continuation_turn1_text="$(
  jq -r '[.content[]?.text] | join("")' "${ARTIFACT_DIR}/continuation_turn1_response.json"
)"
if [[ -z "${continuation_turn1_text}" || "${continuation_turn1_text}" == "null" ]]; then
  continuation_turn1_text="stored"
fi

cat >"${ARTIFACT_DIR}/messages_conversation_only_request.json" <<JSON
{"model":"kiro-claude-sonnet-4-5","max_tokens":64,"messages":[{"role":"user","additional_kwargs":{"conversationId":"${CONTINUATION_CONVERSATION_ID}"},"content":[{"type":"text","text":"What word did I ask you to remember? Reply with exactly one word."}]}]}
JSON
run_post_probe \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/messages_conversation_only_request.json" \
  "${ARTIFACT_DIR}/messages_conversation_only_response.json"

cat >"${ARTIFACT_DIR}/messages_history_replay_request.json" <<JSON
{"model":"kiro-claude-sonnet-4-5","max_tokens":64,"messages":[{"role":"user","additional_kwargs":{"conversationId":"${CONTINUATION_CONVERSATION_ID}"},"content":[{"type":"text","text":"Remember the word ${CONTINUATION_MEMORY_WORD}. Reply with exactly: stored"}]},{"role":"assistant","content":[{"type":"text","text":"${continuation_turn1_text}"}]},{"role":"user","additional_kwargs":{"conversationId":"${CONTINUATION_CONVERSATION_ID}"},"content":[{"type":"text","text":"What word did I ask you to remember? Reply with exactly one word."}]}]}
JSON
run_post \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/messages_history_replay_request.json" \
  "${ARTIFACT_DIR}/messages_history_replay_response.json"

cat >"${ARTIFACT_DIR}/messages_fake_continuation_request.json" <<JSON
{"model":"kiro-claude-sonnet-4-5","max_tokens":64,"messages":[{"role":"user","additional_kwargs":{"conversationId":"${CONTINUATION_CONVERSATION_ID}","continuationId":"fake_cont_live_1"},"content":[{"type":"text","text":"What word did I ask you to remember? Reply with exactly one word."}]}]}
JSON
run_post_probe \
  "${KIRO_URL}/v1/messages" \
  "${ARTIFACT_DIR}/messages_fake_continuation_request.json" \
  "${ARTIFACT_DIR}/messages_fake_continuation_response.json"

jq -n \
  --arg artifactDir "$ARTIFACT_DIR" \
  --arg baseUrl "$BASE_URL" \
  --arg kiroUrl "$KIRO_URL" \
  --arg continuationConversationId "$CONTINUATION_CONVERSATION_ID" \
  '{
    artifactDir: $artifactDir,
    baseUrl: $baseUrl,
    kiroUrl: $kiroUrl,
    continuationConversationId: $continuationConversationId,
    files: {
      models: "models.json",
      countTokens: "count_tokens.json",
      nonStream: "messages_non_stream_response.json",
      stream: "messages_stream_response.txt",
      continuationTurn1: "continuation_turn1_response.json",
      conversationOnly: "messages_conversation_only_response.json",
      historyReplay: "messages_history_replay_response.json",
      fakeContinuation: "messages_fake_continuation_response.json"
    }
  }' >"${ARTIFACT_DIR}/summary.json"

fake_continuation_status="$(cat "${ARTIFACT_DIR}/messages_fake_continuation_response.json.status")"
if ! request_status_ok "${fake_continuation_status}"; then
  printf 'FAKE_CONTINUATION_STATUS=%s\n' "${fake_continuation_status}" \
    >"${ARTIFACT_DIR}/fake_continuation_probe.txt"
fi

printf 'ARTIFACT_DIR=%s\n' "$ARTIFACT_DIR"
