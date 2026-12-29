#!/bin/sh
# 촬영용 로컬 사이트. 모델 키를 빈 값 대신 가짜로 덮고 규칙 답변 모드로 띄워 유료 호출이 날 수 없게 한다
cd "$(dirname "$0")/../../.." && GEMINI_API_KEY=off OPENROUTER_API_KEY=off OPENGATEWAY_API_KEY=off RENDER_DEPLOY_HOOK=off HF_TOKEN=off \
  exec .venv/bin/python -m fco_meta.web --db data/fco_meta.exp.sqlite --port 8010 --backend rules
