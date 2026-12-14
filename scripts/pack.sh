#!/usr/bin/env bash
# Build a Claude Desktop extension (.mcpb) with production dependencies only.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
STAGE="$(mktemp -d)/zalo-mcp"
mkdir -p "$STAGE"
cp -R dist web skills manifest.json package.json package-lock.json "$STAGE"/
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --silent)
npx --yes @anthropic-ai/mcpb validate "$STAGE/manifest.json"
npx --yes @anthropic-ai/mcpb pack "$STAGE" zalo-mcp.mcpb
ls -lh zalo-mcp.mcpb
