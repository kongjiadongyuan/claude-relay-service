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

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BASE_URL="${CRS_BASE_URL:-http://127.0.0.1:3011}"
ACCOUNT_ID="${KIRO_ACCOUNT_ID:?set KIRO_ACCOUNT_ID}"
ARTIFACT_DIR="${ARTIFACT_DIR:-${REPO_ROOT}/artifacts/kiro-live/$(date +%Y%m%d-%H%M%S)-matrix-${ACCOUNT_ID}}"

resolve_local_admin_credentials() {
  local init_file="${REPO_ROOT}/data/init.json"

  if [[ ! -f "${init_file}" ]]; then
    return 1
  fi

  jq -r '[.adminUsername, .adminPassword] | @tsv' "${init_file}"
}

resolve_admin_token() {
  if [[ -n "${CRS_ADMIN_TOKEN:-}" ]]; then
    printf '%s' "${CRS_ADMIN_TOKEN}"
    return
  fi

  local username="${CRS_ADMIN_USERNAME:-}"
  local password="${CRS_ADMIN_PASSWORD:-}"
  local local_credentials

  if [[ -z "${username}" || -z "${password}" ]]; then
    local_credentials="$(resolve_local_admin_credentials || true)"
    if [[ -n "${local_credentials}" ]]; then
      username="${local_credentials%%$'\t'*}"
      password="${local_credentials#*$'\t'}"
    fi
  fi

  if [[ -z "${username}" || -z "${password}" ]]; then
    echo "set CRS_ADMIN_TOKEN or CRS_ADMIN_USERNAME/CRS_ADMIN_PASSWORD, or provide data/init.json" >&2
    exit 1
  fi

  local payload
  local tmp_response
  local status
  local token

  payload="$(
    jq -nc \
      --arg username "${username}" \
      --arg password "${password}" \
      '{username: $username, password: $password}'
  )"
  tmp_response="$(mktemp)"

  status="$(
    curl -sS \
      -o "${tmp_response}" \
      -w '%{http_code}' \
      -H 'content-type: application/json' \
      --data "${payload}" \
      "${BASE_URL}/web/auth/login"
  )"

  if ! request_status_ok "$status"; then
    echo "admin login failed with status ${status}" >&2
    cat "${tmp_response}" >&2
    rm -f "${tmp_response}"
    exit 1
  fi

  token="$(jq -r '.token // empty' "${tmp_response}")"
  rm -f "${tmp_response}"

  if [[ -z "${token}" ]]; then
    echo "admin login succeeded without token" >&2
    exit 1
  fi

  printf '%s' "${token}"
}

admin_get() {
  local url="$1"
  local output_file="$2"
  local status

  status="$(
    curl -sS \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "Authorization: Bearer ${ADMIN_TOKEN}" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"

  if ! request_status_ok "$status"; then
    echo "GET ${url} failed with status ${status}" >&2
    cat "$output_file" >&2
    exit 1
  fi
}

admin_post_json() {
  local url="$1"
  local request_file="$2"
  local output_file="$3"
  local status

  status="$(
    curl -sS \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "Authorization: Bearer ${ADMIN_TOKEN}" \
      -H 'content-type: application/json' \
      --data @"${request_file}" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"
}

admin_post_stream() {
  local url="$1"
  local request_file="$2"
  local output_file="$3"
  local status

  status="$(
    curl -sS -N \
      -o "$output_file" \
      -w '%{http_code}' \
      -H "Authorization: Bearer ${ADMIN_TOKEN}" \
      -H 'content-type: application/json' \
      --data @"${request_file}" \
      "$url"
  )"
  printf '%s\n' "$status" >"${output_file}.status"
}

require_cmd curl
require_cmd jq

mkdir -p "${ARTIFACT_DIR}"
ADMIN_TOKEN="$(resolve_admin_token)"
export CRS_BASE_URL="${BASE_URL}"
export CRS_ADMIN_TOKEN="${ADMIN_TOKEN}"
export KIRO_ACCOUNT_ID="${ACCOUNT_ID}"

admin_get "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/test/models" "${ARTIFACT_DIR}/models.json"

cat >"${ARTIFACT_DIR}/count_tokens_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","messages":[{"role":"user","content":[{"type":"text","text":"count these tokens"}]}]}
JSON
admin_post_json \
  "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/test/count_tokens" \
  "${ARTIFACT_DIR}/count_tokens_request.json" \
  "${ARTIFACT_DIR}/count_tokens.json"

cat >"${ARTIFACT_DIR}/messages_non_stream_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Reply with the single word parity."}]}]}
JSON
admin_post_json \
  "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/test/messages" \
  "${ARTIFACT_DIR}/messages_non_stream_request.json" \
  "${ARTIFACT_DIR}/messages_non_stream_response.json"

cat >"${ARTIFACT_DIR}/messages_stream_request.json" <<'JSON'
{"model":"kiro-claude-sonnet-4-5","stream":true,"max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"Stream the word parity and then stop."}]}]}
JSON
admin_post_stream \
  "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/test/messages" \
  "${ARTIFACT_DIR}/messages_stream_request.json" \
  "${ARTIFACT_DIR}/messages_stream_response.txt"

"${SCRIPT_DIR}/kiro-admin-evidence.sh"

jq -c '
  [.data[]? | select(.eventType == "request_succeeded")][0] // {}
' "${ARTIFACT_DIR}/audit_events.json" >"${ARTIFACT_DIR}/latest_request_audit.json"

continuation_conversation_id="$(
  jq -r '.responseConversationState.conversationId // empty' \
    "${ARTIFACT_DIR}/latest_request_audit.json" 2>/dev/null || true
)"
continuation_id="$(
  jq -r '.responseConversationState.continuationId // empty' \
    "${ARTIFACT_DIR}/latest_request_audit.json" 2>/dev/null || true
)"

if [[ -n "${continuation_conversation_id}" && -n "${continuation_id}" ]]; then
  jq -nc \
    --arg conversationId "${continuation_conversation_id}" \
    --arg continuationId "${continuation_id}" \
    '{
      model: "kiro-claude-sonnet-4-5",
      max_tokens: 256,
      messages: [
        {
          role: "user",
          additional_kwargs: {
            conversationId: $conversationId,
            continuationId: $continuationId
          },
          content: [{ type: "text", text: "Continue with the single word resumed." }]
        }
      ]
    }' >"${ARTIFACT_DIR}/messages_continuation_request.json"

  admin_post_json \
    "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/test/messages" \
    "${ARTIFACT_DIR}/messages_continuation_request.json" \
    "${ARTIFACT_DIR}/messages_continuation_response.json"
else
  printf 'CONTINUATION_SKIPPED=missing_response_continuation_state\n' \
    >"${ARTIFACT_DIR}/messages_continuation_probe.txt"
fi

jq -n \
  --arg accountId "${ACCOUNT_ID}" \
  --arg artifactDir "${ARTIFACT_DIR}" \
  --arg modelsStatus "$(cat "${ARTIFACT_DIR}/models.json.status")" \
  --arg countTokensStatus "$(cat "${ARTIFACT_DIR}/count_tokens.json.status")" \
  --arg nonStreamStatus "$(cat "${ARTIFACT_DIR}/messages_non_stream_response.json.status")" \
  --arg streamStatus "$(cat "${ARTIFACT_DIR}/messages_stream_response.txt.status")" \
  --arg continuationStatus "$(
    if [[ -f "${ARTIFACT_DIR}/messages_continuation_response.json.status" ]]; then
      cat "${ARTIFACT_DIR}/messages_continuation_response.json.status"
    else
      printf 'skipped'
    fi
  )" \
  '{
    accountId: $accountId,
    artifactDir: $artifactDir,
    statuses: {
      models: $modelsStatus,
      countTokens: $countTokensStatus,
      messagesNonStream: $nonStreamStatus,
      messagesStream: $streamStatus,
      continuation: $continuationStatus
    }
  }' >"${ARTIFACT_DIR}/matrix_summary.json"

printf 'ARTIFACT_DIR=%s\n' "${ARTIFACT_DIR}"
