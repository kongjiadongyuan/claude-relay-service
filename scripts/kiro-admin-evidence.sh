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

  local tmp_response
  local payload
  local status
  local token

  tmp_response="$(mktemp)"
  payload="$(
    jq -nc \
      --arg username "${username}" \
      --arg password "${password}" \
      '{username: $username, password: $password}'
  )"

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

resolve_account_id() {
  if [[ -n "${KIRO_ACCOUNT_ID:-}" ]]; then
    printf '%s' "${KIRO_ACCOUNT_ID}"
    return
  fi

  local accounts_file="${ARTIFACT_DIR}/kiro_accounts.json"
  admin_get "${BASE_URL}/admin/kiro-accounts" "${accounts_file}"

  local discovered
  discovered="$(
    jq -r '
      (
        .data[]?
        | select((.schedulable == true) or (.schedulable == "true"))
        | .id
      ),
      (
        .data[]?
        | select((.isActive == true) or (.isActive == "true"))
        | .id
      ),
      (.data[0]?.id // empty)
    ' "${accounts_file}" | head -n1
  )"

  if [[ -z "${discovered}" ]]; then
    echo "unable to resolve a kiro account id" >&2
    exit 1
  fi

  printf '%s' "${discovered}"
}

require_cmd curl
require_cmd jq

BASE_URL="${CRS_BASE_URL:-http://127.0.0.1:3011}"
ARTIFACT_DIR="${ARTIFACT_DIR:?set ARTIFACT_DIR}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

resolve_local_admin_credentials() {
  local init_file="${REPO_ROOT}/data/init.json"

  if [[ ! -f "${init_file}" ]]; then
    return 1
  fi

  jq -r '[.adminUsername, .adminPassword] | @tsv' "${init_file}"
}

mkdir -p "$ARTIFACT_DIR"

ADMIN_TOKEN="$(resolve_admin_token)"
ACCOUNT_ID="$(resolve_account_id)"

printf '%s\n' "$ACCOUNT_ID" >"${ARTIFACT_DIR}/account_id.txt"

admin_get "${BASE_URL}/admin/request-details?pageSize=100&sortOrder=desc" "${ARTIFACT_DIR}/request_details.json"

LATEST_REQUEST_ID="$(
  jq -r '
    .data.records[]?
    | select(.accountType == "kiro" and .accountId == $accountId)
    | .requestId
  ' --arg accountId "${ACCOUNT_ID}" "${ARTIFACT_DIR}/request_details.json" | head -n1
)"

if [[ -n "${LATEST_REQUEST_ID}" ]]; then
  printf '%s\n' "$LATEST_REQUEST_ID" >"${ARTIFACT_DIR}/latest_request_id.txt"
  admin_get \
    "${BASE_URL}/admin/request-details/${LATEST_REQUEST_ID}" \
    "${ARTIFACT_DIR}/request_detail_latest.json"
fi

admin_get \
  "${BASE_URL}/admin/accounts/${ACCOUNT_ID}/usage-records?platform=kiro&pageSize=20" \
  "${ARTIFACT_DIR}/usage_records.json"
admin_get \
  "${BASE_URL}/admin/accounts/${ACCOUNT_ID}/usage-stats?platform=kiro" \
  "${ARTIFACT_DIR}/usage_stats.json"
admin_get "${BASE_URL}/admin/accounts/usage-stats" "${ARTIFACT_DIR}/accounts_usage_stats.json"
admin_get "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/quota" "${ARTIFACT_DIR}/quota.json"
admin_get \
  "${BASE_URL}/admin/kiro-accounts/${ACCOUNT_ID}/audit-events?limit=20" \
  "${ARTIFACT_DIR}/audit_events.json"

printf 'ARTIFACT_DIR=%s\n' "$ARTIFACT_DIR"
printf 'KIRO_ACCOUNT_ID=%s\n' "$ACCOUNT_ID"
