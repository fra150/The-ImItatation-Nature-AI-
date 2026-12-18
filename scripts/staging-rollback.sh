#!/usr/bin/env bash
# Ripristina su un host staging la release precedente salvata da
# staging-release.sh. Lo stato (.release/previous.env) viene letto senza
# `source`: sono accettate solo le chiavi BACKEND_IMAGE, FRONTEND_IMAGE e
# IMAGE_TAG.
set -euo pipefail

usage() {
  cat <<'EOF'
Uso: staging-rollback.sh

Variabili d'ambiente:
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
    *) usage_error "argomenti non previsti: $1" ;;
  esac
fi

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

if ! [[ "$wait_timeout" =~ ^[0-9]+$ ]] || [ "$wait_timeout" -lt 1 ]; then
  usage_error "STAGING_WAIT_TIMEOUT deve essere un intero positivo (ricevuto: $wait_timeout)"
fi
if ! command -v "$docker_bin" >/dev/null 2>&1; then
  die "docker non trovato: $docker_bin"
fi
for required in "$compose_base" "$compose_override" "$env_file"; do
  [ -f "$required" ] || die "file richiesto non trovato: $required"
done

previous_file="$state_dir/previous.env"
current_file="$state_dir/current.env"
[ -f "$previous_file" ] || die "nessuna release precedente da ripristinare ($previous_file)"
[ -r "$previous_file" ] || die "stato precedente non leggibile: $previous_file"

BACKEND_IMAGE=""
FRONTEND_IMAGE=""
IMAGE_TAG=""
seen_backend=0
seen_frontend=0
seen_tag=0

while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in
    ''|'#'*) continue ;;
  esac
  case "$line" in
    *=*)
      key="${line%%=*}"
      value="${line#*=}"
      ;;
    *)
      die "stato non valido in $previous_file: riga senza '='"
      ;;
  esac
  case "$key" in
    BACKEND_IMAGE)
      [ "$seen_backend" -eq 0 ] || die "stato non valido in $previous_file: BACKEND_IMAGE duplicata"
      BACKEND_IMAGE="$value"
      seen_backend=1
      ;;
    FRONTEND_IMAGE)
      [ "$seen_frontend" -eq 0 ] || die "stato non valido in $previous_file: FRONTEND_IMAGE duplicata"
      FRONTEND_IMAGE="$value"
      seen_frontend=1
      ;;
    IMAGE_TAG)
      [ "$seen_tag" -eq 0 ] || die "stato non valido in $previous_file: IMAGE_TAG duplicata"
      IMAGE_TAG="$value"
      seen_tag=1
      ;;
    *)
      die "stato non valido in $previous_file: chiave sconosciuta '$key'"
      ;;
  esac
done < "$previous_file"

if [ -z "$BACKEND_IMAGE" ] || [ -z "$FRONTEND_IMAGE" ] || [ -z "$IMAGE_TAG" ]; then
  die "stato precedente incompleto in $previous_file"
fi
validate_image "$BACKEND_IMAGE" || die "BACKEND_IMAGE non valida in $previous_file"
validate_image "$FRONTEND_IMAGE" || die "FRONTEND_IMAGE non valida in $previous_file"

export BACKEND_IMAGE FRONTEND_IMAGE IMAGE_TAG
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

echo "[rollback] Ripristino tag ${IMAGE_TAG} (${BACKEND_IMAGE}, ${FRONTEND_IMAGE})..."
if ! compose pull backend frontend; then
  die "pull immagini di rollback fallito"
fi
if ! compose up -d --no-build --wait --wait-timeout "$wait_timeout" backend frontend; then
  die "avvio release di rollback fallito"
fi

tmp_file="$(mktemp "${current_file}.tmp.XXXXXX")"
cp "$previous_file" "$tmp_file"
chmod 600 "$tmp_file" 2>/dev/null || true
mv -f "$tmp_file" "$current_file"
rm -f "$previous_file"
echo "[rollback] Release precedente ripristinata: ${IMAGE_TAG}"
