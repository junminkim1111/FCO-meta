# OpenRouter 도구 설정과 요금

## 검색·열람의 실제 제한

### Takeaway
현재 관리형 요청 안에서 검색과 열람 각각에 `tools[].parameters.max_uses`를 설정할 수 있다. 단일 기한과 목록은 서로 다른 예산이 필요하다.

### Cited Findings

- Parallel 검색의 `max_results`는 1회 결과 수(기본 5), `max_total_results`는 한 요청 전체 결과 수, `max_uses`는 한 요청의 검색 횟수다. 도달 뒤 추가 검색 시 실행 대신 제한 메시지를 반환한다. `max_characters`는 결과당 발췌 글자 수(Parallel 기본 1,500)이며 `search_context_size`보다 우선한다. 도메인은 호스트로 지정하고 Parallel의 `allowed_domains`와 `excluded_domains`는 함께 쓰지 않는다. [검색 설정](https://openrouter.ai/docs/guides/features/server-tools/web-search)
- 열람은 `tools[].parameters`에 `engine`, `max_uses`, `max_content_tokens`(근사 토큰·초과 부분 절단), `allowed_domains` 또는 `blocked_domains`를 둔다. 요청에서 엔진을 생략하면 `auto`가 native 지원 경로를 쓰거나 Exa로 내려간다. Exa·Parallel·OpenRouter 직접 열람은 본문 제한 지원, native는 미지원이다. [열람 설정](https://openrouter.ai/docs/guides/features/server-tools/web-fetch)
- `stop_server_tools_when`은 조건 OR, `max_tool_calls`를 대체한다. 조건 도달 시 대기 도구 호출을 실행하고 도구를 막은 최종 작성 턴을 돌린다. `step_count_is`와 `max_cost_in_dollars`를 드는 예제가 있다. [Responses 요청](https://openrouter.ai/docs/api/api-reference/responses/create-a-response)
- 호출 문서는 관리형 검색이 질의를 받고 열람은 URL을 받으며 한 응답에서 여러 번 실행 가능하다고 설명한다. `usage.server_tool_use_details`에 `tool_calls_requested`, `tool_calls_executed`, `web_search_requests`가 있다. 검색은 여러 수치에 포함된다. 요청 전체 청구액은 `usage.cost`다. [서버 도구 및 측정](https://openrouter.ai/docs/guides/features/server-tools#usage-tracking)

### Inferences

- `max_total_results`만 두면 결과 0개의 검색을 반복할 수 있다. `max_uses`를 실제 유료 행동의 상한으로 추가하고 단계·비용·시간 가드는 유지한다. `max_uses=1`은 열람을 보장하지 않는다. 소프트 비용 중단선은 최종 청구 상한이 아니므로 여유가 필요하다. 네트워크 시간 초과를 0원으로 기록하지 않는다.
- 단일 공식 기한은 Parallel fast 검색 `max_uses=1,max_results=3,max_total_results=3,max_characters=500–800`, 호스트 제한, Exa 열람 `max_uses=1,max_content_tokens=2,000–3,000`, 약 3단계로 시작. 후기 후보는 검색 2회, 회당 3–5개·600–1,000자, 원문 2페이지·페이지당 2,000–4,000토큰, 4–5단계로 시작. 링크·시즌·강화·사용 경험이나 정확한 기간이 본문 안에 없으면 중단하거나 지정된 추가 열람 1회. 수치는 제안이다.

### Gaps

- 실제 횟수와 단계 간 차이가 어느 과거 호출에서 발생했는지는 사용자 요약으로 특정할 수 없다. 공개 가이드는 모든 native 공급자의 동시 호출·내부 다중 질의 회계가 동일하다고 약속하지 않는다. 문서·정적 코드로 가능한 범위이며 유료 재현은 하지 않았다.

## 검색 엔진·비용과 손익

### Takeaway
열 개 이하 결과에서 Parallel fast 검색의 절약 단위는 유료 검색 횟수이고, 발췌 축소가 줄이는 것은 재입력되는 토큰이다.

### Cited Findings

- Parallel fast/turbo는 건당 $0.001, basic/advanced는 $0.005, Exa instant/fast/auto는 $0.007다. 첫 10개 이후 각 추가 결과당 $0.001다. [검색 요금표](https://openrouter.ai/tool/web-search)
- OpenRouter는 turbo에 영어·일본어, fast에 언어 범위 미공표, basic/advanced에 폭넓은 언어 지원을 표시한다. [검색 모드](https://openrouter.ai/docs/guides/features/server-tools/web-search#parallel)
- Exa/Parallel 추출은 페이지당 $0.001, OpenRouter 직접 열람 도구료는 무료다. 모델 토큰은 별도다. [OpenRouter 열람 엔진별 가격](https://openrouter.ai/blog/agentic-web-tools/#web-fetch)
- Luna 표준 단가는 100만 토큰당 미캐시 입력 $0.10, 캐시 읽기 $0.01, 출력 $0.50이다. [OpenRouter Luna 가격](https://openrouter.ai/openai/gpt-6-luna)

### Inferences

- 제공 실측 도구 2×$0.007+5×$0.001=$0.019, $0.022 중 약 86%. 동일 호출 수에서 fast 검색으로 바꾸면 도구 $0.007, 총액은 동일 모델비 $0.003 가정 시 $0.010. 검색 1회+추출 1페이지 $0.002, 검색 2회+추출 2페이지 $0.004, 이는 도구 소계. 7회 검색 0회 열람 경로에서 2회 검색+2회 열람으로 바꾸면 도구 소계 $0.007→$0.004이나 성공률은 미지수.
- 무료 직접 열람 대신 추출비 $0.001을 낼 손익분기는 누적 재입력에서 미캐시 10,000토큰 또는 캐시 읽기 100,000토큰 절약. 한 번 입력되고 3번 캐시에서 다시 읽는 10,000토큰 본문이면 $0.0013. 44만 문자 HTML을 단순 접두 절단하면 사이트 메뉴만 남을 수 있으므로 본문 주변 조건·근거 추출을 우선한다. 출력 1,000토큰 실제 절약은 최대 $0.0005/턴이므로 링크·출처가 잘릴 위험을 감수하고 출력 한도부터 줄일 유인은 작다.
- 한국어 후기에서 유료 대체 경로를 비교할 경우 fast를 기본으로 두고 basic/advanced 한 번($0.005) 또는 Exa 한 번($0.007)만 테스트하는 설계가 가능하다. 모델·프롬프트·도메인·결과/근거 기준 고정 및 원문 일치율 비교. 특정 질문의 실패만으로 검색 엔진 자체의 한국어 재현율을 단정하지 않는다.

### Gaps

- 위 수치는 공개 단가 산술과 사용자 1회씩의 실측을 구분했다. 실제 사용 토큰, 캐시 적중, 적중 근거 수, 제출한 질의와 완주 횟수는 유료 호출 없이 입증할 수 없다.
