#!/usr/bin/env bash
set -euo pipefail

# Non-intrusive model optimization + thumbnail rendering pipeline.
#
# Usage:
#   scripts/build-assets.sh [options]
#
# Options:
#   --dry-run          Preview optimization savings without modifying GLBs (skips thumbs)
#   --quantize         Enable opt-in KHR_mesh_quantization during optimization
#   --skip-optimize    Only regenerate manifest and render thumbnails
#   --skip-thumbs      Only optimize models and regenerate manifest
#   --only-missing     Only render thumbnails that do not exist yet
#   --min-savings=<N>  Minimum percent savings required to overwrite a GLB (default: 5)
#   --port=<PORT>      Local server port for thumbnail rendering (default: 3000)
#   -h, --help         Show this help

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DRY_RUN=0
SKIP_OPTIMIZE=0
SKIP_THUMBS=0
PORT="${PORT:-3000}"
OPT_ARGS=()
THUMB_ARGS=()

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=1
      OPT_ARGS+=("--dry-run")
      ;;
    --quantize)
      OPT_ARGS+=("--quantize")
      ;;
    --min-savings=*)
      OPT_ARGS+=("$arg")
      ;;
    --skip-optimize)
      SKIP_OPTIMIZE=1
      ;;
    --skip-thumbs)
      SKIP_THUMBS=1
      ;;
    --only-missing)
      THUMB_ARGS+=("--only-missing")
      ;;
    --port=*)
      PORT="${arg#--port=}"
      ;;
    -h|--help)
      sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$SKIP_OPTIMIZE" -eq 0 ]]; then
  echo "==> Auto-optimizing GLB models (non-intrusive)..."
  node scripts/optimize-models.mjs "${OPT_ARGS[@]}"
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> Dry run complete (skipping manifest update and thumbnail rendering)."
  exit 0
fi

echo "==> Syncing model manifest (src/models.js)..."
node scripts/generate-models.mjs

if [[ "$SKIP_THUMBS" -eq 1 ]]; then
  echo "==> Skipping thumbnail rendering (--skip-thumbs)."
  exit 0
fi

# Auto-detect system Chrome/Chromium if CHROME_PATH is not set and Playwright cache is absent
if [[ -z "${CHROME_PATH:-}" ]] && [[ ! -d "$HOME/.cache/ms-playwright" ]]; then
  for candidate in google-chrome chromium chromium-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      export CHROME_PATH="$(command -v "$candidate")"
      break
    fi
  done
fi

echo "==> Starting local server on port ${PORT}..."
PORT="$PORT" node server.js >/dev/null 2>&1 &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Wait until server responds
for _ in $(seq 1 30); do
  if node -e "fetch('http://127.0.0.1:${PORT}/').then(() => process.exit(0)).catch(() => process.exit(1))" 2>/dev/null; then
    break
  fi
  sleep 0.25
done

echo "==> Rendering thumbnails..."
BASE_URL="http://localhost:${PORT}" node scripts/render-thumbs.mjs "${THUMB_ARGS[@]}"
