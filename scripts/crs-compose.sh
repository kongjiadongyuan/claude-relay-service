#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env"
ENV_TEMPLATE="$ROOT_DIR/.env.example"

print_info() {
  printf '[INFO] %s\n' "$1"
}

print_success() {
  printf '[OK] %s\n' "$1"
}

print_error() {
  printf '[ERROR] %s\n' "$1" >&2
}

require_openssl() {
  if ! command -v openssl >/dev/null 2>&1; then
    print_error "openssl is required to generate Docker secrets"
    exit 1
  fi
}

generate_jwt_secret() {
  openssl rand -hex 64
}

generate_encryption_key() {
  openssl rand -hex 32
}

get_env_value() {
  local key="$1"
  local file="$2"
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, "", $0); print $0; exit }' "$file"
}

set_env_value() {
  local key="$1"
  local value="$2"
  local file="$3"
  local tmp_file
  tmp_file="$(mktemp)"
  awk -v key="$key" -v value="$value" '
    BEGIN { updated = 0 }
    index($0, key "=") == 1 {
      print key "=" value
      updated = 1
      next
    }
    { print }
    END {
      if (!updated) {
        print key "=" value
      }
    }
  ' "$file" > "$tmp_file"
  mv "$tmp_file" "$file"
}

is_placeholder_secret() {
  case "${1:-}" in
    ""|your-jwt-secret-here|your-encryption-key-here|CHANGE-THIS-*|changeme|CHANGE_ME)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

prepare_env_file() {
  if [[ ! -f "$ENV_FILE" ]]; then
    if [[ ! -f "$ENV_TEMPLATE" ]]; then
      print_error ".env.example not found"
      exit 1
    fi
    cp "$ENV_TEMPLATE" "$ENV_FILE"
    print_info "Created .env from .env.example"
  fi

  local current_jwt current_encryption
  current_jwt="$(get_env_value JWT_SECRET "$ENV_FILE" || true)"
  current_encryption="$(get_env_value ENCRYPTION_KEY "$ENV_FILE" || true)"

  if is_placeholder_secret "$current_jwt"; then
    set_env_value JWT_SECRET "$(generate_jwt_secret)" "$ENV_FILE"
    print_info "Generated JWT_SECRET in .env"
  else
    print_info "Keeping existing JWT_SECRET in .env"
  fi

  if is_placeholder_secret "$current_encryption"; then
    set_env_value ENCRYPTION_KEY "$(generate_encryption_key)" "$ENV_FILE"
    print_info "Generated ENCRYPTION_KEY in .env"
  else
    print_info "Keeping existing ENCRYPTION_KEY in .env"
  fi
}

main() {
  cd "$ROOT_DIR"
  require_openssl
  prepare_env_file

  print_success "Docker bootstrap config is ready"
  printf '\nNext steps:\n'
  printf '  docker compose up -d --build\n'
  printf '  docker compose ps\n'
  printf '  docker compose logs -f claude-relay\n'
}

main "$@"
