#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> 1/5 Python lint & tests"
cd "$ROOT_DIR/tools/images"
.venv/bin/ruff check .
.venv/bin/pytest

echo "==> 2/5 TypeScript typecheck & unit tests"
cd "$ROOT_DIR/web"
npx tsc --noEmit
npm test

echo "==> 3/5 Production builds (all-editions check + GitHub Pages subpath + V2-only root)"
ALL_EDITIONS=1 npm run build
! grep -q '{{' dist/v1/index.html dist/v3/index.html
BASE_PATH=/bettsy/ npm run build
grep -q '/bettsy/img/' dist/v2/index.html
! grep -q '{{' dist/index.html dist/v2/index.html
npm run build

echo "==> 4/5 Go fmt, vet & tests"
cd "$ROOT_DIR/server"
unformatted="$(gofmt -l .)"
if [[ -n "$unformatted" ]]; then
  echo "Archivos Go sin formato: $unformatted" >&2
  exit 1
fi
go vet ./...
go test -v ./...

echo "==> 5/5 Playwright E2E"
cd "$ROOT_DIR/web"
npx playwright test

echo "Todo en verde."
