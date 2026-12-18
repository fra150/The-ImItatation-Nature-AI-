#!/usr/bin/env bash
# Rilascia su un host staging due immagini già pubblicate (backend + frontend).
# Salva lo stato in <state>/current.env e la release precedente in previous.env
# così che un smoke test fallito o un errore possano tornare indietro.
# Non usa `source` sui file di stato: legge solo le chiavi previste.
set -euo pipefail

usage() {
  cat <<'EOF'
Uso: staging-release.sh <tag>

Variabili d'ambiente:
  BACKEND_REPO             repository immagine backend (obbligatorio, es. ghcr.io/org/repo-backend)
  FRONTEND_REPO            repository immagine frontend (obbligatorio)
  STAGING_DEPLOY_DIR       directory deploy sull'host (default: parent di scripts/)
  STAGING_STATE_DIR        directory stato release (default: <deploy>/.release)
  STAGING_ENV_FILE         file .env host per docker compose (default: <deploy>/.env)
  STAGING_COMPOSE_BASE     docker-compose.yml (default: <deploy>/docker-compose.yml)
  STAGING_COMPOSE_OVERRIDE override immagini (default: <deploy>/docker/staging-host.yml)
  COMPOSE_PROFILES         profili compose (default: ui)
  STAGING_PROJECT_NAME     nome progetto compose (default: imitation-nature-staging)
  STAGING_WAIT_TIMEOUT     attesa healthcheck in secondi (default: 180)
  DOCKER_BIN               binario docker (default: docker)
EOF
}

die() {
  echo "Errore: $1" >&2
  exit 1
}

usage_error() {
  echo "Errore: $1" >&2
  echo >&2
  usage >&2
  exit 2
}

validate_tag() {
  local value="$1"
  [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]] || return 1
  [ "$value" != "." ] && [ "$value" != ".." ]
}

validate_repo() {
  local value="$1"
  [[ "$value" =~ ^[a-z0-9][a-z0-9._:-]*(/[a-z0-9._-]+)+$ ]] || return 1
  case "$value" in
    *//*|*/../*|*/..|../*) return 1 ;;
  esac
  return 0
}

validate_image() {
  local value="$1"
  [[ "$value" =~ ^[a-z0-9][a-z0-9._:-]*(/[a-z0-9._-]+)+:[A-Za-z0-9._-]+$ ]] || return 1
  case "$value" in
    *//*|*/../*|*/..|../*) return 1 ;;
  esac
  local tag_part="${value##*:}"
  [ "$tag_part" != "." ] && [ "$tag_part" != ".." ]
}

if [ "$#" -gt 0 ]; then
  case "$1" in
    -h|--help)
      if [ "$#" -eq 1 ]; then
        usage
        exit 0
      fi
      usage_error "argomenti non previsti con --help"
      ;;
  esac
fi
[ "$#" -eq 1 ] || usage_error "atteso esattamente un argomento <tag>"
tag="$1"
validate_tag "$tag" || usage_error "tag non valido: usare solo lettere, numeri, '.', '_' e '-'"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
deploy_dir="${STAGING_DEPLOY_DIR:-$(cd "$script_dir/.." && pwd)}"
state_dir="${STAGING_STATE_DIR:-$deploy_dir/.release}"
env_file="${STAGING_ENV_FILE:-$deploy_dir/.env}"
compose_base="${STAGING_COMPOSE_BASE:-$deploy_dir/docker-compose.yml}"
compose_override="${STAGING_COMPOSE_OVERRIDE:-$deploy_dir/docker/staging-host.yml}"
project_name="${STAGING_PROJECT_NAME:-imitation-nature-staging}"
wait_timeout="${STAGING_WAIT_TIMEOUT:-180}"
docker_bin="${DOCKER_BIN:-docker}"
profiles="${COMPOSE_PROFILES:-ui}"
backend_repo="${BACKEND_REPO:-}"
frontend_repo="${FRONTEND_REPO:-}"

[ -n "$backend_repo" ] || usage_error "BACKEND_REPO obbligatorio"
[ -n "$frontend_repo" ] || usage_error "FRONTEND_REPO obbligatorio"
validate_repo "$backend_repo" || usage_error "BACKEND_REPO non valido: $backend_repo"
validate_repo "$frontend_repo" || usage_error "FRONTEND_REPO non valido: $frontend_repo"
if ! [[ "$wait_timeout" =~ ^[0-9]+$ ]] || [ "$wait_timeout" -lt 1 ]; then
  usage_error "STAGING_WAIT_TIMEOUT deve essere un intero positivo (ricevuto: $wait_timeout)"
fi

backend_image="${backend_repo}:${tag}"
frontend_image="${frontend_repo}:${tag}"
validate_image "$backend_image" || usage_error "immagine backend non valida: $backend_image"
validate_image "$frontend_image" || usage_error "immagine frontend non valida: $frontend_image"

if ! command -v "$docker_bin" >/dev/null 2>&1; then
  die "docker non trovato: $docker_bin"
fi
for required in "$compose_base" "$compose_override" "$env_file"; do
  [ -f "$required" ] || die "file richiesto non trovato: $required"
done
rollback_script="$script_dir/staging-rollback.sh"
[ -f "$rollback_script" ] || die "script di rollback non trovato: $rollback_script"

mkdir -p "$state_dir"

# Esporta la configurazione risolta: anche staging-rollback.sh lanciato come
# processo figlio usa gli stessi percorsi e lo stesso binario docker.
export STAGING_DEPLOY_DIR="$deploy_dir"
export STAGING_STATE_DIR="$state_dir"
export STAGING_ENV_FILE="$env_file"
export STAGING_COMPOSE_BASE="$compose_base"
export STAGING_COMPOSE_OVERRIDE="$compose_override"
export STAGING_PROJECT_NAME="$project_name"
export STAGING_WAIT_TIMEOUT="$wait_timeout"
export DOCKER_BIN="$docker_bin"
export COMPOSE_PROFILES="$profiles"

compose() {
  "$docker_bin" compose \
    -p "$project_name" \
    --project-directory "$deploy_dir" \
    --env-file "$env_file" \
    -f "$compose_base" \
    -f "$compose_override" \
    "$@"
}

copy_state_atomic() {
  local source_file="$1" target_file="$2" tmp_file
  tmp_file="$(mktemp "${target_file}.tmp.XXXXXX")"
  cp "$source_file" "$tmp_file"
  chmod 600 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$target_file"
}

write_state() {
  local target_file="$1" tmp_file
  tmp_file="$(mktemp "${target_file}.tmp.XXXXXX")"
  {
    printf 'BACKEND_IMAGE=%s\n' "$backend_image"
    printf 'FRONTEND_IMAGE=%s\n' "$frontend_image"
    printf 'IMAGE_TAG=%s\n' "$tag"
  } > "$tmp_file"
  chmod 600 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$target_file"
}

current_file="$state_dir/current.env"
previous_file="$state_dir/previous.env"

if [ -f "$current_file" ]; then
  copy_state_atomic "$current_file" "$previous_file"
fi
write_state "$current_file"

export BACKEND_IMAGE="$backend_image"
export FRONTEND_IMAGE="$frontend_image"
export IMAGE_TAG="$tag"

echo "[release] Deploy tag ${tag} (${backend_image}, ${frontend_image})..."
if compose pull backend frontend && compose up -d --no-build --wait --wait-timeout "$wait_timeout" backend frontend; then
  echo "[release] Release ${tag} completata."
  if [ -f "$previous_file" ]; then
    echo "[release] Release precedente salvata in ${previous_file}."
  fi
  exit 0
fi

echo "Errore: release ${tag} fallita." >&2
if [ -f "$previous_file" ]; then
  echo "[release] Tentativo rollback automatico alla release precedente..." >&2
  if bash "$rollback_script"; then
    echo "[release] Rollback automatico completato." >&2
  else
    echo "Errore: rollback automatico fallito; stato precedente conservato in ${previous_file}." >&2
  fi
else
  rm -f "$current_file"
  echo "[release] Prima release fallita: stato corrente rimosso (nessuna release precedente)." >&2
fi
exit 1
