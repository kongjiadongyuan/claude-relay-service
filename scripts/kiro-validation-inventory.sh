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
ARTIFACT_DIR="${ARTIFACT_DIR:-${REPO_ROOT}/artifacts/kiro-live/$(date +%Y%m%d-%H%M%S)-inventory}"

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

require_cmd curl
require_cmd jq

mkdir -p "${ARTIFACT_DIR}"

ADMIN_TOKEN="$(resolve_admin_token)"
export ADMIN_TOKEN

admin_get "${BASE_URL}/admin/kiro-accounts" "${ARTIFACT_DIR}/kiro_accounts.json"

jq -n \
  --arg generatedAt "$(date -Iseconds)" \
  --arg baseUrl "${BASE_URL}" \
  --slurpfile accounts "${ARTIFACT_DIR}/kiro_accounts.json" \
  '
  ($accounts[0].data // []) as $items
  | {
      generatedAt: $generatedAt,
      baseUrl: $baseUrl,
      summary: {
        totalAccounts: ($items | length),
        activeAccounts: ($items | map(select(.isActive == true or .isActive == "true")) | length),
        schedulableAccounts: ($items | map(select(.schedulable == true or .schedulable == "true")) | length),
        byAuthenticationMethod: (
          $items
          | group_by(.authenticationMethod // "unknown")
          | map({
              authenticationMethod: (.[0].authenticationMethod // "unknown"),
              count: length,
              schedulable: (map(select(.schedulable == true or .schedulable == "true")) | length)
            })
        ),
        liveRunnableAuthMethods: (
          $items
          | map(select(.schedulable == true or .schedulable == "true") | .authenticationMethod // "unknown")
          | unique
        ),
        missingPreferredAuthMethods: (
          ["builder_id", "aws_sso_oidc"]
          - (
            $items
            | map((.authenticationMethod // .authType // "unknown") | tostring)
            | unique
          )
        )
      },
      accounts: (
        $items
        | map({
            id,
            name,
            authenticationMethod,
            authType,
            status,
            statusDetail: .statusDetail.state?,
            schedulable,
            isActive,
            tempUnavailable,
            hasProfileArn: ((.profileArn // "") | tostring | length > 0)
          })
      )
    }
  ' >"${ARTIFACT_DIR}/kiro_auth_matrix.json"

printf 'ARTIFACT_DIR=%s\n' "${ARTIFACT_DIR}"
printf 'MATRIX_FILE=%s\n' "${ARTIFACT_DIR}/kiro_auth_matrix.json"
