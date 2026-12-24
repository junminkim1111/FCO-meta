# 모델 선택과 직접 조사 경로

## 어떤 모델이 비용 대비 나은가

### Takeaway
Luna 유지가 출발점이다. 후보가 필요하면 현재 같은 OpenRouter 웹 도구를 쓸 수 있는 `openai/gpt-5-nano` 하나를 동일한 예산과 질문으로 비교한다.

### Cited Findings

- Luna 표준 요금은 입력 $0.10, 출력 $0.50/100만 토큰이다. GPT-5 Nano는 입력 $0.05, 출력 $0.40/100만 토큰이며 모델 카드에서 `tools`와 `tool_choice` 지원이 확인된다. [Luna](https://openrouter.ai/openai/gpt-6-luna) [GPT-5 Nano](https://openrouter.ai/openai/gpt-5-nano)
- OpenRouter 웹 서버 도구는 도구 호출 모델에서 Responses를 통해 호출할 수 있다. 엔진을 같은 것으로 지정해야 모델과 검색 엔진 변화가 섞이지 않는다. [OpenRouter 서버 도구](https://openrouter.ai/docs/guides/features/server-tools)

### Inferences

- 비캐시 10,000 입력 + 1,000 출력이라는 가상 동일 작업에서 모델비가 $0.0015에서 $0.0009가 된다. $0.0006 차이는 $0.001 검색 한 번보다 작다. 실제 호출·출력·추론 토큰, 캐시 사용이 달라지면 달라진다.
- 사용자가 제공한 DeepSeek $0.42/링크 0, Qwen 2건 시간초과는 운영 후보로 우선시할 이유가 부족하다. 당시 엔진과 예산이 달라 동등 조건 모델 순위로 확대하지 않는다. Luna 역시 검색만 7회 한 후기 실패가 있어 모델 유지와 후기 품질 보강을 함께 한다.

### Gaps

- 후보의 한국어 후기 근거 적합률이나 90초 완수율은 미검증이다. 모델 카드의 지연은 검색·열람 반복을 포함한 FCLM 종단 지연과 다르다. 유료 실험은 하지 않았다.

## 어느 지점에서 서버 직접 실행이 이득인가

### Takeaway
공식 사이트는 작은 정해진 소스만 읽는 경로를 우선 고려한다. 다단계 후기에서는 근거 카드와 도구 예산을 코드로 강제할 명확한 필요가 생기면 서버 루프를 검토한다.

### Cited Findings

- 공식 이벤트 인덱스는 진행/기간/제목과 상세 URL을 표시한다. 상세 링크에는 `events.fconline.nexon.com`, `shop.fconline.nexon.com`이 있다. 공식 공지 목록은 과거 공지에 대한 당일 수정 표시도 제공한다. 업데이트 목록에는 패치 상세 링크가 있다. [이벤트](https://fconline.nexon.com/news/events) [공지](https://fconline.nexon.com/news/notice/list) [업데이트](https://fconline.nexon.com/news/update/list)
- OpenRouter에서는 도구 호출 모델이 검색/열람을 선택하고 서비스가 실행한다. 자체 루프에서는 직접 호출할 검색/추출 경로가 필요하다. 예를 들어 Parallel은 새 연동에 `/v1/search`, `/v1/extract`를 안내한다. 해당 회사 직접 가격은 fast 검색 10결과 이내 $0.001/요청, 추가 결과당 $0.001, 추출 $0.001/URL이다. 이 표는 Parallel 계약 기준이다. [OpenRouter](https://openrouter.ai/docs/guides/features/server-tools) [검색](https://docs.parallel.ai/search/search-quickstart) [가격](https://docs.parallel.ai/getting-started/pricing)
- Render 무료 인스턴스는 무트래픽 15분 휴면 및 재배포·재시작·휴면 시 로컬 파일 유실을 명시한다. [Render 무료 플랜](https://render.com/docs/free)

### Inferences

- 목록 질문은 먼저 공식 인덱스 확인, 범위/페이지가 다 포괄된 경우에만 전체라고 표시한다. 구체적 종료 시각이나 보상 수령은 상세 문단·표/각주를 함께 확인한다. JS/이미지로 콘텐츠가 비었으면 승인된 추출 경로나 다른 공식 공지를 사용한다. 확인 불가하면 추측하지 않는다.
- 자체 루프에선 공개 공식 원문 또는 정상 열람한 문서에서 서버가 짧은 원문, 제목, URL, 일시, 시즌·선수·강화, 한정 조건을 보존하고 광고·탐색 메뉴·탈락 페이지의 텍스트를 다음 프롬프트에서 제거한다. URL·실패 상태는 다시 요청하지 않도록 남긴다. 매 단계 요약용 LLM 호출은 이득을 상쇄할 수 있어 결정적 추출 먼저. 문서에 고유 ID를 부여하면 링크를 코드에서 렌더링하여 URL 손실을 방지할 수 있다.
- 공식 경로가 잘 맞으면 검색 0회와 짧은 HTTP GET, 필요할 때 1회의 모델 정리로 줄어든다. 동일 횟수로 서버에서 모델과 검색 API를 오가면 네트워크 왕복은 늘 수 있다. 공식 경로부터 기존 서버 도구 루프와 병행한 뒤 판단한다. 직접 루프에서는 시간·호출개수·취소·출처 체인·SSE 표시·리다이렉트 허용 목적지 등을 직접 관리한다. 메모리 캐시는 무료 Render에서 재시작 시 소실되는 단기 최적화로만 사용하며 이미 있는 영속 저장소가 있으면 재사용한다.

### Gaps

- 이 자료는 모든 상세 페이지를 브라우저 없이 읽을 수 있다는 검증이 아니다. FCLM에서 공통 시간 초과와 검색 응답 분포, 캐시 적중률을 따로 기록해야 한다.

## HTTP 430 출처는 어떻게 취급하는가

### Takeaway
운영자가 제공한 허용 경로가 확인될 때까지 FM코리아는 자동 열람 우선순위에서 제외한다. 사용자가 관측한 실패를 소스 제한으로 처리한다.

### Cited Findings

- IANA의 HTTP 상태 코드 등록부에서 430은 미할당이다. 429와 별개의 값이므로 번호만으로 원인이나 재시도 시각을 알 수 없다. [IANA](https://www.iana.org/assignments/http-status-codes/http-status-codes.xhtml)
- robots.txt는 자동 클라이언트에 접근 선호를 전달하고 서버 측 접근 인가와 다른 역할을 한다. [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html)

### Inferences

- 기본 후기 검색 대상에서 빼고 정상적으로 접근되는 인벤·디시 등 원문을 우선한다. 차단 응답은 도메인·경로·시점 기준으로 짧게 기록하고 동일 조사에서 재시도하지 않는다. 검색 발췌는 후보 발견에만 쓴다. 서비스 운영자가 허용한 공개 API/피드나 수집 허가를 실제로 받으면 그 범위 내에서만 복귀시킨다. 검색 엔진 바꾸기나 프록시/브라우저로 차단을 우회하지 않는다.

### Gaps

- FM코리아가 해당 게시판의 자동 열람을 허용한 피드/API가 있다는 근거를 확보하지 않았다. HTTP 430 원인과 전면 차단 여부는 이번에 테스트하지 않았다.
