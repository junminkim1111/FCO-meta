#!/bin/sh
# 전체 렌더 → out/fclm-promo-1226-v4.mp4
cd "$(dirname "$0")/.." && npx remotion render 1226CLAUDE/src/index.jsx Film 1226CLAUDE/out/fclm-promo-1226-v4.mp4 --public-dir=1226CLAUDE/public --gl=angle --concurrency=5 --codec=h264 --crf=16 --jpeg-quality=95 --color-space=bt709 --audio-bitrate=320k "$@"
