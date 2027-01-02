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
        "sidebar_controls": "사이드바 아래 '설정(톱니)' 버튼을 누르면 '사이드바 숨기기'(평소 접어 두기)와 '경량 모드'(배경·번개 등 상시 애니메이션 끄기) 스위치가 펼쳐짐.",
        "theme": "현재 다크 모드 고정(라이트 모드 전환은 잠시 꺼 둔 상태).",
    },
    "guide_url": "/guide",
    "help_command": "/help",
    "tour_url": "/#tour",
    "tour_command": "/help",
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
            "상세의 랭커 이름을 누르면 전적검색·스쿼드 첨부·스쿼드메이커로 보내기·닉네임 복사가 가능하고, 경기장 선수를 누르면 선수 상세·선수 첨부·선수명 복사 메뉴가 열림(PC에서 챗봇 칸으로 끌어다 놓으면 선수 첨부).",
        ],
        "keywords": ["홈", "분포", "포메이션", "팀컬러", "구단가치", "베스트11", "상성", "감독모드", "랭커 통계"],
    },
    {
        "id": "meta_briefing",
        "name": "오늘의 메타 (브리핑 · 급상승 TOP 3 · 티어 커트라인 · 급등/급락 카드)",
        "category": "통계",
        "where": "홈 상단 탭 → 오늘의 메타",
        "control_panel": "챗봇에서 '오늘의 메타 열어줘' 요청 시 open_nav(home, meta)로 바로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "상단 공식경기 | 감독모드 토글에 맞춰 3줄 브리핑, 급상승 선수 TOP 3, 슈퍼 챔피언스·챔피언스 티어 커트라인(ELO·순위 컷), 오늘의 급등·급락 카드를 한 화면에 표시.",
        "how_to": [
            "홈 상단 '오늘의 메타' 탭을 열고 공식경기 | 감독모드를 전환하면 브리핑·급상승 선수·티어 커트라인이 함께 바뀜.",
            "하단 '오늘의 급등 · 급락 카드'에서 급등/급락을 전환할 수 있음.",
            "급상승 선수 TOP 3 또는 급등·급락 카드를 누르면 선수 상세 모달(스탯·랭커 통계·후기 요약)이 열림.",
        ],
        "keywords": ["오늘의 메타", "브리핑", "3줄", "요약", "트렌드", "급상승", "티어 커트라인", "커트라인", "슈챔", "챔스", "급등", "급락", "시세 변동", "상승", "하락"],
    },
    {
        "id": "main_chatbot",
        "name": "메인 AI 챗봇 (단축키 · 명령어 · 화면 제어)",
        "category": "AI",
        "where": "화면 오른쪽 AI 챗봇 칸 (우측 상단 'FCLM이 처음이라면?' 링크로 /guide 이동 가능)",
        "control_panel": "control_panel 지원 (전적검색·홈 분포·오늘의 메타·편의 기능·효율·스쿼드메이커 화면 전환, 둘러보기 시작, 계정 설정 팝업 열기)",
        "access": "free",
        "access_note": "무료 (베타 켜짐 시 미인증 이용자는 하루 체험 횟수 제한 적용 가능)",
        "summary": "랭커 데이터 기반 선수 추천, 스쿼드 구성, 두 선수 비교 패널, 메타/데일리 차트, 넥슨 공식 공지·이벤트·패치, 커뮤니티 카드 후기, 왼쪽 화면 직접 제어와 둘러보기/설정 열기 제공.",
        "how_to": [
            "입력창 '+' 버튼이나 첫 글자 단축키로 스크린샷·#스쿼드 피드 ID·@구단주명·나의 스쿼드 가져오기·> 보고 있는 화면 연결을 바로 실행할 수 있음.",
            "슬래시 명령어: /help (둘러보기 시작), /model (답변 AI 모델 변경), /trace (모델 사고과정 표시 켜기/끄기).",
            "Shift+Enter로 줄바꿈, Tab으로 입력창 예시 질문 채우기, 빈 입력창 Backspace로 붙인 팀·화면·선수 칩 제거.",
        ],
        "keywords": ["챗봇", "질문", "단축키", "슬래시", "명령어", "/help", "/model", "/trace", "둘러보기", "투어", "구경", "나의 스쿼드", "Standard", "Preview", "비교 패널", "후기", "공지", "이벤트", "패치"],
    },
    {
        "id": "site_tour",
        "name": "둘러보기",
        "category": "안내",
        "where": "채팅창 '/help' 입력 · 챗봇에서 '둘러보기 켜줘 / 화면 구경할래' 요청 · 가이드 홈(/guide)의 '둘러보기' 버튼과 메뉴별 카드",
        "control_panel": "챗봇에서 '둘러보기 켜줘', '화면 구경시켜줘', '사용법 직접 보여줘' 요청 시 control_panel(action='start_tour')로 바로 시작",
        "access": "free",
        "access_note": "무료",
        "summary": "봇 아바타가 실제 화면을 돌며 통계·메인 챗봇·사이드바·스쿼드메이커(시범 모드)·전적검색·편의기능·효율을 단계별로 시연하며 안내.",
        "how_to": [
            "채팅창에 '/help'를 입력하거나 챗봇에게 '둘러보기 켜줘'라고 말하면 바로 시작됨.",
            "가이드 홈(/guide)의 카드(통계·메인 챗봇·스쿼드메이커·전적검색·편의기능·효율)를 누르면 그 단계부터 시작됨.",
            "상단 단계 표시를 눌러 원하는 파트로 건너뛰거나, 키보드 ←/→로 이전·다음 이동, Esc 또는 오른쪽 위 '둘러보기 종료' 버튼으로 언제든 종료 가능.",
            "스쿼드메이커 단계는 저장되지 않는 시범 모드로 동작해 기존 스쿼드는 바뀌지 않음.",
        ],
        "keywords": ["둘러보기", "투어", "구경", "/help", "/tour", "온보딩", "사용법", "처음", "시연", "가이드"],
    },
    {
        "id": "my_squad",
        "name": "내 구단주명 등록 & 나의 스쿼드 가져오기",
        "category": "연동",
        "where": "계정 창(마이페이지) → 내 구단주명 / 메인 챗봇 '+' · 스쿼드메이커 '가져오기' · 스쿼드 봇 '+' → 나의 스쿼드 가져오기",
        "control_panel": "챗봇에서 '내 구단주명 등록 열어줘' 요청 시 open_account(coach)로 바로 열림",
        "access": "login_required",
        "access_note": "카카오·구글 로그인 시 이용 가능 (계정에 구단주명 저장)",
        "summary": "계정에 본인 FC온라인 구단주명을 저장해 두고, 매번 입력하지 않고 버튼 한 번으로 메인 챗봇과 스쿼드메이커에 내 팀을 불러오는 기능.",
        "how_to": [
            "로그인 후 계정 창(사이드바 내 이름) → '내 구단주명' 팝업에 닉네임을 입력해 저장.",
            "이후 메인 챗봇 '+', 스쿼드메이커 '가져오기' 버튼, 스쿼드 봇 '+'에서 '나의 스쿼드'를 누르면 바로 불러옴.",
            "아직 구단주명을 등록하지 않았다면 자동으로 계정 창의 '내 구단주명' 입력 팝업으로 안내됨.",
        ],
        "keywords": ["내 구단주명", "나의 스쿼드", "내 스쿼드", "내 팀", "원클릭", "마이페이지", "닉네임 등록", "계정"],
    },
    {
        "id": "team_attach_nickname",
        "name": "@구단주명 팀 불러오기 & 플레이스타일 분석",
        "category": "AI",
        "where": "메인 챗봇 빈 입력창 '@' 또는 '+' 메뉴 / 전적검색 상단 '@팀 불러오기' / 스쿼드메이커 '가져오기' 버튼 · 스쿼드 봇 '+' 메뉴",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "구단주의 최근 경기 선발 11명을 불러와 약점 진단·업그레이드·급여 정리 및 최근 최대 20경기 플레이스타일(공격 성향·득실점 경로·패스·점유율)을 분석.",
        "how_to": [
            "빈 채팅 입력창에 '@'를 치거나 '+' 메뉴(스쿼드메이커는 '가져오기' 버튼)에서 '구단주명으로 스쿼드 가져오기'를 선택하고 공식경기/감독모드 구분 후 닉네임을 입력.",
            "최근 공식·친선경기 선발 기준이라 최근 경기 기록이 필요하며, 넥슨 API 기준 약 2시간 전 경기까지 반영됨.",
        ],
        "keywords": ["@", "구단주명", "팀 불러오기", "플레이스타일", "약점", "진단", "최근 경기", "선발"],
    },
    {
        "id": "team_attach_feed",
        "name": "#스쿼드 피드 ID 불러오기",
        "category": "AI",
        "where": "메인 챗봇 빈 입력창 '#' 또는 '+' 메뉴 / 스쿼드메이커 '가져오기' 버튼 · 스쿼드 봇 '+' 메뉴",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "넥슨 공식 스쿼드메이커의 공개 피드 ID(영문·숫자 15자)로 선발 11명을 불러와 스쿼드 평가·추천·캔버스 편집에 활용.",
        "how_to": [
            "빈 채팅 입력창에 '#'을 치거나 '+' 메뉴(스쿼드메이커는 '가져오기' 버튼)에서 '피드 ID'를 선택해 15자 피드 ID 입력.",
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
        "summary": "상위 10,000명 랭커 목록 조회 및 구단주별 티어, 30일 ELO/랭킹 추이, 선발 스쿼드, 베스트·워스트 플레이어, TOP 10,000 랭커 평균 대비 내 위치, 최근 경기 상세 박스스코어, AI 약점 코칭을 제공.",
        "how_to": [
            "구단주명 검색 또는 랭커 목록(공식경기/감독모드, 랭킹순/구단가치순 정렬)에서 구단주를 클릭해 전적 조회.",
            "베스트·워스트 플레이어: 포지션·역할군 세부 스탯을 종합한 기여도 점수(포지션 평균 50점 기준)와 자동 선정 이유 태그를 보여 줌.",
            "TOP 10,000 랭커 평균 대비 내 위치: 승률·구단가치 상위 %와 득점·점유율·패스·태클 성공률 비교 바를 제공.",
            "최근 경기 기록을 클릭하면 양 팀 스탯 비교 바, 득점 타임라인, 선수별 평점·MOM·스탯 박스스코어가 펼쳐짐.",
            "상단 버튼으로 '@팀 불러오기', '스쿼드메이커로 보내기', 'AI 약점 코칭'(클릭 시 최근 경기 요약·득실점·패스 지표를 담아 메인 챗봇에서 바로 코칭 시작) 실행 가능.",
        ],
        "keywords": ["전적", "전적검색", "랭킹 추이", "티어", "득실점", "약점 코칭", "AI 약점 코칭", "구단주 검색", "베스트", "워스트", "기여도", "박스스코어", "득점 타임라인", "랭커 평균", "내 위치", "MOM"],
    },
    {
        "id": "player_detail_modal",
        "name": "선수 상세 정보 (랭커 통계 · 유저 후기 AI 요약)",
        "category": "통계",
        "where": "스쿼드메이커 선수 옆 ⓘ / 홈·전적검색·추천 스쿼드 경기장 선수 클릭 → '선수 상세' / 오늘의 메타 급상승·급등·급락 카드 클릭",
        "control_panel": None,
        "access": "free",
        "access_note": "기본 스탯·특징·클럽 경력·랭커 통계는 무료 / '후기' 탭(유저 후기 AI 요약)은 카카오·구글 로그인 회원 전용",
        "summary": "1~13강과 팀컬러 보너스(+0~+9)별 능력치·시세, 특징·클럽 경력, 랭커 통계(8강·11강 획득 특성 비율 + TOP 10,000 평균 스탯), 유저 후기 AI 요약을 한 창에서 확인.",
        "how_to": [
            "스쿼드메이커 검색 목록의 ⓘ 버튼, 경기장 선수 클릭 → '선수 상세', 또는 오늘의 메타의 급상승·급등·급락 카드를 눌러 열기.",
            "상단에서 강화 단계(1~13강)와 팀컬러 보너스(+0~+9)를 바꿔 반영된 능력치를 확인.",
            "'특징'·'클럽 경력'·'랭커 통계'(8강·11강 획득 특성 및 TOP 10,000 랭커 스탯)·'후기'(로그인 시 AI 요약과 긍·부정 키워드 하이라이트) 4개 탭을 전환해 확인.",
        ],
        "keywords": ["선수 상세", "선수 정보", "랭커 통계", "8강 특성", "11강 특성", "획득 특성", "후기", "후기 요약", "유저 후기", "클럽 경력", "시세"],
    },
    {
        "id": "squad_maker",
        "name": "스쿼드메이커 & 스쿼드 봇 · 포스터 저장",
        "category": "빌더",
        "where": "사이드바 → 스쿼드메이커 (/squad-maker)",
        "control_panel": "챗봇에서 '스쿼드메이커 열어줘' 요청 시 open_nav(squad-maker)로 열림",
        "access": "free",
        "access_note": "무료 (보관함·관심 선수 계정 동기화는 로그인 필요, 스크린샷 가져오기는 런타임 정책 따름)",
        "summary": "선발 11명+후보 7명(총 18인) 구성, 급여(315 상한)·OVR·스쿼드 가치·팀컬러 실시간 계산, PC 다중 선택, 계정 동기화 보관함/관심 선수, 스쿼드 이미지 6종 저장, 스쿼드 AI 봇 편집을 제공.",
        "how_to": [
            "오른쪽 기본 화면은 '선수 검색 / 관심 선수(☆, 최대 60명 · 로그인 시 계정 동기화)'이며, 둥근 봇 아바타(PC 오른쪽 아래 · 모바일 제목 옆)를 눌러 스쿼드 봇을 엶.",
            "왼쪽 도구: '가져오기' 버튼(나의 스쿼드·구단주명·피드 ID·스크린샷), '톱니'(일괄 강화·가격 표시, 모바일 초기화), '포메이션', '저장'(보관함에 저장하기·스쿼드 이미지 저장하기·메인 챗봇으로 보내기).",
            "PC에서 경기장 빈 곳을 드래그하면 여러 명을 한 번에 선택해 방향키 이동·일괄 강화·2명 VS 비교·챗봇 일괄 질문 가능(Ctrl/⌘+드래그 추가, Delete 제외, Ctrl/⌘+Z 되돌리기).",
            "스쿼드 보관함(최대 20개)과 관심 선수는 로그인 시 계정에 자동 저장되어 다른 기기에서도 이어 볼 수 있음.",
            "'저장 → 스쿼드 이미지 저장하기'에서 6종 디자인(기본 · 카드형 · 매거진 · Y2K 페이스 체크 · 픽셀 XI · 수묵화) 선택, 미니페이스온 교체, PNG 다운로드 지원.",
        ],
        "keywords": ["스쿼드메이커", "스쿼드 봇", "가져오기", "후보", "일괄 강화", "보관함", "이미지 저장", "포스터", "미니페이스온", "가격 표시", "팀컬러", "관심 선수", "즐겨찾기", "VS", "다중 선택", "드래그", "카드형", "수묵화", "매거진", "픽셀", "Y2K", "메인 챗봇으로 보내기", "계정 동기화"],
    },
    {
        "id": "squad_screenshot",
        "name": "스쿼드 스크린샷 복구 (이미지 인식)",
        "category": "AI",
        "where": "메인 챗봇 입력창 '+' 메뉴(스크린샷으로 스쿼드 가져오기) 및 스쿼드메이커 '가져오기' 버튼 · 스쿼드 봇 '+' 메뉴",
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
        "where": "메인 챗봇 우측 상단 대화 목록 아이콘",
        "control_panel": None,
        "access": "admin_only",
        "access_note": "현재 관리자 전용 테스트 중이며 일반 이용자는 사용할 수 없음. 추후 유료 요금제 전용 기능으로 출시 예정.",
        "summary": "메인 AI 챗봇 대화와 추천 스쿼드·비교 카드를 최대 30개까지 계정에 자동 저장하고, 새 대화·검색·이름 변경·다중 선택 삭제·문맥 이어하기를 지원.",
        "how_to": [
            "메인 챗봇 우측 상단 대화 목록 아이콘으로 저장된 대화를 열어 이전 상담을 이어가거나 새 대화를 시작할 수 있음.",
            "대화 목록 상단 휴지통 아이콘을 눌러 여러 대화를 체크한 뒤 한 번에 삭제할 수 있음.",
        ],
        "keywords": ["세션", "대화 저장", "이전 대화", "대화 기록", "이어하기", "새 대화", "선택 삭제", "일괄 삭제", "유료", "관리자"],
    },
    {
        "id": "ai_custom_prompt",
        "name": "AI 맞춤 지침",
        "category": "AI",
        "where": "계정 창(마이페이지) → 'AI 맞춤 지침' 메뉴 클릭 시 열리는 팝업",
        "control_panel": "챗봇에서 'AI 맞춤 지침 열어줘' 요청 시 open_account(prompt)로 바로 열림",
        "access": "login_required",
        "access_note": "카카오·구글 로그인 시 무료 이용 가능 (저장 시 안전 검토 적용).",
        "summary": "로그인 회원이 최대 200자까지 말투·선호 팀컬러·포메이션·강화대 등 개인 지침을 저장하고 메인 챗봇·스쿼드메이커 적용 범위를 각각 선택할 수 있음 (저장 시 안전 검토 적용).",
        "how_to": [
            "로그인 후 계정 창을 열어 'AI 맞춤 지침' 메뉴를 눌러 팝업을 연 뒤, 원하는 말투나 선호 조건을 200자 이내로 입력.",
            "하단 체크박스로 메인 챗봇·스쿼드메이커 적용 범위를 각각 고른 뒤 화살표(저장) 버튼을 누르면 안전 검토 후 계정에 저장됨.",
            "입력 칸을 비우고 화살표(저장) 버튼을 누르면 저장된 지침이 삭제됨.",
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
        "summary": "기본 수수료 40%에서 PC방·TOP CLASS 기본 할인과 선수별 쿠폰(%)을 적용한 최종 수령 금액 계산.",
        "how_to": [
            "처음에는 판매 금액 칸만 보이고, 금액(예: '1억 2000만')을 치기 시작하면 수량·할인 칸과 받는 돈이 펼쳐짐. 수량(최대 100개)을 넣고, 쿠폰을 쓰면 쿠폰 스위치를 켜 할인율(5% 단위, 0~100%)을 맞추면 받는 돈과 수수료(수수료율)를 바로 보여 줌. 수수료가 빠진 과정은 '내역 보기'로 펼쳐 볼 수 있음.",
            "TOP CLASS(20%)·프리미엄 PC방(30%) 할인은 켜 두면 이 기기에 기억됨.",
            "'+ 다른 선수도 함께 계산'으로 여러 선수를 묶어 한 번에 합산 가능. 새로 추가한 선수는 바로 위 선수의 쿠폰을 이어받음.",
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
        "summary": "선수·포지션·강화 단계·팀컬러 보너스 기준으로 다음 OVR까지 필요한 최소 훈련 횟수와 추천 분배 계산.",
        "how_to": [
            "선수 이름을 검색해 고른 뒤 포지션·강화·팀컬러 보너스를 맞추면 오버롤·체감 기준 추천 버튼으로 훈련 횟수를 자동 배분할 수 있음.",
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
        "summary": "강화 단계별 회수율/1회 기대 손익 순위와 특정 선수 시뮬레이터(성공 시 실수령액·실패 시 복구 기댓값·부스트 게이지·시세 직접 수정) 제공.",
        "how_to": [
            "판매 방식(PC방·집·실사용)·TOP CLASS·수수료 쿠폰을 고르면 적용 수수료에 맞춰 회수율·기대 손익을 다시 계산.",
            "'단계별 효율 순위'에서 회수율/기대 수익 순으로 찾거나, '선수별 시뮬레이터'에서 재료를 바꿔 시뮬레이션 가능.",
        ],
        "keywords": ["강화 효율", "강화", "회수율", "기댓값", "기대값", "시뮬레이터", "손익", "복구", "재료값", "효율"],
    },
    {
        "id": "shop_efficiency",
        "name": "상점 효율 분석",
        "category": "효율",
        "where": "사이드바 → 효율 (/efficiency) → 상점 효율",
        "control_panel": "챗봇에서 '상점 효율 보여줘' 요청 시 open_nav(efficiency, shop)으로 열림",
        "access": "free",
        "access_note": "무료",
        "summary": "상점 분류별 패키지의 총 기대 BP(하위 10%·중간값·평균·상위 10%), 효율 점수(1FC당 BP÷1,000, 마일리지는 1MP당 BP), 안정형·균형형·도박형 유형을 비교하고, 보유 FC/마일리지 예산에 맞는 최적 패키지 조합을 추천. 상품을 가상으로 까 보는 개봉 시뮬레이터 포함.",
        "how_to": [
            "'예산별 추천받기'를 열어 보유 FC/마일리지를 넣고 성향(평균 최고·안정형 우선·대박형 우선)을 고르면 구매제한을 반영한 추천 조합을 바로 계산.",
            "상품을 누르면 구성품·확률별 결과를 보고, '개봉' 버튼으로 실제 확률대로 까 볼 수 있음(BP는 쓰이지 않음). 추천 조합도 '추천 상품 까보기'로 한꺼번에 까 볼 수 있음.",
            "챗봇에 '3만 FC 뭐 사?'처럼 물으면 왼쪽 상점 탭이 함께 열림.",
            "유형 필터(안정형·균형형·도박형, 패키지·선수팩·상자·BP)와 정렬로 상품을 비교하고, 상품 상세에서 넥슨 공식 확률표·웹상점으로 이동 가능.",
        ],
        "keywords": ["상점 효율", "상점", "패키지", "FC 아이템", "마일리지", "스페셜 상점", "확률표", "효율"],
    },
    {
        "id": "squad_to_maker",
        "name": "추천 스쿼드 ↔ 스쿼드메이커 양방향 연동",
        "category": "연동",
        "where": "추천 스쿼드 패널 제목 옆 '스쿼드메이커로 보내기' / 스쿼드메이커 '저장 → 메인 챗봇으로 보내기'",
        "control_panel": None,
        "access": "free",
        "access_note": "무료",
        "summary": "챗봇이 추천한 스쿼드를 스쿼드메이커 캔버스로 옮겨 수정하거나, 스쿼드메이커에서 짠 팀을 메인 챗봇으로 보내 진단·추천을 이어 갈 수 있음.",
        "how_to": [
            "추천 스쿼드 답 아래 '스쿼드 열기'로 패널을 열고 '스쿼드메이커로 보내기'를 누르면 캔버스에 그대로 옮겨짐(되돌리기로 이전 상태 복구 가능).",
            "반대로 스쿼드메이커 '저장 → 메인 챗봇으로 보내기'를 누르면 현재 스쿼드가 메인 챗봇에 첨부되어 분석·질문을 이어 갈 수 있음.",
            "넥슨 공식 스쿼드메이커로 내보내는 기능은 없음.",
        ],
        "keywords": ["스쿼드메이커로 보내기", "메인 챗봇으로 보내기", "내보내기", "추천 스쿼드", "캔버스", "연동"],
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
        "shortcut": "채팅 입력창에 /help (둘러보기 시작)",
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
        "a": "아니요. FCLM은 넥슨 로그인 정보나 비밀번호를 받지 않습니다.",
    },
    {
        "q": "챗봇에서 바로 쓸 수 있는 단축키나 명령어가 뭐가 있나요?",
        "a": "빈 입력창에서 @ (구단주명 팀 첨부), # (스쿼드 피드 ID 첨부), > (보고 있는 왼쪽 화면 연결)와 '+' 메뉴의 '나의 스쿼드 가져오기'·'스크린샷으로 스쿼드 가져오기'를 쓸 수 있고, /help (둘러보기), /model (답변 AI 모델 변경), /trace (사고과정 표시 전환) 명령어를 지원합니다.",
    },
    {
        "q": "사이드바가 안 보이거나 눈 내리는 애니메이션을 끄고 싶어요.",
        "a": "왼쪽 사이드바 아래 '설정(톱니)' 버튼을 누르면 '사이드바 숨기기'(평소 접어 두기)와 '경량 모드'(배경 효과·번개 등 상시 애니메이션 끄기) 스위치가 펼쳐집니다.",
    },
    {
        "q": "사이트 사용법을 직접 따라가며 보고 싶어요 (둘러보기).",
        "a": "채팅창에 '/help'를 입력하거나 챗봇에게 '둘러보기 켜줘'라고 말하면 봇 아바타와 함께 주요 기능을 시연하며 둘러볼 수 있습니다. 가이드 홈(/guide)의 '둘러보기' 버튼이나 메뉴별 카드로도 시작할 수 있습니다.",
    },
    {
        "q": "관심 선수와 스쿼드 보관함은 다른 기기에서도 보이나요?",
        "a": "네. 카카오·구글 로그인 후 저장한 관심 선수(최대 60명)와 스쿼드 보관함(최대 20개)은 계정에 자동 동기화되어 다른 기기에서도 그대로 이어 볼 수 있습니다.",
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
    elif item["id"] == "my_squad":
        if beta_enabled:
            item["access"] = "login_required"
            item["access_note"] = "카카오·구글 로그인 시 이용 가능 (계정에 구단주명 저장)."
        else:
            item["access"] = "free"
            item["access_note"] = "현재 로컬 환경에서 구단주명을 저장해 이용할 수 있습니다."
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
            "홈 랭커 분포(공식경기·감독모드) 및 오늘의 메타(3줄 브리핑·급상승 TOP 3·슈챔/챔스 커트라인·급등/급락 카드)",
            "메인 AI 챗봇 (추천·스쿼드 구성·비교·공식 정보·커뮤니티 후기·화면 제어·둘러보기 실행)",
            "전적검색 (상세 박스스코어·베스트/워스트 플레이어·TOP 10,000 랭커 평균 대비 내 위치·AI 약점 코칭)",
            "선수 상세 모달 (강화·팀컬러 능력치·랭커 통계 — 후기 AI 요약은 로그인 회원 전용)",
            "스쿼드메이커 (선수 검색·다중 선택·팀컬러·6종 포스터 PNG 저장·스쿼드 봇·메인 챗봇 양방향 연동)",
            "편의 기능 (이적시장 수수료 계산기·집중훈련 계산기)",
            "효율 분석 (강화 효율 순위/시뮬레이터·상점 패키지 효율)",
            "둘러보기 (봇 아바타가 실제 화면을 돌며 사용법 안내)",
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
                "대화 기록·관심 선수·스쿼드 보관함 계정 동기화, 내 구단주명 등록, AI 맞춤 지침, "
                "선수 상세 유저 후기 AI 요약, 스크린샷 스쿼드 가져오기 등 모든 기능을 쓸 수 있음."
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
        if any(k in q for k in ("유료", "무료", "요금", "가격", "결제", "플랜", "구독", "베타", "스크린", "스샷", "캡처", "세션", "대화 저장", "권한", "관리자", "로그인", "회원", "계정", "보관함", "관심 선수", "구단주명", "후기 요약")):
            out["pricing"] = pricing
        if any(k in q for k in ("데이터", "갱신", "업데이트", "시간", "문의", "버그", "오류", "이메일", "메일", "카카오", "오픈채팅", "가이드", "도움", "출처")):
            out["data_and_contact"] = SITE_DATA_AND_CONTACT
        if any(k in q for k in ("전체", "소개", "뭐하", "뭐가", "테마", "다크", "라이트", "사이드바", "경량", "눈", "투어", "구경", "둘러보기", "설정")):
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
