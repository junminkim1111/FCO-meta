"""Central FCLM site guide & plan-policy catalog for chatbot tool lookup.

All feature locations, shortcuts, pricing/access policy, data freshness notes,
and contact links live here so future paid-plan changes update every chatbot reply
in one edit without bloating system prompts.
"""

from __future__ import annotations

import os
import re
from typing import Any

SITE_OVERVIEW: dict[str, Any] = {
    "service": "FCLM (fclm.kr)",
    "summary": "FC온라인 공식경기(1vs1)·감독모드 랭킹 상위 10,000명 데이터 기반 통계·전적·효율 분석·스쿼드메이커·AI 코칭 서비스(비공식 팬 서비스).",
    "layout": {
        "desktop": "왼쪽 플로팅 사이드바(홈·전적검색·편의 기능·효율·스쿼드메이커), 가운데 랭커 통계/선택 화면, 오른쪽 AI 챗봇(경계 손잡이 드래그로 폭 조절 가능).",
        "mobile": "상단 메뉴 바, 위쪽 AI 챗봇, 아래쪽 통계·도구 화면.",
        "sidebar_controls": "사이드바 아래 스위치로 '사이드바 숨기기'(평소 접어 두기)와 '경량 모드'(배경 효과 등 상시 애니메이션 끄기)를 켜고 끌 수 있음.",
        "theme": "현재 다크 모드 고정(라이트 모드 전환은 잠시 꺼 둔 상태).",
    },
    "guide_url": "/guide",
    "help_command": "/help",
}


SITE_FEATURES: list[dict[str, Any]] = [
    {
        "id": "home_distribution",
        "name": "랭커 포메이션 · 팀컬러 분포 (홈)",
        "category": "통계",
        "where": "사이드바 → 홈 (/, 첫 화면 왼쪽)",
        "control_panel": "챗봇에서 '감독모드 100억~200억 포메이션 보여줘'처럼 요청하면 open_distribution으로 바로 열어 줌",
        "access": "free",
        "access_note": "무료",
        "summary": "공식경기·감독모드 상위 10,000명 랭커의 포메이션·팀컬러 사용률, 승률, 평균 ELO, 구단가치, 베스트11, 상대 포메이션 상성을 조회.",
        "how_to": [
            "상단 탭에서 공식경기 / 감독모드를 전환할 수 있음.",
            "포메이션 분포 ↔ 팀컬러 분포 전환 및 구단가치 범위 필터 지원.",
            "분포 행을 누르면 상세(승률·ELO·상위 랭커 선발/베스트11·포메이션 상성·순위 구간별 비율)가 열림.",
            "상세의 랭커 이름을 누르면 전적검색·스쿼드 첨부·스쿼드메이커로 보내기·닉네임 복사가 가능하고, 경기장 선수를 누르거나 PC에서 챗봇 칸으로 끌어다 놓으면 선수 첨부가 됨.",
        ],
        "keywords": ["홈", "분포", "포메이션", "팀컬러", "구단가치", "베스트11", "상성", "감독모드", "랭커 통계"],
    },
    {
        "id": "meta_briefing",
        "name": "오늘의 메타 3줄 브리핑",
        "category": "통계",
        "where": "홈 상단 탭 → 오늘의 메타",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "공식경기·감독모드 메타의 핵심 변화·상승/하락 포인트를 3줄과 태그로 요약.",
        "how_to": [
            "홈 상단 '오늘의 메타' 탭을 누르면 브리핑 카드가 열림.",
            "브리핑 항목/태그를 누르면 메인 챗봇으로 관련 질문을 이어갈 수 있음.",
        ],
        "keywords": ["오늘의 메타", "브리핑", "3줄", "요약", "트렌드", "상승", "하락"],
    },
    {
        "id": "main_chatbot",
        "name": "메인 AI 챗봇 (단축키 · 명령어 · 화면 제어)",
        "category": "AI",
        "where": "화면 오른쪽 AI 챗봇 칸 (우측 상단 'FCLM이 처음이라면?' 링크로 /guide 이동 가능)",
        "control_panel": "control_panel 지원 (전적검색·홈 분포·편의 기능·효율·스쿼드메이커 화면 전환)",
        "access": "free",
        "access_note": "무료 (베타 켜짐 시 미인증 이용자는 하루 체험 횟수 제한 적용 가능)",
        "summary": "랭커 데이터 기반 선수 추천, 스쿼드 구성, 두 선수 비교 패널, 메타/데일리 차트, 넥슨 공식 공지·이벤트·패치, 커뮤니티 카드 후기, 왼쪽 화면 직접 제어 제공.",
        "how_to": [
            "입력창 '+' 버튼이나 첫 글자 단축키로 @구단주명·#스쿼드 피드 ID·> 보고 있는 화면 연결을 바로 붙일 수 있음.",
            "슬래시 명령어: /help (가이드 새 탭 열기), /model (답변 AI 모델 변경), /trace (모델 사고과정 표시 켜기/끄기).",
            "Shift+Enter로 줄바꿈, Tab으로 입력창 예시 질문 채우기, 빈 입력창 Backspace로 붙인 팀·화면·선수 칩 제거.",
        ],
        "keywords": ["챗봇", "질문", "단축키", "슬래시", "명령어", "/help", "/model", "/trace", "Standard", "Preview", "비교 패널", "후기", "공지", "이벤트", "패치"],
    },
    {
        "id": "team_attach_nickname",
        "name": "@구단주명 팀 불러오기 & 플레이스타일 분석",
        "category": "AI",
        "where": "메인 챗봇 빈 입력창 '@' 또는 '+' 메뉴 / 전적검색 상단 '@팀 불러오기' / 스쿼드메이커 톱니·채팅 '+' 메뉴",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "구단주의 최근 경기 선발 11명을 불러와 약점 진단·업그레이드·급여 정리 및 최근 최대 20경기 플레이스타일(공격 성향·득실점 경로·패스·점유율)을 분석.",
        "how_to": [
            "빈 채팅 입력창에 '@'를 치거나 '+' 메뉴에서 '구단주명으로 스쿼드 가져오기'를 선택하고 공식경기/감독모드 구분 후 닉네임을 입력.",
            "최근 공식·친선경기 선발 기준이라 최근 경기 기록이 필요하며, 넥슨 API 기준 약 2시간 전 경기까지 반영됨.",
        ],
        "keywords": ["@", "구단주명", "팀 불러오기", "플레이스타일", "약점", "진단", "최근 경기", "선발"],
    },
    {
        "id": "team_attach_feed",
        "name": "#스쿼드 피드 ID 불러오기",
        "category": "AI",
        "where": "메인 챗봇 빈 입력창 '#' 또는 '+' 메뉴 / 스쿼드메이커 톱니·채팅 '+' 메뉴",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "넥슨 공식 스쿼드메이커의 공개 피드 ID(영문·숫자 15자)로 선발 11명을 불러와 스쿼드 평가·추천·캔버스 편집에 활용.",
        "how_to": [
            "빈 채팅 입력창에 '#'을 치거나 '+' 메뉴에서 '스쿼드 피드 ID로 스쿼드 가져오기'를 선택해 15자 피드 ID 입력.",
            "공개 피드만 불러올 수 있으며, 피드에는 경기 기록이 없어 플레이스타일 분석은 @구단주명 팀에서만 가능.",
        ],
        "keywords": ["#", "피드", "피드 ID", "스쿼드 피드", "15자", "공개 피드"],
    },
    {
        "id": "record_search",
        "name": "전적검색 & 원클릭 AI 약점 코칭",
        "category": "전적",
        "where": "사이드바 → 전적검색 (/record)",
        "control_panel": "챗봇에서 'OO 전적 열어줘' 또는 '전적검색 열어줘' 요청 시 open_coach / open_nav(record)로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "상위 10,000명 랭커 목록 조회 및 구단주별 현재·역대 최고 티어, 30일 랭킹 추이, 최근 15경기 득실점 경로·패스·최다 득점자·선발 스쿼드 조회와 AI 코칭 연동.",
        "how_to": [
            "구단주명 검색 또는 랭커 목록(공식경기/감독모드, 랭킹순/구단가치순 정렬)에서 구단주를 클릭해 전적 조회.",
            "전적 화면 상단 버튼으로 '@팀 불러오기', '스쿼드메이커로 보내기', 'AI 약점 코칭'(클릭 시 최근 경기 요약·득실점·패스 지표를 담아 메인 챗봇에서 바로 코칭 시작)을 실행할 수 있음.",
        ],
        "keywords": ["전적", "전적검색", "랭킹 추이", "티어", "득실점", "약점 코칭", "AI 약점 코칭", "구단주 검색"],
    },
    {
        "id": "squad_maker",
        "name": "스쿼드메이커 & 스쿼드 봇 · 포스터 저장",
        "category": "빌더",
        "where": "사이드바 → 스쿼드메이커 (/squad-maker)",
        "control_panel": "챗봇에서 '스쿼드메이커 열어줘' 요청 시 open_nav(squad-maker)로 열림",
        "access": "free",
        "access_note": "무료 (스크린샷으로 가져오기 기능만 관리자/유료 정책 따름)",
        "summary": "선발 11명+후보 7명(총 18인) 구성, 적응도·팀 전술, 실시간 급여(315 상한)·OVR·스쿼드 가치·팀컬러 계산, 브라우저 보관함, 스쿼드 포스터 PNG 저장, 스쿼드 AI 봇 편집을 제공.",
        "how_to": [
            "스쿼드·팀컬러·보관함 탭에서 배치·일괄 강화·가져오기·가격 표시·팀컬러 확인·로컬 보관함 저장/불러오기 지원.",
            "포메이션 아래 '저장' 메뉴에서 '보관함에 저장하기' 또는 '스쿼드 이미지 저장하기'(원하는 시안 선택, 미니페이스온 사진 교체, PNG 다운로드) 가능.",
            "오른쪽은 스쿼드 봇이 기본이며, 상단 돋보기를 누르면 조건별 선수 검색(상세 필터(시즌·팀컬러·능력치·특성 등), 관심 선수 즐겨찾기(☆), 카드 VS 비교, ⓘ 상세 스탯)으로 전환됨.",
        ],
        "keywords": ["스쿼드메이커", "스쿼드 봇", "후보", "일괄 강화", "보관함", "이미지 저장", "포스터", "미니페이스온", "가격 표시", "팀컬러", "관심 선수", "즐겨찾기", "VS"],
    },
    {
        "id": "squad_screenshot",
        "name": "스쿼드 스크린샷 복구 (이미지 인식)",
        "category": "AI",
        "where": "메인 챗봇 입력창 '+' 메뉴(스크린샷으로 스쿼드 가져오기) 및 스쿼드메이커 설정(톱니)/채팅 '+' 메뉴",
        "control_panel": None,
        "access": "admin_only",
        "access_note": "현재 관리자 전용 테스트 중이며 일반 이용자는 사용할 수 없음. 추후 유료 요금제 전용 기능으로 출시 예정.",
        "summary": "인게임·타 사이트 스쿼드 스크린샷을 올리면 AI 비전과 DB 교차 매칭으로 포메이션·선수·시즌·강화를 자동 인식해 스쿼드로 복원.",
        "how_to": [
            "클릭·드래그·Ctrl+V 붙여넣기로 이미지를 올리고, 전체 화면 스샷이면 경기장 영역만 드래그해 자른 뒤 공식경기/감독모드를 골라 실행.",
            "헷갈리는 시즌은 결과 카드에서 다른 후보 시즌을 눌러 바로 교정할 수 있음.",
        ],
        "keywords": ["스크린샷", "스샷", "캡처", "이미지 인식", "사진", "유료", "관리자", "복구"],
    },
    {
        "id": "chat_sessions",
        "name": "대화 세션 저장 · 이어하기",
        "category": "AI",
        "where": "메인 챗봇 우측 상단 세션 목록 아이콘",
        "control_panel": None,
        "access": "admin_only",
        "access_note": "현재 관리자 전용 테스트 중이며 일반 이용자는 사용할 수 없음. 추후 유료 요금제 전용 기능으로 출시 예정.",
        "summary": "메인 AI 챗봇 대화와 추천 스쿼드·비교 카드를 자동 저장하고, 새 대화·이전 대화 전환·이름 변경·삭제 및 AI 문맥 이어하기를 지원.",
        "how_to": [
            "메인 챗봇 우측 상단 세션 목록 아이콘으로 저장된 세션을 열어 이전 상담을 이어가거나 새 세션을 시작할 수 있음.",
        ],
        "keywords": ["세션", "대화 저장", "이전 대화", "대화 기록", "이어하기", "새 대화", "유료", "관리자"],
    },
    {
        "id": "ai_custom_prompt",
        "name": "AI 맞춤 지침",
        "category": "AI",
        "where": "계정 창 (로그인 후 사이드바 내 이름) → 내 대화 기록 아래 → AI 맞춤 지침",
        "control_panel": None,
        "access": "login_required",
        "access_note": "카카오·구글 로그인 시 무료 이용 가능 (저장 시 안전 검토 적용).",
        "summary": "로그인 회원이 최대 200자까지 말투·선호 팀컬러·포메이션·강화대 등 개인 지침을 저장하고 메인 챗봇·스쿼드메이커 적용 범위를 각각 선택할 수 있음 (저장 시 안전 검토 적용).",
        "how_to": [
            "로그인 후 계정 창을 열어 '내 대화 기록' 아래 AI 맞춤 지침 칸에 원하는 말투나 선호 조건을 200자 이내로 입력.",
            "하단 체크박스로 메인 챗봇·스쿼드메이커 적용 범위를 각각 고른 뒤 '확인'을 누르면 안전 검토 후 계정에 저장됨.",
            "입력 칸을 비우고 '확인'을 누르면 저장된 지침이 삭제됨.",
        ],
        "keywords": ["맞춤 지침", "커스텀 프롬프트", "시스템 프롬프트", "말투", "반말", "존댓말", "개인 설정", "계정"],
    },
    {
        "id": "fee_calculator",
        "name": "이적시장 수수료 계산기",
        "category": "편의 기능",
        "where": "사이드바 → 편의 기능 (/tools) → 수수료 계산기",
        "control_panel": "챗봇에서 '수수료 계산기 열어줘' 요청 시 open_nav(tools, fee)로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "기본 수수료 40%에서 PC방·TOP CLASS 기본 할인과 선수별/일괄 쿠폰(%, 최대 할인 한도 BP)을 적용한 최종 수령 금액 계산.",
        "how_to": [
            "판매할 선수의 금액(예: '1억 2000만')·수량·쿠폰·최대 한도를 입력하면 실질 수수료율과 최종 수령액을 즉시 계산.",
            "'+ 판매 선수 추가'로 여러 선수를 묶어 한 번에 합산 가능.",
        ],
        "keywords": ["수수료", "수수료 계산기", "PC방", "TOP CLASS", "탑클", "쿠폰", "이적시장", "실수령액"],
    },
    {
        "id": "training_calculator",
        "name": "집중훈련 계산기",
        "category": "편의 기능",
        "where": "사이드바 → 편의 기능 (/tools) → 집중훈련 계산기",
        "control_panel": "챗봇에서 '집중훈련 계산기 열어줘' 요청 시 open_nav(tools, training)으로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "선수·포지션·강화 단계·팀컬러 보너스 기준으로 다음 OVR까지 필요한 최소 훈련 포인트와 추천 분배 계산.",
        "how_to": [
            "선수 이름을 검색해 고른 뒤 포지션·강화·팀컬러 보너스를 맞추면 오버롤·체감 기준 추천 버튼으로 포인트를 자동 배분할 수 있음.",
        ],
        "keywords": ["집중훈련", "집훈", "훈련 포인트", "오버롤", "편의 기능", "계산기"],
    },
    {
        "id": "upgrade_efficiency",
        "name": "강화 효율 분석 & 시뮬레이터",
        "category": "효율",
        "where": "사이드바 → 효율 (/efficiency) → 강화 효율",
        "control_panel": "챗봇에서 '강화 효율 보여줘' 요청 시 open_nav(efficiency, upgrade)로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "강화 단계별 회수율/1회 기대 손익 순위와 특정 선수 시뮬레이터(성공 시 실수령액·실패 시 복구 기대값·부스트 게이지·시세 직접 수정) 제공.",
        "how_to": [
            "판매 방식(PC방·집·실사용)·TOP CLASS·수수료 쿠폰을 고르면 적용 수수료에 맞춰 회수율·기대 손익을 다시 계산.",
            "'단계별 효율 순위'에서 회수율/기대 수익 순으로 찾거나, '선수별 시뮬레이터'에서 재료를 바꿔 시뮬레이션 가능.",
        ],
        "keywords": ["강화 효율", "강화", "회수율", "기대값", "시뮬레이터", "손익", "복구", "재료값", "효율"],
    },
    {
        "id": "shop_efficiency",
        "name": "상점 효율 분석",
        "category": "효율",
        "where": "사이드바 → 효율 (/efficiency) → 상점 효율",
        "control_panel": "챗봇에서 '상점 효율 보여줘' 요청 시 open_nav(efficiency, shop)으로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "상점 분류별 패키지의 재화 1당 평균 BP와 중간값·상위 10%·하위 10% 기대값 분포 순위 제공.",
        "how_to": [
            "분류 탭이나 상품명 검색으로 상품을 비교하고, 넥슨 공식 확률표 및 웹상점 링크로 이동 가능.",
        ],
        "keywords": ["상점 효율", "상점", "패키지", "FC 아이템", "마일리지", "스페셜 상점", "확률표", "효율"],
    },
    {
        "id": "nexon_export",
        "name": "넥슨 스쿼드메이커로 내보내기",
        "category": "연동",
        "where": "챗봇이 짠 스쿼드 패널 우측 상단 '스쿼드메이커로 내보내기 ↗'",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "FCLM이 추천한 11인 스쿼드를 브라우저 북마크바 버튼을 통해 로그인된 넥슨 공식 홈페이지 스쿼드메이커 내 보관함으로 저장.",
        "how_to": [
            "처음 한 번만 안내 페이지(/guide/send)의 '스쿼드 저장하기' 버튼을 북마크바로 끌어다 놓고, 넥슨 스쿼드메이커에 로그인한 상태에서 북마크를 누르면 내 보관함에 저장됨.",
            "FCLM은 넥슨 아이디·비밀번호를 수집하거나 볼 수 없음.",
        ],
        "keywords": ["내보내기", "넥슨 스쿼드메이커", "북마크", "보관함", "저장하기", "연동"],
    },
]


SITE_DATA_AND_CONTACT: dict[str, Any] = {
    "data_sources": [
        "NEXON Open API: 공식경기(1vs1)·감독모드 랭킹 상위 10,000명 순위·팀컬러·포메이션·ELO·전적 및 직전 경기 선발 명단, TOP 10,000 20경기 평균 스탯.",
        "FC온라인 데이터센터 공개 정보: 카드 시세·급여·1강 기준 능력치·팀컬러 정보·포지션별 인기 훈련코치/특성·공지/이벤트/패치.",
    ],
    "update_cadence": {
        "rankers_and_market": "랭커 통계·시세·공식은 매일 1회 갱신(수집 시각 기준이라 실시간 이적시장 시세와 약간의 차이가 있을 수 있음).",
        "match_history": "전적검색과 @구단주명 최근 경기는 넥슨 API 기준 약 2시간 전 경기까지 반영.",
    },
    "disclaimer": "FCLM은 NEXON 및 EA SPORTS와 공식 제휴되지 않은 비공식 서비스입니다.",
    "guide_urls": {
        "home": "/guide",
        "shortcut": "/help (채팅 입력창)",
    },
    "contact": {
        "kakao_openchat": "https://open.kakao.com/o/s3axuDWi",
        "email": "fclmdev@gmail.com",
    },
}


SITE_FAQ: list[dict[str, str]] = [
    {
        "q": "스크린샷으로 스쿼드를 인식할 수 있나요? 유료인가요?",
        "a": "스쿼드 스크린샷 자동 복구 기능은 현재 관리자 테스트 중이라 일반 이용자 화면에는 노출되지 않고 제한됩니다. 정식 오픈 시에는 유료 요금제 전용 기능으로 제공될 예정입니다(구체적인 가격·일정은 미정).",
    },
    {
        "q": "유료 요금제가 있나요? 어떤 기능이 유료로 제공되나요?",
        "a": "현재 홈 통계, AI 챗봇, 전적검색 및 AI 약점 코칭, 스쿼드메이커·포스터 저장, 수수료/집중훈련 계산기, 강화/상점 효율 등 기본 기능은 모두 무료입니다. 스쿼드 스크린샷 자동 복구처럼 비용이 큰 AI 기능은 추후 유료 요금제 전용으로 출시할 예정이며, 요금·혜택 세부 구성과 출시 일정은 아직 확정되지 않았습니다.",
    },
    {
        "q": "라이트 모드(밝은 테마)로 바꿀 수 있나요?",
        "a": "현재 라이트 모드 전환은 잠시 꺼져 있어 다크 모드로만 제공됩니다.",
    },
    {
        "q": "어제·방금 한 경기나 최근에 바꾼 스쿼드가 안 나와요.",
        "a": "@구단주명과 전적검색의 최근 경기는 넥슨 Open API 기준 약 2시간 전 경기까지 반영되며, 최근 공식·친선경기 선발 기록이 있어야 불러올 수 있습니다.",
    },
    {
        "q": "넥슨 계정 아이디·비밀번호가 필요한가요?",
        "a": "아니요. FCLM은 넥슨 로그인 정보나 비밀번호를 받지 않습니다. '스쿼드메이커로 내보내기'도 사용자가 직접 로그인한 넥슨 페이지에서 브라우저 북마크를 눌러 저장하는 방식입니다.",
    },
    {
        "q": "챗봇에서 바로 쓸 수 있는 단축키나 명령어가 뭐가 있나요?",
        "a": "빈 입력창에서 @ (구단주명 팀 첨부), # (스쿼드 피드 ID 첨부), > (보고 있는 왼쪽 화면 연결)를 쓸 수 있고, /help (가이드), /model (답변 AI 모델 변경), /trace (사고과정 표시 전환) 명령어를 지원합니다.",
    },
    {
        "q": "사이드바가 안 보이거나 눈 내리는 애니메이션을 끄고 싶어요.",
        "a": "왼쪽 사이드바 아래 스위치에서 '사이드바 숨기기'(평소 접어 두기)와 '경량 모드'(배경 효과 등 상시 애니메이션 끄기)를 설정할 수 있습니다.",
    },
]


def _feature_with_runtime(
    feature: dict[str, Any],
    *,
    screenshot_public: bool,
    sessions_public: bool,
    beta_enabled: bool,
) -> dict[str, Any]:
    """Return a copy of a feature entry reflecting runtime access flags."""
    item = dict(feature)
    if item["id"] == "squad_screenshot":
        if screenshot_public:
            item["access"] = "public"
            item["access_note"] = "현재 공개 활성화 상태 (추후 유료 요금제 전용으로 전환 예정)."
        elif beta_enabled:
            item["access"] = "login_required"
            item["access_note"] = "카카오·구글 로그인 시 무료 이용 가능 (추후 유료 요금제 전용으로 전환 예정)."
        else:
            item["access"] = "admin_only"
            item["access_note"] = "현재 관리자 전용 테스트 중이라 일반 이용자는 사용할 수 없으며, 추후 유료 요금제 전용으로 제공 예정."
    elif item["id"] == "chat_sessions":
        if sessions_public:
            item["access"] = "public"
            item["access_note"] = "현재 공개 활성화 상태 (추후 유료 요금제 전용으로 전환 예정)."
        elif beta_enabled:
            item["access"] = "login_required"
            item["access_note"] = "카카오·구글 로그인 시 무료 이용 가능 (계정 동기화 지원, 추후 유료 요금제 전용으로 전환 예정)."
        else:
            item["access"] = "admin_only"
            item["access_note"] = "현재 관리자 전용 테스트 중이라 일반 이용자는 사용할 수 없으며, 추후 유료 요금제 전용으로 제공 예정."
    elif item["id"] == "ai_custom_prompt":
        if beta_enabled:
            item["access"] = "login_required"
            item["access_note"] = "카카오·구글 로그인 시 무료 이용 가능 (저장 시 안전 검토 적용)."
        else:
            item["access"] = "free"
            item["access_note"] = "로그인 기능이 켜진 환경에서 회원 전용으로 제공됩니다."
    return item


def _faq_with_runtime(
    *,
    screenshot_public: bool,
    beta_enabled: bool,
) -> list[dict[str, str]]:
    """Return FAQ entries aligned with current runtime access flags."""
    faq = [dict(item) for item in SITE_FAQ]
    if screenshot_public:
        faq[0]["a"] = (
            "스쿼드 스크린샷 자동 복구 기능은 현재 공개 테스트 중이라 누구나 이용할 수 있습니다. "
            "정식 유료 요금제 도입 시 유료 전용으로 전환될 수 있습니다(구체적인 가격·일정은 미정)."
        )
    elif beta_enabled:
        faq[0]["a"] = (
            "스쿼드 스크린샷 자동 복구 기능은 현재 카카오·구글 로그인 회원에게 무료로 열려 있습니다. "
            "추후 유료 요금제 전용으로 전환될 예정입니다(구체적인 가격·일정은 미정)."
        )
    return faq


def _pricing_payload(*, screenshot_public: bool, sessions_public: bool, beta_enabled: bool) -> dict[str, Any]:
    """Build current free/paid/beta pricing status from runtime flags."""
    if screenshot_public:
        screenshot_status = "현재 공개 테스트 중(추후 유료 요금제 전용으로 전환 예정)"
    elif beta_enabled:
        screenshot_status = "현재 카카오·구글 로그인 회원에게 무료 개방 중(추후 유료 요금제 전용으로 전환 예정)"
    else:
        screenshot_status = "현재 관리자 전용 테스트 중(추후 유료 요금제 전용 출시 예정)"
    if sessions_public:
        sessions_status = "현재 공개 테스트 중(추후 유료 요금제 전용으로 전환 예정)"
    elif beta_enabled:
        sessions_status = "현재 카카오·구글 로그인 회원에게 무료 개방 중(계정 동기화 지원, 추후 유료 요금제 전용으로 전환 예정)"
    else:
        sessions_status = "현재 관리자 전용 테스트 중(추후 유료 요금제 전용 출시 예정)"
    return {
        "current_model": "기본 기능 전체 무료 (일부 고비용 AI 기능은 추후 유료 요금제 예정)",
        "free_features": [
            "홈 랭커 분포(공식경기·감독모드·오늘의 메타 3줄 브리핑)",
            "메인 AI 챗봇 (추천·스쿼드 구성·비교·공식 정보·커뮤니티 후기·화면 제어)",
            "전적검색 & 원클릭 AI 약점 코칭",
            "스쿼드메이커 (선수 검색·배치·팀컬러·로컬 보관함·포스터 PNG 저장·스쿼드 봇)",
            "편의 기능 (이적시장 수수료 계산기·집중훈련 계산기)",
            "효율 분석 (강화 효율 순위/시뮬레이터·상점 패키지 효율)",
            "넥슨 스쿼드메이커 내보내기",
        ],
        "paid_plan": {
            "status": "준비 중 (가격·정식 출시일·세부 티어는 아직 미정)",
            "planned_paid_features": [
                {
                    "id": "squad_screenshot",
                    "name": "스쿼드 스크린샷 복구 (이미지 인식)",
                    "current_status": screenshot_status,
                },
                {
                    "id": "chat_sessions",
                    "name": "대화 세션 저장 · 이어하기",
                    "current_status": sessions_status,
                },
            ],
            "note": "유료 요금제 가격이나 오픈 일정을 임의로 말하지 말고, 미정인 부분은 아직 확정되지 않았다고 안내할 것.",
        },
        "beta": {
            "closed_beta_active": beta_enabled,
            "note": (
                "로그인하지 않으면 하루 질문 5회(팀 불러오기는 가능). 카카오·구글로 로그인하면 하루 질문 20회와 "
                "대화 기록 저장·이미지로 스쿼드 불러오기 등 모든 기능을 쓸 수 있음."
                if beta_enabled
                else "현재 로그인 없이 이용 가능."
            ),
        },
    }


def _score_text(text: str, terms: list[str], raw_q: str, keywords: list[str] | None = None) -> int:
    low = text.casefold()
    score = 2 if raw_q and raw_q in low else 0
    for t in terms:
        if len(t) >= 2 and t in low:
            score += 1
        elif t in ("@", "#", ">") and t in low:
            score += 2
    if keywords and raw_q:
        for kw in keywords:
            kl = kw.casefold()
            if len(kl) >= 2 and kl in raw_q:
                score += 3
            elif len(kl) == 1 and kl in ("@", "#", ">") and kl in raw_q:
                score += 3
    return score


def lookup_site_guide(
    topic: str = "",
    query: str = "",
    *,
    screenshot_public: bool | None = None,
    sessions_public: bool | None = None,
    beta_enabled: bool | None = None,
) -> dict[str, Any]:
    """Return structured FCLM site guide sections matched by topic and/or query."""
    if screenshot_public is None:
        screenshot_public = os.environ.get("SCREENSHOT_PUBLIC") == "1"
    if sessions_public is None:
        sessions_public = os.environ.get("SESSIONS_PUBLIC") == "1"
    if beta_enabled is None:
        beta_enabled = bool(os.environ.get("SUPABASE_URL", "").strip())

    t = (topic or "").strip().casefold()
    q_raw = (query or "").strip()
    q = q_raw.casefold()
    terms = [tok for tok in re.split(r"[\s,/?·]+", q) if len(tok) >= 1]
    pricing = _pricing_payload(
        screenshot_public=screenshot_public,
        sessions_public=sessions_public,
        beta_enabled=beta_enabled,
    )
    features = [
        _feature_with_runtime(
            f,
            screenshot_public=screenshot_public,
            sessions_public=sessions_public,
            beta_enabled=beta_enabled,
        )
        for f in SITE_FEATURES
    ]
    faq = _faq_with_runtime(screenshot_public=screenshot_public, beta_enabled=beta_enabled)

    reminder = "이 결과에 없는 기능·유료 가격·출시 일정은 추측하지 말고 미정/미지원이라고 안내하세요."

    if q:
        scored_features = []
        for f in features:
            blob = " ".join([
                f["name"], f["where"], f["summary"], f["access_note"],
                " ".join(f["how_to"]), " ".join(f["keywords"]), str(f.get("control_panel") or ""),
            ])
            s = _score_text(blob, terms, q, keywords=f["keywords"])
            if s > 0:
                scored_features.append((s, f))
        scored_features.sort(key=lambda pair: pair[0], reverse=True)
        matched_features = [f for _, f in scored_features[:6]]

        matched_faq = [
            item for item in faq
            if _score_text(item["q"] + " " + item["a"], terms, q, keywords=item["q"].split()) > 0
        ][:4]

        out: dict[str, Any] = {
            "query": q_raw,
            "matched_features": matched_features,
            "matched_faq": matched_faq,
            "policy_reminder": reminder,
        }
        if any(k in q for k in ("유료", "무료", "요금", "가격", "결제", "플랜", "구독", "베타", "스크린", "스샷", "캡처", "세션", "대화 저장", "권한", "관리자", "로그인", "회원", "계정")):
            out["pricing"] = pricing
        if any(k in q for k in ("데이터", "갱신", "업데이트", "시간", "문의", "버그", "오류", "이메일", "메일", "카카오", "오픈채팅", "가이드", "도움", "출처")):
            out["data_and_contact"] = SITE_DATA_AND_CONTACT
        if any(k in q for k in ("전체", "소개", "뭐하", "뭐가", "테마", "다크", "라이트", "사이드바", "경량", "눈")):
            out["overview"] = SITE_OVERVIEW
        if not matched_features and not matched_faq:
            out["feature_directory"] = [{"id": f["id"], "name": f["name"], "where": f["where"], "access": f["access"]} for f in features]
            out["overview"] = SITE_OVERVIEW
            out["pricing"] = pricing
        return out

    if t == "overview":
        return {
            "overview": SITE_OVERVIEW,
            "feature_directory": [
                {"id": f["id"], "name": f["name"], "category": f["category"], "where": f["where"], "access": f["access"]}
                for f in features
            ],
            "pricing": pricing,
            "data_and_contact": SITE_DATA_AND_CONTACT,
            "policy_reminder": reminder,
        }
    if t == "features":
        return {"features": features, "policy_reminder": reminder}
    if t == "pricing":
        return {"pricing": pricing, "policy_reminder": reminder}
    if t == "data":
        return {"data_and_contact": SITE_DATA_AND_CONTACT, "policy_reminder": reminder}
    if t == "faq":
        return {"faq": faq, "pricing": pricing, "policy_reminder": reminder}
    if t == "all":
        return {
            "overview": SITE_OVERVIEW,
            "features": features,
            "pricing": pricing,
            "data_and_contact": SITE_DATA_AND_CONTACT,
            "faq": faq,
            "policy_reminder": reminder,
        }

    return {
        "overview": SITE_OVERVIEW,
        "feature_directory": [
            {"id": f["id"], "name": f["name"], "category": f["category"], "where": f["where"], "access": f["access"]}
            for f in features
        ],
        "pricing": pricing,
        "data_and_contact": SITE_DATA_AND_CONTACT,
        "policy_reminder": reminder,
    }
