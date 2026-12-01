#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR/web"

echo "Iniciando servidor de desarrollo Vite..."
echo "  Selector:    http://127.0.0.1:5173/"
echo "  V1 Noir:     http://127.0.0.1:5173/v1/"
echo "  V2 Bordeaux: http://127.0.0.1:5173/v2/"
exec npm run dev -- --host 0.0.0.0
