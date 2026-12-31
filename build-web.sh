#!/usr/bin/env bash
# Gera dist-web/ (interface estática). Instala dependências se faltarem; funciona em clone limpo.
# VITE_ADAPTER=mock (padrão, público, sem rede) ou http (VITE_API_BASE aponta para a API).
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v pnpm >/dev/null 2>&1; then corepack enable; fi
pnpm install --frozen-lockfile
VITE_ADAPTER="${VITE_ADAPTER:-mock}" VITE_API_BASE="${VITE_API_BASE:-http://127.0.0.1:4710}" pnpm exec vite build --config web/vite.config.ts
test -f dist-web/index.html && echo "dist-web pronto em $(pwd)/dist-web"
