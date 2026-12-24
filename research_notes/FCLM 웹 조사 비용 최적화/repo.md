# FCLM 구현과 적용 순서

## 현재 비용과 품질 검사는 무엇을 보장하는가

### Takeaway
기존 경로를 두고 공식 기한·후기에만 주장별 근거 조건을 추가할 수 있다. 검색 결과가 근거 URL을 제공하는 것과 조사 모델이 해당 페이지를 열어 조건을 읽은 것은 별개다.

### Cited Findings
- 조사 API는 한 번의 스트리밍 Responses 요청이며, 현재 Parallel fast + 기본 fetch 10,000토큰, tool_choice required, 병렬 false, 출력 최대 3,200, step 6 또는 $0.05다. 조사 입력은 KST 오늘 + 2,000자 이내의 plan, 서버 도구와 보고서 합성을 동일 요청에서 처리한다. [요청 설정](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:118) [툴 설정](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:20)
- 출처 수가 0이면 오류를 반환한다. 그러나 annotations의 uncited가 true인 경우에만 본문 URL과 매칭한다. 해당 필드가 false 또는 누락되면 URL이 본문에 없어도 HTTP(S) url_citation이면 인정한다. 별도 fetch 경로는 status completed + HTTP 200 + report 내 URL을 모두 요구한다. 출처가 있으면 보고서 전체를 넘긴다. [판정](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:69) [본문 링크 없는 annotation의 명시적 테스트](/Users/junmin/fco-meta/tests/test_llm.py:438)
- 스트리밍은 output_item.done에서 각 완료 검색·열람을 표시한다. search는 action.query가 있는 경우만, fetch는 url이 있는 경우만 집계한다. steps는 단순 로그 목록으로 과금된 검색/URL 총수나 모델 루프 단계수와 반드시 같은 값은 아니다. 정상·incomplete 반환 시 payload.usage를 로그에 남기지만 예외/타임아웃은 실패 로그로 끝난다. [이벤트](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:86) [처리](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:109) [통계](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:136)
- 검색/열람 원본은 중계되지 않으나, 성공 결과의 steps(검색어·열람 URL·제목·상태)는 report 및 sources, partial과 함께 메인 모델에도 전달된다. 실시간 관리자 trace 데이터와 분리해 메인에 보내지 않으면 소액이나마 절약 가능하다. [조사 결과](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:136) [직렬화](/Users/junmin/fco-meta/fco_meta/chatbot/llm.py:347) [필터](/Users/junmin/fco-meta/fco_meta/chatbot/tools.py:496)
- 한 사용자 턴은 최대 한 번 조사를 허용하고, 조사 제한시간은 min(90초, 메인 마무리/종료까지 남은 초−10초)이다. 시간 부족 시 HTTP를 시작하지 않을 수도 있다. [위임 및 시간 계산](/Users/junmin/fco-meta/fco_meta/chatbot/llm.py:329) [10초 상수](/Users/junmin/fco-meta/fco_meta/chatbot/llm.py:44)
- 현 조사 지시에는 플레이 후기 세 도메인 site 검색, 실제 후기 없으면 제외, 참여 기간·보상 수령 구분, 최신 정정, 원문 열람이 있다. [현 지시](/Users/junmin/fco-meta/fco_meta/chatbot/research.py:39)

### Inferences
- 유형별로 링크 + 열람 성공 + 해당 항목의 근거 문장을 단위로 성공 여부를 평가한다. 정확한 기한·특정 카드 체감은 발췌만으로 성공 처리하지 않는다. 원문에 시즌명·강화 등급과 체감 표현이 함께 있어야 한다. 링크만 체크하는 현재 코드가 그것을 증명하지는 않는다. 200은 본문 존재·충분성을 보장하지 않는다. 차단 안내만 있는 200, 질문만 있는 글, 다른 카드 글을 빼고 해당 항목은 미확인 처리한다.
- 성공 건당 비용은 실패·취소·출처 0까지 포함한 총비용을 품질 조건을 만족한 건수로 나눈다. 중단 후 최종 청구 미확인은 0으로 채우지 않는다. 결측률과 실제 시간 예산도 함께 집계한다.

### Gaps
- 사용자가 제시한 단발 측정 이외에 후기 유형별 품질·평균비용 및 과금에 대응하는 생산 로그를 조사하지 않았다. 코드는 작업트리 현재 상태, 배포 동일 여부는 미확인이다.

## 조사 결과 캐시를 어디에 두고 어떤 횟수를 차감하는가

### Takeaway
현재 첫 질문 최종답 캐시는 /labs 조사가 가능한 상태에서 우회된다. 공개 근거·출처가 있는 검증 완료 조사 결과를 별도 소규모 TTL 캐시에 저장하는 방식이 가장 단순하다.

### Cited Findings
- 일반 AnswerCache는 딕셔너리 기반 메모리 LRU이며 질의는 대소문자/연속 공백/끝 문장부호만 정규화한다. 랭커 DB·WAL 파일 변경으로 전체가 무효화되며 웹 공지 시간이나 패치는 알지 못한다. [캐시 구현](/Users/junmin/fco-meta/fco_meta/web/app.py:501) [기존 캐시 제외 조건](/Users/junmin/fco-meta/fco_meta/web/app.py:937)
- /labs는 대화별 on/off. 차감 단위는 사람이 하루(KST) 한 번이며 관리자 제외, 메모리 집계다. 요청 전 사용 가능 여부를 읽어서 소진한 경우 조사 도구를 노출하지 않는다. 턴 종료에 trace 중 escalate 호출이 있으면 차감하므로 향후 캐시 적중에도 별도 조치 없으면 차감되고, 두 대화가 동시에 기존 사용량을 확인할 수도 있다. 취소된 조사도 기록이 있으면 차감한다. [집계](/Users/junmin/fco-meta/fco_meta/web/app.py:614) [노출](/Users/junmin/fco-meta/fco_meta/web/app.py:889) [사후 차감](/Users/junmin/fco-meta/fco_meta/web/app.py:915)
- Render는 무료 플랜으로 영구 디스크가 없고 부팅 시 랭커 DB를 HF 데이터셋에서 받는 구조다. 현재 db_path를 읽기 전용 연결로 여는 앱으로, 임의 SQLite 파일을 무료 영속 캐시처럼 취급할 수 없다. [배포](/Users/junmin/fco-meta/render.yaml:1) [DB와 캐시 초기화](/Users/junmin/fco-meta/fco_meta/web/app.py:603)

### Inferences
- 제안 순서는 /labs on → 공개 근거 키 → 캐시 → 같은 키 진행 중 조사 합류 → miss 대표 요청만 개별 사용자 quota 원자 예약 → 요청 전송. 사용량을 다 쓴 사용자는 캐시 적중만 허용 가능하다. 전송 전 검증·시간 부족은 차감하지 않고, 외부 조사 시작 후 실패·취소는 실제 사용으로 센다. 확인된 근거/출처만 성공 캐시에 저장하고 partial/근거 없음은 통상 제외한다.
- 캐시 키는 유형, 범위, 공개 대상 식별자, 상대일의 KST 절대 기간, 요구 사실(참여/수령), 시즌·강화·비교 대상과 방향, 적용 패치/기준일, 증거 규칙 버전. 개인 닉네임·세션·대화 또는 미해결 조건은 공용 재사용하지 않는다. 기한 만료, 자정, 다음 점검/정정 감지 중 가장 빠른 만료값을 적용한다. 소급 변경이 있으니 자정 TTL만으로 충분하지 않다.
- 중복 절감은 hit_rate × 회피한 새 조사 평균 비용. 프로세스 재시작에 캐시가 비어도 miss가 증가할 뿐이다.

### Gaps
- 중복 비율, 정정 검출 주기, Render 재시작 빈도는 확인되지 않았다. 최적 TTL 및 영속화의 경제성은 미확정이다.

## 공식 사이트와 보장 가능한 범위는 무엇인가

### Takeaway
공식 목록에서 새 검색 없이 시작할 수 있다. 넥슨 이벤트 목록은 페이지가 나뉘고 상세 이벤트와 상점은 별도 호스트를 쓰므로 ‘진행 중 전부’의 근거 범위를 별도로 정해야 한다.

### Cited Findings
- 넥슨 이벤트 목록에는 제목, 진행 여부, 표시 기간, 상세 링크가 보이고 여러 페이지가 있다. 상세는 events.fconline.nexon.com 또는 shop.fconline.nexon.com으로 연결된다. 넥슨 공지 목록은 오래된 게시물에도 새로운 수정일을 표시한다. [이벤트 목록](https://fconline.nexon.com/news/events/list) [공지 목록](https://fconline.nexon.com/news/notice/list)
- FCLM 프롬프트는 공지·이벤트·패치를 데이터 도구로 답할 수 없는 영역으로 구분한다. 현재 데이터센터 수집 루틴은 rank·rank_inner를 읽으며, 코드 조사에서 기존 이벤트 목록/공지 수집 도구를 찾지 못했다. [프롬프트](/Users/junmin/fco-meta/fco_meta/chatbot/prompt.py:8) [기존 수집](/Users/junmin/fco-meta/fco_meta/crawler/client.py:63)

### Inferences
- 목록 질의는 이미 알고 있는 이벤트 인덱스를 먼저 열고 표시 범위·상태를 확인한다. 첫 페이지/예산만으로 전체성을 검증하지 못하면 '공식 목록에서 확인한 항목'이라고 한정한다. 특정 이벤트 수령 마감은 상세 원문의 수령 문구와 정정 공지를 우선하며 목록 날짜를 수령일로 대체하지 않는다.
- 고정된 공지 제목·기간·URL을 추출하는 범위부터 모델 없이 적용할 수 있다. 정정·다중 호스트/구조 변경으로 누락되면 대체 경로로 가고, 예산 내 자료를 얻지 못하면 확인 불가로 마친다.

### Gaps
- 공식 인덱스 전체의 포괄성·정렬, 상세가 Render에서도 읽히는지는 미확인이다. 소스/공개 페이지 열람만 했고 유료 API나 모델 재현 실험, 앱 코드 수정은 하지 않았다.
