"""FastAPI app: JSON API over the chatbot tools + a single static page."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import sys
import threading
import time
import uuid
from collections import OrderedDict, deque
from collections.abc import Callable, Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, closing, contextmanager
from copy import deepcopy
from datetime import datetime
from html import escape as html_escape
from urllib.parse import urlsplit
from pathlib import Path
from typing import Annotated, Any, Literal

import anyio
import httpx

from ..chatbot import research
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException
from pydantic import BaseModel, Field

from .. import official
from ..analytics import (
    ALL_RANKERS,
    DEFAULT_SHOP_CATALOG,
    DEFAULT_SHOP_PROBABILITIES,
    card_training_info,
    list_unvalued_items,
    market_price_movers,
    position_picks,
    position_stat_baselines,
    query_shop_efficiency,
    query_shop_item_detail,
    ranker_benchmarks,
    ranker_profile,
    recommend_shop_packages,
    search_cards_for_tools,
    search_rankers,
    tier_cutlines,
    upgrade_card_detail,
    upgrade_top,
)
from ..chatbot import player_search as dc_player_search
from ..analytics.rankers import SQUAD_VALUE_BAND_MAP
from ..chatbot.llm import BUBBLE_END, LUNA_MODEL, RESET, Cancelled, Recheck, ResearchStep, Thought, ToolCall, ToolResult, describe_error
from ..chatbot.router import (
    CUSTOM_PROMPT_MAX_LEN,
    REFUSAL,
    Route,
    classify,
    jev_ready,
    normalize_custom_prompt,
    review_custom_prompt,
)
from ..chatbot.rules import RuleBot
from ..chatbot.tools import MODE_TOOLS, MODES, SQUAD_MAKER_LINEUP_TOOLS, ToolError, Toolbox, _parse_squad_value_range, normalize_formation, runs_without_db
from ..market.money import format_bp
from ..pipeline.formation import DEFAULT_TABLE_PATH
from ..pipeline.ranker_stats import ensure_ranker_stats_schema
from ..storage import Storage
from ..tiers import division_name, resolve_tier_icon, tier_icon_url
from .card_cache import LiveCardCache
from .chatlog import ChatLog
from .playercompare import compare_players
from .squadfeed import SLOTS, FeedError, attached_view, panel_snapshot, recorded_view, squad_view
from .squad_maker import (
    apply_partial_lineup,
    apply_squad_edit,
    build_squad_from_screenshot,
    card_other_seasons,
    card_ranker_stats,
    enrich_cards as enrich_squad_cards,
    ensure_edit_cards_cached,
    format_attached_for_squad_maker,
    format_squad_state_for_model,
    hydrate_card_details,
    keep_other_starters,
    materialize_card,
    normalize_squad_state,
    price_note,
    search_datacenter_live,
    search_squad_maker_cards,
    squad_maker_card_detail,
    squad_maker_meta,
    squad_state_from_view,
    swap_context,
)
from .team import MANAGER_MATCH_TYPE, SUB, Team, TeamNotFound, fetch_feed, fetch_team
from ..cloud import push_shop_files
from ..config import KST
from ..crawler.shop import (
    PROBABILITY_PAGE_URL,
    _collect_extractor_targets,
    build_extractor_js,
    collect_known_prob_titles,
    collect_missing_targets,
    import_probability_payload,
    sync_webshop,
)

log = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).parent / "static"
GUIDE_TOPICS = ("data",)  # /guide/<주제> → static/guide-<주제>.html
OLD_GUIDE_TOPICS = ("screen", "ask", "team", "feed", "record", "squad", "etc")  # 둘러보기로 바뀌어 없앤 페이지: 옛 주소는 가이드 홈으로
SPA_PAGES: dict[str, dict[str, str]] = {
    "/record": {
        "title": "전적검색 | FCLM",
        "description": "FC온라인 구단주 전적검색 — 공식경기·감독모드 티어, 30일 랭킹 추이, 최근 15경기 득실점 경로와 플레이스타일 분석을 확인하세요.",
    },
    "/tools": {
        "title": "편의 기능 | FCLM",
        "description": "FC온라인 이적시장 수수료 계산기(PC방·TOP CLASS·쿠폰)와 선수 스탯 집중훈련 계산기를 한곳에서 이용하세요.",
    },
    "/efficiency": {
        "title": "효율 분석 | FCLM",
        "description": "FC온라인 강화 단계별 회수율·기대 손익 시뮬레이터와 넥슨 공식 확률표 기반 웹상점 패키지 효율 순위를 확인하세요.",
    },
    "/squad-maker": {
        "title": "스쿼드메이커 | FCLM",
        "description": "FC온라인 11명 스쿼드를 직접 구성하고 AI 코치와 대화하며 선수 보강·급여 최적화까지 한 번에 해결하세요.",
    },
}
SPA_PATHS: tuple[str, ...] = tuple(SPA_PAGES)
SITE = "https://fclm.kr"  # 검색엔진에 알리는 대표 주소 (fclm.onrender.com도 같은 앱이라 canonical은 이쪽으로)
MAX_SESSIONS = 200
MAX_CACHED = 500  # 캐시에 두는 첫 질문 답 수
BUSY_MESSAGE = "지금 서버가 붐벼서 답하지 못했어요. 잠시 후 다시 물어봐 주세요."
DEEPSEEK_MODEL = "deepseek/deepseek-v4.1-flash-eco"  # /model deepseek (OpenGateway, 서버 환경 변수 OPENGATEWAY_API_KEY)
DEEPSEEK_BASE_URL = "https://apis.opengateway.ai/v1"
# 기본(/model 없을 때)·/model gpt는 llm.LUNA_MODEL (OpenRouter, OpenAI 제공사로 고정 — 2026-11-12 평가와 같은 설정)
SQUAD_VISION_MODEL = os.environ.get("SQUAD_VISION_MODEL") or "deepseek/deepseek-v4.1-flash-1214"
SQUAD_VISION_FALLBACK = os.environ.get("SQUAD_VISION_FALLBACK") or "anthropic/claude-haiku-5.5"
LONG_DEADLINE = 360.0  # 모델로 답하는 질문의 대기 상한(초)
WRAP_UP_AFTER = 300.0  # 이만큼 지나면 더 부르지 않고 생각도 끈 채 지금까지의 결과로 답을 쓴다
WARM_FORMATIONS, WARM_TEAM_COLORS = 15, 20  # 서버가 켜질 때 미리 계산할 상세 (화면의 더보기 범위와 같게)
# 다른 탭을 처음 열 때 화면이 보내는 기본 조회 (같은 주소로 불러 같은 캐시 키에 담는다)
WARM_URLS = (
    "/api/rankers?mode=official&page=1&size=12&sort_by=rank&order=asc",
    "/api/squad-maker/meta",
    "/api/squad-maker/cards?sort=ovr&grade=8&limit=30",
    "/api/efficiency/upgrade?grade=7&sale_type=pc&top_class=true&coupon=40&sort=return_rate&min_price=1000000&limit=30",
)
FEEDBACK_PER_HOUR = 60  # 👍/👎: 한 사람이 1시간에
VISIT_PER_HOUR = 120  # 방문 기록: 한 IP가 1시간에 (UA를 바꿔 가며 기록을 늘리는 것을 막는다)
TEAM_PER_HOUR = 20  # @닉네임 팀 불러오기: 한 사람이 1시간에 (넥슨 API 4~5회씩)
TEAM_CACHE_SECONDS = 600  # 같은 닉네임은 이 동안 다시 부르지 않는다
SQUAD_TOOLS = ("recommend_squad", "check_squad")
DEEP_LABEL = {"deep": "DeepSeek V4.1 Flash Eco 생각 끔", "deep_r": "DeepSeek V4.1 Flash Eco 생각 켬"}
LUNA_LABEL = {"luna": "GPT-6 Luna 생각 끔", "luna_r": "GPT-6 Luna 생각 켬"}


TRIAL_PER_VISITOR = 5  # 로그인하지 않은 방문자의 하루 체험 질문 수
LABS_PER_DAY = 1  # /labs 웹 조사: 관리자 말고는 한 사람(회원)이 하루에 실제로 조사한 횟수
TRIAL_USED = "체험 질문을 다 썼어요. 로그인하면 하루 20개까지 물어볼 수 있어요."


class RateLimit:
    """Questions per person per minute and per day, and for the whole service per day — the model budget
    is shared by everyone. A person is the visitor's IP as the tunnel or proxy passes it (see chat())."""

    def __init__(self, per_minute: int = 6, per_day: int = 60, total_per_day: int = 300, now: Callable[[], float] = time.time):
        self.per_minute, self.per_day, self.total_per_day, self.now = per_minute, per_day, total_per_day, now
        self.recent: dict[str, deque[float]] = {}
        self.today: dict[str, int] = {}
        self.keys: dict[str, int] = {}  # 회원(u-…)·관리자·체험 방문자별 오늘 질문 수
        self.total, self.day = 0, None
        self.lock = threading.Lock()

    def seed(self, counts: dict[str, int]) -> None:
        """Refill today's beta-key counters (and the service total) from the log after a restart."""
        with self.lock:
            self.day = datetime.fromtimestamp(self.now(), KST).date()
            for k, n in counts.items():
                self.keys[k] = self.keys.get(k, 0) + n
                self.total += n

    def used(self, key: str) -> int:
        """Today's (KST) questions counted for `key`, without counting one."""
        with self.lock:
            return self.keys.get(key, 0) if self.day == datetime.fromtimestamp(self.now(), KST).date() else 0

    def check(self, who: str, key: str | None = None, key_per_day: int = 0, trial_per_day: int = 0) -> str | None:
        """Counts one question; returns why it is refused instead (nothing is counted then).
        With a beta `key` the day's limit is the key's (key_per_day) instead of the visitor's; the per-minute limit stays per IP.
        A "trial-…" key (a visitor without a beta key) is also refused (TRIAL_USED) once all trial questions today reach trial_per_day."""
        with self.lock:
            now = self.now()
            day = datetime.fromtimestamp(now, KST).date()
            if day != self.day:  # 한국 시간 자정에 하루 횟수를 비운다
                self.today.clear()
                self.keys.clear()
                self.total, self.day = 0, day
            recent = self.recent.setdefault(who, deque())
            while recent and recent[0] <= now - 60:
                recent.popleft()
            if self.total >= self.total_per_day:
                return "오늘 서비스 전체 질문 수가 다 찼어요. 내일 다시 물어봐 주세요."
            if key and key.startswith("trial-") and sum(n for k, n in self.keys.items() if k.startswith("trial-")) >= trial_per_day:
                return TRIAL_USED
            if key and self.keys.get(key, 0) >= key_per_day:
                if key.startswith("trial-"):
                    return TRIAL_USED
                return f"오늘 질문 수({key_per_day}개)를 다 썼어요. 내일 다시 물어봐 주세요."
            if not key and self.today.get(who, 0) >= self.per_day:
                return f"하루 질문 수({self.per_day}개)를 다 썼어요. 내일 다시 물어봐 주세요."
            if len(recent) >= self.per_minute:
                return f"질문이 너무 빨라요. 1분에 {self.per_minute}개까지 물어볼 수 있어요. 잠시 후 다시 물어봐 주세요."
            recent.append(now)
            if key:
                self.keys[key] = self.keys.get(key, 0) + 1
            else:
                self.today[who] = self.today.get(who, 0) + 1
            self.total += 1
            return None


class Accounts:
    """Supabase login: a request's `Authorization: Bearer <access token>` → (user id, roles). No SUPABASE_URL = login off.
    The token is checked with Supabase (/auth/v1/user) and the roles are read from the user_roles table with the same token
    (row-level security shows a user only their own rows), so the server needs no secret key. Answers are cached per token
    for TTL seconds; a network failure is not cached (that request just counts as a guest)."""

    TTL = 300

    def __init__(self, url: str, anon_key: str, per_day: int = 30, closed: bool = False, trial_per_day: int = 0,
                 client: Any = None, now: Callable[[], float] = time.monotonic):
        self.url, self.anon_key = url.rstrip("/"), anon_key
        self.per_day, self.closed, self.trial_per_day = per_day, closed, trial_per_day
        self.client, self.now = client, now
        self.cache: OrderedDict[str, tuple[float, tuple[str, frozenset[str]] | None]] = OrderedDict()
        self.meta_cache: dict[str, dict[str, Any]] = {}
        self.lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        return bool(self.url and self.anon_key)

    def user(self, token: str | None) -> tuple[str, frozenset[str]] | None:
        if not (self.enabled and token):
            return None
        tid = hashlib.sha256(token.encode()).hexdigest()
        with self.lock:
            if (hit := self.cache.get(tid)) and hit[0] > self.now():
                return hit[1]
        headers = {"apikey": self.anon_key, "Authorization": f"Bearer {token}"}
        client = self.client or _http()
        meta: dict[str, Any] = {}
        try:
            res = client.get(f"{self.url}/auth/v1/user", headers=headers, timeout=5)
            found = None
            if res.status_code == 200:
                body = res.json()
                raw_meta = body.get("user_metadata")
                if isinstance(raw_meta, dict):
                    meta = dict(raw_meta)
                rows = client.get(f"{self.url}/rest/v1/user_roles", params={"select": "role"}, headers=headers, timeout=5)
                rows.raise_for_status()
                found = (body["id"], frozenset(r["role"] for r in rows.json()))
            elif res.status_code not in (401, 403):
                res.raise_for_status()
        except Exception:  # Supabase가 안 되면 이번 요청만 손님으로 (캐시하지 않는다)
            log.warning("supabase login check failed", exc_info=True)
            return None
        with self.lock:
            self.cache[tid] = (self.now() + self.TTL, found)
            if found is not None:
                self.meta_cache[tid] = meta
            else:
                self.meta_cache.pop(tid, None)
            while len(self.cache) > 2000:
                old_tid, _ = self.cache.popitem(last=False)
                self.meta_cache.pop(old_tid, None)
        return found

    def metadata(self, token: str | None) -> dict[str, Any]:
        if not token or self.user(token) is None:
            return {}
        tid = hashlib.sha256(token.encode()).hexdigest()
        with self.lock:
            return dict(self.meta_cache.get(tid) or {})

    def update_metadata(self, token: str, patch: dict[str, Any]) -> dict[str, Any]:
        acct = self.user(token)
        if acct is None:
            raise ValueError("unauthorized")
        tid = hashlib.sha256(token.encode()).hexdigest()
        headers = {"apikey": self.anon_key, "Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        client = self.client or _http()
        res = client.put(f"{self.url}/auth/v1/user", headers=headers, json={"data": patch}, timeout=5)
        res.raise_for_status()
        body = res.json() if getattr(res, "content", b"") else {}
        with self.lock:
            if isinstance(body, dict) and isinstance(body.get("user_metadata"), dict):
                updated = dict(body["user_metadata"])
            else:
                updated = {**(self.meta_cache.get(tid) or {}), **patch}
            self.meta_cache[tid] = updated
            for k, (_, val) in self.cache.items():
                if val is not None and val[0] == acct[0]:
                    self.meta_cache[k] = dict(updated)
            return dict(updated)


VISIT_PATHS = {"/", *SPA_PATHS, "/guide", "/changelog", "/privacy", *(f"/guide/{t}" for t in GUIDE_TOPICS)}
VISIT_DEDUPE = 1800  # 초: 같은 방문자·페이지는 이만큼에 한 번만 기록
MOBILE_UA = re.compile(r"Mobi|Android|iPhone|iPad", re.I)


class VisitTracker:
    """Visit ids and the 30-minute duplicate filter. The id is the first 12 hex of HMAC(day key, IP + User-Agent); the day key is derived
    from `salt` and the KST date, so it is the same after a restart and different every day. IP and User-Agent are never stored."""

    def __init__(self, salt: str, now: Callable[[], float] = time.time):
        self.salt, self.now = salt or uuid.uuid4().hex, now
        self.seen: dict[tuple[str, str], float] = {}
        self.lock = threading.Lock()

    def visitor_id(self, ip: str, ua: str) -> str:
        day = datetime.fromtimestamp(self.now(), KST).strftime("%Y-%m-%d")
        day_key = hmac.new(self.salt.encode(), day.encode(), hashlib.sha256).digest()
        return hmac.new(day_key, f"{ip}\n{ua}".encode(), hashlib.sha256).hexdigest()[:12]

    def first(self, v: str, path: str) -> bool:
        """True (and remembers it) unless this visitor already opened this path within VISIT_DEDUPE."""
        with self.lock:
            now = self.now()
            if len(self.seen) > 10000:
                self.seen = {k: t for k, t in self.seen.items() if t > now - VISIT_DEDUPE}
            if self.seen.get((v, path), 0) > now - VISIT_DEDUPE:
                return False
            self.seen[(v, path)] = now
            return True


class HourlyLimit:
    """At most `n` uses per person per hour (in memory, like RateLimit)."""

    def __init__(self, n: int, now: Callable[[], float] = time.time):
        self.n, self.now, self.used = n, now, {}
        self.lock = threading.Lock()

    def check(self, who: str) -> bool:
        """Counts one use; False (nothing counted) when the hour's uses are spent."""
        with self.lock:
            now = self.now()
            recent = self.used.setdefault(who, deque())
            while recent and recent[0] <= now - 3600:
                recent.popleft()
            if len(recent) >= self.n:
                return False
            recent.append(now)
            return True


class _Session:
    """One conversation: the questions and answers so far, and a chat per model. A model that did not answer some
    turns gets them as text (remember) before its next question, so follow-ups keep the context across models."""

    def __init__(self) -> None:
        self.unlimited = False
        self.labs = False  # /labs: 이 대화에서 웹 조사(escalate)를 쓴다
        self.lock = threading.Lock()  # 같은 대화의 질문은 차례로
        self.history: list[tuple[str, str]] = []
        self.bots: dict[str, list[Any]] = {}  # key → [chat, history 중 이 chat이 아는 개수]
        self.team: Team | None = None  # @닉네임으로 붙인 팀: 다음 질문 하나가 가져간다 (멘션처럼)
        self.attached: Team | None = None  # 붙인 팀 (떼기 전까지): 플레이스타일 분석이 그 구단주의 경기를 찾는다
        self.views: dict[str, dict[str, Any]] = {}  # 대화에서 확인한 원본 선발 (ref → 패널 데이터)
        self.view_context: dict[str, Any] | None = None  # 이번 턴에 연결(%)된 왼쪽 패널 상태 좌표
        self.last_panel_context: dict[str, Any] | None = None  # % 또는 control_panel로 마지막에 다룬 왼쪽 패널 상태
        self.last_coach: str | None = None  # 최근 전적검색에서 본 구단주 닉네임
        self.turn_ui_actions: list[dict[str, Any]] = []  # 이번 턴 도구가 발생시킨 왼쪽 화면 조작 이벤트
        self.last: str | None = None  # 마지막 질문 (팀 블록 없이, Jev가 이어지는 질문인지 볼 때)
        self.squad: dict[str, Any] | None = None  # 마지막으로 짠 스쿼드의 recommend_squad 인자 (기록엔 답 글만 남아 다음 질문에 붙인다)
        self.before_lineup: list[dict[str, Any]] | None = None
        self.turn_squad: dict[str, Any] | None = None
        self.before: dict[str, Any] | None = None  # 그 앞에 짠 스쿼드의 인자 ("다시 돌려놔")
        self.lineup: list[dict[str, Any]] | None = None  # 마지막으로 답한 스쿼드의 선발 (다시 짜면 바뀐 자리를 도구 결과에 붙인다)
        self.turn_lineup: list[dict[str, Any]] | None = None  # 이번 질문에서 짠 선발 (답을 마치면 lineup이 된다)
        self.sm_turns: list[dict[str, Any]] = []  # 스쿼드메이커 대화 턴 요약 (get_previous_squad_context로 온디맨드 조회)
        self.screenshot_state: dict[str, Any] | None = None  # 메인 챗봇 스크린샷 첨부 스쿼드 상태 (후보 1클릭 확정용)

    def take(
        self,
        message: str,
        visible_squad: str | None = None,
        view_context: dict[str, Any] | None = None,
        selected_players: list[dict[str, Any]] | None = None,
    ) -> tuple[str, Team | None]:
        """What the model gets for this question: the attached team ahead of it, used up by this question
        (its block stays in the history, so follow-ups still know the team)."""
        team, self.team = self.team, None
        self.turn_lineup = None  # 실패한 앞 질문의 선발은 버린다
        self.turn_squad = None
        self.turn_ui_actions = []
        self.view_context = dict(view_context) if view_context else None
        if view_context:
            self.last_panel_context = dict(view_context)
            if view_context.get("coach"):
                self.last_coach = str(view_context["coach"])
        if self.squad:  # "WG 말고 UC로" 같은 이어지는 바람이 앞 조건(예산 등)을 잃지 않게
            message += f"\n\n(앞서 짠 스쿼드의 recommend_squad 인자: {json.dumps(self.squad, ensure_ascii=False)})"
            if self.before:
                message = message[:-1] + f"; 그 앞 스쿼드의 인자(되돌려 달라면 이것): {json.dumps(self.before, ensure_ascii=False)})"
        if self.lineup:
            message += "\n\n[직전 답의 스쿼드: " + json.dumps(self.lineup, ensure_ascii=False) + "]"
            if self.before_lineup:
                message += "\n[되돌릴 스쿼드: " + json.dumps(self.before_lineup, ensure_ascii=False) + "]"
        if team and (view := attached_view(team)):
            self.views[view["ref"]] = view
        ctx_headers: list[str] = []
        if self.views:
            choices = [{"ref": ref, "팀": ("추천 · " if v.get("recommended") else "") + v["title"], **({"화면에 열림": True} if ref == visible_squad else {})}
                       for ref, v in self.views.items()]
            ctx_headers.append("[열 수 있는 스쿼드] " + json.dumps(choices, ensure_ascii=False))
        if view_context and self.attached and not team:
            att_mode = "감독모드" if self.attached.mode == "manager" else "공식경기"
            att_color = ", ".join(self.attached.colors[:1]) if self.attached.colors else "팀컬러 미상"
            ctx_headers.append(f"[기준 팀(고정): {self.attached.mark}{self.attached.nickname} ({att_mode} · {self.attached.formation or '-'} · {att_color})]")
        if view_context:
            coords = {k: v for k, v in view_context.items() if k not in ("summary", "focus") and v is not None}
            summary = view_context.get("summary") or f"{view_context.get('nav')} ({view_context.get('mode')})"
            ctx_headers.append(f"[현재 화면: {summary} | {json.dumps(coords, ensure_ascii=False)}]")
            if focus := view_context.get("focus"):
                t_bit = f", target={focus['target']}" if focus.get("target") else ""
                ctx_headers.append(f"[콕 집은 통계: {focus.get('label')} (section={focus.get('section')}{t_bit})]")
        blocks: list[str] = []
        if team:
            blocks.append(team.for_model())
        if selected_players:
            blocks.append(_format_selected_players(selected_players))
        if ctx_headers:
            blocks.append("\n".join(ctx_headers))
        if blocks:
            message = "\n\n".join(blocks) + "\n\n" + message
        return message, team

    def bot(self, key: str, make: Callable[[], Any]) -> Any:
        entry = self.bots.get(key)
        if entry is None:
            entry = self.bots[key] = [make(), 0]
        for q, a in self.history[entry[1]:]:
            entry[0].remember(q, a)
        entry[1] = len(self.history)
        return entry[0]

    def answered(self, key: str | None, question: str, answer: str, plain: str | None = None, calls: Iterable[tuple[str, Any]] = ()) -> None:
        self.history.append((question, answer))
        if self.turn_lineup is not None:
            if self.turn_lineup != self.lineup:
                self.before, self.before_lineup = self.squad, self.lineup
            self.squad = self.turn_squad or self.squad
            self.lineup, self.turn_lineup = self.turn_lineup, None
            self.turn_squad = None
        self.last = plain or question
        if key in self.bots:  # 답한 chat은 이 턴을 이미 안다
            self.bots[key][1] = len(self.history)


class _TraceLog:
    """What /trace shows for one question — kept for the admin page whether or not the visitor turned it on."""

    def __init__(self) -> None:
        self.started, self.lines, self.answer = time.monotonic(), [], None
        self.panels: list[dict[str, Any]] = []  # 첫 질문 캐시에 답과 함께 남기는 패널 이벤트
        self.ui_actions: list[dict[str, Any]] = []  # 첫 질문 캐시에 함께 남기는 화면 전환 이벤트
        self.comparison: dict[str, Any] | None = None
        self.sent = ""  # 사용자에게 보낸 답 글 (끊긴 질문도 어디까지 썼는지 남긴다)

    def add(self, kind: str, **fields: Any) -> None:
        if kind == "thought" and self.lines and self.lines[-1]["kind"] == "thought":  # 생각은 조각으로 와서 한 줄로 잇는다
            self.lines[-1]["text"] += fields["text"]
            return
        self.lines.append({"at": round(time.monotonic() - self.started, 1), "kind": kind, **fields})

    def detail(self) -> dict[str, Any]:
        return {"trace": self.lines, "answer": self.answer}


SESSION_WAIT = 10.0  # 같은 대화의 앞 질문이 끝나기를 이만큼만 기다린다 (초)
SESSION_BUSY = "앞 질문을 아직 처리하고 있어요. 잠시 후 다시 보내 주세요."
_STREAM_END = object()


class _SessionBusy(Exception):
    """같은 대화의 앞 질문이 SESSION_WAIT 안에 끝나지 않았다."""


@contextmanager
def _held(lock: threading.Lock, timeout: float):
    if not lock.acquire(timeout=timeout):
        raise _SessionBusy
    try:
        yield
    finally:
        lock.release()


async def _close_on_disconnect(gen: Any, cancel: threading.Event):
    """The answer generator for StreamingResponse, run a step at a time in a worker thread. When the client goes away
    (멈춤·탭 닫기) Starlette stops reading and closes this: `cancel` tells the model loop to stop at its next line, then the
    generator is closed once its running step returns — so its finally blocks run now (대화 잠금 해제, 기록), not at
    some later garbage collection (2026-11-24: 잠금을 쥔 채 7시간 남아 같은 대화의 다음 질문이 멈췄다)."""
    idle = threading.Event()
    idle.set()

    def step() -> Any:
        idle.clear()
        try:
            return next(gen, _STREAM_END)
        finally:
            idle.set()

    try:
        while (chunk := await anyio.to_thread.run_sync(step, abandon_on_cancel=True)) is not _STREAM_END:
            yield chunk
    finally:
        cancel.set()

        def close() -> None:
            idle.wait(timeout=LONG_DEADLINE + 60)  # 도는 중인 한 걸음이 끝나야 닫을 수 있다 (cancel로 곧 끝난다)
            gen.close()

        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(close)


def _relay(
    stream: Any,
    trace: bool,
    keep: _TraceLog | None = None,
    session: _Session | None = None,
    *,
    squad_maker_tools: _SquadMakerTools | None = None,
    **extra: Any,
):
    """ask_stream events → NDJSON lines (trace adds the model's thoughts and one line per tool call and result, names
    only; `keep` records everything — args, results, thoughts, hand-offs — for the admin page either way); returns the turn."""
    keep = keep or _TraceLog()
    recommendation = None
    started = False
    thinking_sent = False
    # 도구를 시작한 뒤에는 같은 텍스트 스트림이 최종 답일 수도, 다음 도구의 전주일 수도 있다.
    # 라운드 경계까지 보류해 중간 설명이 말풍선에 잠깐이라도 나타나지 않게 한다.
    buffer_answer = False
    while True:
        try:
            piece = next(stream)
        except StopIteration as stop:
            if session and recommendation and stop.value.finish_reason != "unverified_squad":
                session.views[recommendation["ref"]] = recommendation
            if buffer_answer and keep.sent:
                yield _event(type="delta", text=keep.sent, **extra)
            return stop.value
        line: dict[str, Any] | None = None  # trace 한 줄
        if piece is RESET:
            keep.sent = ""
            thinking_sent = False
            yield _event(type="reset", **extra)
        elif piece is BUBBLE_END:
            if buffer_answer:
                keep.sent = ""
                continue
            keep.add("progress", text=keep.sent)
            keep.sent = ""
            yield _event(type="bubble_end", **extra)
        elif isinstance(piece, ToolCall):
            buffer_answer = squad_maker_tools is not None
            thinking_sent = False
            keep.add("tool", name=piece.name, args=piece.args)
            yield _event(type="tool", name=piece.name, args=piece.args, **extra)
            if trace:
                yield _event(type="trace", kind="tool", name=piece.name, **extra)
        elif isinstance(piece, Recheck):  # 수치를 다시 쓰는 중 (화면에는 진행 문구)
            yield _event(type="tool", name="check_numbers", args={}, **extra)
            if trace:
                yield _event(type="trace", kind="recheck", **extra)
            line = {"kind": "recheck", "text": "결과에 없는 수치: " + ", ".join(piece.numbers)}
        elif isinstance(piece, ResearchStep):  # 웹 조사의 검색·열람 한 건 (끝난 뒤 결과 줄에도 모아 남긴다)
            if trace:
                yield _event(type="trace", kind="research_step", step=piece.step, **extra)
        elif isinstance(piece, Thought):
            line = {"kind": "thought", "text": piece.text}
            if squad_maker_tools is not None and not thinking_sent:
                thinking_sent = True
                yield _event(type="status", text="고민 중", **extra)
        elif isinstance(piece, ToolResult):
            thinking_sent = False
            line = {"kind": "result", "name": piece.name, "ok": piece.ok and (piece.result or {}).get("ok", True), "text": piece.preview}
            if piece.name == "get_card_reviews":
                source = (piece.result or {}).get("source")
                if line["ok"] and isinstance(source, str) and source.startswith("https://"):
                    line["url"] = source
                    yield _event(type="links", urls=[], review_source=source, **extra)
            elif piece.ok and piece.result and (urls := _URL.findall(json.dumps(piece.result, ensure_ascii=False))):
                yield _event(type="links", urls=sorted(set(urls)), **extra)
            if piece.name == "escalate" and piece.result and piece.result.get("steps"):
                line["steps"] = piece.result["steps"]
            if piece.run_ms is not None:
                line.update(run_ms=piece.run_ms, db_wait_ms=piece.db_wait_ms, format_ms=piece.format_ms)
            if piece.ok and piece.name in SQUAD_TOOLS and piece.result and piece.result.get("ok", True):  # 짜는 중인 스쿼드도 왼쪽 칸에 바로 그린다
                try:
                    view = squad_view(piece.result)
                    recommendation = panel_snapshot({**view, "recommended": True})
                    keep.panels.append(recommendation)
                    yield _event(type="squad", **recommendation, **extra)
                except FeedError:
                    recommendation = None  # 자리를 다 못 채운 중간 스쿼드는 건너뛴다
            elif session and piece.ok and piece.result:
                result = piece.result
                if piece.name == "compare_players":
                    keep.comparison = result
                    yield _event(type="comparison", **result, **extra)
                elif piece.name == "get_ranker_squad" and result.get("lineup"):
                    view = recorded_view(f"{result['rank']}위 랭커", result["lineup"], result.get("played_formation"), result.get("team_color"),
                                         salary=result.get("total_salary"), price=result.get("squad_value"))
                    if view:
                        session.views[view["ref"]] = view
                        panel = {**view, "open": result.get("panel_open", True)}
                        keep.panels.append(panel)
                        yield _event(type="squad", **panel, **extra)
                elif piece.name == "get_ranker_profile" and result.get("lineup"):
                    who = f"{result['rank']}위 {result['nickname']}" if result.get("nickname") else f"{result['rank']}위 랭커"
                    view = recorded_view(who, result["lineup"], result.get("played_formation"), result.get("team_color"),
                                         salary=result.get("total_salary"), price=result.get("squad_value"))
                    if view:
                        session.views[view["ref"]] = view
                        panel = {**view, "open": result.get("panel_open", True)}
                        keep.panels.append(panel)
                        yield _event(type="squad", **panel, **extra)
                elif piece.name == "show_squad" and (view := session.views.get(result.get("ref"))):
                    yield _event(type="squad", open=True, **view, **extra)
            if session and piece.ok and session.turn_ui_actions:
                for act in session.turn_ui_actions:
                    if "coach_data" not in act:
                        keep.ui_actions.append(act)
                    yield _event(type="ui_action", **act, **extra)
                session.turn_ui_actions.clear()
            if squad_maker_tools is not None and squad_maker_tools.turn_updates:
                for upd in squad_maker_tools.turn_updates:
                    yield _event(type="squad_update", squad=upd["squad"], summary=upd["summary"], **extra)
                squad_maker_tools.turn_updates.clear()
            if imports := getattr(squad_maker_tools, "turn_imports", None):
                for card in imports:
                    yield _event(type="team_import", **card, **extra)
                imports.clear()
            if choices := getattr(squad_maker_tools, "turn_choices", None):
                for card in choices:
                    yield _event(type="choice_card", **card, **extra)
                choices.clear()
        else:
            if not started:
                started = True
                keep.add("first", text="답이 나오기 시작")
            keep.sent += piece
            if not buffer_answer:
                yield _event(type="delta", text=piece, **extra)
        if line:
            keep.add(**line)
            if trace and line["kind"] == "result":  # 도구는 이름·성공 여부만 (인자·결과는 /admin에만)
                yield _event(type="trace", kind="result", name=line["name"], ok=line["ok"], **({"url": line["url"]} if line.get("url") else {}), **extra)
            elif trace and line["kind"] == "thought":  # 모델의 생각은 그대로
                yield _event(type="trace", kind="thought", text=line["text"], **extra)


def _squad_call(lines: list[dict[str, Any]]) -> tuple[str, dict[str, Any]] | None:
    """The answer's squad: its last squad tool call that ran without error (each tool line is followed by its result)."""
    found = pending = None
    for line in lines:
        if line["kind"] == "tool":
            pending = (line["name"], line["args"]) if line["name"] in SQUAD_TOOLS else None
        elif line["kind"] == "result" and pending:
            found, pending = (pending if line["ok"] else found), None
    return found


def _visitor(request: Request) -> str:
    """The visitor's IP as the tunnel (CF-Connecting-IP) or proxy (first X-Forwarded-For) passes it."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return request.headers.get("cf-connecting-ip") or forwarded or (request.client.host if request.client else "?")


_URL = re.compile(r"https?://[^\s\"'<>\\)\]]+")


def _event(**fields: Any) -> str:
    """One line of the /api/chat stream (NDJSON)."""
    return json.dumps(fields, ensure_ascii=False) + "\n"


class AnswerCache:
    """Answers to the first question of a conversation, reused for the same question until the DB file
    changes (daily collection, price refresh) — repeated questions cost no model call. Follow-ups are
    not cached: their answer depends on the conversation."""

    def __init__(self, db_path: Path, size: int = MAX_CACHED):
        self.files = [db_path, db_path.with_name(db_path.name + "-wal")]
        self.size, self.version = size, None
        self.items: OrderedDict[str, str] = OrderedDict()
        self.lock = threading.Lock()

    @staticmethod
    def key(question: str) -> str:
        # 띄어쓰기·대소문자·끝 문장부호만 무시하는 정확 일치 (뜻이 비슷한 질문은 묶지 않는다)
        return " ".join(question.lower().split()).rstrip("?!.？！。 ")

    def _check_version(self) -> None:
        version = tuple(f.stat().st_mtime_ns for f in self.files if f.exists())
        if version != self.version:  # 데이터가 바뀌었으면 예전 답은 버린다
            self.items.clear()
            self.version = version

    def get(self, question: str) -> str | None:
        with self.lock:
            self._check_version()
            answer = self.items.get(self.key(question))
            if answer is not None:
                self.items.move_to_end(self.key(question))
            return answer

    def put(self, question: str, answer: str, *, expected_version: tuple[int, ...] | None = None) -> None:
        with self.lock:
            self._check_version()
            if expected_version is not None and self.version != expected_version:
                return
            self.items[self.key(question)] = answer
            self.items.move_to_end(self.key(question))
            if len(self.items) > self.size:
                self.items.popitem(last=False)


class Feedback(BaseModel):
    id: str = Field(pattern=r"^[0-9a-f]{12}$")  # 답과 함께 받은 그 질문의 기록 id
    vote: Literal["up", "down"]


RankingMode = Literal["official", "manager"]
ValueBand = Literal["", "u10", "10_30", "30_60", "60_100", "100p"]


def _panel_args(
    mode: str,
    squad_value: str = "",
    sv_min: int | None = None,
    sv_max: int | None = None,
) -> dict[str, Any]:
    args: dict[str, Any] = {}
    if mode == "manager":
        args["mode"] = "manager"
    if sv_min is not None or sv_max is not None:
        if sv_min is not None and sv_max is not None and sv_min >= sv_max:
            raise HTTPException(status_code=400, detail="최소 구단가치는 최대 구단가치보다 작아야 해요.")
        if sv_min is not None and sv_min > 0:
            args["squad_value_min"] = sv_min * 100_000_000
        if sv_max is not None:
            args["squad_value_max"] = sv_max * 100_000_000
    elif squad_value:
        _, lo, hi = SQUAD_VALUE_BAND_MAP[squad_value]
        if lo is not None:
            args["squad_value_min"] = lo
        if hi is not None:
            args["squad_value_max"] = hi
    return args


class CardFilters(BaseModel):
    """스쿼드메이커 카드 검색 필터 (로컬 DB·실시간 데이터센터 검색 공용 쿼리 인자)."""

    q: str = Field(default="", max_length=40)
    position: str = Field(default="", max_length=12)
    season: str = Field(default="", max_length=24)
    team_color: str = Field(default="", max_length=40)
    min_salary: int | None = Field(default=None, ge=1, le=99)
    max_salary: int | None = Field(default=None, ge=1, le=99)
    min_ovr: int | None = Field(default=None, ge=1, le=200)
    max_ovr: int | None = Field(default=None, ge=1, le=200)
    weak_foot: int | None = Field(default=None, ge=1, le=5)
    skill_moves: int | None = Field(default=None, ge=1, le=5)
    body_type: str = Field(default="", max_length=20)
    min_height: int | None = Field(default=None, ge=100, le=230)
    max_height: int | None = Field(default=None, ge=100, le=230)
    trait: str = Field(default="", max_length=30)
    sort: Literal["ovr", "popular", "salary_asc", "price_desc", "price_asc"] = "ovr"
    grade: int = Field(default=8, ge=1, le=13)


class TeamRequest(BaseModel):
    nickname: str = Field(min_length=1, max_length=30)
    session_id: str | None = Field(default=None, max_length=64)
    mode: RankingMode = "official"
    surface: Literal["chat", "squad_maker"] = "chat"


class SquadMakerChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    session_id: str | None = Field(default=None, max_length=64)
    mode: RankingMode = "official"
    squad: dict[str, Any] = Field(default_factory=dict)
    selected_players: list[dict[str, Any]] = Field(default_factory=list, max_length=4)


class ScreenshotImportRequest(BaseModel):
    image: str = Field(min_length=32, max_length=3_200_000)
    mode: RankingMode = "official"
    session_id: str | None = Field(default=None, max_length=80)
    surface: Literal["squad_maker", "main_chat"] = "squad_maker"


class ScreenshotTeamPickRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=80)
    slot_index: int = Field(ge=0, le=10)
    sp_id: int = Field(ge=1)
    grade: int = Field(default=8, ge=1, le=13)


class FeatureUsage(BaseModel):
    event: Literal["squad_send", "squad_loaded", "squad_failed", "poster_start", "poster_ready",
                   "poster_failed", "poster_download", "manager_open", "fc_open", "mileage_open",
                   "home", "record", "tools", "efficiency", "squad-maker", "main_chat", "squad_chat",
                   "record_search", "record_result", "record_failed", "rank_detail", "squad_view", "comparison",
                   "team_attach", "feedback", "squad_ai_apply", "squad_export", "squad_edit", "player_search", "player_detail", "formation_change",
                   "shop_search", "shop_product", "shop_external", "shop_recommend", "shop_ask_chat", "squad_chat_panel", "squad_search_panel",
                   "training", "fee", "upgrade", "simulator", "special_open", "guide", "changelog", "send",
                   "record_ai_coaching", "meta_briefing_click",
                   "squad_screenshot", "squad_screenshot_ok", "squad_screenshot_fail", "squad_screenshot_pick"]
    visit_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    step: int = Field(default=0, ge=0, le=2_147_483_647)


class Visit(BaseModel):
    path: str = Field(max_length=100)
    ref: str = Field(default="", max_length=300)  # document.referrer (서버가 호스트만 남긴다). 비콘의 Referer 헤더는 늘 이 사이트라서 쓸 수 없다


SITE_FEATURES: dict[str, dict[str, Any]] = {
    "home": {
        "label": "홈 (랭커 분포)",
        "summary": "공식경기·감독모드 상위 10,000명 랭커의 포메이션·팀컬러 사용률, 승률, 베스트11, 구단가치 범위별 통계와 오늘의 메타(3줄 브리핑·급상승 TOP 3·슈챔/챔스 커트라인·급등/급락 카드)를 확인합니다.",
        "sub_tabs": {"formation": "포메이션 분포", "team": "팀컬러 분포", "meta": "오늘의 메타"},
    },
    "record": {
        "label": "전적검색",
        "summary": "구단주 닉네임으로 공식경기·감독모드 티어(최고/현재), 30일 ELO 추이, 선발 스쿼드, 베스트·워스트 플레이어(세부 스탯 기여도), TOP 10,000 랭커 평균 대비 내 위치, 최근 15경기 박스스코어·득실점 경로를 봅니다.",
    },
    "tools": {
        "label": "편의 기능",
        "summary": "이적시장 수수료 계산기(PC방·TOP CLASS·쿠폰)와 선수 스탯 집중훈련 계산기를 제공합니다.",
        "sub_tabs": {"fee": "수수료 계산기", "training": "집중훈련 계산기"},
    },
    "efficiency": {
        "label": "효율 분석",
        "summary": "강화 단계별 회수율/기대 손익 시뮬레이터와 넥슨 공식 확률표 기반 웹상점 패키지 효율(기댓값·중간값·상/하위 10%) 순위를 봅니다.",
        "sub_tabs": {"upgrade": "강화 효율", "shop": "상점 효율"},
    },
    "squad-maker": {
        "label": "스쿼드메이커",
        "summary": "18인 스쿼드 구성, 선수 검색·관심 선수/보관함 계정 동기화, PC 다중 선택, 가져오기(나의 스쿼드·구단주명·피드 ID·스크린샷), 6종 이미지 저장, 메인 챗봇 연동 및 스쿼드 AI 편집을 지원합니다.",
    },
}


def _format_sv_label(sv_min: int | None, sv_max: int | None) -> str:
    if sv_min is None and sv_max is None:
        return ""
    if sv_min is None:
        return f"{sv_max:,}억 미만"
    if sv_max is None:
        return f"{sv_min:,}억 이상"
    return f"{sv_min:,}억 ~ {sv_max:,}억"


def _tool_sv_eok(tool_input: dict[str, Any]) -> tuple[int | None, int | None]:
    try:
        lo_bp, hi_bp = _parse_squad_value_range(tool_input.get("squad_value_min"), tool_input.get("squad_value_max"))
    except ToolError:
        return None, None
    sv_min = round(lo_bp / 100_000_000) if lo_bp is not None else None
    sv_max = round(hi_bp / 100_000_000) if hi_bp is not None else None
    if sv_min is not None and not (0 <= sv_min <= 100_000):
        sv_min = None
    if sv_max is not None and not (1 <= sv_max <= 100_000):
        sv_max = None
    if sv_min is not None and sv_max is not None and sv_min >= sv_max:
        return None, None
    return sv_min, sv_max


def _fmt_attached_price(v: int | str | None) -> str | None:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        iv = round(v)
        return format_bp(iv) if iv > 0 else None
    s = str(v).strip()
    return s[:30] if s else None


def _selected_players_summary(selected: list[dict[str, Any]] | None) -> str | None:
    if not selected:
        return None
    bits: list[str] = []
    for p in selected[:4]:
        head = " ".join(
            part for part in (
                p.get("season"),
                p.get("name"),
                f"+{p['grade']}" if p.get("grade") else None,
            ) if part
        )
        t = p.get("team") or {}
        src = t.get("title") or t.get("source")
        bits.append(f"{head} ({src})" if src else head)
    return ("선택 선수: " + ", ".join(b for b in bits if b)) if bits else None


def _format_player_meta(p: dict[str, Any]) -> list[str]:
    meta: list[str] = []
    if p.get("season"):
        meta.append(str(p["season"]))
    if p.get("grade"):
        meta.append(f"{p['grade']}강")
    if p.get("salary") is not None:
        meta.append(f"급여 {p['salary']}")
    if price_txt := _fmt_attached_price(p.get("price")):
        meta.append(price_txt)
    if p.get("ovr") is not None:
        meta.append(f"OVR {p['ovr']}")
    if p.get("rating") is not None:
        r = p["rating"]
        meta.append(f"평점 {r:.1f}" if isinstance(r, (int, float)) else f"평점 {r}")
    if p.get("owned"):
        meta.append("보유 카드")
    return meta


def _format_selected_players(selected: list[dict[str, Any]]) -> str:
    raw_players: list[tuple[str, dict[str, Any] | None]] = []
    teams: list[tuple[tuple[Any, ...], dict[str, Any], list[dict[str, Any]]]] = []
    team_index: dict[tuple[Any, ...], int] = {}

    for p in selected:
        pos = p.get("position")
        name = p.get("name") or "?"
        head = f"- {pos} {name}" if pos else f"- {name}"
        meta = _format_player_meta(p)
        line = f"{head} ({', '.join(meta)})" if meta else head
        t = p.get("team")
        if t:
            lineup = t.get("lineup") or []
            key = (
                t.get("source"),
                t.get("title"),
                t.get("mode"),
                t.get("formation"),
                t.get("team_color"),
                t.get("nickname"),
                tuple((m.get("sp_id"), m.get("name"), m.get("position")) for m in lineup),
            )
            idx = team_index.get(key)
            if idx is None:
                team_index[key] = len(teams)
                teams.append((key, t, [p]))
            else:
                teams[idx][2].append(p)
        raw_players.append((line, t))

    multi_teams = len(teams) > 1
    player_lines = [
        f"{line} ({t.get('title') or t.get('source')})" if (multi_teams and t and (t.get("title") or t.get("source"))) else line
        for line, t in raw_players
    ]
    player_block = "[선택한 선수]\n" + "\n".join(player_lines) + "\n[/선택한 선수]"

    team_blocks: list[str] = []
    for _, t, chosen in teams:
        head_bits = [
            t.get("source"),
            t.get("title") if t.get("title") != t.get("source") else None,
            "감독모드" if t.get("mode") == "manager" else None,
            t.get("formation"),
            f"팀컬러 {t['team_color']}" if t.get("team_color") else None,
            f"총 급여 {t['salary']}" if t.get("salary") is not None else None,
        ]
        if price_txt := _fmt_attached_price(t.get("price")):
            head_bits.append(f"총액 {price_txt}")
        elif sv_txt := _fmt_attached_price(t.get("squad_value")):
            head_bits.append(f"구단가치 {sv_txt}")
        mate_strs: list[str] = []
        for m in t.get("lineup") or []:
            m_pos = m.get("position")
            m_name = m.get("name") or "?"
            m_head = f"{m_pos} {m_name}" if m_pos else m_name
            is_chosen = any(
                (
                    m.get("sp_id") is not None
                    and sp.get("sp_id") is not None
                    and (m.get("sp_id"), m.get("position")) == (sp.get("sp_id"), sp.get("position"))
                )
                or (
                    (m.get("sp_id") is None or sp.get("sp_id") is None)
                    and (m.get("name"), m.get("season"), m.get("position"))
                    == (sp.get("name"), sp.get("season"), sp.get("position"))
                )
                for sp in chosen
            )
            tags = [part for part in (m.get("season"), "선택" if is_chosen else None) if part]
            mate_strs.append(f"{m_head}({', '.join(tags)})" if tags else m_head)
        head_str = " · ".join(str(b) for b in head_bits if b)
        block = f"[참고 팀 컨텍스트: {head_str}]"
        if mate_strs:
            block += "\n함께 뛰는 선발: " + ", ".join(mate_strs)
        block += "\n[/참고 팀 컨텍스트]"
        team_blocks.append(block)

    return "\n\n".join([*team_blocks, player_block])


def _coach_for_model(payload: dict[str, Any], focus_section: str | None = None) -> dict[str, Any]:
    stats = payload.get("stats") or {}
    sq = payload.get("squad") or {}
    compact_squad = None
    if sq.get("players"):
        compact_squad = {
            "source": sq.get("source"),
            "formation": sq.get("formation"),
            "salary": sq.get("salary"),
            "price": sq.get("price"),
            "colors": sq.get("colors") or [],
            "players": [
                {k: p[k] for k in ("name", "season", "position", "grade", "rating") if p.get(k) is not None}
                for p in sq["players"]
            ],
        }
    compact_stats = None
    if stats:
        compact_stats = {
            "matches": stats.get("matches"),
            "period": stats.get("period"),
            "record": stats.get("record"),
            "match_types": stats.get("match_types"),
            "possession_avg": stats.get("possession_avg"),
            "goals": stats.get("goals"),
            "shooting": stats.get("shooting"),
            "passing": stats.get("passing"),
            "defence": stats.get("defence"),
            "etc": stats.get("etc"),
            "top_scorers": stats.get("top_scorers"),
            "recent_matches": [{k: v for k, v in m.items() if k != "boxscore"} for m in (stats.get("recent_matches") or [])[:10]],
            "how_to_read": stats.get("how_to_read"),
        }
    out: dict[str, Any] = {
        "ok": True,
        "nickname": payload.get("nickname"),
        "mode": "감독모드" if payload.get("mode") == "manager" else "공식경기",
        "level": payload.get("level"),
        "note": payload.get("note"),
        "current_tier": payload.get("current_tier"),
        "max_tier": payload.get("max_tier"),
        "summary_30d": payload.get("summary_30d"),
        "season_history": (payload.get("season_history") or [])[:5],
        "stats": compact_stats,
        "squad": compact_squad,
    }
    if focus_section:
        goals = (compact_stats or {}).get("goals") or {}
        focus_map = {
            "concede_routes": goals.get("실점 경로"),
            "score_routes": goals.get("득점 경로"),
            "passing": {"passing": (compact_stats or {}).get("passing"), "defence": (compact_stats or {}).get("defence")},
            "scorers": (compact_stats or {}).get("top_scorers"),
            "recent_matches": (compact_stats or {}).get("recent_matches"),
            "coach_squad": compact_squad,
        }
        out["focused_section"] = focus_section
        if focus_section in focus_map:
            out["focused_data"] = focus_map[focus_section]
            out["focus_note"] = (
                "질문의 주 대상은 focused_section / focused_data입니다."
                " 나머지 stats·squad·티어 정보는 배경 참고용으로만 쓰고,"
                " 사용자가 전체 전적을 묻지 않는 한 focused_data 중심으로 답하세요."
            )
    return out


class ViewFocus(BaseModel):
    section: str = Field(min_length=1, max_length=40)
    label: str = Field(min_length=1, max_length=80)
    target: str | None = Field(default=None, max_length=80)


class ViewContext(BaseModel):
    nav: Literal["home", "record", "tools", "efficiency"] = "home"
    mode: RankingMode = "official"
    dist_mode: Literal["formation", "team"] | None = None
    sv_min: int | None = Field(default=None, ge=0, le=100_000)
    sv_max: int | None = Field(default=None, ge=1, le=100_000)
    selected: str | None = Field(default=None, max_length=60)
    coach: str | None = Field(default=None, max_length=40)
    sub_tab: str | None = Field(default=None, max_length=24)
    shop_category: Literal["fc", "mileage", "special"] | None = None
    shop_budget: int | None = Field(default=None, ge=1, le=10_000_000)
    shop_style: Literal["expected", "stable", "gamble"] | None = None
    focus: ViewFocus | None = None
    summary: str | None = Field(default=None, max_length=160)


class AttachedSquadMember(BaseModel):
    sp_id: int | None = None
    name: str = Field(min_length=1, max_length=60)
    season: str | None = Field(default=None, max_length=40)
    position: str | None = Field(default=None, max_length=12)
    grade: int | None = Field(default=None, ge=1, le=13)
    salary: int | None = Field(default=None, ge=0, le=99)
    price: int | str | None = None
    ovr: int | None = Field(default=None, ge=1, le=200)
    rating: float | None = None
    owned: bool | None = None


class AttachedTeamContext(BaseModel):
    source: str = Field(min_length=1, max_length=40)
    title: str | None = Field(default=None, max_length=100)
    mode: RankingMode | None = None
    nickname: str | None = Field(default=None, max_length=40)
    formation: str | None = Field(default=None, max_length=20)
    team_color: str | None = Field(default=None, max_length=120)
    salary: int | None = Field(default=None, ge=0, le=999)
    price: int | str | None = None
    squad_value: int | str | None = None
    ref: str | None = Field(default=None, max_length=64)
    lineup: list[AttachedSquadMember] = Field(default_factory=list, max_length=18)


class AttachedPlayer(BaseModel):
    sp_id: int | None = None
    pid: int | None = None
    name: str = Field(min_length=1, max_length=60)
    season: str | None = Field(default=None, max_length=40)
    position: str | None = Field(default=None, max_length=12)
    grade: int | None = Field(default=None, ge=1, le=13)
    salary: int | None = Field(default=None, ge=0, le=99)
    price: int | str | None = None
    ovr: int | None = Field(default=None, ge=1, le=200)
    rating: float | None = None
    owned: bool | None = None
    team: AttachedTeamContext | None = None


class RestoreTurn(BaseModel):
    q: str = Field(min_length=1, max_length=2000)
    a: str = Field(min_length=1, max_length=8000)


class CustomPromptRequest(BaseModel):
    text: str = Field(default="", max_length=300)
    main: bool = True
    squad_maker: bool = True


class CoachNicknameRequest(BaseModel):
    nickname: str = Field(default="", max_length=40)


class CustomTeamRequest(BaseModel):
    title: str = Field(default="스쿼드메이커 스쿼드", max_length=60)
    formation: str | None = Field(default=None, max_length=24)
    mode: RankingMode = "official"
    team_color: str | None = Field(default=None, max_length=80)
    slots: list[dict[str, Any]] = Field(min_length=1, max_length=15)
    totals: dict[str, Any] | None = None
    session_id: str | None = Field(default=None, max_length=64)


class ChatRequest(BaseModel):
    visible_squad: str | None = Field(default=None, max_length=64)
    view_context: ViewContext | None = None
    selected_players: list[AttachedPlayer] | None = Field(default=None, max_length=4)
    message: str = Field(min_length=1, max_length=500)
    session_id: str | None = Field(default=None, max_length=64)
    restore_history: list[RestoreTurn] | None = Field(default=None, max_length=20)
    # auto(/model 없이: Jev 판단으로 GPT-6 Luna 생각 끔·켬) · deep(DeepSeek 생각 끔) · deep_r(DeepSeek + think)
    # · luna(GPT-6 Luna 생각 끔) · luna_r(GPT-6 Luna + think)
    mode: Literal["auto", "deep", "deep_r", "luna", "luna_r"] = "auto"
    trace: bool = False  # /trace: 모델의 생각·도구 결과·모델 전환도 보낸다


def _open_readonly(db_path: Path) -> sqlite3.Connection:
    # 웹은 조회만 한다. 테이블·인덱스·마이그레이션(season_archive, ranker_stats.match_type)은 쓰기 연결로 보장한 뒤 읽기 전용으로 연다
    Storage(db_path).close()
    w = sqlite3.connect(str(db_path))
    try:
        ensure_ranker_stats_schema(w)
        Toolbox(w).conn.close()
    except Exception:
        w.close()
        raise
    return sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, check_same_thread=False)


def create_app(
    db_path: Path | str,
    *,
    backend: str = "rules",
    limit: RateLimit | None = None,
    chat_log: ChatLog | None = None,
    shop_catalog_path: Path | None = None,
    shop_prob_path: Path | None = None,
    card_cache_path: Path | str | None = None,
    accounts: Accounts | None = None,
) -> FastAPI:
    """환경 변수 SUPABASE_URL·SUPABASE_ANON_KEY (없으면 로그인 꺼짐 — 관리자 페이지도 없음)·BETA_PER_DAY (회원의 하루 질문, 20)·
    BETA_CLOSED (1이면 관리자 말고는 질문 거절)로 로그인, CHAT_TOTAL_PER_DAY로 서비스 전체 하루 질문 수(300).
    관리자 = Supabase user_roles에 admin이 있는 회원 (/admin 답변 기록, 질문 수 무제한)."""
    db_path = Path(db_path)
    shop_cat = Path(shop_catalog_path) if shop_catalog_path is not None else DEFAULT_SHOP_CATALOG
    shop_prob = Path(shop_prob_path) if shop_prob_path is not None else DEFAULT_SHOP_PROBABILITIES
    shop_lock = threading.Lock()
    limit = limit or RateLimit(total_per_day=int(os.environ.get("CHAT_TOTAL_PER_DAY", "300")))
    beta = accounts or Accounts(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_ANON_KEY", ""), int(os.environ.get("BETA_PER_DAY", "20")),
                                os.environ.get("BETA_CLOSED") == "1", trial_per_day=int(os.environ.get("BETA_TRIAL_PER_DAY", "200")))  # 체험 질문 하루 합계 (방문자당 TRIAL_PER_VISITOR)
    chat_log = chat_log or ChatLog()
    cost_workers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="chat-cost")
    visits = VisitTracker(os.environ.get("VISIT_SALT") or os.environ.get("ADMIN_KEY", ""), chat_log.now)  # 재시작해도 같은 방문자 id (체험 횟수)
    if not db_path.exists():
        raise FileNotFoundError(db_path)
    cache_file = (
        Path(card_cache_path)
        if card_cache_path is not None
        else db_path.with_name(f"{db_path.stem}.card_cache.sqlite")
    )
    live_cache = LiveCardCache(cache_file)
    conn = _open_readonly(db_path)
    lock = threading.Lock()  # sqlite 연결 하나를 스레드풀 요청이 나눠 쓴다
    toolbox = Toolbox(conn, shop_catalog_path=shop_cat, shop_prob_path=shop_prob)
    locked_tools = _LockedTools(toolbox, lock)
    rules = RuleBot(toolbox)
    answers = AnswerCache(db_path)
    # 화면 조회(포메이션·팀컬러 정보 등)도 DB가 바뀔 때까지 결과를 재사용한다 (Render 무료 CPU에선 한 번에 수 초)
    pages = AnswerCache(db_path, size=300)
    pages.files.append(DEFAULT_TABLE_PATH)  # 포메이션 판정표가 갱신되면 상세 페이지도 다시 계산한다
    briefing_cache_path = db_path.with_name(f"{db_path.stem}.meta_briefing.json")
    briefings: dict[str, dict[str, Any]] = _read_briefing_disk_cache(briefing_cache_path)
    briefing_lock = threading.Lock()
    briefing_retry_after: dict[str, float] = {}
    briefing_inflight: dict[str, threading.Event] = {}
    review_cache: OrderedDict[tuple[int, str], tuple[float, dict[str, Any]]] = OrderedDict()
    review_lock = threading.Lock()
    review_inflight: dict[tuple[int, str], threading.Event] = {}
    review_limit = HourlyLimit(30)
    sessions: OrderedDict[str, _Session] = OrderedDict()
    sm_sessions: OrderedDict[str, _Session] = OrderedDict()
    live_search_limit = HourlyLimit(120)
    team_limit = HourlyLimit(TEAM_PER_HOUR)
    screenshot_limit = HourlyLimit(int(os.environ.get("SCREENSHOT_PER_HOUR", "8")))
    screenshot_lock = threading.Lock()
    screenshot_day_state: list[Any] = [None, 0]
    screenshot_per_day = int(os.environ.get("SCREENSHOT_PER_DAY", "200"))
    screenshot_cache: OrderedDict[str, tuple[dict[str, Any], str]] = OrderedDict()
    # ponytail: /labs 사용 횟수는 메모리에만 — 재시작하면 그날 횟수가 비워진다. 공개 범위가 넓어지면 chat_log에서 다시 세기
    labs_lock, labs_used, labs_day = threading.Lock(), {}, [None]

    def labs_count(ident: str, add: int = 0) -> int:
        """Web research runs today (KST) by this person; `add` counts one more."""
        with labs_lock:
            if (day := datetime.now(KST).date()) != labs_day[0]:
                labs_used.clear()
                labs_day[0] = day
            labs_used[ident] = labs_used.get(ident, 0) + add
            return labs_used[ident]
    feedback_limit = HourlyLimit(FEEDBACK_PER_HOUR)
    feature_limit = HourlyLimit(360)
    visit_limit = HourlyLimit(VISIT_PER_HOUR)
    COACH_PER_HOUR = 30
    teams: dict[str, tuple[float, Team]] = {}  # 닉네임 → (가져온 시각, 팀)
    coaches: OrderedDict[tuple[str, str], tuple[float, dict[str, Any]]] = OrderedDict()
    coach_limit = HourlyLimit(COACH_PER_HOUR)
    team_lock = _NEXON_LOCK  # 넥슨 API 클라이언트는 한 번에 하나씩 (플레이스타일 분석과 같이 쓴다)
    restored = threading.Lock()  # 첫 베타 질문에서 한 번만 오늘 기록으로 키별 카운터를 채운다 (잡은 채로 둠 = 끝)

    CUSTOM_PROMPT_SIG_VER = "v1"
    prompt_secret = (
        os.environ.get("PROMPT_SIGN_SECRET")
        or os.environ.get("VISIT_SALT")
        or os.environ.get("ADMIN_KEY")
        or os.environ.get("HF_TOKEN")
        or os.environ.get("OPENROUTER_API_KEY")
        or uuid.uuid4().hex
    )
    custom_prompt_limit = HourlyLimit(20)

    def _bearer_token(request: Request) -> str | None:
        auth = request.headers.get("authorization", "")
        return auth[7:].strip() if auth[:7].lower() == "bearer " else None

    def account(request: Request) -> tuple[str, frozenset[str]] | None:
        """(Supabase user id, roles) of a logged-in request, else None."""
        tok = _bearer_token(request)
        return beta.user(tok) if tok else None

    def _sign_custom_prompt(uid: str, text: str, main: bool, squad_maker: bool) -> str:
        msg = f"{CUSTOM_PROMPT_SIG_VER}\n{uid}\n{int(main)}\n{int(squad_maker)}\n{text}".encode("utf-8")
        return hmac.new(prompt_secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()[:32]

    def _read_custom_prompt(request: Request) -> dict[str, Any]:
        default = {"text": "", "main": True, "squad_maker": True}
        tok = _bearer_token(request)
        acct = beta.user(tok) if tok else None
        if not (tok and acct):
            return default
        raw = beta.metadata(tok).get("fclm_custom_prompt")
        if not isinstance(raw, dict) or raw.get("v") != CUSTOM_PROMPT_SIG_VER:
            return default
        text = normalize_custom_prompt(str(raw.get("text") or ""))
        main = bool(raw.get("main", True))
        squad_maker = bool(raw.get("squad_maker", True))
        sig = str(raw.get("sig") or "")
        if text and len(text) <= CUSTOM_PROMPT_MAX_LEN and hmac.compare_digest(sig, _sign_custom_prompt(acct[0], text, main, squad_maker)):
            return {"text": text, "main": main, "squad_maker": squad_maker}
        return default

    def _active_custom_prompt(request: Request, scope: Literal["main", "squad_maker"]) -> str | None:
        if account(request) is None:
            return None
        cp = _read_custom_prompt(request)
        return cp["text"] if cp["text"] and cp[scope] else None

    def _normalize_coach_nickname(raw: str | None) -> str:
        s = (raw or "").strip().lstrip("@").strip()
        if any(ord(c) < 32 or ord(c) == 127 for c in s):
            raise ValueError("구단주명에 사용할 수 없는 문자가 포함되어 있어요.")
        if len(s) > 30:
            raise ValueError("구단주명은 30자 이하로 입력해 주세요.")
        return s

    def _read_coach_nickname(request: Request) -> str:
        tok = _bearer_token(request)
        if not (tok and beta.user(tok)):
            return ""
        raw = beta.metadata(tok).get("fclm_coach_nickname")
        if not isinstance(raw, str):
            return ""
        try:
            return _normalize_coach_nickname(raw)
        except ValueError:
            return ""

    def from_admin(request: Request) -> bool:
        """관리자 계정(user_roles에 admin)으로 로그인한 요청인지."""
        return bool((acct := account(request)) and "admin" in acct[1])

    def logged_in(request: Request) -> bool:
        """로그인한 회원은 모든 기능을 쓴다 (스크린샷·대화 기록·/labs·/unlimit)."""
        return account(request) is not None

    def member_id(request: Request) -> str | None:
        """"admin", or "u-…" (회원 id 해시 앞 12자) for a logged-in member, else None."""
        if not (acct := account(request)):
            return None
        return "admin" if "admin" in acct[1] else "u-" + hashlib.sha256(acct[0].encode()).hexdigest()[:12]

    def require_admin(request: Request) -> None:
        """관리자 API: 로그인이 꺼져 있으면 없는 페이지(404), 로그인 전 401, 관리자가 아니면 403."""
        if not beta.enabled:
            raise HTTPException(status_code=404)
        if not (acct := account(request)):
            raise HTTPException(status_code=401, detail="관리자 계정으로 로그인해 주세요.")
        if "admin" not in acct[1]:
            raise HTTPException(status_code=403, detail="관리자 계정이 아니에요.")

    _SHOP_SYNC_PATHS = frozenset({"/api/admin/shop/status", "/api/admin/shop/sync", "/api/admin/shop/import-prob"})
    _SHOP_SYNC_CORS_ORIGINS = frozenset({"https://iteminfo.nexon.com"})

    def require_shop_sync_or_admin(request: Request) -> None:
        """상점 동기화 전용 Bearer 토큰(SHOP_SYNC_TOKEN) 또는 기존 관리자 인증."""
        expected = os.environ.get("SHOP_SYNC_TOKEN", "").strip()
        auth = request.headers.get("authorization", "").strip()
        if expected and auth.lower().startswith("bearer "):
            provided = auth[7:].strip()
            if provided and hmac.compare_digest(provided, expected):
                return
            if not beta.enabled:
                raise HTTPException(status_code=401, detail="유효하지 않은 상점 동기화 토큰이에요.")
        require_admin(request)

    def kid_for(request: Request) -> str | None:
        """Whose daily question count a question goes to: a member (member_id), else this visitor's daily trial id. Login off = None (per IP)."""
        if not beta.enabled:
            return None
        return member_id(request) or "trial-" + visits.visitor_id(_visitor(request), request.headers.get("user-agent", ""))

    def restore_counts() -> None:
        # Render가 잠들었다 깨면 메모리 카운터가 비므로 오늘(KST) 기록에서 다시 센다. 실패해도 다시 시도하지 않는다 (느린 읽기가 질문마다 붙지 않게)
        if restored.acquire(blocking=False):
            try:
                limit.seed(chat_log.today_counts())
            except Exception:
                log.exception("restoring today's beta key counts failed")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        # 서버가 꺼질 때(배포·Render가 잠재울 때) 남은 기록을 올린다. uvicorn.run이 끝난 뒤에 하면 uvicorn이 SIGTERM을
        # 다시 일으켜 프로세스가 먼저 끝나 버린다 (2026-11-15 배포 사이에 한 대화의 기록이 사라짐)
        await anyio.to_thread.run_sync(cost_workers.shutdown)
        live_cache.close()
        chat_log.flush()

    app = FastAPI(title="FCO 랭커 메타", docs_url="/api/docs", redoc_url=None, lifespan=lifespan)
    app.state.conn = conn
    app.state.chat_log = chat_log
    app.state.live_cache = live_cache
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.exception_handler(StarletteHTTPException)
    async def not_found_page(request: Request, exc: StarletteHTTPException):
        """Pages that do not exist get the 404 page (home / guide buttons); /api and /static keep their plain errors."""
        if exc.status_code == 404 and request.method in ("GET", "HEAD") and not request.url.path.startswith(("/api/", "/static/")):
            return FileResponse(STATIC_DIR / "404.html", status_code=404)
        return await http_exception_handler(request, exc)

    @app.middleware("http")
    async def revalidate(request, call_next):
        is_shop_sync = request.url.path in _SHOP_SYNC_PATHS
        origin = request.headers.get("origin", "")
        if is_shop_sync and request.method == "OPTIONS":
            if origin in _SHOP_SYNC_CORS_ORIGINS:
                return Response(
                    status_code=204,
                    headers={
                        "Access-Control-Allow-Origin": origin,
                        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                        "Access-Control-Allow-Headers": "Authorization, Content-Type",
                        "Access-Control-Max-Age": "600",
                        "Vary": "Origin",
                    },
                )
            return Response(status_code=403)
        # 브라우저가 옛 화면을 저장해 두고 쓰지 않도록 매번 확인하게 한다 (바뀌지 않았으면 304로 가볍게)
        response = await call_next(request)
        if is_shop_sync and origin in _SHOP_SYNC_CORS_ORIGINS:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
        response.headers.setdefault("Cache-Control", "no-cache")
        response.headers.setdefault("X-Frame-Options", "DENY")  # 다른 사이트가 iframe으로 끼워 넣지 못하게 (/admin 등)
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")  # https로만 (Cloudflare·Render 모두 https)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        return response

    # --- 검색엔진: 색인할 공개 페이지 목록 (/admin·/api는 막음. /send는 막지 않고 페이지의 noindex로 뺀다: 막으면 noindex를 못 읽음) ---
    # HEAD도 받는다: GET만 열면 HEAD가 405라 sitemap 검사기·일부 크롤러가 '가져올 수 없음'으로 본다
    @app.api_route("/robots.txt", methods=["GET", "HEAD"], include_in_schema=False)
    def robots() -> Response:
        body = f"User-agent: *\nDisallow: /admin\nDisallow: /api/\n\nSitemap: {SITE}/sitemap.xml\n"
        return Response(body, media_type="text/plain")

    @app.api_route("/ads.txt", methods=["GET", "HEAD"], include_in_schema=False)
    def ads_txt() -> Response:  # 구글 애드센스 판매자 확인 (각 페이지 head의 adsbygoogle.js와 같은 게시자 ID)
        return Response("google.com, pub-1315876984941536, DIRECT, f08c47fec0942fa0\n", media_type="text/plain")

    @app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon-144.png", media_type="image/png")  # Google 검색 결과 아이콘: 48px 배수 정사각형

    @app.api_route("/sitemap.xml", methods=["GET", "HEAD"], include_in_schema=False)
    def sitemap() -> Response:
        urls = "".join(f"  <url>\n    <loc>{SITE}{p}</loc>\n  </url>\n" for p in ("/", *SPA_PATHS, "/guide", *(f"/guide/{t}" for t in GUIDE_TOPICS), "/privacy"))
        body = f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{urls}</urlset>\n'
        return Response(body, media_type="application/xml")

    def tool(name: str, tool_input: dict[str, Any]) -> dict[str, Any]:
        key = name + json.dumps(tool_input, ensure_ascii=False, sort_keys=True)
        if (content := pages.get(key)) is None:
            version = pages.version
            with lock:
                content, is_error = toolbox.run(name, tool_input)
            if is_error:
                raise HTTPException(status_code=400, detail=json.loads(content)["error"])
            pages.put(key, content, expected_version=version)
        return json.loads(content)

    def cached_query(name: str, params_obj: dict[str, Any], fn: Callable[[], Any]) -> Any:
        key = name + json.dumps(params_obj, ensure_ascii=False, sort_keys=True)
        if (content := pages.get(key)) is None:
            version = pages.version
            with lock:
                data = fn()
            content = json.dumps(data, ensure_ascii=False)
            pages.put(key, content, expected_version=version)
        return json.loads(content)

    def warm() -> None:
        """첫 화면이 부르는 조회를 미리 계산해 둔다 (서버가 뜬 직후 첫 방문이 느리지 않게; 같은 키로 pages에 담긴다)."""
        try:
            tool("list_available_data", {})
            formations = tool("list_formations", {"team_color": None})["formations"]
            colors = tool("query_rankers", {"group_by": "team_color", "limit": 30})["rows"]
            # 왼쪽 패널에서 누를 수 있는 순위까지 (더보기 포함). 하나씩 잠금을 잡았다 놓아 그동안 온 질문도 처리된다
            for f in formations[:WARM_FORMATIONS]:
                tool("get_formation_overview", {"formation": f["formation"]})
            for c in colors[:WARM_TEAM_COLORS]:
                tool("get_team_color_overview", {"team_color": c["team_color"]})
            manager_formations = tool("list_formations", {"team_color": None, "mode": "manager"})["formations"]
            manager_colors = tool("query_rankers", {"group_by": "team_color", "limit": 30, "mode": "manager"})["rows"]
            for f in manager_formations[:5]:
                tool("get_formation_overview", {"formation": f["formation"], "mode": "manager"})
            for c in manager_colors[:5]:
                tool("get_team_color_overview", {"team_color": c["team_color"], "mode": "manager"})
            client = TestClient(app)
            for url in WARM_URLS:
                client.get(url)
        except Exception:
            log.exception("warming the page cache failed")

    app.state.warm = warm

    spa_cache: dict[str, Any] = {"sig": None, "pages": {}}

    def _render_spa_html(path: str) -> str:
        index_file = STATIC_DIR / "index.html"
        st = index_file.stat()
        sig = (st.st_mtime_ns, st.st_size)
        if spa_cache["sig"] != sig:
            base = index_file.read_text(encoding="utf-8")
            spa_cache["sig"] = sig
            spa_cache["pages"] = {"/": base}
        if path in spa_cache["pages"]:
            return spa_cache["pages"][path]
        html = spa_cache["pages"]["/"]
        meta_info = SPA_PAGES.get(path)
        if meta_info:
            title = html_escape(meta_info["title"], quote=True)
            desc = html_escape(meta_info["description"], quote=True)
            url = f"{SITE}{path}"
            html = re.sub(r"<title>.*?</title>", lambda _: f"<title>{title}</title>", html, count=1, flags=re.S)
            html = re.sub(r'<meta name="description" content="[^"]*">', lambda _: f'<meta name="description" content="{desc}">', html, count=1)
            html = re.sub(r'<meta property="og:title" content="[^"]*">', lambda _: f'<meta property="og:title" content="{title}">', html, count=1)
            html = re.sub(r'<meta property="og:description" content="[^"]*">', lambda _: f'<meta property="og:description" content="{desc}">', html, count=1)
            html = re.sub(r'<link rel="canonical" href="[^"]*">', lambda _: f'<link rel="canonical" href="{url}">', html, count=1)
            html = re.sub(r'<meta property="og:url" content="[^"]*">', lambda _: f'<meta property="og:url" content="{url}">', html, count=1)
        spa_cache["pages"][path] = html
        return html

    @app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    for _spa_path in SPA_PATHS:
        def _make_spa_handler(p: str):
            def _spa_page() -> HTMLResponse:
                return HTMLResponse(_render_spa_html(p))
            _spa_page.__name__ = f"spa_{p.lstrip('/').replace('-', '_')}"
            return _spa_page

        app.add_api_route(_spa_path, _make_spa_handler(_spa_path), methods=["GET", "HEAD"], include_in_schema=False)

    @app.get("/api/meta")
    def meta(request: Request) -> dict[str, Any]:
        """수집 범위와 챗봇 방식 (화면 머리말)."""
        data = tool("list_available_data", {})
        return {
            "backend": backend,
            "daily_scope": data.get("daily_scope"),
            "screenshot_enabled": _screenshot_enabled_for(request),
            "sessions_enabled": _sessions_enabled_for(request),
        }

    @app.get("/api/account")
    def account_status(request: Request) -> dict[str, Any]:
        """계정 창: 플랜(관리자 admin, 나머지는 아직 모두 free), 오늘 남은 질문 수 (관리자는 무제한 = None)."""
        if not (kid := member_id(request)):
            raise HTTPException(status_code=401, detail="로그인이 필요해요.")
        restore_counts()
        admin = kid == "admin"
        return {
            "admin": admin,
            "plan": "admin" if admin else "free",
            "per_day": beta.per_day,
            "questions_left": None if admin else max(0, beta.per_day - limit.used(kid)),
            "coach_nickname": _read_coach_nickname(request),
        }

    @app.get("/api/account/coach-nickname")
    def get_coach_nickname(request: Request) -> dict[str, Any]:
        if account(request) is None:
            raise HTTPException(status_code=401, detail="로그인이 필요해요.")
        return {"coach_nickname": _read_coach_nickname(request)}

    @app.put("/api/account/coach-nickname")
    def put_coach_nickname(req: CoachNicknameRequest, request: Request) -> dict[str, Any]:
        tok = _bearer_token(request)
        acct = beta.user(tok) if tok else None
        if not (tok and acct):
            raise HTTPException(status_code=401, detail="로그인이 필요해요.")
        try:
            nick = _normalize_coach_nickname(req.nickname)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        try:
            beta.update_metadata(tok, {"fclm_coach_nickname": nick or None})
        except Exception as exc:
            log.warning("failed updating coach nickname metadata: %s", exc)
            raise HTTPException(status_code=502, detail="구단주명을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.") from None
        return {"ok": True, "coach_nickname": nick}

    @app.get("/api/account/custom-prompt")
    def get_custom_prompt(request: Request) -> dict[str, Any]:
        if account(request) is None:
            raise HTTPException(status_code=401, detail="로그인이 필요해요.")
        return {**_read_custom_prompt(request), "max_length": CUSTOM_PROMPT_MAX_LEN}

    @app.put("/api/account/custom-prompt")
    def put_custom_prompt(req: CustomPromptRequest, request: Request) -> dict[str, Any]:
        tok = _bearer_token(request)
        acct = beta.user(tok) if tok else None
        if not (tok and acct):
            raise HTTPException(status_code=401, detail="로그인이 필요해요.")
        uid = acct[0]
        kid = member_id(request) or uid
        text = normalize_custom_prompt(req.text)
        if len(text) > CUSTOM_PROMPT_MAX_LEN:
            raise HTTPException(status_code=400, detail=f"맞춤 지침은 {CUSTOM_PROMPT_MAX_LEN}자 이하로 입력해 주세요.")
        if text:
            existing = _read_custom_prompt(request)
            if existing["text"] != text:
                if not custom_prompt_limit.check(kid):
                    raise HTTPException(status_code=429, detail="저장 요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.")
                require_jev = backend == "llm" and beta.enabled and os.environ.get("ALLOW_UNREVIEWED_CUSTOM_PROMPT") != "1"
                try:
                    rev = review_custom_prompt(_http(), text, require_jev=require_jev)
                except Exception as exc:
                    log.warning("custom prompt safety review failed: %s", exc)
                    raise HTTPException(status_code=503, detail="지침 안전 검토가 잠시 지연되고 있어요. 잠시 후 다시 저장해 주세요.") from None
                if not rev.safe:
                    raise HTTPException(status_code=400, detail=rev.reason)
            payload: dict[str, Any] | None = {
                "v": CUSTOM_PROMPT_SIG_VER,
                "text": text,
                "main": req.main,
                "squad_maker": req.squad_maker,
                "sig": _sign_custom_prompt(uid, text, req.main, req.squad_maker),
            }
        else:
            payload = None
        try:
            beta.update_metadata(tok, {"fclm_custom_prompt": payload})
        except Exception as exc:
            log.warning("failed updating custom prompt metadata: %s", exc)
            raise HTTPException(status_code=502, detail="설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.") from None
        return {"ok": True, "text": text, "main": req.main, "squad_maker": req.squad_maker, "max_length": CUSTOM_PROMPT_MAX_LEN}

    @app.get("/api/beta")
    def beta_status() -> dict[str, Any]:
        """로그인 설정 (anon key는 브라우저에 공개되는 키 — 권한은 Supabase의 행 단위 보안이 막는다)."""
        login = {"url": beta.url, "anon_key": beta.anon_key} if beta.enabled else None
        return {"login": login, "closed": beta.enabled and beta.closed}

    def _screenshot_enabled_for(request: Request) -> bool:
        """스쿼드 스크린샷 복구 권한: 로그인한 회원. 공개 전환 시 SCREENSHOT_PUBLIC=1로 연다."""
        return os.environ.get("SCREENSHOT_PUBLIC") == "1" or logged_in(request)

    def _sessions_enabled_for(request: Request) -> bool:
        """대화 세션 저장·복원 권한: 로그인한 회원. 공개 전환 시 SESSIONS_PUBLIC=1로 연다."""
        return os.environ.get("SESSIONS_PUBLIC") == "1" or logged_in(request)

    @app.post("/api/feature-usage", status_code=204, include_in_schema=False)
    def feature_usage(req: FeatureUsage, request: Request) -> Response:
        if not from_admin(request) and feature_limit.check(_visitor(request)):
            chat_log.record_feature(req.event, req.visit_id, req.step)
        return Response(status_code=204)

    @app.post("/api/visit", status_code=204, include_in_schema=False)
    def visit(req: Visit, request: Request) -> Response:
        """One page view (path, referrer host, device, daily visitor id, beta key id). Pages other than the site's own are ignored."""
        path = req.path.split("?")[0].split("#")[0].rstrip("/") or "/"
        ua = request.headers.get("user-agent", "")
        v = visits.visitor_id(_visitor(request), ua)
        kid = member_id(request)
        if from_admin(request) or kid == "admin":
            return Response(status_code=204)
        if path in VISIT_PATHS and visits.first(v, path) and visit_limit.check(_visitor(request)):
            ref = (urlsplit(req.ref).hostname or "").removeprefix("www.")
            own = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(":")[0].removeprefix("www.")
            chat_log.record(outcome="visit", path=path, ref="" if ref == own else ref, device="mobile" if MOBILE_UA.search(ua) else "desktop",
                            v=v, **({"key": kid} if kid else {}))  # fmt: skip
        return Response(status_code=204)

    @app.get("/api/formations")
    def formations(
        team_color: str | None = Query(default=None, max_length=40),
        mode: RankingMode = Query(default="official"),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        return tool("list_formations", {"team_color": team_color or None, **_panel_args(mode, squad_value, sv_min, sv_max)})

    @app.get("/api/formation")
    def formation(
        name: str = Query(min_length=1, max_length=20),
        mode: RankingMode = Query(default="official"),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        """포메이션 하나의 종합 정보 (사용률·승률·팀컬러·순위 구간·최상위 랭커 스쿼드·베스트 11·상대 전적)."""
        return tool("get_formation_overview", {"formation": name, **_panel_args(mode, squad_value, sv_min, sv_max)})

    def team_color_icons() -> dict[str, str]:
        if (icons := pages.get("team_color_icons")) is None:
            with lock:
                icons = json.dumps(toolbox.team_color_icons(), ensure_ascii=False)
            pages.put("team_color_icons", icons)
        return json.loads(icons)

    @app.get("/api/teamcolors")
    def teamcolors(
        mode: RankingMode = Query(default="official"),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        """팀컬러 분포 (랭킹 상위 10,000명, 랭커 많은 순 30개; groups = 전체 팀컬러 수).
        icon = 랭킹 화면의 엠블럼·국기·특수 아이콘 (넥슨 CDN externalAssets/common 아래 경로, 시즌 엠블럼은 전체 주소, 모르면 없음)."""
        out = tool("query_rankers", {"group_by": "team_color", "limit": 30, **_panel_args(mode, squad_value, sv_min, sv_max)})
        icon_of = team_color_icons()
        for r in out["rows"]:
            r["icon"] = icon_of.get(r["team_color"])
        return out

    @app.get("/api/teamcolor")
    def teamcolor(
        name: str = Query(min_length=1, max_length=40),
        mode: RankingMode = Query(default="official"),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        """팀컬러 하나의 종합 정보 (사용률·승률·포메이션·순위 구간·최상위 랭커 스쿼드·베스트 11)."""
        return tool("get_team_color_overview", {"team_color": name, **_panel_args(mode, squad_value, sv_min, sv_max)})

    def _resolve_scope_args(
        mode: RankingMode,
        squad_value: ValueBand,
        sv_min: int | None,
        sv_max: int | None,
        team_color: str | None = None,
        formation: str | None = None,
    ) -> tuple[str, int, str | None, int | None, int | None]:
        p = _panel_args(mode, squad_value, sv_min, sv_max)
        db_mode = MODES[mode]
        tc_id = ALL_RANKERS
        if team_color:
            try:
                tc_id, _ = toolbox._scope(team_color)
            except ToolError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from None
        fm = normalize_formation(formation) if formation else None
        return db_mode, tc_id, fm, p.get("squad_value_min"), p.get("squad_value_max")

    @app.get("/api/rankers")
    def api_rankers(
        mode: RankingMode = Query(default="official"),
        nickname: str | None = Query(default=None, max_length=40),
        team_color: str | None = Query(default=None, max_length=40),
        formation: str | None = Query(default=None, max_length=20),
        tier: str | None = Query(default=None, max_length=30),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
        rank_min: int | None = Query(default=None, ge=1, le=100_000),
        rank_max: int | None = Query(default=None, ge=1, le=100_000),
        sort_by: Literal["rank", "elo", "win_rate", "squad_value", "games"] = Query(default="rank"),
        order: Literal["asc", "desc"] | None = Query(default=None),
        page: int = Query(default=1, ge=1, le=1000),
        size: int = Query(default=20, ge=1, le=100),
    ) -> dict[str, Any]:
        """구단주 랭킹 검색·필터·정렬 (백분위 포함)."""
        db_mode, tc_id, fm, lo, hi = _resolve_scope_args(mode, squad_value, sv_min, sv_max, team_color, formation)
        tier_icon = resolve_tier_icon(tier) if tier else None
        if tier and tier_icon is None:
            raise HTTPException(status_code=400, detail=f"알 수 없는 등급이에요: {tier}")
        key_args = {
            "mode": db_mode, "nickname": nickname or None, "tc": tc_id, "fm": fm, "tier": tier_icon,
            "lo": lo, "hi": hi, "rmin": rank_min, "rmax": rank_max,
            "sort_by": sort_by, "order": order, "page": page, "size": size,
        }
        return cached_query(
            "api_rankers",
            key_args,
            lambda: search_rankers(
                conn, mode=db_mode, nickname=nickname, team_color_id=tc_id, formation=fm,
                tier_icon=tier_icon, squad_value_min=lo, squad_value_max=hi,
                rank_min=rank_min, rank_max=rank_max, sort_by=sort_by, order=order, page=page, size=size,
            ),
        )

    @app.get("/api/ranker")
    def api_ranker(
        mode: RankingMode = Query(default="official"),
        nickname: str | None = Query(default=None, max_length=40),
        rank: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        """구단주 개인 프로필·백분위·30일 ELO 추이·시즌 이력·스쿼드."""
        if rank is None and not (nickname and nickname.strip()):
            raise HTTPException(status_code=400, detail="nickname 또는 rank가 필요해요.")
        db_mode = MODES[mode]
        out = cached_query(
            "api_ranker",
            {"mode": db_mode, "nickname": nickname.strip() if nickname else None, "rank": rank},
            lambda: ranker_profile(conn, nickname=nickname, rank=rank, mode=db_mode),
        )
        if out is None:
            raise HTTPException(status_code=404, detail="해당 구단주의 랭킹 기록을 찾지 못했어요.")
        return out

    @app.get("/api/ranker-picks")
    def api_ranker_picks(
        mode: RankingMode = Query(default="official"),
        team_color: str | None = Query(default=None, max_length=40),
        formation: str | None = Query(default=None, max_length=20),
        role: str | None = Query(default=None, max_length=20),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
        limit: int = Query(default=15, ge=1, le=50),
    ) -> dict[str, Any]:
        """포지션별·팀컬러·포메이션·구단가치별 랭커 픽률."""
        db_mode, tc_id, fm, lo, hi = _resolve_scope_args(mode, squad_value, sv_min, sv_max, team_color, formation)
        return cached_query(
            "api_ranker_picks",
            {"mode": db_mode, "tc": tc_id, "fm": fm, "role": role, "lo": lo, "hi": hi, "limit": limit},
            lambda: position_picks(
                conn, mode=db_mode, team_color_id=tc_id, formation=fm, role=role,
                squad_value_min=lo, squad_value_max=hi, limit=limit,
            ),
        )

    @app.get("/api/tiers")
    def api_tiers(
        mode: RankingMode = Query(default="official"),
        team_color: str | None = Query(default=None, max_length=40),
        formation: str | None = Query(default=None, max_length=20),
        squad_value: ValueBand = Query(default=""),
        sv_min: int | None = Query(default=None, ge=0, le=100_000),
        sv_max: int | None = Query(default=None, ge=1, le=100_000),
    ) -> dict[str, Any]:
        """등급별 분포 및 ELO·순위 컷라인."""
        db_mode, tc_id, fm, lo, hi = _resolve_scope_args(mode, squad_value, sv_min, sv_max, team_color, formation)
        return cached_query(
            "api_tiers",
            {"mode": db_mode, "tc": tc_id, "fm": fm, "lo": lo, "hi": hi},
            lambda: tier_cutlines(conn, mode=db_mode, team_color_id=tc_id, formation=fm, squad_value_min=lo, squad_value_max=hi),
        )

    def _build_rising_players(trends: dict[str, Any], mode: str) -> list[dict[str, Any]]:
        raw = (trends.get("rising") or [])[:3]
        if not raw:
            return []
        db_mode = MODES.get(mode, "1vs1")
        as_of = trends.get("data_as_of")
        out: list[dict[str, Any]] = []
        for item in raw:
            sp_id = item.get("sp_id")
            if sp_id is None:
                continue
            sp_i = int(sp_id)
            pid = sp_i % 1_000_000
            season_short = _short_season(item.get("season"))
            season_img = None
            grade = 8
            price_bp: int | None = None
            try:
                c_row = conn.execute(
                    "SELECT c.pid, COALESCE(c.season_code, s.class_name), s.season_img"
                    " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id WHERE c.spid = ?",
                    (sp_i,),
                ).fetchone()
                if c_row:
                    pid = int(c_row[0])
                    if c_row[1]:
                        season_short = _short_season(c_row[1])
                    season_img = c_row[2]
                else:
                    s_row = conn.execute(
                        "SELECT class_name, season_img FROM meta_season WHERE season_id = ?",
                        (sp_i // 1_000_000,),
                    ).fetchone()
                    if s_row:
                        if not season_short and s_row[0]:
                            season_short = _short_season(s_row[0])
                        season_img = s_row[1]
            except sqlite3.OperationalError:
                pass
            if as_of:
                try:
                    gd_rows = conn.execute(
                        "SELECT grade_dist FROM usage_stats"
                        " WHERE data_as_of = ? AND mode = ? AND team_color_id = 0 AND formation = '*' AND strict = 0 AND sp_id = ?",
                        (as_of, db_mode, sp_i),
                    ).fetchall()
                    g_counts: dict[int, int] = {}
                    for (gd_raw,) in gd_rows:
                        if not gd_raw:
                            continue
                        for gk, gv in json.loads(gd_raw).items():
                            gi = int(gk)
                            g_counts[gi] = g_counts.get(gi, 0) + int(gv)
                    if g_counts:
                        grade = max(g_counts, key=g_counts.get)
                except (sqlite3.OperationalError, ValueError, TypeError):
                    pass
            try:
                p_row = conn.execute(
                    "SELECT grade, price FROM card_price_latest WHERE spid = ? AND grade = ? AND price > 0",
                    (sp_i, grade),
                ).fetchone()
                if not p_row and grade != 8:
                    p_row = conn.execute(
                        "SELECT grade, price FROM card_price_latest WHERE spid = ? AND grade = 8 AND price > 0",
                        (sp_i,),
                    ).fetchone()
                if not p_row:
                    p_row = conn.execute(
                        "SELECT grade, price FROM card_price_latest WHERE spid = ? AND price > 0 ORDER BY grade DESC LIMIT 1",
                        (sp_i,),
                    ).fetchone()
                if p_row:
                    price_bp = int(p_row[1])
            except sqlite3.OperationalError:
                pass
            out.append({
                "sp_id": sp_i,
                "pid": pid,
                "player": item.get("player"),
                "season": season_short,
                "season_img": season_img,
                "main_role": item.get("main_role"),
                "usage_rate": item.get("usage_rate"),
                "previous_usage_rate": item.get("previous_usage_rate"),
                "change": item.get("change"),
                "grade": grade,
                "price_bp": price_bp,
                "price": format_bp(price_bp) if price_bp is not None else None,
            })
        return out

    def _attach_rising_players(payload: dict[str, Any], trends: dict[str, Any], mode: str) -> dict[str, Any]:
        as_of = trends.get("data_as_of")
        rising = (
            cached_query(
                "meta_rising_players",
                {"mode": mode, "as_of": as_of},
                lambda: _build_rising_players(trends, mode),
            )
            if as_of
            else []
        )
        return {**payload, "rising_players": rising}

    @app.get("/api/meta-briefing")
    def api_meta_briefing(mode: RankingMode = Query(default="official")) -> dict[str, Any]:
        """홈 화면 오늘의 메타 3줄 브리핑 (스냅샷 기준 메모리+디스크 캐시)."""
        mode_label = "감독모드" if mode == "manager" else "공식경기"
        trends = tool("get_meta_trends", {"mode": mode})
        data_as_of = trends.get("data_as_of")
        if not data_as_of:
            return {
                "mode": mode,
                "mode_label": mode_label,
                "data_as_of": None,
                "source": "rules",
                "generated_at": None,
                "lines": [],
                "rising_players": [],
            }
        cache_key = f"{mode}:{data_as_of}"
        want_llm = backend == "llm" and (_deepseek_ready() or _luna_ready())
        wait_event: threading.Event | None = None
        while True:
            now = time.monotonic()
            with briefing_lock:
                cached = briefings.get(cache_key)
                if cached and (cached.get("source") == "llm" or not want_llm or now < briefing_retry_after.get(cache_key, 0.0)):
                    return _attach_rising_players(cached, trends, mode)
                inflight = briefing_inflight.get(cache_key)
                if inflight is None:
                    wait_event = threading.Event()
                    briefing_inflight[cache_key] = wait_event
                    break
            inflight.wait(timeout=20.0)

        try:
            lines: list[dict[str, Any]] | None = None
            source = "rules"
            if want_llm:
                lines = _llm_meta_briefing(trends, mode)
                if lines:
                    source = "llm"
            if not lines:
                lines = _rule_meta_briefing(trends, mode)
            payload = {
                "mode": mode,
                "mode_label": mode_label,
                "data_as_of": data_as_of,
                "source": source,
                "generated_at": datetime.now(KST).isoformat(timespec="seconds"),
                "lines": lines,
            }
            with briefing_lock:
                if source == "llm":
                    briefing_retry_after.pop(cache_key, None)
                    briefings[cache_key] = payload
                    _write_briefing_disk_cache(briefing_cache_path, briefings)
                else:
                    if want_llm:
                        briefing_retry_after[cache_key] = time.monotonic() + 600.0
                    existing = briefings.get(cache_key)
                    if existing and existing.get("source") == "llm":
                        return _attach_rising_players(existing, trends, mode)
                    briefings[cache_key] = payload
                    if not want_llm:
                        _write_briefing_disk_cache(briefing_cache_path, briefings)
            return _attach_rising_players(payload, trends, mode)
        finally:
            with briefing_lock:
                briefing_inflight.pop(cache_key, None)
                if wait_event is not None:
                    wait_event.set()

    @app.get("/api/market-movers")
    def api_market_movers(limit: int = Query(default=5, ge=1, le=10)) -> dict[str, Any]:
        """최근 7일 내 직전 스냅샷 대비 급등·급락 카드."""
        return cached_query(
            "api_market_movers",
            {"limit": limit},
            lambda: market_price_movers(conn, limit=limit),
        )

    def _season_imgs(sp_ids: list[int]) -> dict[int, str]:
        sids = sorted({sp // 1_000_000 for sp in sp_ids})
        if not sids:
            return {}
        marks = ",".join("?" * len(sids))
        try:
            return {
                int(sid): img
                for sid, img in conn.execute(
                    f"SELECT season_id, season_img FROM meta_season WHERE season_id IN ({marks}) AND season_img IS NOT NULL",
                    sids,
                )
            }
        except sqlite3.OperationalError:
            return {}

    def _pitch_players_from_team_lineup(lineup: list[dict[str, Any]], ratings: dict[int, float] | None = None) -> list[dict[str, Any]]:
        imgs = _season_imgs([int(p["sp_id"]) for p in lineup])
        out = []
        for p in lineup:
            sp = int(p["sp_id"])
            out.append({
                "sp_id": sp,
                "pid": sp % 1_000_000,
                "position": int(p["code"]),
                "name": p["player"],
                "season": p.get("season"),
                "season_img": imgs.get(sp // 1_000_000),
                "grade": p.get("grade"),
                "salary": p.get("salary"),
                "price": p.get("price"),
                **({"rating": ratings[sp]} if ratings and sp in ratings else {}),
            })
        return out

    def _db_ranker_squad_view(rp: dict[str, Any] | None) -> dict[str, Any] | None:
        sq = (rp or {}).get("squad")
        if not sq or not sq.get("lineup"):
            return None
        lineup = sq["lineup"]
        imgs = _season_imgs([int(p["sp_id"]) for p in lineup])
        salaries: dict[int, int] = {}
        prices: dict[tuple[int, int], int] = {}
        sp_ids = [int(p["sp_id"]) for p in lineup]
        marks = ",".join("?" * len(sp_ids))
        try:
            for sp, sal in conn.execute(f"SELECT spid, salary FROM card WHERE spid IN ({marks})", sp_ids):
                if sal is not None:
                    salaries[int(sp)] = int(sal)
            for sp, gr, pr in conn.execute(
                f"SELECT spid, grade, price FROM card_price_latest WHERE spid IN ({marks}) AND price IS NOT NULL", sp_ids
            ):
                prices[(int(sp), int(gr))] = int(pr)
        except sqlite3.OperationalError:
            pass
        from ..market.money import format_bp

        players = []
        total_sal = 0
        total_bp = 0
        for p in lineup:
            sp = int(p["sp_id"])
            gr = int(p.get("grade") or 1)
            sal = salaries.get(sp)
            bp = prices.get((sp, gr))
            if sal is not None:
                total_sal += sal
            if bp is not None:
                total_bp += bp
            players.append({
                "sp_id": sp,
                "pid": sp % 1_000_000,
                "position": int(p["code"]),
                "name": p["player"],
                "season": p.get("season"),
                "season_img": imgs.get(sp // 1_000_000),
                "grade": gr,
                "salary": sal,
                "price": format_bp(bp) if bp else None,
            })
        return {
            "formation": sq.get("played_formation") or sq.get("formation"),
            "source": "랭커 수집",
            "played_at": sq.get("data_as_of"),
            "salary": total_sal or None,
            "price": format_bp(total_bp) if total_bp else None,
            "colors": [sq["team_color"]] if sq.get("team_color") else [],
            "players": players,
        }

    def _fetch_coach_data(
        nick: str,
        mode: RankingMode = "official",
        *,
        visitor: str | None = None,
    ) -> dict[str, Any]:
        from ..openapi.errors import NotFoundError
        from ..pipeline.formation import FormationTable
        from ..pipeline.squads import match_id_time
        from ..pipeline.store import parse_match_date
        from .playstyle import player_names, recent_matches, summarize
        from .team import _lineup, _team_colors, _totals

        clean_nick = (nick or "").strip()
        if not clean_nick:
            raise HTTPException(status_code=400, detail="구단주명을 입력해 주세요.")
        db_mode = MODES[mode]
        cache_key = (mode, clean_nick.lower())
        now_ts = time.time()
        with lock:
            hit = coaches.get(cache_key)
            if hit and now_ts - hit[0] < TEAM_CACHE_SECONDS:
                coaches.move_to_end(cache_key)
                return hit[1]
            try:
                rp = ranker_profile(conn, nickname=clean_nick, mode=db_mode)
            except sqlite3.OperationalError:
                rp = None

        resolved_nick = (rp or {}).get("nickname") or clean_nick
        level: int | None = ((rp or {}).get("current") or {}).get("level")
        max_div_all: dict[str, dict[str, Any]] = {}
        stats: dict[str, Any] | None = None
        live_squad: dict[str, Any] | None = None
        live_api = False
        note: str | None = None

        if os.environ.get("NEXON_API_KEY"):
            if visitor is not None and not coach_limit.check(visitor):
                raise HTTPException(status_code=429, detail=f"전적검색은 1시간에 {COACH_PER_HOUR}번까지 할 수 있어요.")
            try:
                with team_lock:
                    api = _nexon()
                    ouid = api.get_ouid(clean_nick)
                    _cache_ouid(clean_nick, ouid)
                    try:
                        basic = api.user_basic(ouid) or {}
                        if basic.get("nickname"):
                            resolved_nick = str(basic["nickname"])
                            _cache_ouid(resolved_nick, ouid)
                        if basic.get("level") is not None:
                            level = int(basic["level"])
                    except Exception:
                        pass
                    try:
                        for item in api.user_maxdivision(ouid) or []:
                            mt = item.get("matchType")
                            m_key = "manager" if mt == MANAGER_MATCH_TYPE else "official" if mt == 50 else None
                            if not m_key:
                                continue
                            div_id = item.get("division")
                            t_icon = resolve_tier_icon(div_id)
                            max_div_all[m_key] = {
                                "division_id": div_id,
                                "division": division_name(div_id) or str(div_id or "-"),
                                "tier_icon": t_icon,
                                "tier_icon_url": tier_icon_url(t_icon, mode=m_key),
                                "date": (item.get("achievementDate") or "")[:10] or None,
                            }
                    except Exception:
                        pass
                    match_refs = recent_matches(api, ouid, mode=mode)[:15]
                    details: list[tuple[str, dict[str, Any]]] = []
                    for mid, kind in match_refs:
                        try:
                            details.append((kind, api.match_detail(mid)))
                        except Exception:
                            continue
                live_api = True
                sp_ids = {
                    int(p["spId"])
                    for _, d in details
                    for i in d.get("matchInfo") or []
                    for p in i.get("player") or []
                    if i.get("ouid") == ouid and p.get("spId") is not None
                }
                for _, d in details:
                    for i in d.get("matchInfo") or []:
                        for s in i.get("shootDetail") or []:
                            if s.get("result") != 3:
                                continue
                            for k in ("spId", "assistSpId", "assistSpI"):
                                sv = s.get(k)
                                if isinstance(sv, (int, float)) and int(sv) > 0:
                                    sp_ids.add(int(sv))
                stat_baselines = cached_query(
                    "position_stat_baselines",
                    {"mode": db_mode},
                    lambda: position_stat_baselines(conn, mode=db_mode),
                )
                with lock:
                    names = player_names(conn, sorted(sp_ids))
                    stats = summarize(ouid, details, names, mode=mode, recent_limit=15, stat_baselines=stat_baselines)
                    if stats.get("player_awards"):
                        aw_spids = [
                            int(aw["sp_id"])
                            for aw in (stats["player_awards"].get("best"), stats["player_awards"].get("worst"))
                            if aw and aw.get("sp_id") is not None
                        ]
                        if aw_spids:
                            aw_imgs = _season_imgs(aw_spids)
                            aw_seasons: dict[int, str] = {}
                            marks = ",".join("?" * len(aw_spids))
                            try:
                                for sp_v, ss_v in conn.execute(
                                    f"SELECT c.spid, COALESCE(c.season_code, s.class_name)"
                                    f" FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
                                    f" WHERE c.spid IN ({marks})",
                                    aw_spids,
                                ):
                                    aw_seasons[int(sp_v)] = _short_season(ss_v)
                            except sqlite3.OperationalError:
                                pass
                            for key in ("best", "worst"):
                                aw = stats["player_awards"].get(key)
                                if not aw:
                                    continue
                                sp_v = int(aw["sp_id"])
                                aw["season"] = aw_seasons.get(sp_v)
                                aw["season_img"] = aw_imgs.get(sp_v // 1_000_000)
                    for kind, d in details:
                        info = next((i for i in d.get("matchInfo") or [] if i.get("ouid") == ouid), None)
                        raw_players = (info or {}).get("player") or []
                        starters = [
                            (int(p["spId"]), int(p["spPosition"]), max(1, int(p.get("spGrade") or 1)))
                            for p in raw_players
                            if int(p.get("spPosition", -1)) != SUB
                        ]
                        if not starters:
                            continue
                        ratings = {
                            int(p["spId"]): float((p.get("status") or {}).get("spRating"))
                            for p in raw_players
                            if (p.get("status") or {}).get("spRating") is not None
                        }
                        lineup = _lineup(conn, starters)
                        totals = _totals(lineup)
                        colors = _team_colors(conn, toolbox.catalog, toolbox.team_color_info, lineup)
                        played_dt = parse_match_date(d["matchDate"]) if d.get("matchDate") else match_id_time(d.get("matchId") or "")
                        live_squad = {
                            "formation": FormationTable.load().infer(pos for _, pos, _ in starters),
                            "source": kind,
                            "played_at": played_dt.astimezone(KST).isoformat(timespec="minutes") if played_dt else None,
                            "salary": totals["salary"],
                            "price": totals["price"],
                            "colors": colors,
                            "players": _pitch_players_from_team_lineup(lineup, ratings),
                        }
                        break
            except NotFoundError:
                if rp is None:
                    raise HTTPException(status_code=404, detail="이 구단주명의 유저를 찾지 못했어요.") from None
                note = "실시간 계정을 찾지 못해 수집된 랭킹 데이터를 표시해요."
            except Exception as exc:
                if rp is None:
                    log.warning("coach lookup failed: %s", exc)
                    raise HTTPException(status_code=503, detail="넥슨 서버에서 전적을 가져오지 못했어요. 잠시 후 다시 해 주세요.") from None
                log.warning("coach live lookup degraded to DB for %s: %s", clean_nick, exc)
                note = "넥슨 API 응답이 지연되어 수집된 랭킹 데이터를 표시해요."
        elif rp is None:
            raise HTTPException(status_code=404, detail="이 구단주명의 랭킹 기록을 찾지 못했어요.")
        else:
            note = "랭커 수집 데이터 기준으로 표시해요."

        with lock:
            if not live_squad:
                live_squad = _db_ranker_squad_view(rp)
        benchmark = cached_query(
            "ranker_benchmarks",
            {"mode": db_mode},
            lambda: ranker_benchmarks(conn, mode=db_mode),
        )

        cur = (rp or {}).get("current")
        max_tier = max_div_all.get(mode)
        if max_tier is None and cur and cur.get("best_tier"):
            bt_icon = cur.get("best_tier_icon") or resolve_tier_icon(cur["best_tier"])
            max_tier = {
                "division_id": None,
                "division": cur["best_tier"],
                "tier_icon": bt_icon,
                "tier_icon_url": tier_icon_url(bt_icon, mode=mode),
                "date": None,
            }

        payload = {
            "nickname": resolved_nick,
            "level": level,
            "mode": mode,
            "live_api": live_api,
            "current_tier": {
                "tier": cur["tier"],
                "tier_icon": cur["tier_icon"],
                "tier_icon_url": cur.get("tier_icon_url") or tier_icon_url(cur.get("tier_icon"), mode=mode),
                "rank": cur["rank"],
                "elo": cur["elo"],
                "wins": cur["wins"],
                "draws": cur["draws"],
                "losses": cur["losses"],
                "win_rate": cur["win_rate"],
                "win_rate_top_pct": cur.get("win_rate_top_pct"),
                "squad_value": cur.get("squad_value"),
                "squad_value_top_pct": cur.get("squad_value_top_pct"),
                "elo_top_pct": cur.get("elo_top_pct"),
                "formation": cur.get("formation"),
                "team_color": cur.get("team_color"),
            } if cur else None,
            "max_tier": max_tier,
            "max_division_all": max_div_all,
            "history_30d": (rp or {}).get("history_30d") or [],
            "summary_30d": (rp or {}).get("summary_30d") or {},
            "season_history": (rp or {}).get("season_history") or [],
            "ranker_benchmark": benchmark,
            "stats": stats,
            "squad": live_squad,
            "note": note,
        }
        with lock:
            coaches[cache_key] = (time.time(), payload)
            while len(coaches) > MAX_SESSIONS:
                coaches.popitem(last=False)
        return payload

    def _distribution_for_model(
        mode: RankingMode,
        dist_mode: str,
        sv_min: int | None,
        sv_max: int | None,
        selected: str | None = None,
    ) -> tuple[dict[str, Any], str | None]:
        dm = "team" if dist_mode == "team" else "formation"
        p_args = _panel_args(mode, "", sv_min, sv_max)
        if dm == "team":
            dist = tool("query_rankers", {"group_by": "team_color", "limit": 30, **p_args})
            rows = dist.get("rows") or []
            keys = [r["team_color"] for r in rows if r.get("team_color")]
            resolved = None
            if selected:
                clean_sel = selected.strip()
                resolved = next(
                    (k for k in keys if k == clean_sel or k.removesuffix("(국가)") == clean_sel),
                    clean_sel,
                )
            elif keys:
                resolved = keys[0]
            detail: dict[str, Any] = {}
            if resolved:
                try:
                    detail = tool("get_team_color_overview", {"team_color": resolved, **p_args})
                except HTTPException:
                    if keys and resolved != keys[0]:
                        resolved = keys[0]
                        detail = tool("get_team_color_overview", {"team_color": resolved, **p_args})
        else:
            dist = tool("list_formations", {"team_color": None, **p_args})
            rows = dist.get("formations") or []
            keys = [r["formation"] for r in rows if r.get("formation")]
            resolved = None
            if selected:
                norm_sel = normalize_formation(selected) or selected.strip()
                resolved = next((k for k in keys if k == norm_sel), norm_sel)
            elif keys:
                resolved = keys[0]
            detail = {}
            if resolved:
                try:
                    detail = tool("get_formation_overview", {"formation": resolved, **p_args})
                except HTTPException:
                    if keys and resolved != keys[0]:
                        resolved = keys[0]
                        detail = tool("get_formation_overview", {"formation": resolved, **p_args})

        def _compact_xi(xi: dict[str, Any] | None) -> dict[str, Any] | None:
            if not xi or not xi.get("players"):
                return xi
            return {
                k: v
                for k, v in xi.items()
                if k != "players"
            } | {
                "players": [
                    {pk: p[pk] for pk in ("name", "season", "position", "role", "grade") if p.get(pk) is not None}
                    for p in xi["players"]
                ]
            }

        out: dict[str, Any] = {
            "ok": True,
            "mode": "감독모드" if mode == "manager" else "공식경기",
            "dist_mode": dm,
            "sv_min_eok": sv_min,
            "sv_max_eok": sv_max,
            "sv_label": _format_sv_label(sv_min, sv_max) or "전체",
            "scope": dist.get("ranking_scope") or dist.get("scope"),
            "rows": rows[:15],
            "note": dist.get("note"),
            "selected": resolved,
        }
        if detail:
            out["detail"] = {
                "ranking": detail.get("ranking"),
                "matchups": detail.get("matchups"),
                "team_colors": detail.get("team_colors"),
                "formations": detail.get("formations"),
                "rank_bands": detail.get("rank_bands"),
                "best_eleven": _compact_xi(detail.get("best_eleven")),
                "top_ranker_squad": _compact_xi(detail.get("top_ranker_squad")),
                "note": detail.get("note"),
            }
        return out, resolved

    @app.get("/api/coach")
    def api_coach(
        request: Request,
        nickname: str = Query(min_length=1, max_length=40),
        mode: RankingMode = Query(default="official"),
    ) -> dict[str, Any]:
        """구단주 전적검색 (역대 최고/현재 티어 아이콘·최근 경기·통계·30일 랭킹 추이·스쿼드)."""
        return _fetch_coach_data(nickname, mode, visitor=_visitor(request))

    @app.get("/api/cards/search")
    def api_cards_search(
        q: str = Query(default="", max_length=40),
        limit: int = Query(default=15, ge=1, le=40),
        require_detail: bool = Query(default=False),
    ) -> dict[str, Any]:
        """집중훈련·강화 시뮬레이터용 선수 카드 검색."""
        return cached_query(
            "api_cards_search",
            {"q": q.strip().lower(), "limit": limit, "require_detail": require_detail},
            lambda: {"cards": search_cards_for_tools(conn, q, limit=limit, require_detail=require_detail)},
        )

    @app.get("/api/card/{spid}/training")
    def api_card_training(spid: int) -> dict[str, Any]:
        """집중훈련 계산기용 선수 상세 능력치·가중치·강화별 시세."""
        out = cached_query("api_card_training", {"spid": spid}, lambda: card_training_info(conn, spid))
        if out is None:
            raise HTTPException(status_code=404, detail="이 선수의 세부 능력치 정보를 찾지 못했어요.")
        return out

    @app.get("/api/efficiency/upgrade")
    def api_upgrade_efficiency(
        grade: int = Query(default=7, ge=1, le=12),
        sale_type: Literal["pc", "home", "use"] = Query(default="pc"),
        top_class: bool = Query(default=True),
        coupon: int = Query(default=40, ge=0, le=100),
        sort: Literal["return_rate", "profit"] = Query(default="return_rate"),
        min_price: int = Query(default=1_000_000, ge=0, le=10_000_000_000_000),
        limit: int = Query(default=30, ge=1, le=100),
    ) -> dict[str, Any]:
        """강화 단계별 회수율·기대 수익률 순위."""
        key = {
            "grade": grade, "sale_type": sale_type, "top_class": top_class,
            "coupon": coupon, "sort": sort, "min_price": min_price, "limit": limit,
        }
        return cached_query(
            "api_upgrade_efficiency",
            key,
            lambda: upgrade_top(
                conn, grade=grade, sale_type=sale_type, top_class=top_class,
                coupon=coupon, sort=sort, min_price=min_price, limit=limit,
            ),
        )

    @app.get("/api/efficiency/upgrade/card/{spid}")
    def api_upgrade_card(spid: int) -> dict[str, Any]:
        """개별 선수 강화 효율 시뮬레이터 데이터."""
        out = cached_query("api_upgrade_card", {"spid": spid}, lambda: upgrade_card_detail(conn, spid))
        if out is None:
            raise HTTPException(status_code=404, detail="이 선수의 강화 시세 정보를 찾지 못했어요.")
        return out

    @app.get("/api/efficiency/shop")
    def api_shop_efficiency(
        category: Literal["fc", "mileage", "special"] = Query(default="fc"),
        metric: Literal["expected", "median", "top10", "bottom10"] = Query(default="expected"),
        per_currency: bool = Query(default=True),
        q: str | None = Query(default=None, max_length=50),
    ) -> dict[str, Any]:
        """상점 효율 (기댓값·중간값·상위 10%·하위 10%)."""
        mtime = shop_cat.stat().st_mtime_ns if shop_cat.exists() else None
        prob_mtime = shop_prob.stat().st_mtime_ns if shop_prob.exists() else None
        return cached_query(
            "api_shop_efficiency",
            {
                "category": category,
                "metric": metric,
                "per_currency": per_currency,
                "q": (q or "").strip().lower(),
                "mtime": mtime,
                "prob_mtime": prob_mtime,
            },
            lambda: query_shop_efficiency(
                conn,
                category=category,
                metric=metric,
                per_currency=per_currency,
                q=q,
                catalog_path=shop_cat,
                prob_path=shop_prob,
            ),
        )

    @app.get("/api/efficiency/shop/item")
    def api_shop_item_detail(
        item_id: str | None = Query(default=None, max_length=120),
        name: str | None = Query(default=None, max_length=200),
    ) -> dict[str, Any]:
        """상점 구성품 상세 (카드팩 선수 확률·가격대 분포 / 상자·BP팩 결과표 / 세트 구성)."""
        sid = (item_id or "").strip() or None
        sname = (name or "").strip() or None
        if not sid and not sname:
            raise HTTPException(status_code=400, detail="item_id 또는 name 중 하나가 필요해요.")
        mtime = shop_cat.stat().st_mtime_ns if shop_cat.exists() else None
        prob_mtime = shop_prob.stat().st_mtime_ns if shop_prob.exists() else None
        out = cached_query(
            "api_shop_item_detail",
            {"item_id": sid, "name": sname, "mtime": mtime, "prob_mtime": prob_mtime},
            lambda: query_shop_item_detail(
                conn,
                item_id=sid,
                item_name=sname,
                catalog_path=shop_cat,
                prob_path=shop_prob,
            ),
        )
        if out is None:
            raise HTTPException(status_code=404, detail="이 구성품의 확률 정보를 찾지 못했어요.")
        return out

    @app.get("/api/efficiency/shop/recommend")
    def api_shop_recommend(
        budget: int = Query(ge=1, le=10_000_000),
        category: Literal["fc", "mileage", "special"] = Query(default="fc"),
        style: Literal["expected", "stable", "gamble"] = Query(default="expected"),
    ) -> dict[str, Any]:
        """보유 FC·마일리지 예산별 최적 패키지 조합 추천."""
        mtime = shop_cat.stat().st_mtime_ns if shop_cat.exists() else None
        prob_mtime = shop_prob.stat().st_mtime_ns if shop_prob.exists() else None
        return cached_query(
            "api_shop_recommend",
            {
                "budget": budget,
                "category": category,
                "style": style,
                "mtime": mtime,
                "prob_mtime": prob_mtime,
            },
            lambda: recommend_shop_packages(
                conn,
                budget,
                category=category,
                style=style,
                catalog_path=shop_cat,
                prob_path=shop_prob,
            ),
        )

    def session_for(session_id: str, pool: OrderedDict[str, _Session] | None = None) -> _Session:
        target = pool if pool is not None else sessions
        with lock:
            session = target.get(session_id)
            if session is None:
                if len(target) >= MAX_SESSIONS:
                    target.popitem(last=False)
                session = target[session_id] = _Session()
            return session

    def make_bot(key: str, session: _Session | None = None, *, visitor: str | None = None) -> Callable[[], Any]:
        tools = (
            _SessionTools(
                locked_tools,
                session,
                fetch_coach=lambda nick, m="official": _fetch_coach_data(nick, m, visitor=visitor),
                fetch_distribution=_distribution_for_model,
                fetch_rankers=lambda m: tool("search_rankers", {"mode": m, "limit": 10}),
            )
            if session
            else locked_tools
        )
        if key in LUNA_LABEL:
            return lambda: _luna_chat(tools, reasoning=key == "luna_r")
        return lambda: _deepseek_chat(tools, reasoning=key == "deep_r")

    def settle_cost(record: dict[str, Any], lookup_cost: Callable[[str], float | None]) -> None:
        calls = [dict(call) for call in record["cost_calls"]]
        try:
            for call in calls:
                if generation_id := call.get("id"):
                    call["cost"] = lookup_cost(generation_id)
        finally:
            chat_log.finish_cost(record, calls)

    @app.post("/api/chat")
    def chat(req: ChatRequest, request: Request) -> StreamingResponse:
        """답을 한 줄에 하나씩 JSON 이벤트로 흘려보낸다: start(session_id) → delta(text)… → done.
        reset = 지금까지 보낸 글을 지운다 (도구를 부르기 전에 쓴 글이었음). tool = 지금 부르는 도구(name, args).
        trace = (/trace) 모델 선택·생각·도구 결과·모델 전환. 질문 수 제한에 걸리면 429 (detail = 안내 문구)."""
        who = _visitor(request)
        kid = kid_for(request)
        if beta.enabled and beta.closed and kid != "admin":  # 관리자는 종료 후에도 점검할 수 있다
            raise HTTPException(status_code=403, detail="베타가 종료됐어요")
        log_context = {"source": "main", **({"key": kid} if kid else {})}  # 기록에는 키 해시 앞 12자만 (원문 키·IP는 남기지 않는다)
        if kid:
            restore_counts()
        trial = bool(kid) and kid.startswith("trial-")
        unlimit = req.message.strip().lower() == "/unlimit"
        labs = req.message.strip().lower() == "/labs"
        research_available = backend == "llm" and research.configured()
        is_admin = kid == "admin"
        ident = kid or who
        if labs:  # 로그인한 회원이 켜고 끈다. 관리자 말고는 실제 조사가 하루 LABS_PER_DAY번
            if not research_available or not beta.enabled:
                raise HTTPException(status_code=404, detail="invalid command.")
            if not logged_in(request):
                raise HTTPException(status_code=401, detail="/labs는 로그인하면 쓸 수 있어요.")
            session_id = req.session_id or uuid.uuid4().hex
            session = session_for(session_id)
            try:
                with _held(session.lock, SESSION_WAIT):
                    session.labs = not session.labs
                    text = "이 대화에서 웹 조사를 껐어요."
                    if session.labs:
                        left = max(0, LABS_PER_DAY - labs_count(ident))
                        text = "이 대화에서 웹 조사를 켰어요." + (
                            "" if is_admin else f" 웹 조사는 하루 {LABS_PER_DAY}번까지 쓸 수 있어요 (오늘 남은 횟수 {left}번).")
            except _SessionBusy:
                text = SESSION_BUSY
            lines = [_event(type="start", session_id=session_id), _event(type="delta", text=text),
                     _event(type="done", tool_calls=[])]
            return StreamingResponse(iter(lines), media_type="application/x-ndjson")
        if unlimit:
            if backend != "llm" or not is_admin:
                raise HTTPException(status_code=404, detail="invalid command.")
            session_id = req.session_id or uuid.uuid4().hex
            session = session_for(session_id)
            try:
                with _held(session.lock, SESSION_WAIT):
                    session.unlimited = not session.unlimited
                    text = ("이 대화에서 도구 호출·라운드·답 시간 제한을 풀었어요."
                            if session.unlimited else "이 대화에 기본 제한을 다시 적용했어요.")
            except _SessionBusy:
                text = SESSION_BUSY
            lines = [_event(type="start", session_id=session_id), _event(type="delta", text=text),
                     _event(type="done", tool_calls=[])]
            return StreamingResponse(iter(lines), media_type="application/x-ndjson")
        if refused := limit.check(who, kid, TRIAL_PER_VISITOR if trial else sys.maxsize if kid == "admin" else beta.per_day, beta.trial_per_day):  # 관리자는 키별 하루 제한 없음
            chat_log.record(q=req.message, outcome="limited", error=refused, **log_context)
            if refused == TRIAL_USED:  # 체험을 다 썼다 → 프론트가 401이면 키 입력창을 띄운다
                raise HTTPException(status_code=401, detail=refused)
            raise HTTPException(status_code=429, detail=refused)
        if backend != "llm":
            with lock:
                answer = rules.ask(req.message)
            session_id = req.session_id or uuid.uuid4().hex
            record = chat_log.record(q=req.message, session=session_id[:8], outcome="ok", model="rules",
                                     tools=[answer.tool] if answer.tool else [], detail={"trace": [], "answer": answer.text}, **log_context)
            lines = [_event(type="start", session_id=session_id), _event(type="delta", text=answer.text),
                     _event(type="done", tool_calls=[answer.tool] if answer.tool else [], id=record["id"])]  # fmt: skip
            return StreamingResponse(iter(lines), media_type="application/x-ndjson")

        session_id = req.session_id or uuid.uuid4().hex
        session = session_for(session_id)
        can_restore = _sessions_enabled_for(request)
        custom_prompt = _active_custom_prompt(request, "main")
        research_enabled = research_available and session.labs and (is_admin or labs_count(ident) < LABS_PER_DAY)

        cancel = threading.Event()  # 연결이 끊기면 _close_on_disconnect가 켠다 → 모델 요청·도구가 다음 줄에서 멈춘다

        def events():
            # 관리자 페이지용 기록: 끝까지 가지 못하고 닫히면(사용자가 정지·연결 끊김) cancelled로 남는다
            started = time.monotonic()
            entry: dict[str, Any] = {"id": uuid.uuid4().hex[:12], "q": req.message, "session": session_id[:8], "outcome": "cancelled", **log_context}
            keep = _TraceLog()  # 관리자 페이지의 답변 기록에서 줄을 누르면 보이는 trace·답변
            try:
                yield from answer_events(entry, keep)
            except _SessionBusy:  # 같은 대화의 앞 질문이 아직 잠금을 쥐고 있다 (끝없이 기다리지 않는다)
                entry.update(outcome="busy", error="같은 대화의 앞 질문을 처리 중")
                keep.answer = SESSION_BUSY
                yield _event(type="delta", text=SESSION_BUSY)
                yield _event(type="done", tool_calls=[], error="session_busy")
            finally:
                if not is_admin and any(line["kind"] == "tool" and line["name"] == "escalate" for line in keep.lines):
                    labs_count(ident, add=1)  # 끊긴 질문도 조사를 시작했으면 센다 (비용은 이미 나갔다)
                if entry["outcome"] == "cancelled":  # 끊긴 질문: 어디까지 썼는지 (생각만 하다 끊겼는지, 답을 쓰다 멈췄는지)
                    entry["sent_chars"] = len(keep.sent)
                    keep.answer = keep.answer or (keep.sent + " …(여기서 끊김)" if keep.sent else None)
                lookup_cost = entry.pop("_lookup_cost", None)
                pending_cost = bool(lookup_cost and any(call.get("id") for call in entry.get("cost_calls", [])))
                if pending_cost:
                    entry["cost_pending"] = True
                record = chat_log.record(**entry, ms=round((time.monotonic() - started) * 1000), detail=keep.detail())
                if pending_cost:
                    cost_workers.submit(settle_cost, record, lookup_cost)

        def answer_events(entry: dict[str, Any], keep: _TraceLog):
            yield _event(type="start", session_id=session_id)
            # 모델을 기다리는 동안 DB 잠금을 잡지 않는다 (도구 실행 때만 locked_tools가 잡는다).
            # 같은 대화의 질문은 차례로. 사용자가 정지하면 이 생성기가 닫히고 그 질문은 기록에서 빠진다
            with _held(session.lock, SESSION_WAIT):
                if req.restore_history and not session.history and can_restore:
                    session.history.extend((t.q, t.a) for t in req.restore_history)
                    session.last = req.restore_history[-1].q
                vc_dict = req.view_context.model_dump(exclude_none=True) if req.view_context else None
                sp_list = [p.model_dump(exclude_none=True) for p in req.selected_players] if req.selected_players else None
                ask, team = session.take(req.message, req.visible_squad, view_context=vc_dict, selected_players=sp_list)
                if team:
                    entry["team"] = team.mark + team.nickname
                if custom_prompt:
                    entry["custom_prompt"] = True
                first = not session.history  # 대화의 첫 질문만 캐시한다
                cacheable = not research_enabled and first and req.mode == "auto" and not session.attached and not session.views and not session.unlimited and not vc_dict and not sp_list and not custom_prompt
                route_view = " | ".join(part for part in (vc_dict.get("summary") if vc_dict else None, _selected_players_summary(sp_list)) if part) or None
                route = _jev_route(req.message, session.last, session.attached, route_view)
                if route and route.blocked:  # 범위 밖·프롬프트 공격 → LLM 없이 거절 문구
                    session.answered(None, req.message, REFUSAL)
                    entry.update(outcome="blocked", route=f"{route.scope} ({route.describe()})")
                    keep.add("route", text=f"{route.describe()} → 거절 문구 (모델 호출 없음)")
                    keep.answer = REFUSAL
                    if req.trace:
                        yield _event(type="trace", kind="blocked")
                    yield _event(type="delta", text=REFUSAL)
                    yield _event(type="done", tool_calls=[], blocked=True)
                    return
                if req.mode == "auto":  # 기본: DeepSeek V4.1 Flash Eco (OpenGateway). 그 키가 없는 서버만 GPT-6 Luna (OpenRouter)
                    cached = answers.get(req.message) if cacheable else None
                    if cached is not None:
                        saved = json.loads(cached)
                        answer = saved["answer"]
                        session.squad, session.lineup = saved["squad"], saved["lineup"]
                        session.answered(None, req.message, answer)
                        entry.update(outcome="cached", chars=len(answer))
                        keep.add("route", text="같은 첫 질문의 저장된 답 (모델 호출 없음)")
                        keep.answer = answer
                        for source in saved.get("review_sources", []):
                            yield _event(type="links", urls=[], review_source=source)
                            if req.trace:
                                yield _event(type="trace", kind="tool", name="get_card_reviews")
                                yield _event(type="trace", kind="result", name="get_card_reviews", ok=True, url=source)
                        for panel in saved["panels"]:
                            session.views[panel["ref"]] = {k: v for k, v in panel.items() if k != "open"}
                            yield _event(type="squad", **panel)
                        if comparison := saved.get("comparison"):
                            yield _event(type="comparison", **comparison)
                        for act in saved.get("ui_actions") or []:
                            if act.get("action") == "open_distribution":
                                session.last_panel_context = {
                                    "nav": "home",
                                    "mode": act.get("mode") or "official",
                                    "dist_mode": act.get("dist_mode") or "formation",
                                    "sv_min": act.get("sv_min"),
                                    "sv_max": act.get("sv_max"),
                                    "selected": act.get("selected"),
                                    "summary": (act.get("label") or "").removesuffix(" 보기"),
                                }
                            yield _event(type="ui_action", **act)
                        yield _event(type="delta", text=answer)
                        yield _event(type="done", tool_calls=[], cached=True, id=entry["id"], squad=bool(saved["export"]))
                        return
                    deep = _deepseek_ready()
                    if not (deep or _luna_ready()):
                        entry.update(outcome="error", error="OPENGATEWAY_API_KEY·OPENROUTER_API_KEY 없음")
                        yield _event(type="delta", text="지금은 답할 수 없어요. 잠시 후 다시 물어봐 주세요.")
                        yield _event(type="done", tool_calls=[], error="unavailable")
                        return
                    # 기본 모델 하나 — 실패해도 다른 모델로 넘기지 않는다
                    # 2026-11-21 기본을 GPT-6 Luna → DeepSeek V4.1 Flash Eco로: OpenGateway 상시 할인가로 질문당 비용이 약 1/3~1/4
                    # (할인이 끝나면 정가가 Luna보다 비싸다 — 그때는 OPENGATEWAY_API_KEY를 빼면 Luna로 돌아간다)
                    # 생각 끔은 세션 첫 질문 · 팀(@·#) 없음 · Jev가 단순 조회(light)라고 확신할 때만. 나머지는 모두 생각 켬
                    light = bool(route and route.light and first and not team and not sp_list)
                    key = ("deep" if light else "deep_r") if deep else ("luna" if light else "luna_r")
                    options = {"deadline": LONG_DEADLINE, "wrap_after": WRAP_UP_AFTER}
                    why = f"{route.describe() if route else 'Jev 없음'} → {(DEEP_LABEL if deep else LUNA_LABEL)[key]}"
                    entry["route"] = why
                else:  # deep(OpenGateway)·luna(OpenRouter)
                    deep = req.mode in DEEP_LABEL
                    if not (_deepseek_ready() if deep else _luna_ready()):
                        entry.update(outcome="error", error="OPENGATEWAY_API_KEY 없음" if deep else "OPENROUTER_API_KEY 없음")
                        yield _event(type="delta", text="지금은 이 모델을 쓸 수 없어요. /model로 다른 모델을 골라 주세요.")
                        yield _event(type="done", tool_calls=[], error="unavailable")
                        return
                    label = {**DEEP_LABEL, **LUNA_LABEL}[req.mode]
                    name = "deepseek" if deep else "gpt"
                    key, options, why = req.mode, {"deadline": LONG_DEADLINE, "wrap_after": WRAP_UP_AFTER}, f"/model {name} → {label}"
                    entry["mode"] = req.mode
                if session.unlimited:
                    options["unlimited"] = True
                    entry["unlimited"] = True
                options["thoughts"] = True  # 관리자 페이지에 남기려고 /trace를 안 켜도 생각을 받는다
                if research_enabled:
                    options["research_enabled"] = True
                if custom_prompt:
                    options["custom_prompt"] = custom_prompt
                options["cancel"] = cancel
                keep.add("route", text=why)
                bot = session.bot(key, make_bot(key, session, visitor=who))
                tokens_before = sum(sum(used.values()) for used in getattr(bot, "billed", {}).values())
                stream = bot.ask_stream(ask, **options)
                try:
                    turn = yield from _relay(stream, req.trace, keep, session)
                except Cancelled:  # 사용자가 멈춤·연결 끊김: 기록은 cancelled 그대로, 보낼 곳이 없으니 더 쓰지 않는다
                    return
                except Exception as exc:  # 모델 실패 → 원인은 서버 로그에만, 사용자에게는 혼잡 안내만
                    log.exception("chat failed (%s): %s", key, describe_error(exc))
                    entry.update(outcome="busy", error=describe_error(exc), model=getattr(bot, "last_model", None))
                    keep.add("error", text=describe_error(exc))
                    keep.answer = BUSY_MESSAGE
                    yield _event(type="reset")
                    yield _event(type="delta", text=BUSY_MESSAGE)
                    yield _event(type="done", tool_calls=[], error="unavailable")
                    return
                finally:  # 정지로 끊겨도 잠금을 풀기 전에 닫아, 그 질문을 기록에서 빼는 일이 다음 질문보다 먼저 끝나게 한다
                    stream.close()
                    tokens = sum(sum(used.values()) for used in getattr(bot, "billed", {}).values()) - tokens_before
                    if tokens:
                        entry["tokens"] = tokens
                    if cost_calls := getattr(bot, "cost_calls", None):
                        entry["cost_calls"] = [{**call, "cost": None} for call in cost_calls]
                        entry["_lookup_cost"] = getattr(bot, "lookup_cost", None)
                session.answered(key, ask, turn.text, req.message, turn.tool_calls)  # 팀 블록째 남겨 이어지는 질문도 그 팀을 안다
                squad = None if turn.finish_reason == "unverified_squad" else _squad_call(keep.lines)
                drawn = any(n == "recommend_squad" and not a.get("slots") and not (a.get("team_color") and a.get("formation")) for n, a in turn.tool_calls)
                # 잘리거나 도구 한도에 걸린 답, 팀컬러·포메이션을 무작위로 뽑은 스쿼드는 캐시하지 않는다 (같은 질문에 늘 같은 팀이 나오지 않게)
                if cacheable and turn.finish_reason == "STOP" and not drawn:
                    panels = [p for p in keep.panels if p["ref"] in session.views]
                    answers.put(req.message, json.dumps({"answer": turn.text, "squad": session.squad, "lineup": session.lineup,
                                                         "panels": panels, "ui_actions": keep.ui_actions, "comparison": keep.comparison,
                                                         "review_sources": [line["url"] for line in keep.lines if line.get("url")],
                                                         "export": squad}, ensure_ascii=False))
            # 근거 줄과 대체 모델은 서버 로그에만 남기고 사용자 답에는 넣지 않는다
            log.info("answered with %s; evidence: %s", bot.last_model, turn.evidence)
            entry.update(outcome="unverified_squad" if turn.finish_reason == "unverified_squad" else "ok", model=bot.last_model, provider=getattr(bot, "last_provider", None), tools=[n for n, _ in turn.tool_calls],
                         finish=turn.finish_reason, chars=len(turn.text))  # fmt: skip
            if unverified := getattr(bot, "unverified", None):  # 다시 쓰기 뒤에도 도구 결과로 확인되지 않은 수치 (관리자 페이지에서 모아 본다)
                entry["unverified"] = unverified
            keep.add("done", text=f"모델 {bot.last_model}" + (f" · 제공사 {p}" if (p := getattr(bot, "last_provider", None)) else ""))
            keep.answer = turn.text
            yield _event(type="done", tool_calls=[n for n, _ in turn.tool_calls], model=bot.last_model, id=entry["id"], squad=bool(squad))

        return StreamingResponse(_close_on_disconnect(events(), cancel), media_type="application/x-ndjson")

    @app.post("/api/team")
    def attach_team(req: TeamRequest, request: Request) -> dict[str, Any]:
        """@닉네임: that user's latest starting XI, attached to the conversation (sent ahead of each question).
        "#피드ID" instead: the starting XI of that squad maker feed. Visitors on a trial (no key) may attach a team too."""
        nickname = req.nickname.strip().removeprefix("@").strip()  # 스쿼드메이커는 "@닉네임"으로 보낸다
        if not nickname:
            raise HTTPException(status_code=400, detail="구단주명을 입력해 주세요.")
        feed = nickname.startswith("#")
        if not feed and not os.environ.get("NEXON_API_KEY"):
            raise HTTPException(status_code=503, detail="지금은 팀을 불러올 수 없어요. 잠시 후 다시 해 주세요.")
        cache_key = nickname if feed else f"{req.mode}:{nickname}"
        cached = teams.get(cache_key)
        if cached and time.time() - cached[0] < TEAM_CACHE_SECONDS:
            team = cached[1]
        else:
            if not team_limit.check(_visitor(request)):
                raise HTTPException(status_code=429, detail=f"팀 불러오기는 1시간에 {TEAM_PER_HOUR}번까지 할 수 있어요.")
            try:
                with team_lock, closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as team_db:
                    args = {"catalog": toolbox.catalog, "team_color_info": toolbox.team_color_info}
                    team = fetch_feed(team_db, nickname[1:], **args) if feed else fetch_team(_nexon(), team_db, nickname, mode=req.mode, **args)
            except TeamNotFound as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from None
            except Exception as exc:  # 넥슨 API 혼잡·점검·하루 호출 예산
                log.warning("team lookup failed: %s", exc)
                raise HTTPException(status_code=503, detail="넥슨 서버에서 팀을 가져오지 못했어요. 잠시 후 다시 해 주세요.") from None
            teams[cache_key] = (time.time(), team)
        if req.surface == "squad_maker":
            session_id = req.session_id or uuid.uuid4().hex
            session = session_for(session_id, sm_sessions)
            session.team = session.attached = team
            view = attached_view(team)
            sm_state = None
            if view:
                with lock:
                    sm_state = squad_state_from_view(conn, view, mode="official" if feed else req.mode, live_cache=live_cache)
            return {"session_id": session_id, **team.to_json(), "view": view, **({"squad_state": sm_state} if sm_state else {})}
        session_id = req.session_id or uuid.uuid4().hex
        session = session_for(session_id)
        session.team = session.attached = team
        session.screenshot_state = None
        return {"session_id": session_id, **team.to_json(), "view": attached_view(team)}

    @app.post("/api/team/custom")
    def attach_custom_team(req: CustomTeamRequest) -> dict[str, Any]:
        clean_title = (req.title or "스쿼드메이커 스쿼드").strip() or "스쿼드메이커 스쿼드"
        with lock:
            team_obj = _team_from_squad_state(
                {
                    "formation": req.formation,
                    "slots": req.slots,
                    "totals": req.totals or {},
                    "team_color": req.team_color,
                },
                req.mode,
                nickname=clean_title,
                source="스쿼드메이커",
                conn=conn,
            )
        if not team_obj.lineup:
            raise HTTPException(status_code=400, detail="경기장에 선수를 1명 이상 배치해 주세요.")
        sid = req.session_id or uuid.uuid4().hex
        session = session_for(sid)
        session.team = session.attached = team_obj
        session.screenshot_state = None
        view = attached_view(team_obj)
        if view:
            session.views[view["ref"]] = view
        return {"session_id": sid, **team_obj.to_json(), "view": view}

    @app.delete("/api/team")
    def detach_team(
        request: Request,
        session_id: str = Query(max_length=64),
        surface: Literal["chat", "squad_maker"] = Query(default="chat"),
    ) -> dict[str, bool]:
        pool = sm_sessions if surface == "squad_maker" else sessions
        session = session_for(session_id, pool)
        session.team = session.attached = None
        session.screenshot_state = None
        return {"ok": True}

    # 포스터 사진 프록시: 넥슨과의 연결은 계속 열어 두고, 받은 사진(없는 사진도)은 메모리에 들고 있는다.
    # 주소 끝의 .png 덕에 Cloudflare가 엣지에 캐시해, 두 번째 요청부터는 서버까지 오지 않는다.
    poster_http = httpx.Client(timeout=8)
    poster_cache: OrderedDict[str, bytes | None] = OrderedDict()  # url → PNG (None = 넥슨에 없음)
    poster_lock = threading.Lock()
    POSTER_CACHE_MAX = 600  # ponytail: 사진 약 30KB × 600 + 카드 틀(약 150KB, 시즌 160여 개) ≈ 최대 40MB 고정 상한, 서버 메모리가 빠듯하면 줄인다

    @app.get("/api/squad-maker/poster-image/{kind}/{key}")  # 예전 주소 (캐시된 옛 스크립트용)
    @app.get("/api/squad-maker/poster-image/{kind}/{key}.png")  # 아래 데코레이터가 먼저 등록돼야 .png가 key에 섞이지 않는다
    def squad_poster_image(kind: str, key: str) -> Response:
        # Fixed CDN paths keep the exported canvas same-origin.
        common = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common"
        if kind in ("season", "card") and re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", key):  # card: 시즌별 카드 틀 (카드 시안)
            url = f"https://ssl.nexon.com/s2/game/fc/online/obt/externalAssets/new/{kind}/{key}.png"
        elif kind in ("playersAction", "players", "traits") and re.fullmatch(r"[0-9]{1,10}", key):
            prefix = "trait_icon_" if kind == "traits" else "p"
            url = f"{common}/{kind}/{prefix}{key}.png"
        else:
            raise HTTPException(404)
        with poster_lock:
            hit = url in poster_cache
            if hit:
                poster_cache.move_to_end(url)
                body = poster_cache[url]
        if not hit:
            try:
                img = poster_http.get(url)
            except httpx.HTTPError:
                raise HTTPException(502, "이미지를 불러올 수 없어요.") from None
            ok = img.status_code == 200 and img.content.startswith(b"\x89PNG\r\n\x1a\n")
            if not ok and img.status_code < 500:  # 넥슨 쪽 일시 오류(5xx)는 기억하지 않는다
                body = None
            elif ok:
                body = img.content
            else:
                raise HTTPException(404)
            with poster_lock:
                poster_cache[url] = body
                while len(poster_cache) > POSTER_CACHE_MAX:
                    poster_cache.popitem(last=False)
        if body is None:
            raise HTTPException(404)
        return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=86400, s-maxage=604800"})

    @app.get("/api/squad-maker/meta")
    def api_squad_maker_meta() -> dict[str, Any]:
        """스쿼드메이커 포메이션 슬롯·시즌 목록·급여 상한 메타 + 팀컬러 이름 → 엠블럼·국기 경로 (국가는 "이름(국가)")."""
        return {**cached_query("api_squad_maker_meta", {}, lambda: squad_maker_meta(conn)), "team_color_icons": team_color_icons()}

    @app.get("/api/squad-maker/cards")
    def api_squad_maker_cards(
        f: Annotated[CardFilters, Depends()],  # Query() 모델은 유일한 쿼리 인자일 때만 풀린다 (limit 등이 함께 있어 422)
        limit: int = Query(default=30, ge=1, le=60),
        include_cache: bool = Query(default=True),
    ) -> dict[str, Any]:
        """스쿼드메이커용 FCLM 카드 검색 (이름·포지션·시즌·팀컬러·급여·OVR·약발·개인기·체형·특성)."""
        cache_arg = live_cache if include_cache else None
        return cached_query(
            "api_squad_maker_cards",
            {
                **f.model_dump(),
                "q": f.q.strip().lower(),
                "position": f.position.strip().upper(),
                "season": f.season.strip().lower(),
                "team_color": f.team_color.strip().lower(),
                "body_type": f.body_type.strip(),
                "trait": f.trait.strip(),
                "limit": limit,
                "include_cache": include_cache,
                "cv": live_cache.version if include_cache else 0,
            },
            lambda: {
                "cards": search_squad_maker_cards(conn, **f.model_dump(), limit=limit, live_cache=cache_arg)
            },
        )

    @app.get("/api/squad-maker/card/{spid}")
    def api_squad_maker_card_detail(spid: int) -> dict[str, Any]:
        """스쿼드메이커 선수 상세(6개 요약·34개 세부 스탯·1~13강 시세·다른 시즌 목록)."""
        hydrate_card_details(conn, [spid], live_cache=live_cache, db_lock=lock, max_fetch=1, fill_missing_card=True)
        out = cached_query(
            "api_squad_maker_card_detail",
            {"spid": spid, "cv": live_cache.version},
            lambda: squad_maker_card_detail(conn, spid, live_cache=live_cache),
        )
        if out is None:
            raise HTTPException(status_code=404, detail="선수 카드 정보를 찾지 못했어요.")
        return out

    @app.get("/api/squad-maker/card/{spid}/meta")
    def api_squad_maker_card_meta(
        spid: int,
        position: str | None = Query(default=None, max_length=10),
    ) -> dict[str, Any]:
        """선수 카드 메타: 8강·11강 인기 특성(아이콘 포함) + TOP 10,000 ranker_stats 간략 요약."""
        with lock:
            pos_clean = (position or "").strip().upper() or None
            if not pos_clean:
                try:
                    r = conn.execute("SELECT main_position FROM card WHERE spid = ?", (spid,)).fetchone()
                    if r and r[0]:
                        pos_clean = str(r[0]).strip().upper()
                except sqlite3.OperationalError:
                    pos_clean = None
            stats = card_ranker_stats(conn, spid, main_position=pos_clean)

        norm_pos = official._normalize_coach_position(pos_clean)
        trait_8: list[dict[str, Any]] = []
        trait_11: list[dict[str, Any]] = []
        traits_updated: str | None = None
        traits_note: str | None = None
        try:
            tr = official.coach_traits_detail(norm_pos, spid)
            trait_8 = tr.get("trait_8") or []
            trait_11 = tr.get("trait_11") or []
            traits_updated = tr.get("updated")
        except Exception as exc:
            log.info("card meta coach traits unavailable for %s/%s: %s", spid, norm_pos, exc)
            traits_note = "데이터센터 특성 집계 정보가 없어요."
        return {
            "spid": spid,
            "position": norm_pos,
            "trait_8": trait_8,
            "trait_11": trait_11,
            "traits_updated": traits_updated,
            "traits_note": traits_note,
            "ranker_stats": stats,
        }

    @app.get("/api/squad-maker/card/{spid}/reviews")
    def api_squad_maker_card_reviews(spid: int, request: Request) -> dict[str, Any]:
        """선수 카드 인벤 유저 후기를 DeepSeek Eco(생각 끔)로 3줄 이내 요약 (로그인 필수)."""
        if not logged_in(request):
            raise HTTPException(status_code=401, detail="선수 후기 요약은 로그인하면 쓸 수 있어요.")

        ttl_sec = 12 * 3600
        cache_key = (spid, "v4")
        wait_event: threading.Event | None = None
        while True:
            now = time.monotonic()
            with review_lock:
                cached = review_cache.get(cache_key)
                if cached and cached[0] > now:
                    review_cache.move_to_end(cache_key)
                    return cached[1]
                inflight = review_inflight.get(cache_key)
                if inflight is None:
                    wait_event = threading.Event()
                    review_inflight[cache_key] = wait_event
                    break
            inflight.wait(timeout=20.0)

        try:
            ident = member_id(request) or _visitor(request)
            if not from_admin(request) and not review_limit.check(ident):
                raise HTTPException(status_code=429, detail="후기 요약 요청이 잠시 많았어요. 조금 뒤에 다시 열어 주세요.")

            with lock:
                card_label = str(spid)
                try:
                    row = conn.execute(
                        "SELECT c.name, COALESCE(c.season_code, s.class_name) FROM card c"
                        " LEFT JOIN meta_season s ON s.season_id = c.season_id WHERE c.spid = ?",
                        (spid,),
                    ).fetchone()
                    if row and row[0]:
                        ss = _short_season(row[1])
                        card_label = f"{ss} {row[0]}".strip()
                    else:
                        sp_row = conn.execute("SELECT name FROM meta_spid WHERE sp_id = ?", (spid,)).fetchone()
                        if sp_row and sp_row[0]:
                            card_label = str(sp_row[0])
                except sqlite3.OperationalError:
                    pass

            try:
                inv = dc_player_search.inven_reviews(spid, limit=20)
            except Exception as exc:
                log.warning("inven_reviews failed for %s: %s", spid, exc)
                return {
                    "spid": spid,
                    "total": 0,
                    "used": 0,
                    "source": dc_player_search.INVEN_PAGE.format(spid),
                    "lines": [],
                    "note": "유저 후기를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
                }

            reviews = inv.get("reviews") or []
            source = inv.get("source") or dc_player_search.INVEN_PAGE.format(spid)
            total = int(inv.get("total") or 0)
            if not reviews:
                result = {
                    "spid": spid,
                    "total": 0,
                    "used": 0,
                    "source": source,
                    "lines": [],
                    "note": "등록된 유저 후기가 아직 없어요.",
                }
                with review_lock:
                    review_cache[cache_key] = (time.monotonic() + ttl_sec, result)
                    review_cache.move_to_end(cache_key)
                    while len(review_cache) > 500:
                        review_cache.popitem(last=False)
                return result

            lines = _summarize_card_reviews(card_label, reviews) if backend == "llm" else None
            if not lines:
                return {
                    "spid": spid,
                    "total": total,
                    "used": len(reviews),
                    "source": source,
                    "lines": [],
                    "note": "지금은 AI 후기 요약을 불러올 수 없어요. 잠시 후 다시 시도해 주세요.",
                }

            result = {
                "spid": spid,
                "total": total,
                "used": len(reviews),
                "source": source,
                "lines": lines,
                "model": "DeepSeek Eco",
            }
            with review_lock:
                review_cache[cache_key] = (time.monotonic() + ttl_sec, result)
                review_cache.move_to_end(cache_key)
                while len(review_cache) > 500:
                    review_cache.popitem(last=False)
            return result
        finally:
            with review_lock:
                review_inflight.pop(cache_key, None)
                if wait_event is not None:
                    wait_event.set()

    @app.get("/api/squad-maker/seasons/{spid}")
    def api_squad_maker_seasons(spid: int) -> list[dict[str, Any]]:
        """같은 선수의 다른 시즌 카드만 (스쿼드 이미지의 미니페이스온 목록). 상세 스탯을 넥슨에서 받지 않아 빠르다."""
        return cached_query(
            "api_squad_maker_seasons",
            {"pid": spid % 1_000_000, "cv": live_cache.version},
            lambda: card_other_seasons(conn, spid % 1_000_000, live_cache=live_cache),
        )

    @app.post("/api/squad-maker/evaluate")
    def api_squad_maker_evaluate(body: dict[str, Any]) -> dict[str, Any]:
        """선발·후보·적응도·팀컬러 보너스를 반영한 전체 스쿼드 상태를 계산."""
        spids: list[int] = []
        for group in (body.get("slots") or (), body.get("subs") or ()):
            if isinstance(group, list):
                for s in group:
                    if isinstance(s, dict) and isinstance(s.get("player"), dict) and s["player"].get("sp_id") is not None:
                        try:
                            spids.append(int(s["player"]["sp_id"]))
                        except (TypeError, ValueError):
                            pass
        hydrate_card_details(conn, spids, live_cache=live_cache, db_lock=lock, max_fetch=4, fill_missing_card=True)
        with lock:
            return normalize_squad_state(conn, body, live_cache=live_cache)

    @app.get("/api/squad-maker/cards/live")
    def api_squad_maker_cards_live(
        request: Request,
        f: Annotated[CardFilters, Depends()],  # Query() 모델은 유일한 쿼리 인자일 때만 풀린다 (limit 등이 함께 있어 422)
        limit: int = Query(default=30, ge=1, le=50),
        force_refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        """로컬 DB에 없는 카드까지 넥슨 데이터센터에서 실시간 검색 + 사이드카 캐시 저장."""
        has_filter = f.position.strip().upper() not in ("", "ALL") or any(
            v.strip() if isinstance(v, str) else v is not None
            for v in f.model_dump(exclude={"position", "sort", "grade"}).values()
        )
        if not has_filter:
            raise HTTPException(status_code=400, detail="검색어 또는 필터를 하나 이상 입력해 주세요.")

        def _check_live_quota() -> None:
            if not live_search_limit.check(_visitor(request)):
                raise HTTPException(status_code=429, detail="실시간 선수 검색 요청이 많아요. 잠시 후 다시 해 주세요.")

        meta_out: dict[str, Any] = {}
        try:
            cards = search_datacenter_live(
                conn,
                **f.model_dump(),
                limit=limit,
                db_lock=lock,
                live_cache=live_cache,
                force_refresh=force_refresh,
                before_network=_check_live_quota,
                meta_out=meta_out,
            )
        except HTTPException:
            raise
        except Exception as exc:
            log.warning("live datacenter search failed: %s", exc)
            raise HTTPException(status_code=503, detail="넥슨 데이터센터에서 선수 검색을 가져오지 못했어요.") from None
        return {"cards": cards, "source": "cache" if meta_out.get("cache_hit") else "datacenter"}

    def _check_screenshot_access(request: Request) -> None:
        """로그인한 회원 전용. 추후 유료 플랜/공개 전환 시 이 한 곳에서 연다."""
        if not _screenshot_enabled_for(request):
            if beta.enabled:  # 401이면 화면이 로그인 창을 띄운다
                raise HTTPException(status_code=401, detail="스크린샷으로 스쿼드 가져오기는 로그인하면 쓸 수 있어요.")
            raise HTTPException(status_code=403, detail="지금은 쓸 수 없는 기능이에요.")

    @app.post("/api/squad-maker/import-screenshot")
    def api_squad_maker_import_screenshot(req: ScreenshotImportRequest, request: Request) -> dict[str, Any]:
        """스쿼드 스크린샷 이미지를 비전 AI + DB 교차매칭으로 스쿼드메이커 상태에 복원."""
        _check_screenshot_access(request)
        _, raw_bytes = _decode_screenshot_data_url(req.image)
        digest = hashlib.sha256(raw_bytes).hexdigest()

        with screenshot_lock:
            hit = screenshot_cache.get(digest)
            if hit is not None:
                screenshot_cache.move_to_end(digest)

        allow_live = bool(os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_COMPAT_API_KEY"))
        preserve_layout = req.surface == "squad_maker"
        if hit is not None:
            parsed, used_model = hit
            cache_hit = True
            result = build_squad_from_screenshot(
                conn,
                parsed,
                mode=req.mode,
                live_cache=live_cache,
                allow_live=allow_live,
                db_lock=lock,
                preserve_layout=preserve_layout,
            )
        else:
            is_admin = from_admin(request)
            if not is_admin and not screenshot_limit.check(_visitor(request)):
                raise HTTPException(status_code=429, detail="스크린샷 복구 요청이 많아요. 잠시 후 다시 시도해 주세요.")
            if not _luna_ready():
                raise HTTPException(status_code=503, detail="이미지 분석 AI가 아직 설정되지 않았어요.")
            if not is_admin:
                with screenshot_lock:
                    today = datetime.now(KST).date()
                    if screenshot_day_state[0] != today:
                        screenshot_day_state[0] = today
                        screenshot_day_state[1] = 0
                    if screenshot_day_state[1] >= screenshot_per_day:
                        raise HTTPException(status_code=429, detail="오늘 전체 스크린샷 복구 한도가 찼어요. 내일 다시 이용해 주세요.")
                    screenshot_day_state[1] += 1
            with lock:
                season_codes = _screenshot_season_codes(conn)
            try:
                parsed, used_model, _ = _extract_squad_from_screenshot(req.image, season_codes=season_codes)
            except Exception as exc:
                log.warning("squad screenshot vision extraction failed: %s", exc)
                raise HTTPException(status_code=503, detail="스쿼드 이미지를 분석하지 못했어요. 잠시 후 다시 시도해 주세요.") from None

            result = build_squad_from_screenshot(
                conn,
                parsed,
                mode=req.mode,
                live_cache=live_cache,
                allow_live=allow_live,
                db_lock=lock,
                preserve_layout=preserve_layout,
            )
            fallback_id = os.environ.get("SQUAD_VISION_FALLBACK") or SQUAD_VISION_FALLBACK
            if fallback_id and fallback_id != used_model and _needs_vision_escalation(parsed, result):
                try:
                    verify_hint = _build_verify_hint(parsed, result)
                    fb_parsed, fb_model, _ = _extract_squad_from_screenshot(
                        req.image,
                        model_override=fallback_id,
                        verify_hint=verify_hint,
                        season_codes=season_codes,
                    )
                    fb_result = build_squad_from_screenshot(
                        conn,
                        fb_parsed,
                        mode=req.mode,
                        live_cache=live_cache,
                        allow_live=allow_live,
                        db_lock=lock,
                        preserve_layout=preserve_layout,
                    )
                    merged_parsed = _merge_screenshot_extractions(parsed, result, fb_parsed, fb_result)
                    merged_result = build_squad_from_screenshot(
                        conn,
                        merged_parsed,
                        mode=req.mode,
                        live_cache=live_cache,
                        allow_live=allow_live,
                        db_lock=lock,
                        preserve_layout=preserve_layout,
                    )
                    candidates_res = [
                        (parsed, used_model, result),
                        (fb_parsed, fb_model, fb_result),
                        (merged_parsed, f"{used_model}+{fb_model}", merged_result),
                    ]
                    parsed, used_model, result = max(
                        candidates_res,
                        key=lambda t: _screenshot_result_quality(t[2]),
                    )
                except Exception as exc:
                    log.warning("screenshot vision adaptive fallback failed (%s): %s", fallback_id, exc)

            with screenshot_lock:
                screenshot_cache[digest] = (parsed, used_model)
                screenshot_cache.move_to_end(digest)
                while len(screenshot_cache) > 200:
                    screenshot_cache.popitem(last=False)
            cache_hit = False

        if result["matched_count"] == 0:
            raise HTTPException(
                status_code=422,
                detail="이미지에서 스쿼드 선수를 찾지 못했어요. 스쿼드 영역이 선명하게 보이도록 잘라서 다시 올려 주세요.",
            )
        if req.surface == "main_chat":
            team_obj = _team_from_screenshot_state(result["squad_state"], req.mode)
            sid = req.session_id or uuid.uuid4().hex
            session = session_for(sid)
            session.team = session.attached = team_obj
            session.screenshot_state = result["squad_state"]
            return {
                **result,
                "cached": cache_hit,
                "model": used_model,
                "session_id": sid,
                **team_obj.to_json(),
                "view": attached_view(team_obj),
            }
        return {**result, "cached": cache_hit, "model": used_model}

    @app.post("/api/team/screenshot-pick")
    def api_team_screenshot_pick(req: ScreenshotTeamPickRequest, request: Request) -> dict[str, Any]:
        """메인 챗봇 스크린샷 첨부의 헷갈리는 슬롯을 사용자가 고른 카드로 1클릭 확정."""
        _check_screenshot_access(request)
        with lock:
            session = sessions.get(req.session_id)
            if session is None or session.screenshot_state is None:
                raise HTTPException(status_code=404, detail="먼저 스크린샷으로 스쿼드를 첨부해 주세요.")
            work = deepcopy(session.screenshot_state)
            slots = list(work.get("slots") or [])
            if req.slot_index >= len(slots):
                raise HTTPException(status_code=400, detail="유효하지 않은 포지션 슬롯이에요.")
            enr = enrich_squad_cards(conn, [req.sp_id], live_cache=live_cache).get(req.sp_id)
            if not enr:
                raise HTTPException(status_code=404, detail="선택한 선수 카드를 찾지 못했어요.")
            target_slot = slots[req.slot_index]
            picked_pid = int(enr["pid"])
            for i, s in enumerate(slots):
                if i != req.slot_index and isinstance(s.get("player"), dict) and s["player"].get("pid") == picked_pid:
                    s["player"] = None
            target_slot["player"] = materialize_card(
                enr,
                grade=req.grade,
                slot_pos=str(target_slot.get("slot") or enr.get("main_position") or "ST").upper(),
                code=target_slot.get("code"),
            )
            work["slots"] = slots
            updated_state = normalize_squad_state(conn, work, live_cache=live_cache)
            team_obj = _team_from_screenshot_state(updated_state, updated_state.get("mode") or "official")
            session.team = session.attached = team_obj
            session.screenshot_state = updated_state
        return {
            "session_id": req.session_id,
            **team_obj.to_json(),
            "view": attached_view(team_obj),
            "squad_state": updated_state,
        }

    @app.post("/api/squad-maker/chat")
    def api_squad_maker_chat(req: SquadMakerChatRequest, request: Request) -> StreamingResponse:
        """스쿼드메이커 전용 AI 채팅 (짧은 답변 + 캔버스 즉시 반영)."""
        who = _visitor(request)
        kid = kid_for(request)
        if beta.enabled and beta.closed and kid != "admin":
            raise HTTPException(status_code=403, detail="베타가 종료됐어요")
        log_context = {"source": "squad", **({"key": kid} if kid else {})}
        if kid:
            restore_counts()
        trial = bool(kid) and kid.startswith("trial-")
        if refused := limit.check(who, kid, TRIAL_PER_VISITOR if trial else sys.maxsize if kid == "admin" else beta.per_day, beta.trial_per_day):
            chat_log.record(q=req.message, outcome="limited", error=refused, **log_context)
            if refused == TRIAL_USED:
                raise HTTPException(status_code=401, detail=refused)
            raise HTTPException(status_code=429, detail=refused)

        session_id = req.session_id or uuid.uuid4().hex
        session = session_for(session_id, sm_sessions)
        custom_prompt = _active_custom_prompt(request, "squad_maker")
        cancel = threading.Event()

        def sm_events():
            started = time.monotonic()
            entry: dict[str, Any] = {"id": uuid.uuid4().hex[:12], "q": req.message, "session": "sm:" + session_id[:8], "outcome": "cancelled", **log_context}
            if custom_prompt:
                entry["custom_prompt"] = True
            keep = _TraceLog()
            try:
                yield _event(type="start", session_id=session_id)
                with _held(session.lock, SESSION_WAIT):
                    team, session.team = session.team, None
                    session.turn_squad = None
                    session.turn_lineup = None
                    if team:
                        entry["team"] = team.mark + team.nickname
                    with lock:
                        initial_state = normalize_squad_state(conn, {**req.squad, "mode": req.mode}, live_cache=live_cache)
                    state_block = format_squad_state_for_model(initial_state, req.mode)
                    attached_block = format_attached_for_squad_maker(req.selected_players)
                    team_block = team.for_model() if team else ""
                    ask = "\n\n".join(b for b in (team_block, state_block, attached_block, req.message) if b)
                    hist_q = "\n\n".join(b for b in (team_block, attached_block, req.message) if b)
                    if backend != "llm":
                        with lock:
                            answer = rules.ask(req.message)
                        keep.answer = answer.text
                        entry.update(outcome="ok", model="rules", chars=len(answer.text))
                        yield _event(type="delta", text=answer.text)
                        yield _event(type="done", tool_calls=[answer.tool] if answer.tool else [], id=entry["id"])
                        return
                    deep = _deepseek_ready()
                    if not (deep or _luna_ready()):
                        entry.update(outcome="error", error="OPENGATEWAY_API_KEY·OPENROUTER_API_KEY 없음")
                        yield _event(type="delta", text="지금은 AI 편집을 사용할 수 없어요. 잠시 후 다시 해 주세요.")
                        yield _event(type="done", tool_calls=[], error="unavailable")
                        return
                    sm_tools = _SquadMakerTools(locked_tools, initial_state, session=session, live_cache=live_cache, message=req.message)
                    bot = session.bot(
                        "sm",
                        lambda: (_deepseek_chat(sm_tools, reasoning=True) if deep else _luna_chat(sm_tools, reasoning=True)),
                    )
                    bot.toolbox = sm_tools
                    tokens_before = sum(sum(used.values()) for used in getattr(bot, "billed", {}).values())
                    stream = bot.ask_stream(
                        ask, thoughts=True, deadline=LONG_DEADLINE, wrap_after=WRAP_UP_AFTER, cancel=cancel, history_question=hist_q,
                        custom_prompt=custom_prompt,
                    )
                    try:
                        turn = yield from _relay(stream, False, keep, session, squad_maker_tools=sm_tools)
                    except Cancelled:
                        return
                    except Exception as exc:
                        log.exception("squad maker chat failed: %s", describe_error(exc))
                        entry.update(outcome="busy", error=describe_error(exc), model=getattr(bot, "last_model", None))
                        keep.answer = BUSY_MESSAGE
                        yield _event(type="reset")
                        yield _event(type="delta", text=BUSY_MESSAGE)
                        yield _event(type="done", tool_calls=[], error="unavailable")
                        return
                    finally:
                        stream.close()
                        tokens = sum(sum(used.values()) for used in getattr(bot, "billed", {}).values()) - tokens_before
                        if tokens:
                            entry["tokens"] = tokens
                        if cost_calls := getattr(bot, "cost_calls", None):
                            entry["cost_calls"] = [{**call, "cost": None} for call in cost_calls]
                            entry["_lookup_cost"] = getattr(bot, "lookup_cost", None)
                    session.answered("sm", hist_q, turn.text, req.message, turn.tool_calls)
                    session.sm_turns.append({
                        "user": req.message,
                        "assistant": turn.text,
                        "tools": [n for n, _ in turn.tool_calls],
                        "recommend_args": session.squad,
                        "applied": bool(sm_tools.turn_updates),
                    })
                    if len(session.sm_turns) > 10:
                        session.sm_turns = session.sm_turns[-10:]
                    entry.update(
                        outcome="ok",
                        model=bot.last_model,
                        provider=getattr(bot, "last_provider", None),
                        tools=[n for n, _ in turn.tool_calls],
                        finish=turn.finish_reason,
                        chars=len(turn.text),
                    )
                    keep.add("done", text=f"모델 {bot.last_model}" + (f" · 제공사 {p}" if (p := getattr(bot, "last_provider", None)) else ""))
                    keep.answer = turn.text
                    yield _event(type="done", tool_calls=[n for n, _ in turn.tool_calls], model=bot.last_model, id=entry["id"])
            except _SessionBusy:
                entry.update(outcome="busy", error="스쿼드 AI가 앞 요청을 처리 중")
                yield _event(type="delta", text=SESSION_BUSY)
                yield _event(type="done", tool_calls=[], error="session_busy")
            finally:
                if entry["outcome"] == "cancelled":
                    entry["sent_chars"] = len(keep.sent)
                    keep.answer = keep.answer or (keep.sent + " …(여기서 끊김)" if keep.sent else None)
                lookup_cost = entry.pop("_lookup_cost", None)
                pending_cost = bool(lookup_cost and any(call.get("id") for call in entry.get("cost_calls", [])))
                if pending_cost:
                    entry["cost_pending"] = True
                record = chat_log.record(**entry, ms=round((time.monotonic() - started) * 1000), detail=keep.detail())
                if pending_cost:
                    cost_workers.submit(settle_cost, record, lookup_cost)

        return StreamingResponse(_close_on_disconnect(sm_events(), cancel), media_type="application/x-ndjson")

    @app.post("/api/feedback")
    def feedback(req: Feedback, request: Request) -> dict[str, bool]:
        """👍/👎 under an answer (shown only now and then): kept as its own record, joined to the question by id."""
        kid = member_id(request)
        if not feedback_limit.check(_visitor(request)):
            raise HTTPException(status_code=429, detail="잠시 후 다시 눌러 주세요.")
        chat_log.record(outcome="feedback", ref=req.id, vote=req.vote, **({"key": kid} if kid else {}))
        return {"ok": True}

    # --- 관리자: 답변 기록 (ADMIN_KEY가 없으면 없는 페이지, 5회 틀린 IP는 막힘) ---
    @app.get("/guide", include_in_schema=False)
    def guide_page() -> FileResponse:
        return FileResponse(STATIC_DIR / "guide.html")  # FCLM 소개와 둘러보기 버튼·카드

    @app.get("/guide/{topic}", include_in_schema=False)
    def guide_topic(topic: str) -> Response:
        if topic in OLD_GUIDE_TOPICS:
            return RedirectResponse("/guide", status_code=301)
        if topic not in GUIDE_TOPICS:
            raise HTTPException(status_code=404, detail="없는 가이드예요.")
        return FileResponse(STATIC_DIR / f"guide-{topic}.html")

    @app.get("/changelog", include_in_schema=False)
    def changelog_page() -> FileResponse:
        return FileResponse(STATIC_DIR / "changelog.html")  # 업데이트 내역

    @app.api_route("/privacy", methods=["GET", "HEAD"], include_in_schema=False)
    def privacy_page() -> FileResponse:
        return FileResponse(STATIC_DIR / "privacy.html")  # 개인정보 처리방침

    @app.get("/admin", include_in_schema=False)
    def admin_page(request: Request) -> FileResponse:
        if not beta.enabled:
            raise HTTPException(status_code=404)
        return FileResponse(STATIC_DIR / "admin.html")  # 관리자 확인은 페이지가 로그인 토큰으로 부르는 아래 API에서

    @app.get("/api/admin/logs", include_in_schema=False)
    def admin_logs(
        request: Request, days: int = Query(default=7, ge=1, le=90)
    ) -> dict[str, Any]:
        require_admin(request)
        return chat_log.summary(days)

    @app.get("/api/admin/detail", include_in_schema=False)
    def admin_detail(request: Request, id: str = Query(max_length=40)) -> dict[str, Any]:
        """A question's trace and answer (saved ones always, others for the last week)."""
        require_admin(request)
        if (found := chat_log.detail(id)) is None:
            raise HTTPException(status_code=404, detail="일주일이 지나 지워졌거나 없는 기록이에요.")
        return found

    @app.post("/api/admin/saved/{item_id}", include_in_schema=False)
    def admin_save(item_id: str, request: Request) -> dict[str, Any]:
        require_admin(request)
        if (item := chat_log.save(item_id)) is None:
            raise HTTPException(status_code=404, detail="일주일이 지나 지워졌거나 없는 기록이에요.")
        return item

    @app.delete("/api/admin/saved/{item_id}", include_in_schema=False)
    def admin_unsave(item_id: str, request: Request) -> dict[str, bool]:
        require_admin(request)
        if not chat_log.unsave(item_id):
            raise HTTPException(status_code=404, detail="저장한 기록이 아니에요.")
        return {"ok": True}

    def _shop_coverage_summary(category: str) -> dict[str, int]:
        with lock:
            res = query_shop_efficiency(conn, category=category, catalog_path=shop_cat, prob_path=shop_prob)
        return {
            "total": int(res.get("total") or 0),
            "exact": int(res.get("exact_count") or 0),
            "partial": int(res.get("partial_count") or 0),
            "pending": int(res.get("pending_count") or 0),
            "non_bp": int(res.get("non_bp_count") or 0),
        }

    @app.get("/api/admin/shop/status", include_in_schema=False)
    def admin_shop_status(request: Request) -> dict[str, Any]:
        require_shop_sync_or_admin(request)
        with shop_lock:
            cat_exists = shop_cat.exists()
            prob_exists = shop_prob.exists()
            cat_updated = json.loads(shop_cat.read_text(encoding="utf-8")).get("updated_at") if cat_exists else None
            prob_data = json.loads(shop_prob.read_text(encoding="utf-8")) if prob_exists else {}
            prob_updated = prob_data.get("updated_at") if prob_exists else None
            event_currencies = prob_data.get("event_currencies") or {}
            missing = collect_missing_targets(shop_cat, shop_prob)
            fc = _shop_coverage_summary("fc")
            mileage = _shop_coverage_summary("mileage")
        return {
            "catalog_exists": cat_exists,
            "prob_exists": prob_exists,
            "catalog_updated_at": cat_updated,
            "prob_updated_at": prob_updated,
            "event_currencies": event_currencies,
            "missing_targets": missing,
            "needs_extraction": bool(missing),
            "unvalued_items": list_unvalued_items(shop_cat, shop_prob),
            "fc": fc,
            "mileage": mileage,
            "probability_url": PROBABILITY_PAGE_URL,
        }

    @app.post("/api/admin/shop/sync", include_in_schema=False)
    def admin_shop_sync(
        request: Request,
        force: bool = Query(default=False),
        skip_crawl: bool = Query(default=False),
    ) -> dict[str, Any]:
        require_shop_sync_or_admin(request)
        with shop_lock:
            if not skip_crawl:
                try:
                    catalog = sync_webshop(out_path=shop_cat)
                except httpx.HTTPError as exc:
                    raise HTTPException(status_code=502, detail=f"넥슨 웹상점 동기화 실패: {exc}") from exc
            else:
                catalog = json.loads(shop_cat.read_text(encoding="utf-8")) if shop_cat.exists() else {}

            missing = _collect_extractor_targets(shop_cat) if force else collect_missing_targets(shop_cat, shop_prob)
            known = [] if force else collect_known_prob_titles(shop_prob)
            extractor_js = (
                build_extractor_js(shop_cat, targets=missing, known_titles=known, download=False, delay_ms=400, max_pages=45)
                if missing
                else None
            )
            hf_sync = (
                push_shop_files([shop_cat])
                if shop_cat == DEFAULT_SHOP_CATALOG and not skip_crawl
                else {"uploaded": [], "skipped": "isolated_or_skip_crawl"}
            )
        return {
            "ok": True,
            "updated_at": catalog.get("updated_at"),
            "products_count": len(catalog.get("products") or []),
            "items_count": len(catalog.get("items") or {}),
            "needs_extraction": bool(missing),
            "missing_targets": missing,
            "unvalued_items": list_unvalued_items(shop_cat, shop_prob),
            "known_titles_count": len(known),
            "probability_url": PROBABILITY_PAGE_URL,
            "extractor_js": extractor_js,
            "hf_sync": hf_sync,
        }

    @app.post("/api/admin/shop/import-prob", include_in_schema=False)
    async def admin_shop_import_prob(
        request: Request,
    ) -> dict[str, Any]:
        require_shop_sync_or_admin(request)
        body = await request.body()
        if len(body) > 10 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="요청 본문이 10MB를 초과했어요.")
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeDecodeError) as exc:
            raise HTTPException(status_code=400, detail=f"올바른 JSON이 아니에요: {exc}") from exc
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="JSON 최상위 값은 객체여야 합니다.")
        if payload.get("stopped_reason") not in (None, ""):
            raise HTTPException(
                status_code=400,
                detail=f"추출이 중단된 데이터는 반영할 수 없어요 (stopped_reason={payload.get('stopped_reason')}).",
            )
        if payload.get("error"):
            raise HTTPException(
                status_code=400,
                detail=f"오류가 포함된 데이터는 반영할 수 없어요 (error={payload.get('error')}).",
            )
        if "pages" in payload and not any(payload.get(k) for k in ("pages", "items", "products", "event_currencies", "special_shops")):
            raise HTTPException(status_code=400, detail="추출된 확률 페이지(pages)가 비어 있어요.")

        def _apply_import() -> dict[str, Any]:
            with shop_lock:
                try:
                    merged, imported_count = import_probability_payload(payload, out_path=shop_prob, catalog_path=shop_cat)
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail=str(exc)) from exc
                hf_sync = (
                    push_shop_files([shop_cat, shop_prob])
                    if shop_prob == DEFAULT_SHOP_PROBABILITIES
                    else {"uploaded": [], "skipped": "isolated"}
                )
                remaining = collect_missing_targets(shop_cat, shop_prob)
                fc = _shop_coverage_summary("fc")
                mileage = _shop_coverage_summary("mileage")
            return {
                "ok": True,
                "imported_items": imported_count,
                "total_items": len(merged.get("items") or {}),
                "remaining_missing_targets": remaining,
                "needs_extraction": bool(remaining),
                "unvalued_items": list_unvalued_items(shop_cat, shop_prob),
                "fc": fc,
                "mileage": mileage,
                "hf_sync": hf_sync,
            }

        return await anyio.to_thread.run_sync(_apply_import)

    return app


class _LockedTools:
    """The toolbox as the model sees it: the DB lock is held only while a tool runs."""

    thread_safe = True

    def __init__(self, toolbox: Toolbox, lock: threading.Lock):
        self.toolbox, self.lock = toolbox, lock
        self._local = threading.local()
        self._last_db_wait_ms: float | None = None

    @property
    def last_db_wait_ms(self) -> float | None:
        return self._last_db_wait_ms

    @last_db_wait_ms.setter
    def last_db_wait_ms(self, value: float | None) -> None:
        self._last_db_wait_ms = value
        self._local.last_db_wait_ms = value

    @property
    def thread_db_wait_ms(self) -> float | None:
        return getattr(self._local, "last_db_wait_ms", None)

    def _db_lock(self):
        return self.lock

    def run(self, name: str, tool_input: dict[str, Any]) -> tuple[str, bool]:
        if name == "get_player_detail":
            return self.toolbox.run(name, tool_input, detail_db_lock=self._db_lock)
        if runs_without_db(name, tool_input):
            return self.toolbox.run(name, tool_input)
        with self._db_lock():
            return self.toolbox.run(name, tool_input)

    def evidence(self, name: str, result: dict[str, Any]) -> str | None:
        return self.toolbox.evidence(name, result)


class _SessionTools(_LockedTools):
    """One conversation's tools: a squad result also says which slots changed from the squad answered before
    ("벤제마 UC로" → the tool also swapped a CB to fit the salary cap — the answer should say so)."""

    squad_panel = True

    def __init__(
        self,
        inner: _LockedTools,
        session: _Session,
        *,
        fetch_coach: Callable[..., dict[str, Any]] | None = None,
        fetch_distribution: Callable[..., tuple[dict[str, Any], str | None]] | None = None,
        fetch_rankers: Callable[[str], dict[str, Any]] | None = None,
    ):
        super().__init__(inner.toolbox, inner.lock)
        self.session = session
        self.fetch_coach = fetch_coach
        self.fetch_distribution = fetch_distribution
        self.fetch_rankers = fetch_rankers

    @contextmanager
    def _db_lock(self):
        started = time.perf_counter()
        with self.lock:
            self.last_db_wait_ms = round((time.perf_counter() - started) * 1000, 2)
            yield

    def _current_view(self, tool_input: dict[str, Any]) -> tuple[str, bool]:
        vc = self.session.view_context or self.session.last_panel_context
        if not vc:
            return json.dumps({"error": "현재 연결된 화면이 없어요. 입력창 + 버튼의 % (보고 있는 화면 연결)로 화면을 연결하거나, 조회할 구단주명·조건을 알려 주세요."}, ensure_ascii=False), True
        nav = vc.get("nav") or "home"
        focus = vc.get("focus") or {}
        section = tool_input.get("section") or focus.get("section")

        if nav == "record" and vc.get("coach") and self.fetch_coach:
            m = vc.get("mode") if vc.get("mode") in MODES else "official"
            nick = str(vc["coach"])
            try:
                data = self.fetch_coach(nick, m)
            except HTTPException as exc:
                return json.dumps({"error": str(exc.detail)}, ensure_ascii=False), True
            resolved_nick = str(data.get("nickname") or nick)
            self.session.last_coach = resolved_nick
            mode_label = "감독모드" if m == "manager" else "공식경기"
            label_Suffix = f" ({focus['label']})" if focus.get("label") else ""
            self.session.turn_ui_actions.append({
                "action": "open_coach",
                "auto_open": False,
                "mode": m,
                "nickname": resolved_nick,
                "highlight": section,
                "label": f"{mode_label} · {resolved_nick}님 전적 보기{label_Suffix}",
            })
            return json.dumps(_coach_for_model(data, focus_section=section), ensure_ascii=False), False

        if nav == "home" and self.fetch_distribution:
            m = vc.get("mode") if vc.get("mode") in MODES else "official"
            dm = "team" if vc.get("dist_mode") == "team" else "formation"
            sv_min, sv_max = vc.get("sv_min"), vc.get("sv_max")
            target_selected = focus.get("target") or vc.get("selected")
            try:
                out, resolved_selected = self.fetch_distribution(m, dm, sv_min, sv_max, target_selected)
            except HTTPException as exc:
                return json.dumps({"error": str(exc.detail)}, ensure_ascii=False), True
            mode_label = "감독모드" if m == "manager" else "공식경기"
            sv_label = _format_sv_label(sv_min, sv_max)
            bits = [mode_label, sv_label or None, resolved_selected or ("팀컬러 분포" if dm == "team" else "포메이션 분포")]
            self.session.turn_ui_actions.append({
                "action": "open_distribution",
                "auto_open": False,
                "mode": m,
                "dist_mode": dm,
                "sv_min": sv_min,
                "sv_max": sv_max,
                "selected": resolved_selected,
                "highlight": resolved_selected or section,
                "label": " · ".join(b for b in bits if b) + " 보기",
            })
            if section:
                out["focused_section"] = section
            return json.dumps(out, ensure_ascii=False), False

        m = vc.get("mode") if vc.get("mode") in MODES else "official"
        info: dict[str, Any] = {
            "ok": True,
            "nav": nav,
            "mode": m,
            "sub_tab": vc.get("sub_tab"),
            "summary": vc.get("summary"),
            "feature": SITE_FEATURES.get(nav),
            "all_features": SITE_FEATURES,
        }
        if nav == "record" and not vc.get("coach") and self.fetch_rankers:
            info["rankers_preview"] = self.fetch_rankers(m)
        if nav == "efficiency" and vc.get("sub_tab") == "shop":
            shop_cat_val = vc.get("shop_category") if vc.get("shop_category") in ("fc", "mileage", "special") else "fc"
            shop_style_val = vc.get("shop_style") if vc.get("shop_style") in ("expected", "stable", "gamble") else "expected"
            shop_budget_val = vc.get("shop_budget")
            sel_name = str(vc.get("selected") or "").strip()
            try:
                with self._db_lock():
                    shop_payload = self.toolbox.get_shop_efficiency(
                        category=shop_cat_val,
                        budget=int(shop_budget_val) if shop_budget_val else None,
                        style=shop_style_val,
                    )
                    if sel_name:
                        full = query_shop_efficiency(
                            self.toolbox.conn,
                            category=shop_cat_val,
                            per_currency=True,
                            catalog_path=self.toolbox.shop_catalog_path,
                            prob_path=self.toolbox.shop_prob_path,
                        )
                        match = next(
                            (p for p in full.get("products") or [] if str(p.get("name") or "").startswith(sel_name)),
                            None,
                        ) or next(
                            (p for p in full.get("products") or [] if sel_name in str(p.get("name") or "")),
                            None,
                        )
                        if match:
                            info["selected_product"] = match
                info["shop"] = shop_payload
            except (ToolError, ValueError):
                pass
        return json.dumps(info, ensure_ascii=False), False

    def _control_panel(self, tool_input: dict[str, Any]) -> tuple[str, bool]:
        vc = dict(self.session.view_context or self.session.last_panel_context or {})
        action = str(tool_input.get("action") or "").strip()

        if action == "open_coach":
            if not self.fetch_coach:
                return json.dumps({"error": "전적검색 기능을 사용할 수 없어요."}, ensure_ascii=False), True
            nick = str(tool_input.get("nickname") or vc.get("coach") or self.session.last_coach or "").strip()
            if not nick:
                return json.dumps({"error": "전적을 열 구단주 닉네임을 먼저 알려 주세요."}, ensure_ascii=False), True
            req_mode = tool_input.get("mode")
            m = req_mode if req_mode in MODES else (vc.get("mode") if vc.get("mode") in MODES else "official")
            try:
                data = self.fetch_coach(nick, m)
            except HTTPException as exc:
                return json.dumps({"error": str(exc.detail)}, ensure_ascii=False), True
            resolved_nick = str(data.get("nickname") or nick)
            highlight = tool_input.get("highlight")
            self.session.last_coach = resolved_nick
            self.session.view_context = {
                "nav": "record",
                "mode": m,
                "coach": resolved_nick,
                "summary": f"{'감독모드' if m == 'manager' else '공식경기'} · {resolved_nick}님 전적",
            }
            self.session.last_panel_context = dict(self.session.view_context)
            mode_label = "감독모드" if m == "manager" else "공식경기"
            self.session.turn_ui_actions.append({
                "action": "open_coach",
                "auto_open": True,
                "mode": m,
                "nickname": resolved_nick,
                "highlight": highlight,
                "label": f"{mode_label} · {resolved_nick}님 전적 보기",
                "coach_data": data,
            })
            return json.dumps(_coach_for_model(data, focus_section=highlight), ensure_ascii=False), False

        if action == "open_distribution":
            if not self.fetch_distribution:
                return json.dumps({"error": "랭커 분포 기능을 사용할 수 없어요."}, ensure_ascii=False), True
            preserve = tool_input.get("preserve_filters", True) is not False
            same_home = vc.get("nav") == "home"
            req_mode = tool_input.get("mode")
            m = req_mode if req_mode in MODES else (vc.get("mode") if vc.get("mode") in MODES else "official")
            req_dm = tool_input.get("dist_mode")
            dm = req_dm if req_dm in ("formation", "team") else (vc.get("dist_mode") if same_home and vc.get("dist_mode") in ("formation", "team") else "formation")

            if tool_input.get("clear_sv"):
                sv_min, sv_max = None, None
            elif "sv_min" in tool_input or "sv_max" in tool_input:
                sv_min = tool_input.get("sv_min")
                sv_max = tool_input.get("sv_max")
            elif preserve and same_home:
                sv_min, sv_max = vc.get("sv_min"), vc.get("sv_max")
            else:
                sv_min, sv_max = None, None

            same_scope = (
                same_home
                and m == vc.get("mode")
                and dm == vc.get("dist_mode")
                and (sv_min, sv_max) == (vc.get("sv_min"), vc.get("sv_max"))
            )
            sel = tool_input.get("selected") or (vc.get("selected") if preserve and same_scope else None)
            try:
                out, resolved_selected = self.fetch_distribution(m, dm, sv_min, sv_max, sel)
            except HTTPException as exc:
                return json.dumps({"error": str(exc.detail)}, ensure_ascii=False), True

            highlight = tool_input.get("highlight") or resolved_selected
            mode_label = "감독모드" if m == "manager" else "공식경기"
            sv_label = _format_sv_label(sv_min, sv_max)
            dm_label = "팀컬러" if dm == "team" else "포메이션"
            summary = " · ".join(b for b in [mode_label, dm_label, sv_label or None, resolved_selected] if b)
            self.session.view_context = {
                "nav": "home",
                "mode": m,
                "dist_mode": dm,
                "sv_min": sv_min,
                "sv_max": sv_max,
                "selected": resolved_selected,
                "summary": summary,
            }
            self.session.last_panel_context = dict(self.session.view_context)
            label_bits = [mode_label, sv_label or None, resolved_selected or dm_label]
            self.session.turn_ui_actions.append({
                "action": "open_distribution",
                "auto_open": True,
                "mode": m,
                "dist_mode": dm,
                "sv_min": sv_min,
                "sv_max": sv_max,
                "selected": resolved_selected,
                "highlight": highlight,
                "label": " · ".join(b for b in label_bits if b) + " 보기",
            })
            return json.dumps(out, ensure_ascii=False), False

        if action == "open_nav":
            nav = str(tool_input.get("nav") or "").strip()
            if nav not in SITE_FEATURES:
                return json.dumps({"error": f"알 수 없는 화면이에요: {nav}"}, ensure_ascii=False), True
            sub_tab = str(tool_input.get("sub_tab") or "").strip() or None
            feat = SITE_FEATURES[nav]
            sub_label = (feat.get("sub_tabs") or {}).get(sub_tab) if sub_tab else None
            label = sub_label or feat["label"]
            req_mode = tool_input.get("mode")
            m = req_mode if req_mode in MODES else (vc.get("mode") if vc.get("mode") in MODES else "official")
            self.session.view_context = {
                "nav": nav,
                "mode": m,
                "sub_tab": sub_tab,
                "summary": label,
            }
            self.session.last_panel_context = dict(self.session.view_context)
            ui_act: dict[str, Any] = {
                "action": "open_nav",
                "auto_open": True,
                "nav": nav,
                "sub_tab": sub_tab,
                "label": f"{label} 열기",
            }
            if nav == "home" and sub_tab == "meta":
                ui_act["mode"] = m
            self.session.turn_ui_actions.append(ui_act)
            return json.dumps({
                "ok": True,
                "nav": nav,
                "sub_tab": sub_tab,
                **({"mode": m} if nav == "home" and sub_tab == "meta" else {}),
                "feature": feat,
                "all_features": SITE_FEATURES,
            }, ensure_ascii=False), False

        if action == "start_tour":
            label = "둘러보기"
            self.session.turn_ui_actions.append({
                "action": "start_tour",
                "auto_open": True,
                "label": label,
            })
            return json.dumps({"ok": True, "action": "start_tour", "label": label}, ensure_ascii=False), False

        if action == "open_account":
            sub_tab = str(tool_input.get("sub_tab") or "").strip() or None
            if sub_tab not in (None, "coach", "prompt"):
                return json.dumps({"error": f"지원하지 않는 계정 설정 항목이에요: {sub_tab}"}, ensure_ascii=False), True
            label = {
                "coach": "내 구단주명 설정 열기",
                "prompt": "AI 맞춤 지침 열기",
            }.get(sub_tab, "계정 창 열기")
            self.session.turn_ui_actions.append({
                "action": "open_account",
                "auto_open": True,
                "sub_tab": sub_tab,
                "label": label,
            })
            return json.dumps({"ok": True, "action": "open_account", "sub_tab": sub_tab, "label": label}, ensure_ascii=False), False

        return json.dumps({"error": f"지원하지 않는 control_panel action이에요: {action}"}, ensure_ascii=False), True

    def _sync_panel_from_tool(self, name: str, tool_input: dict[str, Any], result: dict[str, Any]) -> None:
        dm: str | None = None
        selected: str | None = None
        label_target: str | None = None

        if name == "get_formation_overview":
            form = result.get("formation")
            if form and any(result.get(k) for k in ("ranking", "best_eleven", "top_ranker_squad")):
                dm, selected, label_target = "formation", form, form
        elif name == "get_team_color_overview":
            tc = result.get("team_color")
            if tc and any(result.get(k) for k in ("ranking", "best_eleven", "top_ranker_squad")):
                dm, selected, label_target = "team", tc, tc.removesuffix("(국가)")
        elif name == "list_formations":
            rows = result.get("formations") or []
            if not tool_input.get("team_color") and rows:
                dm = "formation"
                selected = rows[0].get("formation")
                label_target = "포메이션 분포"
        elif name == "query_rankers":
            group_by = tool_input.get("group_by")
            rows = result.get("rows") or []
            if (
                group_by in ("formation", "team_color")
                and not tool_input.get("team_color")
                and not tool_input.get("formation")
                and tool_input.get("rank_min") is None
                and tool_input.get("rank_max") is None
                and tool_input.get("elo_min") is None
                and not tool_input.get("controller")
                and rows
            ):
                dm = "team" if group_by == "team_color" else "formation"
                selected = rows[0].get("team_color" if dm == "team" else "formation")
                label_target = "팀컬러 분포" if dm == "team" else "포메이션 분포"

        if name == "get_shop_efficiency":
            cat = tool_input.get("category") if tool_input.get("category") in ("fc", "mileage", "special") else "fc"
            style = tool_input.get("style") if tool_input.get("style") in ("expected", "stable", "gamble") else "expected"
            risk = tool_input.get("risk") if tool_input.get("risk") in ("stable", "balanced", "gamble") else None
            raw_budget = tool_input.get("budget")
            try:
                budget = int(raw_budget) if raw_budget is not None and int(raw_budget) >= 1 else None
            except (TypeError, ValueError):
                budget = None
            cat_label = {"fc": "FC 아이템", "mileage": "마일리지", "special": "스페셜 상점"}[cat]
            cur = "MP" if cat == "mileage" else "FC"
            self.session.last_panel_context = {
                "nav": "efficiency",
                "mode": "official",
                "sub_tab": "shop",
                "shop_category": cat,
                **({"shop_budget": budget} if budget else {}),
                "shop_style": style,
                "summary": f"상점 효율 · {cat_label}",
            }
            label_parts = [f"상점 효율 · {cat_label}"]
            if budget:
                label_parts.append(f"{budget:,} {cur}")
            ui_act: dict[str, Any] = {
                "action": "open_nav",
                "auto_open": True,
                "nav": "efficiency",
                "sub_tab": "shop",
                "shop_category": cat,
                **({"shop_budget": budget} if budget else {}),
                "shop_style": style,
                **({"shop_risk": risk} if risk else {}),
                "label": " · ".join(label_parts) + " 보기",
            }
            self.session.turn_ui_actions.append(ui_act)
            return

        if not dm:
            return
        m = "manager" if (result.get("mode") == "감독모드" or tool_input.get("mode") == "manager") else "official"
        mode_label = "감독모드" if m == "manager" else "공식경기"
        sv_min, sv_max = _tool_sv_eok(tool_input)
        sv_label = _format_sv_label(sv_min, sv_max)
        dm_label = "팀컬러" if dm == "team" else "포메이션"
        summary = " · ".join(b for b in [mode_label, dm_label, sv_label or None, selected] if b)
        self.session.last_panel_context = {
            "nav": "home",
            "mode": m,
            "dist_mode": dm,
            "sv_min": sv_min,
            "sv_max": sv_max,
            "selected": selected,
            "summary": summary,
        }
        label_bits = [mode_label, sv_label or None, label_target]
        self.session.turn_ui_actions.append({
            "action": "open_distribution",
            "auto_open": True,
            "mode": m,
            "dist_mode": dm,
            "sv_min": sv_min,
            "sv_max": sv_max,
            "selected": selected,
            "highlight": selected,
            "label": " · ".join(b for b in label_bits if b) + " 보기",
        })

    def run(self, name: str, tool_input: dict[str, Any]) -> tuple[str, bool]:
        self.last_db_wait_ms = None
        if name == "get_current_view":
            return self._current_view(tool_input)
        if name == "control_panel":
            return self._control_panel(tool_input)
        if name == "show_squad":
            ref = tool_input.get("ref")
            view = self.session.views.get(ref) if isinstance(ref, str) else None
            if not view:
                return json.dumps({"error": "이 대화에서 해당 스쿼드를 찾을 수 없어요. 목록에서 팀을 확인해 주세요."}, ensure_ascii=False), True
            return json.dumps({"ref": ref, "title": view["title"]}, ensure_ascii=False), False
        if name == "analyze_playstyle":
            return self._playstyle(tool_input)
        if name == "compare_players":
            try:
                with self._db_lock():
                    result = compare_players(self.toolbox, **tool_input)
            except (ToolError, KeyError, TypeError, ValueError, AttributeError) as exc:
                return json.dumps({"error": str(exc)}, ensure_ascii=False), True
            return json.dumps(result, ensure_ascii=False), False
        content, is_error = super().run(name, tool_input)
        if not is_error and name in ("get_formation_overview", "get_team_color_overview", "list_formations", "query_rankers", "get_shop_efficiency"):
            try:
                parsed = json.loads(content)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, dict):
                self._sync_panel_from_tool(name, tool_input, parsed)
        if name == "squad_candidates" or name in SQUAD_TOOLS:
            self.session.turn_lineup = None
        if name == "recommend_squad":
            self.session.turn_squad = None
        if is_error or name not in SQUAD_TOOLS:
            return content, is_error
        result = json.loads(content)
        if result.get("ok") is False:
            return content, is_error
        if lineup := result.get("lineup"):
            if changes := _lineup_changes(self.session.lineup, lineup):
                result["changed_from_previous"] = {
                    "slots": changes,
                    "note": "앞서 답한 스쿼드와 비교해 바뀐 자리. 사용자가 바꾸라고 한 자리 말고도 바뀐 자리가 있으면 답에 한 줄씩 알릴 것"
                            " (급여·예산을 맞추려고 바뀐 것이면 그렇다고)",
                }  # fmt: skip
                content = json.dumps(result, ensure_ascii=False)
            self.session.turn_lineup = [
                {"role": p["role"], "player": p.get("player"), "season": p.get("season"),
                 "card": {k: v for k, v in p.get("card", {}).items() if k in ("most_used_grade", "salary")}, **({"owned": True} if p.get("owned") else {})}
                for p in lineup
            ]
            conditions = self.session.turn_squad or self.session.squad or {}
            preferences = {k: v for k, v in conditions.items() if k in ("prefer", "save", "invest", "high_salary", "spend")}
            args = {k: v for k, v in tool_input.items() if k != "picks"}
            self.session.turn_squad = {**preferences, **args} if name == "check_squad" else args
            for k in ("team_color", "formation"):  # 도구가 무작위로 고른 팀컬러·포메이션도 다음 질문의 조건으로 (다시 뽑히지 않게)
                if not tool_input.get(k) and result.get(k) and not tool_input.get("slots"):
                    self.session.turn_squad[k] = result[k]
        return content, is_error


    def _playstyle(self, tool_input: dict[str, Any] | None = None) -> tuple[str, bool]:
        """Summarize recent matches for the attached @team, connected record view, or requested nickname."""
        from ..openapi.errors import NotFoundError
        from .playstyle import player_names, recent_matches, summarize

        args = tool_input or {}
        req_nick = str(args.get("nickname") or "").strip().removeprefix("@").strip()
        req_mode = args.get("mode") if args.get("mode") in MODES else None
        vc = self.session.view_context or self.session.last_panel_context or {}
        vc_coach = str(vc.get("coach") or "").strip() if vc.get("nav") == "record" else ""
        vc_mode = vc.get("mode") if vc.get("mode") in MODES else None
        attached = self.session.attached

        team: Team | None = None
        ouid: str | None = None
        target_nick = ""
        target_mode = "official"

        if req_nick:
            target_nick = req_nick
            if attached and attached.ouid and attached.nickname.casefold() == req_nick.casefold():
                team = attached
                ouid = attached.ouid
                target_mode = req_mode or attached.mode
            else:
                target_mode = req_mode or vc_mode or "official"
        elif attached and attached.ouid:
            team = attached
            ouid = attached.ouid
            target_nick = attached.nickname
            target_mode = req_mode or attached.mode
        elif vc_coach:
            target_nick = vc_coach
            target_mode = req_mode or vc_mode or "official"
        elif attached is None and self.session.last_coach:
            target_nick = str(self.session.last_coach).strip()
            target_mode = req_mode or vc_mode or "official"

        if not target_nick:
            why = "스쿼드 피드(#)로 붙인 팀은 경기 기록이 없음" if attached else "대화에 붙은 @팀이나 전적 화면이 없음"
            return json.dumps({"error": f"{why} — 사용자에게 @구단주명으로 팀을 불러오라고 할 것"}, ensure_ascii=False), True

        if ouid is None:
            ouid = _lookup_cached_ouid(target_nick)
        if ouid:
            hit = _PLAYSTYLE.get((ouid, target_mode))
            if hit and time.time() - hit[0] < PLAYSTYLE_CACHE_SECONDS:
                return hit[1], False
        if not os.environ.get("NEXON_API_KEY"):
            return json.dumps({"error": "서버에 넥슨 API 키가 없어 경기 기록을 가져올 수 없음"}, ensure_ascii=False), True
        try:
            with _NEXON_LOCK:  # 넥슨 클라이언트는 한 번에 하나씩 (@팀 불러오기와 같이)
                api = _nexon()
                if ouid is None:
                    ouid = api.get_ouid(target_nick)
                    _cache_ouid(target_nick, ouid)
                    hit = _PLAYSTYLE.get((ouid, target_mode))
                    if hit and time.time() - hit[0] < PLAYSTYLE_CACHE_SECONDS:
                        return hit[1], False
                details = [(kind, api.match_detail(m)) for m, kind in recent_matches(api, ouid, mode=target_mode)]
        except NotFoundError:
            return json.dumps({"error": f"'{target_nick}' 구단주를 찾지 못함"}, ensure_ascii=False), True
        except Exception as e:  # 예산 초과·넥슨 오류: 모델이 사용자에게 알린다
            log.warning("playstyle analysis failed: %s", e)
            return json.dumps({"error": "넥슨 경기 기록을 가져오지 못함 (잠시 후 다시)"}, ensure_ascii=False), True
        sp_ids = {int(p["spId"]) for _, d in details for i in d.get("matchInfo") or [] if i.get("ouid") == ouid for p in i.get("player") or []}
        with self._db_lock():
            names = player_names(self.toolbox.conn, sorted(sp_ids))
            try:
                rp = ranker_profile(self.toolbox.conn, nickname=target_nick, mode=MODES.get(target_mode, "1vs1"))
            except sqlite3.OperationalError:
                rp = None
        extra_profile: dict[str, Any] = {}
        if team and getattr(team, "profile", None):
            extra_profile.update(team.profile)
        if rp:
            if rp.get("current"):
                extra_profile["ranker"] = {
                    k: rp["current"][k]
                    for k in ("rank", "tier", "elo", "win_rate", "wins", "draws", "losses", "squad_value", "squad_value_top_pct", "win_rate_top_pct")
                    if k in rp["current"]
                }
            if rp.get("summary_30d") and rp["summary_30d"].get("days"):
                extra_profile["summary_30d"] = rp["summary_30d"]
            if rp.get("season_history"):
                extra_profile["season_history"] = rp["season_history"]
        owner = team.mark + team.nickname if team else f"@{target_nick}"
        result = {"owner": owner, **summarize(ouid, details, names, mode=target_mode),
                  **({"profile": extra_profile} if extra_profile else {}),
                  "note": "넥슨 기록은 약 2시간 전 경기까지. 답에 분석한 경기 수·종류·기간을 밝힐 것"}  # fmt: skip
        content = json.dumps(result, ensure_ascii=False)
        _PLAYSTYLE[(ouid, target_mode)] = (time.time(), content)
        while len(_PLAYSTYLE) > MAX_SESSIONS:
            _PLAYSTYLE.pop(next(iter(_PLAYSTYLE)))
        return content, False


COMMON_FORMATIONS = 4  # 빈 캔버스의 포메이션이 팀컬러 랭커 순위에서 이 안이면 묻지 않고 짠다


def _play(formation: str) -> str:
    return f"{formation}{'으로' if formation[-1] in '036' else '로'} 짜기"


def _names_formation(text: str) -> bool:
    """A formation written in digits ("4-2-2-2", "4222로") — not an amount like 433억."""
    known = {f.replace("-", "") for f in SLOTS}
    return any(re.sub(r"\D", "", t) in known for t in re.findall(r"(?<!\d)\d(?:[- ]?\d){2,4}(?![\d억만조])", text))


def _gap_card(result: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """(말풍선 글, 선택 카드) for a recommend_squad result with slots no ranker-used card fills: play a formation that fills
    all 11, or keep this one anyway. None when no other formation fills them."""
    gap, fm = result["unfilled"], result["formation"]
    if not (others := gap["formations_that_fill"]):
        return None
    asked = "랭커가 쓴 카드 중 조건에 맞는 카드가" if result.get("applied") else "랭커가 쓴 카드가"
    sample = result.get("sample_size") or 0
    message = (
        f"{result['team_color']} {fm} 포메이션은 {'·'.join(dict.fromkeys(gap['slots']))} 자리에 {asked} 없어서 11명을 다 채울 수 없어요."
        f" {', '.join(f['formation'] for f in others)} 포메이션은 11명 모두 랭커가 쓴 카드로 채울 수 있는데, 어떻게 할까요?"
        + (f" (랭커 표본이 {sample}명뿐이라 참고용이에요)" if sample < 30 else "")
    )
    choices = [
        {"label": _play(f["formation"]), "desc": "11명 모두 랭커가 쓴 카드",
         **({"meta": f"랭커 {f['rankers']}명"} if f["rankers"] else {})}
        for f in others
    ]  # fmt: skip
    choices.append({"label": f"{fm} 그대로 빈자리도 채우기", "desc": "빈자리는 랭커 기록이 없는 카드로 채워요"})
    return message, {"title": "포메이션 선택", "choices": choices, "multi": False}


class _SquadMakerTools(_LockedTools):
    """Toolbox view scoped to the interactive Squad Maker canvas + AI edits."""

    squad_maker = True
    squad_panel = False

    def __init__(
        self,
        inner: _LockedTools,
        initial_state: dict[str, Any],
        *,
        session: _Session | None = None,
        live_cache: LiveCardCache | None = None,
        message: str = "",
    ):
        super().__init__(inner.toolbox, inner.lock)
        self.state = initial_state
        # 이번 질문이나, 아직 캔버스에 올리지 않고 이어 가는 직전 대화에서 포메이션을 말했는가
        last = session.sm_turns[-1] if session and session.sm_turns and not session.sm_turns[-1].get("applied") else {}
        self.formation_named = any(_names_formation(t) for t in (message, last.get("user", ""), last.get("assistant", "")))
        self.session = session
        self.live_cache = live_cache
        self.turn_updates: list[dict[str, Any]] = []
        self.turn_imports: list[dict[str, Any]] = []  # show_team_import가 띄울 가져오기 카드
        self.turn_choices: list[dict[str, Any]] = []  # show_choice_card가 띄울 선택 카드
        self.gap_slots: list[str] = []  # 이번 질문에서 랭커가 쓴 카드가 없어 비워 둔 자리 (모델이 다른 카드로 채우지 못하게)
        self.offered: set[int] = set()  # 이번 질문에서 추천한 카드 (모델은 sp_id를 못 보고 이름으로 배치한다)

    _db_lock = _SessionTools._db_lock

    def _formation_card(self, result: dict[str, Any], args: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
        """(말풍선 글, 선택 카드) when the canvas's formation (`result`) is not among the COMMON_FORMATIONS this team color's
        rankers play most: their first one, filled under the same conditions, or the canvas's. None when it is.
        No lineup = nobody plays the canvas's formation in this mode (감독모드의 4-2-2-2): only formations they do play."""
        canvas, playable = result["formation"], bool(result.get("lineup"))
        mode = {"mode": args["mode"]} if args.get("mode") else {}
        content, failed = super().run("list_formations", {"team_color": "전체 랭커" if result.get("ranking_scope") else result["team_color"], **mode})
        rankers = {} if failed else {f["formation"]: f["rankers"] for f in json.loads(content)["formations"]}
        own = rankers.get(canvas, 0)
        if playable and own and sum(n > own for n in rankers.values()) < COMMON_FORMATIONS:  # 같은 수면 같은 순위
            return None
        args = {k: v for k, v in args.items() if k != "formation"}
        if result.get("picked") or not playable:  # 뽑은 팀컬러를 다시 뽑지 않는다
            args["team_color"] = result["team_color"]
        content, failed = super().run("recommend_squad", args)
        top = {} if failed else json.loads(content)
        fm = top.get("formation")
        if top.get("formation_source") != "most_used" or top.get("unfilled") or fm == canvas or fm not in SLOTS:
            return None
        who = "전체 랭커가" if top.get("ranking_scope") else f"{result['team_color']} 랭커가"  # 시즌 단일은 전체 랭커 기록으로 고른다
        choices = [{"label": _play(fm), "desc": f"{who} 가장 많이 써요"}]
        if playable:
            why = f"{who} 잘 쓰지 않아요."
            choices.append({"label": _play(canvas), "desc": "지금 캔버스 포메이션"})
        else:
            why = f"{'감독모드 ' if mode.get('mode') == 'manager' else ''}랭커 기록이 없어서 짤 수 없어요. {who}"
            others = [f for f in rankers if f in SLOTS and f != fm][:2]  # 많이 쓰는 순
            choices += [{"label": _play(f), "desc": f"랭커 {rankers[f]}명이 써요"} for f in others]
        return (f"지금 캔버스의 {canvas} 포메이션은 {why} 가장 많이 쓰는 건 {fm} 포메이션인데, 어떤 포메이션으로 짤까요?",
                {"title": "포메이션 선택", "choices": choices, "multi": False})  # fmt: skip

    def run(self, name: str, tool_input: dict[str, Any]) -> tuple[str, bool]:
        self.last_db_wait_ms = None
        if name == "get_previous_squad_context":
            turns = max(1, min(5, int(tool_input.get("turns") or 3)))
            sess = self.session
            if sess is None or not (sess.squad or sess.before or sess.lineup or sess.sm_turns):
                return json.dumps({
                    "note": "아직 이전 스쿼드메이커 대화나 초안 조건 기록이 없어요.",
                    "recent_turns": [],
                }, ensure_ascii=False), False
            return json.dumps({
                "last_recommend_args": sess.squad,
                "before_recommend_args": sess.before,
                "last_lineup": sess.lineup,
                "before_lineup": sess.before_lineup,
                "recent_turns": sess.sm_turns[-turns:],
            }, ensure_ascii=False), False

        if name == "show_team_import":
            mark = "#" if tool_input.get("mark") == "#" else "@"
            value = str(tool_input.get("value") or "").strip().lstrip("@#")[:30]
            mode = tool_input.get("mode") if tool_input.get("mode") in ("official", "manager") else None
            self.turn_imports.append({"mark": mark, "value": value, "mode": mode})
            if value:
                terminal_reply = (
                    "혹시 스쿼드 피드 ID를 말씀하신 거라면 아래 카드에서 ID를 확인하고 가져오기를 눌러 주세요. 그 스쿼드를 캔버스에 띄워 드릴게요!"
                    if mark == "#"
                    else "혹시 구단주명을 말씀하신 거라면 아래 카드에서 닉네임을 확인하고 가져오기를 눌러 주세요. 구단주님의 팀을 캔버스에 띄워 드릴게요!"
                )
            else:
                terminal_reply = "아래 카드에 구단주 닉네임을 입력하고 가져오기를 눌러 주세요."
            return json.dumps({
                "ok": True,
                "note": "입력 카드를 띄웠어요. 사용자가 확인하고 '가져오기'를 누르면 캔버스에 올라가요.",
                "terminal_reply": terminal_reply,
            }, ensure_ascii=False), False

        if name == "show_choice_card":
            raw_choices = tool_input.get("choices") if isinstance(tool_input.get("choices"), list) else []
            cleaned: list[dict[str, str]] = []
            seen_labels: set[str] = set()
            for item in raw_choices:
                if isinstance(item, dict):
                    label = str(item.get("label") or "").strip()[:60]
                    desc = str(item.get("desc") or "").strip()[:90]
                    meta = str(item.get("meta") or "").strip()[:24]
                else:
                    label = str(item or "").strip()[:60]
                    desc = ""
                    meta = ""
                if not label or label in ("기타", "직접 입력", "직접 입력할게요") or label in seen_labels:
                    continue
                seen_labels.add(label)
                entry_choice: dict[str, str] = {"label": label}
                if desc:
                    entry_choice["desc"] = desc
                if meta:
                    entry_choice["meta"] = meta
                cleaned.append(entry_choice)
                if len(cleaned) >= 6:
                    break
            if len(cleaned) < 2:
                return json.dumps({"error": "선택지(choices)는 서로 다른 2개 이상으로 넘겨 주세요."}, ensure_ascii=False), True
            title = str(tool_input.get("title") or "").strip()[:48] or "선택해 주세요"
            multi = bool(tool_input.get("multi", False))
            placeholder = str(tool_input.get("placeholder") or "").strip()[:60]
            message = str(tool_input.get("message") or "").strip() or "아래 카드에서 원하는 항목을 고르고 선택 완료를 눌러 주세요."
            self.turn_choices.append({
                "title": title,
                "choices": cleaned,
                "multi": multi,
                **({"placeholder": placeholder} if placeholder else {}),
            })
            return json.dumps({
                "ok": True,
                "note": "선택 카드를 띄웠어요. 사용자가 카드에서 고르고 '선택 완료'를 누르면 답이 돌아와요.",
                "terminal_reply": message,
            }, ensure_ascii=False), False

        if name == "edit_squad_maker":
            places = [tool_input] if tool_input.get("action") == "set_player" else tool_input.get("changes") or []
            if self.gap_slots and any(isinstance(c, dict) and (c.get("player_name") or c.get("sp_id")) and not c.get("remove") for c in places):
                return json.dumps({"error": (
                    f"방금 짠 스쿼드의 {', '.join(self.gap_slots)} 자리는 랭커가 쓴 카드가 없어 비워 둔 자리라 임의로 선수를 넣을 수 없음."
                    " 빈자리를 그대로 두고 답할 것. 사용자가 이 질문에서 직접 채워 달라고 했을 때만 recommend_squad를 같은 조건에"
                    " keep_gaps=true로 다시 부른 뒤 넣을 것 (사용자가 이름을 말한 선수는 recommend_squad의 include로)"
                )}, ensure_ascii=False), True
            ensure_edit_cards_cached(
                self.toolbox.conn,
                tool_input,
                live_cache=self.live_cache,
                db_lock=self.lock,
                slots=self.state["slots"],
                offered=self.offered,
            )
            with self._db_lock():
                new_state, chips, err = apply_squad_edit(
                    self.toolbox.conn,
                    self.state,
                    tool_input,
                    live_cache=self.live_cache,
                    offered=self.offered,
                )
            if err:
                return json.dumps({"error": err}, ensure_ascii=False), True
            note = price_note(self.state, new_state)
            self.state = new_state
            self.turn_updates.append({"squad": self.state, "summary": chips})
            return json.dumps({
                "ok": True,
                **({"price_note": note} if note else {}),
                "changes": chips,
                "formation": self.state["formation"],
                "totals": self.state["totals"],
            }, ensure_ascii=False), False

        if self.state.get("mode") == "manager" and name in MODE_TOOLS and "mode" not in tool_input:
            tool_input = {**tool_input, "mode": "manager"}
        if name == "recommend_players":
            tool_input = dict(tool_input)
            slot, change = tool_input.pop("replace_slot", None), tool_input.pop("price_change", None)
            if swap := swap_context(self.state, slot, change):
                tool_input["swap"] = swap
        if name in SQUAD_MAKER_LINEUP_TOOLS:
            tool_input = dict(tool_input)
            apply_to_canvas = tool_input.pop("apply_to_canvas", False) is True
            keep_gaps = tool_input.pop("keep_gaps", False) is True
            from_canvas = ask_formation = False
            if name == "recommend_squad" and not tool_input.get("slots") and (canvas := self.state.get("formation")) in SLOTS:
                tool_input["formation"] = tool_input.get("formation") or canvas  # 말하지 않은 포메이션은 캔버스 그대로
                # 빈 캔버스의 포메이션은 사용자가 고른 것이 아닐 수 있다. 모델은 말하지 않은 캔버스 포메이션도 직접 넘긴다
                from_canvas = not self.formation_named and normalize_formation(tool_input["formation"]) == canvas
                ask_formation = from_canvas and apply_to_canvas and not any(s.get("player") for s in self.state.get("slots") or [])
            args = keep_other_starters(self.state, tool_input) if name == "recommend_squad" else tool_input
            content, is_error = super().run(name, args)
            if from_canvas and not is_error and not (result := json.loads(content)).get("lineup") and result.get("formation"):
                if apply_to_canvas and (card := self._formation_card(result, args)):  # 이 모드에서 아무도 안 쓰는 포메이션
                    self.turn_choices.append(card[1])
                    return json.dumps({**result, "terminal_reply": card[0]}, ensure_ascii=False), False
                content, is_error = super().run(name, {k: v for k, v in args.items() if k != "formation"})
            if name == "recommend_squad" and not is_error:
                gap = json.loads(content).get("unfilled")
                if gap or not tool_input.get("slots"):  # 두세 자리만 다시 짠 결과로는 앞 스쿼드의 빈자리를 지우지 않는다
                    self.gap_slots = gap["slots"] if gap and not keep_gaps else []
            if not apply_to_canvas:
                return content, is_error
        else:
            content, is_error = super().run(name, tool_input)
        if is_error:
            return content, is_error

        if name == "recommend_players":
            self.offered.update(c["sp_id"] for p in json.loads(content)["players"] for c in p["cards"])
        if name in ("recommend_squad", "check_squad"):
            result = json.loads(content)
            lineup = result.get("lineup")
            if result.get("ok") is not False and lineup:
                if self.session is not None:
                    compact_lineup = [
                        {
                            "role": p.get("role"),
                            "player": p.get("player"),
                            "season": p.get("season"),
                            "grade": ((p.get("card") or {}).get("price_at_most_used_grade") or {}).get("grade")
                            or (p.get("card") or {}).get("most_used_grade"),
                            "salary": (p.get("card") or {}).get("salary"),
                        }
                        for p in lineup
                        if p.get("player")
                    ]
                    if compact_lineup:
                        self.session.turn_lineup = compact_lineup
                    if name == "recommend_squad":
                        saved_args = dict(tool_input)
                        if "team_color" not in saved_args and not saved_args.get("slots") and result.get("team_color"):
                            saved_args["team_color"] = result["team_color"]
                        if "formation" not in saved_args and not saved_args.get("slots") and result.get("formation"):
                            saved_args["formation"] = result["formation"]
                        self.session.turn_squad = saved_args

                if len(lineup) == 11 and not any(p.get("player") is None for p in lineup):
                    if ask_formation and (card := self._formation_card(result, args)):
                        self.turn_choices.append(card[1])
                        return json.dumps({**result, "terminal_reply": card[0]}, ensure_ascii=False), False
                    try:
                        view = squad_view(result)
                    except FeedError:
                        view = None
                    if view:
                        resolved_mode = tool_input.get("mode") if tool_input.get("mode") in ("official", "manager") else self.state.get("mode")
                        with self._db_lock():
                            self.state = squad_state_from_view(
                                self.toolbox.conn,
                                view,
                                mode=resolved_mode,
                                preserve_from=self.state,
                                live_cache=self.live_cache,
                            )
                        label = f"{view.get('team_color') or ''} {self.state['formation']} 스쿼드 적용".strip()
                        self.turn_updates.append({"squad": self.state, "summary": [label]})
                elif len(lineup) == 11 and result.get("unfilled") and result["formation"] in SLOTS:
                    if not keep_gaps and (card := _gap_card(result)):  # 채워지는 포메이션이 있으면 캔버스에 올리지 않고 묻는다
                        self.turn_choices.append(card[1])
                        return json.dumps({**result, "terminal_reply": card[0]}, ensure_ascii=False), False
                    blank = {k: self.state.get(k) for k in ("title", "mode", "adap", "team_tactics", "subs")}
                    with self._db_lock():
                        self.state, _ = apply_partial_lineup(
                            self.toolbox.conn,
                            {**blank, "formation": result["formation"], "slots": []},
                            lineup,
                            live_cache=self.live_cache,
                        )
                    empty = ", ".join(result["unfilled"]["slots"])
                    self.turn_updates.append({"squad": self.state, "summary": [f"{result['team_color']} {result['formation']} 스쿼드 적용 (빈자리 {empty})"]})
                elif 1 <= len(lineup) < 11 and any(p.get("player") is not None for p in lineup):
                    with self._db_lock():
                        new_state, chips = apply_partial_lineup(
                            self.toolbox.conn,
                            self.state,
                            lineup,
                            live_cache=self.live_cache,
                        )
                    if chips:
                        self.state = new_state
                        self.turn_updates.append({"squad": self.state, "summary": chips})
        elif name == "get_ranker_squad":
            result = json.loads(content)
            if result.get("lineup"):
                resolved_mode = tool_input.get("mode") if tool_input.get("mode") in ("official", "manager") else self.state.get("mode")
                with self._db_lock():
                    self.state = squad_state_from_view(
                        self.toolbox.conn,
                        {"formation": result.get("played_formation") or result.get("formation"), "players": result["lineup"]},
                        mode=resolved_mode,
                        preserve_from=self.state,
                        live_cache=self.live_cache,
                    )
                self.turn_updates.append({"squad": self.state, "summary": [f"{result.get('rank')}위 랭커 스쿼드 적용"]})
        return content, is_error


def _lineup_changes(before: list[dict[str, Any]] | None, after: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Per role, the cards that left and came in (same layout only): [{role, from, to}] with season and salary."""
    def card(e: dict[str, Any]) -> tuple[str, str]:
        c = e.get("card") or {}
        return (e.get("player") or "").replace("★", "").strip(), str(e.get("season") or c.get("season") or "").split(" (")[0]

    def label(e: dict[str, Any]) -> str:
        salary = (e.get("card") or {}).get("salary", e.get("salary"))
        return " ".join(card(e)) + (f" (급여 {salary})" if salary is not None else "")

    filled = lambda xs: [e for e in xs or [] if e.get("player")]  # noqa: E731
    before, after = filled(before), filled(after)
    if not before or sorted(e["role"] for e in before) != sorted(e["role"] for e in after):
        return []  # 앞 스쿼드가 없거나 포메이션(자리 구성)이 다르면 자리별로 비교하지 않는다
    out = []
    for role in dict.fromkeys(e["role"] for e in after):
        old = [e for e in before if e["role"] == role]
        new = [e for e in after if e["role"] == role]
        gone = [e for e in old if card(e) not in {card(x) for x in new}]
        came = [e for e in new if card(e) not in {card(x) for x in old}]
        out += [{"role": role, "from": label(a), "to": label(b)} for a, b in zip(gone, came)]
    return out


_HTTP: Any = None


def _http() -> Any:
    import httpx

    global _HTTP
    _HTTP = _HTTP or httpx.Client()
    return _HTTP


def _jev_route(question: str, previous: str | None, team: Team | None = None, view: str | None = None) -> Route | None:
    """Jev's routing for this question, or None (no OPENROUTER_API_KEY, error or timeout → nothing is blocked)."""
    if not jev_ready():
        return None
    try:
        return classify(_http(), question, previous, team=team.mark + team.nickname if team else None, view=view)
    except Exception as exc:
        log.warning("jev routing failed, using keywords: %s", exc)
        return None


_NEXON: Any = None


_NEXON_LOCK = threading.Lock()  # 넥슨 Open API 클라이언트를 한 번에 하나씩 (@팀 불러오기·플레이스타일 분석)
PLAYSTYLE_CACHE_SECONDS = 3600  # 같은 구단주의 플레이스타일 분석은 이 동안 다시 부르지 않는다 (분석 1번 ≈ 넥슨 API 21회)
_PLAYSTYLE: dict[tuple[str, str], tuple[float, str]] = {}  # (ouid, mode) → (분석한 시각, 결과 JSON)
_OUID_CACHE: dict[str, tuple[float, str]] = {}  # nickname.lower() → (조회 시각, ouid)


def _cache_ouid(nickname: str, ouid: str) -> None:
    key = (nickname or "").strip().lower()
    if not key or not ouid:
        return
    _OUID_CACHE[key] = (time.time(), ouid)
    while len(_OUID_CACHE) > MAX_SESSIONS:
        _OUID_CACHE.pop(next(iter(_OUID_CACHE)))


def _lookup_cached_ouid(nickname: str) -> str | None:
    key = (nickname or "").strip().lower()
    hit = _OUID_CACHE.get(key)
    if hit and time.time() - hit[0] < TEAM_CACHE_SECONDS:
        return hit[1]
    return None


def _nexon() -> Any:
    """One NEXON Open API client for @닉네임 lookups (its own daily call budget, in memory)."""
    global _NEXON
    if _NEXON is None:
        from ..openapi.budget import CallBudget
        from ..openapi.client import NexonOpenApiClient

        _NEXON = NexonOpenApiClient(budget=CallBudget(daily_limit=int(os.environ.get("NEXON_DAILY_LIMIT", "20000"))))
    return _NEXON


def _deepseek_ready() -> bool:
    return bool(os.environ.get("OPENGATEWAY_API_KEY"))


def _luna_ready() -> bool:
    return bool(os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_COMPAT_API_KEY"))


def _deepseek_chat(toolbox: Toolbox | _LockedTools, *, reasoning: bool):
    from ..chatbot.llm import OpenAIChat

    # OpenGateway: 생각은 기본이 켜져 있다 → 끌 때만 reasoning.enabled=false를 보낸다 (OpenRouter 제공사 고정은 쓰지 않는다)
    extra: dict[str, Any] = {"temperature": 0.3}
    if not reasoning:
        extra["reasoning"] = {"enabled": False}
    return OpenAIChat(_http(), toolbox, model=DEEPSEEK_MODEL, base_url=DEEPSEEK_BASE_URL, api_key=os.environ.get("OPENGATEWAY_API_KEY"), extra=extra)


def _luna_chat(toolbox: Toolbox | _LockedTools, *, reasoning: bool):
    from ..chatbot.llm import OpenAIChat

    bot = OpenAIChat(_http(), toolbox, model=LUNA_MODEL, extra={"reasoning": {"enabled": reasoning}, "provider": {"only": ["openai"]}})
    return bot


def _read_briefing_disk_cache(path: Path) -> dict[str, dict[str, Any]]:
    try:
        if not path.exists():
            return {}
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return {}
        return {str(k): v for k, v in raw.items() if isinstance(v, dict) and isinstance(v.get("lines"), list)}
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return {}


def _write_briefing_disk_cache(path: Path, data: dict[str, dict[str, Any]]) -> None:
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    except OSError as exc:
        log.warning("failed writing meta briefing cache: %s", exc)
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


def _short_season(season: str | None) -> str:
    return (season or "").split(" (")[0].strip()


def _plain_team_color(name: str) -> str:
    return name.removesuffix("(국가)").strip()


def _rule_meta_briefing(trends: dict[str, Any], mode: str) -> list[dict[str, Any]]:
    mode_kr = "감독모드" if mode == "manager" else "공식경기"
    lines: list[dict[str, Any]] = []
    formations = trends.get("formations") or []
    team_colors = trends.get("team_colors") or []
    rising = trends.get("rising") or []
    top_players = trends.get("top_players") or []

    if formations:
        f0 = formations[0]
        name = f0["formation"]
        pct_now = round(float(f0.get("share") or 0) * 100, 1)
        chg = f0.get("share_change")
        if chg is not None and abs(float(chg)) >= 0.001:
            delta = round(float(chg) * 100, 1)
            sign = "+" if delta > 0 else ""
            text = f"{name} 점유율 {pct_now}%로 1위 ({sign}{delta}%p)"
        elif len(formations) >= 2:
            f1 = formations[1]
            text = f"{name} 점유율 {pct_now}% 1위 · {f1['formation']}({round(float(f1.get('share') or 0) * 100, 1)}%) 추격"
        else:
            text = f"{name} 점유율 {pct_now}%로 최다 사용 포메이션"
        lines.append({"tag": "포메이션", "text": text, "action": {"type": "formation", "value": name}})

    if team_colors:
        c0 = team_colors[0]
        tc0 = c0["team_color"]
        d0 = _plain_team_color(tc0)
        p0 = round(float(c0.get("share") or 0) * 100, 1)
        mover = max((c for c in team_colors if (c.get("share_change") or 0) >= 0.005), key=lambda c: c["share_change"], default=None)
        if mover and mover["team_color"] != tc0:
            val = mover["team_color"]
            text = f"{d0}({p0}%) 1위 · {_plain_team_color(val)} +{round(float(mover['share_change']) * 100, 1)}%p 상승"
        else:
            val = tc0
            chg = c0.get("share_change")
            if chg is not None and abs(float(chg)) >= 0.001:
                delta = round(float(chg) * 100, 1)
                sign = "+" if delta > 0 else ""
                text = f"{d0} {p0}%로 팀컬러 1위 ({sign}{delta}%p)"
            elif len(team_colors) >= 2:
                c1 = team_colors[1]
                text = f"{d0}({p0}%) · {_plain_team_color(c1['team_color'])}({round(float(c1.get('share') or 0) * 100, 1)}%) 대세 유지"
            else:
                text = f"{d0} {p0}%로 가장 많이 쓰이는 팀컬러"
        lines.append({"tag": "팀컬러", "text": text, "action": {"type": "team_color", "value": val}})

    if rising:
        r0 = rising[0]
        season = _short_season(r0.get("season"))
        label = f"{season} {r0['player']}".strip()
        role = r0.get("main_role") or "핵심"
        cur = round(float(r0.get("usage_rate") or 0) * 100, 1)
        ch = round(float(r0.get("change") or 0) * 100, 1)
        lines.append({
            "tag": "급상승",
            "text": f"{label} ({role}) 사용률 {cur}%로 +{ch}%p 급등",
            "action": {"type": "chat", "prompt": f"{mode_kr}에서 {label} 사용률이 최근 +{ch}%p 오른 이유랑 주로 쓰는 포지션·조합 알려줘"},
        })
    elif top_players:
        p0 = top_players[0]
        season = _short_season(p0.get("season"))
        label = f"{season} {p0['player']}".strip()
        role = p0.get("main_role") or "주전"
        cur = round(float(p0.get("usage_rate") or 0) * 100, 1)
        lines.append({
            "tag": "주목 선수",
            "text": f"{label} ({role}) 사용률 {cur}%로 선수 1위",
            "action": {"type": "chat", "prompt": f"{mode_kr}에서 {label}가 왜 가장 많이 쓰이는지 핵심 포지션과 대체 자원까지 알려줘"},
        })
    elif len(formations) >= 2:
        f0, f1 = formations[0], formations[1]
        top2_pct = round((float(f0.get("share") or 0) + float(f1.get("share") or 0)) * 100, 1)
        lines.append({
            "tag": "집중도",
            "text": f"{f0['formation']}·{f1['formation']} 상위 2개가 전체의 {top2_pct}% 차지",
            "action": {"type": "chat", "prompt": f"{mode_kr}에서 {f0['formation']}이 대세인 이유와 추천 팀컬러·전술 알려줘"},
        })

    return lines


def _sanitize_briefing_lines(raw: Any, trends: dict[str, Any], mode: str) -> list[dict[str, Any]] | None:
    if not isinstance(raw, dict):
        return None
    items = raw.get("lines")
    if not isinstance(items, list):
        return None
    mode_kr = "감독모드" if mode == "manager" else "공식경기"
    valid_formations = {str(f["formation"]): str(f["formation"]) for f in trends.get("formations") or [] if f.get("formation")}
    valid_colors = {str(c["team_color"]): str(c["team_color"]) for c in trends.get("team_colors") or [] if c.get("team_color")}
    out: list[dict[str, Any]] = []
    for item in items[:3]:
        if not isinstance(item, dict):
            continue
        tag = " ".join(str(item.get("tag") or "메타").split()).strip()[:12] or "메타"
        text = " ".join(str(item.get("text") or "").split()).strip(" \"'")
        if not (6 <= len(text) <= 95):
            continue
        raw_action = item.get("action") if isinstance(item.get("action"), dict) else {}
        a_type = str(raw_action.get("type") or item.get("action_type") or "chat").strip()
        a_val = str(raw_action.get("value") or item.get("action_value") or "").strip()
        a_prompt = " ".join(str(raw_action.get("prompt") or item.get("prompt") or "").split()).strip()
        if a_type == "formation" and a_val in valid_formations:
            action: dict[str, str] = {"type": "formation", "value": valid_formations[a_val]}
        elif a_type == "team_color" and a_val in valid_colors:
            action = {"type": "team_color", "value": valid_colors[a_val]}
        elif a_type == "chat" and 4 <= len(a_prompt) <= 160:
            action = {"type": "chat", "prompt": a_prompt}
        else:
            action = {"type": "chat", "prompt": f"{mode_kr} '{text}' 흐름에 대해 자세히 분석해줘"}
        out.append({"tag": tag, "text": text, "action": action})
    expected_min = min(2, len(_rule_meta_briefing(trends, mode)))
    return out if len(out) >= max(1, expected_min) else None


def _llm_meta_briefing(trends: dict[str, Any], mode: str) -> list[dict[str, Any]] | None:
    mode_kr = "감독모드" if mode == "manager" else "공식경기"
    summary = {
        "mode": mode_kr,
        "data_as_of": trends.get("data_as_of"),
        "compared_with": trends.get("compared_with"),
        "formations": (trends.get("formations") or [])[:5],
        "team_colors": (trends.get("team_colors") or [])[:6],
        "rising": (trends.get("rising") or [])[:5],
        "top_players": (trends.get("top_players") or [])[:5],
    }
    player_rule = (
        "3) 급상승/핵심 선수 트렌드(action.type='chat', action.prompt는 한국어 질문)."
        if (summary["rising"] or summary["top_players"])
        else "3) 선수 통계가 비어 있으므로 3번째 줄은 포메이션·팀컬러 집중도 또는 상위권 흐름 요약으로 작성하라(action.type='chat', 절대 선수 이름을 지어내지 마라)."
    )
    system = (
        "너는 FC 온라인 랭커 메타 브리핑 에디터다. 주어진 JSON 수치만 사용해 오늘의 메타 핵심 3줄을 작성하라.\n"
        "- 절대 없는 숫자나 이름을 지어내지 마라. share/usage_rate는 100을 곱한 %로 표기하라 (예: 0.312 → 31.2%).\n"
        "- 국가 팀컬러는 display text에서 '(국가)'를 빼고 자연스럽게 쓰되, action.value에는 team_colors[].team_color 원문을 그대로 넣어라.\n"
        "- lines 배열에 최대 3개: 1) 포메이션 트렌드(action.type='formation', action.value는 formations[].formation 정확 일치), "
        "2) 팀컬러 트렌드(action.type='team_color', action.value는 team_colors[].team_color 정확 일치), "
        f"{player_rule}\n"
        "- 각 text는 35~65자 내외의 자연스러운 한국어 한 줄. 반드시 JSON 객체 {\"lines\": [{\"tag\", \"text\", \"action\": {...}}]}만 출력하라."
    )
    if _deepseek_ready():
        url = f"{DEEPSEEK_BASE_URL}/chat/completions"
        api_key = os.environ.get("OPENGATEWAY_API_KEY") or ""
        model = DEEPSEEK_MODEL
        extra: dict[str, Any] = {"reasoning": {"enabled": False}}
    elif _luna_ready():
        base = (os.environ.get("OPENAI_COMPAT_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
        url = f"{base}/chat/completions"
        api_key = os.environ.get("OPENAI_COMPAT_API_KEY") or os.environ.get("OPENROUTER_API_KEY") or ""
        model = LUNA_MODEL
        extra = {"reasoning": {"enabled": False}, "provider": {"only": ["openai"]}}
    else:
        return None
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": json.dumps(summary, ensure_ascii=False)},
        ],
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
        **extra,
    }
    try:
        res = _http().post(url, headers=headers, json=body, timeout=15.0)
        res.raise_for_status()
        content = res.json()["choices"][0]["message"]["content"].strip()
        if content.startswith("```"):
            content = content.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
        return _sanitize_briefing_lines(json.loads(content), trends, mode)
    except Exception as exc:
        log.warning("meta briefing LLM generation failed, falling back to rules: %s", exc)
        return None


def _summarize_card_reviews(card_label: str, reviews: list[dict[str, Any]]) -> list[str] | None:
    """Summarize Inven card reviews into at most 3 short Korean lines via DeepSeek Eco (thinking off)."""
    if not _deepseek_ready() or not reviews:
        return None
    snippets = [
        f"- ({r.get('date') or ''}) {str(r.get('text') or '').strip()[:260]}"
        for r in reviews[:20]
        if str(r.get("text") or "").strip()
    ]
    if not snippets:
        return None
    system = (
        "너는 FC 온라인 선수 카드 유저 후기 요약 에디터다. 제공된 커뮤니티 후기 원문만 근거로 "
        "이 카드의 핵심 장단점과 체감 평가를 3줄 이내로 요약하라.\n"
        "- 원문에 없는 스탯·가격·사실을 절대 지어내지 마라.\n"
        "- 각 줄은 1문장(20~65자), 자연스러운 해요체.\n"
        "- 각 줄에서 핵심이 되는 짧은 키워드(단어·2~6자 표현, 예: 체감, 침투, 결정력, 약발, 몸싸움) 1~2개만 골라 감싸라. 문장이나 긴 구절 전체를 감싸지 마라.\n"
        "- 그 키워드가 긍정적 평가면 <pos>키워드</pos>, 부정적 평가면 <neg>키워드</neg>로 감싸라.\n"
        "- 반드시 JSON 객체 {\"lines\": [\"...\", \"...\"]} (1~3개 문자열)만 출력하라."
    )
    user_text = f"선수 카드: {card_label}\n후기 원문:\n" + "\n".join(snippets)
    body = {
        "model": DEEPSEEK_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_text},
        ],
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
        "reasoning": {"enabled": False},
    }
    headers = {"Authorization": f"Bearer {os.environ.get('OPENGATEWAY_API_KEY') or ''}"}
    try:
        res = _http().post(f"{DEEPSEEK_BASE_URL}/chat/completions", headers=headers, json=body, timeout=15.0)
        res.raise_for_status()
        content = res.json()["choices"][0]["message"]["content"].strip()
        if content.startswith("```"):
            content = content.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
        parsed = json.loads(content)
        raw_lines = parsed.get("lines") if isinstance(parsed, dict) else None
        if not isinstance(raw_lines, list):
            return None
        lines: list[str] = []
        tag_re = re.compile(r"<(pos|neg)>([^<>]+)</\1>")
        stray_tag_re = re.compile(r"</?(?:pos|neg)(?:>|$)")
        for ln in raw_lines:
            clean = " ".join(str(ln or "").split()).strip(" \"'-•·")
            if clean:
                clean = clean[:160]
                placeholders: list[str] = []

                def _keep_pair(m: re.Match[str]) -> str:
                    idx = len(placeholders)
                    placeholders.append(m.group(0))
                    return f"\x00TAG{idx}\x00"

                clean = tag_re.sub(_keep_pair, clean)
                clean = stray_tag_re.sub("", clean)
                for idx, original in enumerate(placeholders):
                    clean = clean.replace(f"\x00TAG{idx}\x00", original)
                if clean.count("**") % 2 == 1:
                    clean = clean.replace("**", "", 1) if clean.count("**") == 1 else clean.rsplit("**", 1)[0] + clean.rsplit("**", 1)[1]
                lines.append(clean)
            if len(lines) >= 3:
                break
        return lines or None
    except Exception as exc:
        log.warning("card review summary failed for %s: %s", card_label, exc)
        return None


_DATA_URL_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$")


def _team_from_squad_state(
    state: dict[str, Any],
    mode: str,
    *,
    nickname: str = "스크린샷 스쿼드",
    source: str = "스크린샷 인식",
    conn: sqlite3.Connection | None = None,
) -> Team:
    lineup: list[dict[str, Any]] = []
    total_sal = 0
    total_bp = 0
    unpriced = 0
    missing_ids: list[tuple[int, int]] = []
    for s in state.get("slots") or ():
        p = s.get("player")
        if not isinstance(p, dict) or p.get("sp_id") is None:
            continue
        sp_id = int(p["sp_id"])
        grade = max(1, int(p.get("grade") or 8))
        sal = p.get("salary")
        bp = p.get("price_bp")
        season_img = p.get("season_img")
        if conn is not None and (sal is None or bp is None or not season_img):
            missing_ids.append((sp_id, grade))
        lineup.append({
            "role": str(s.get("slot") or p.get("position") or "ST").upper(),
            "code": int(s.get("code") if s.get("code") is not None else p.get("code") or 25),
            "sp_id": sp_id,
            "player": str(p.get("name") or ""),
            "season": str(p.get("season") or ""),
            "season_img": season_img,
            "grade": grade,
            "salary": int(sal) if sal is not None else None,
            "price": p.get("price"),
            "_bp": int(bp) if bp is not None and int(bp) > 0 else None,
            "ovr": p.get("final_ovr") if p.get("final_ovr") is not None else p.get("ovr"),
        })
    if conn is not None and missing_ids:
        id_list = sorted({sp for sp, _ in missing_ids})
        marks = ",".join("?" * len(id_list))
        card_map: dict[int, tuple[int | None, str | None]] = {}
        try:
            for sp, sal_db, s_code in conn.execute(f"SELECT spid, salary, season_code FROM card WHERE spid IN ({marks})", id_list):
                card_map[int(sp)] = (int(sal_db) if sal_db is not None else None, s_code)
        except sqlite3.OperationalError:
            pass
        price_map: dict[tuple[int, int], int] = {}
        try:
            for sp, gr, pr in conn.execute(f"SELECT spid, grade, price FROM card_price_latest WHERE spid IN ({marks}) AND price > 0", id_list):
                price_map[(int(sp), int(gr))] = int(pr)
        except sqlite3.OperationalError:
            pass
        img_map: dict[int, str] = {}
        try:
            for sp, s_img in conn.execute(f"SELECT c.spid, s.img FROM card c JOIN season s ON s.season_id = c.season_id WHERE c.spid IN ({marks})", id_list):
                if s_img:
                    img_map[int(sp)] = str(s_img)
        except sqlite3.OperationalError:
            pass
        for item in lineup:
            sp, gr = item["sp_id"], item["grade"]
            if item["salary"] is None and sp in card_map and card_map[sp][0] is not None:
                item["salary"] = card_map[sp][0]
            if not item["season"] and sp in card_map and card_map[sp][1]:
                item["season"] = str(card_map[sp][1])
            if not item["season_img"] and sp in img_map:
                item["season_img"] = img_map[sp]
            if item["_bp"] is None and (sp, gr) in price_map:
                item["_bp"] = price_map[(sp, gr)]
                if not item["price"]:
                    item["price"] = format_bp(item["_bp"])
    for item in lineup:
        bp_val = item.pop("_bp", None)
        if item["salary"] is not None:
            total_sal += int(item["salary"])
        if bp_val is not None and bp_val > 0:
            total_bp += bp_val
        else:
            unpriced += 1
    tcs = (state.get("totals") or {}).get("team_colors") or []
    colors = [f"{tc['name']} {tc['count']}명" for tc in tcs[:3] if tc.get("name")]
    if not colors and state.get("team_color"):
        colors = [str(state["team_color"]).strip()]
    totals = {
        "salary": total_sal,
        "price": format_bp(total_bp) if total_bp else "시세 미수집",
        "unpriced": unpriced,
    }
    return Team(
        nickname=nickname,
        source=source,
        played_at=None,
        formation=state.get("formation"),
        lineup=lineup,
        totals=totals,
        colors=colors,
        mark="",
        mode="manager" if mode == "manager" else "official",
    )


def _team_from_screenshot_state(state: dict[str, Any], mode: str) -> Team:
    return _team_from_squad_state(state, mode, nickname="스크린샷 스쿼드", source="스크린샷 인식")


def _decode_screenshot_data_url(data_url: str) -> tuple[str, bytes]:
    m = _DATA_URL_RE.match((data_url or "").strip())
    if not m:
        raise HTTPException(status_code=400, detail="지원하는 이미지 형식(JPEG·PNG·WEBP)이 아니에요.")
    fmt, b64_body = m.group(1), re.sub(r"\s+", "", m.group(2))
    try:
        raw = base64.b64decode(b64_body, validate=True)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="잘못된 이미지 인코딩이에요.") from None
    if not raw or len(raw) > 2_200_000:
        raise HTTPException(status_code=400, detail="이미지 크기가 너무 크거나 비어 있어요 (최대 2MB).")
    if fmt in ("jpeg", "jpg") and raw.startswith(b"\xff\xd8\xff"):
        return fmt, raw
    if fmt == "png" and raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return fmt, raw
    if fmt == "webp" and len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return fmt, raw
    raise HTTPException(status_code=400, detail="실제 이미지 파일(JPEG·PNG·WEBP) 형식이 맞는지 확인해 주세요.")


def _parse_screenshot_json(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[-1]
        if "```" in text:
            text = text.rsplit("```", 1)[0]
    text = text.strip()
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, flags=re.S)
        if not m:
            raise
        parsed = json.loads(m.group())
    if not isinstance(parsed, dict) or not isinstance(parsed.get("players"), list):
        raise ValueError("invalid screenshot JSON payload")
    return parsed


_DEFAULT_SCREENSHOT_SEASONS: tuple[str, ...] = (
    "PTG", "WS", "UC", "DR", "26UP", "26TOTS", "26TOTN", "26TOTY", "26FSL", "26PL",
    "25UCL", "25DP", "25TOTS", "25TOTN", "25TOTY", "25FSL", "25PL", "24UCL", "24EP",
    "E-CU", "E-EP", "EVO-25FSL", "CU", "WB", "WG", "CH", "FAC", "DCB", "SPT", "VTR",
    "RTN", "TB", "NO7", "GRU", "LE", "UT", "BTB", "HG", "DC", "BDO", "EU24", "WC22",
    "ICONTM", "ICON", "LIVE",
)

_SQUAD_SCREENSHOT_PROMPT_TEMPLATE = """You extract FC Online squad information from a screenshot into strict JSON.
Read ONLY the squad pitch/formation UI (ignore browser tabs, desktop taskbar, watermarks, or side chat text if present).

Return JSON with this exact schema:
{{
  "formation": null,
  "total_salary": null,
  "team_color": null,
  "players": [
    {{"pos": "LS", "name": "해리 케인", "season": "PTG", "grade": 9, "salary": 31, "ovr": 153, "price": "7.1억", "x": 38, "y": 14}}
  ]
}}

Important rules:
- `formation`: ONLY set `formation` if an explicit formation label (e.g. "4-2-2-1-1", "4-2-2-2", "4-1-4-1", "4-1-2-1-2") is clearly printed on screen; otherwise `null`. Do NOT guess or invent a default formation.
- `total_salary`: ONLY if printed on screen (e.g. `"265/315"` or `"314/315"`), return the left integer (e.g. `265`); otherwise `null`.
- `team_color`: ONLY if a club or nation team-color label is clearly printed (e.g. `"리버풀"`, `"첼시"`, `"아스널"`), return that Korean label; otherwise `null`.
- Card layouts vary across common UIs:
  1) In-game / mobile card UI: `ovr` (big white number), `pos` (ST/LS/RS/LW/RW/LF/CF/RF/LAM/CAM/RAM/LM/LCM/CM/RCM/RM/LDM/CDM/RDM/LWB/LB/LCB/CB/RCB/RWB/RB/SW/GK), `salary` (small hexagon/circle), and `grade` (+8..+13 box) are stacked along the LEFT side of the card; `season` badge + Korean `name` sit at the bottom; `price` (`억`, `만`, `BP`) sits below the card.
  2) Web squad-maker / fconq / mini-faceon UI: `ovr` + `pos` sit on the top/left; `salary` + `grade` sit on the right; `season` badge + `name` sit below the portrait; `price` (`억`, `만`, `BP`) sits below the name (ignore adoption rate `%` in parentheses).
- `season`: read the exact badge letters next to the name. Common active FC Online season codes include:
  {season_codes}.
  Do NOT default `E-CU`, `E-EP`, `EVO-25FSL`, or `25DP` to `EBS`. Silver/white `FSL` cards have faint white Korean names at the bottom — read them carefully.
- `salary`: MUST be each card's own small integer inside the hexagon/circle (typically 5~38). NEVER read market price/BP (`억`, `만`) as salary, and NEVER repeat the same dummy salary across different players. Output `null` if hidden, cut off, or illegible.
- `price`: read the printed BP price string below the card (e.g. `"12.9억 BP"`, `"4억 9,600만"`, `"1112만 BP"`, `"7.1억"`). Strip any percentage like `(15.2%)` or `· 27%`. Output `null` if not visible.
- `x`, `y`: approximate center of each player card inside the pitch rectangle as percentages `0..100`: `x=0` left touchline, `x=100` right touchline; `y=0` top striker line, `y=100` bottom GK line. Output `null` if uncertain.
- Occlusion rule: If a card's name, season, or salary is covered by another card in front of it, output `null` for ONLY those covered fields while keeping visible `pos`, `ovr`, `salary`, `grade`, `price`, `x`, and `y` — never invent another player's name. Only extract visible starters (at most 11)."""


def _format_screenshot_season_code(raw: str | None) -> str | None:
    text = str(raw or "").partition(" (")[0].strip()
    if not text:
        return None
    up = text.upper()
    if up in ("EVO_CU", "EVO-CU"):
        return "E-CU"
    if up in ("EVO_EP", "EVO-EP"):
        return "E-EP"
    if up.startswith("EVO_"):
        code = "EVO-" + re.sub(r"\s+", "", up[4:])
    elif re.fullmatch(r"\d{2}\s*PLA", up):
        code = re.sub(r"\s*PLA$", "PL", up)
    elif up == "25 TOTY-N" or up == "26 TOTY-N" or up.endswith("TOTY-N"):
        code = re.sub(r"\s+", "", up).replace("TOTY-N", "TOTN")
    else:
        code = re.sub(r"\s+", "", text)
    return code if 1 <= len(code) <= 16 else None


def _screenshot_season_codes(conn: sqlite3.Connection | None, *, limit: int = 55) -> list[str]:
    if conn is None:
        return list(_DEFAULT_SCREENSHOT_SEASONS)
    raw_items: list[str] = []
    try:
        for (cls,) in conn.execute("SELECT class_name FROM meta_season WHERE class_name IS NOT NULL ORDER BY season_id DESC LIMIT 18"):
            if cls:
                raw_items.append(str(cls))
    except sqlite3.OperationalError:
        pass
    try:
        for (code,) in conn.execute(
            "SELECT COALESCE(c.season_code, s.class_name)"
            " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
            " WHERE COALESCE(c.season_code, s.class_name) IS NOT NULL"
            " GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 45"
        ):
            if code:
                raw_items.append(str(code))
    except sqlite3.OperationalError:
        pass
    if not raw_items:
        return list(_DEFAULT_SCREENSHOT_SEASONS)
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        norm = _format_screenshot_season_code(item)
        if not norm:
            continue
        key = norm.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(norm)
        if len(out) >= limit:
            break
    return out or list(_DEFAULT_SCREENSHOT_SEASONS)


def _build_screenshot_prompt(season_codes: Sequence[str] | None = None) -> str:
    codes = list(season_codes) if season_codes else list(_DEFAULT_SCREENSHOT_SEASONS)
    return _SQUAD_SCREENSHOT_PROMPT_TEMPLATE.format(season_codes=", ".join(f"`{c}`" for c in codes))


_SQUAD_SCREENSHOT_PROMPT = _build_screenshot_prompt()


def _needs_vision_escalation(parsed: dict[str, Any], result: dict[str, Any]) -> bool:
    total = int(result.get("total_extracted") or 0)
    matched = int(result.get("matched_count") or 0)
    unmatched = len(result.get("unmatched") or [])
    ambiguous = len(result.get("ambiguous") or [])
    if bool(result.get("salary_suspect")) or unmatched >= 2:
        return True
    if matched == 0:
        return True
    if ambiguous >= 4:
        return True
    return total >= 3 and matched < 9


def _build_verify_hint(parsed: dict[str, Any], result: dict[str, Any]) -> str | None:
    notes: list[str] = []
    if result.get("salary_suspect"):
        notes.append("First-pass salaries looked repeated or exceeded cap; re-read each card's own small hexagon salary carefully (or null if hidden).")
    unmatched = list(result.get("unmatched") or [])
    if unmatched:
        notes.append(f"Unmatched names from first pass: {', '.join(str(x) for x in unmatched[:6])}.")
    amb = list(result.get("ambiguous") or [])
    if amb:
        amb_desc = ", ".join(f"{a.get('slot')} ({(a.get('extracted') or {}).get('name')})" for a in amb[:6])
        notes.append(f"Uncertain season/player slots: {amb_desc}.")
    occluded = [
        str(p.get("pos") or "?")
        for p in (parsed.get("players") or [])
        if isinstance(p, dict) and not str(p.get("name") or "").strip()
    ]
    if occluded:
        notes.append(f"Missing/occluded name at positions: {', '.join(occluded[:5])}.")
    return " ".join(notes) if notes else None


def _player_extract_score(p: dict[str, Any], unmatched_set: set[str], amb_names: set[str]) -> tuple[int, int]:
    name = str(p.get("name") or "").strip()
    rich = (
        (3 if name else 0)
        + (2 if str(p.get("season") or "").strip() else 0)
        + (2 if p.get("salary") is not None else 0)
        + (2 if str(p.get("price") or "").strip() else 0)
        + (1 if p.get("ovr") is not None else 0)
        + (1 if p.get("grade") is not None else 0)
    )
    penalty = (-3 if (name and name in unmatched_set) else 0) + (-1 if (name and name in amb_names) else 0)
    return (penalty + rich, rich)


def _merge_screenshot_extractions(
    primary_parsed: dict[str, Any],
    primary_res: dict[str, Any],
    fb_parsed: dict[str, Any],
    fb_res: dict[str, Any],
) -> dict[str, Any]:
    """Merge primary and fallback vision JSON slot-by-slot, picking the cleaner reading per position."""
    p_list = [dict(p) for p in (primary_parsed.get("players") or []) if isinstance(p, dict)]
    f_list = [dict(p) for p in (fb_parsed.get("players") or []) if isinstance(p, dict)]
    p_unm = {str(x).strip() for x in (primary_res.get("unmatched") or []) if str(x).strip()}
    f_unm = {str(x).strip() for x in (fb_res.get("unmatched") or []) if str(x).strip()}
    p_amb = {str((a.get("extracted") or {}).get("name") or "").strip() for a in (primary_res.get("ambiguous") or [])}
    f_amb = {str((a.get("extracted") or {}).get("name") or "").strip() for a in (fb_res.get("ambiguous") or [])}

    used_fb: set[int] = set()
    merged_players: list[dict[str, Any]] = []

    def _find_match(pp: dict[str, Any]) -> int | None:
        pos = str(pp.get("pos") or "").strip().upper()
        if pos:
            for j, fp in enumerate(f_list):
                if j not in used_fb and str(fp.get("pos") or "").strip().upper() == pos:
                    return j
        px, py = pp.get("x"), pp.get("y")
        if px is not None and py is not None:
            best_j, best_d = None, 18.0
            for j, fp in enumerate(f_list):
                if j in used_fb or fp.get("x") is None or fp.get("y") is None:
                    continue
                try:
                    d = ((float(px) - float(fp["x"])) ** 2 + (float(py) - float(fp["y"])) ** 2) ** 0.5
                except (TypeError, ValueError):
                    continue
                if d < best_d:
                    best_d, best_j = d, j
            return best_j
        return None

    for pp in p_list:
        j = _find_match(pp)
        if j is None:
            merged_players.append(pp)
            continue
        used_fb.add(j)
        fp = f_list[j]
        p_sc = _player_extract_score(pp, p_unm, p_amb)
        f_sc = _player_extract_score(fp, f_unm, f_amb)
        base, other = (dict(fp), pp) if f_sc > p_sc else (dict(pp), fp)
        if not str(base.get("name") or "").strip() and str(other.get("name") or "").strip():
            for k in ("name", "season", "salary"):
                if other.get(k) is not None:
                    base[k] = other[k]
        for k in ("pos", "grade", "ovr", "price", "x", "y"):
            if base.get(k) is None and other.get(k) is not None:
                base[k] = other[k]
        merged_players.append(base)

    for j, fp in enumerate(f_list):
        if j not in used_fb and len(merged_players) < 11:
            merged_players.append(fp)

    prefer_fb = _screenshot_result_quality(fb_res) > _screenshot_result_quality(primary_res)
    first_src, second_src = (fb_parsed, primary_parsed) if prefer_fb else (primary_parsed, fb_parsed)
    return {
        "formation": first_src.get("formation") or second_src.get("formation"),
        "total_salary": first_src.get("total_salary") if first_src.get("total_salary") is not None else second_src.get("total_salary"),
        "team_color": first_src.get("team_color") or second_src.get("team_color"),
        "players": merged_players[:11],
    }


def _screenshot_result_quality(result: dict[str, Any]) -> tuple[float, int]:
    score = (
        float(result.get("matched_count") or 0)
        - 0.35 * len(result.get("ambiguous") or [])
        - 0.5 * len(result.get("unmatched") or [])
        - (2.0 if result.get("salary_suspect") else 0.0)
    )
    return (score, -len(result.get("unmatched") or []))


def _extract_squad_from_screenshot(
    image_data_url: str,
    *,
    model_override: str | None = None,
    verify_hint: str | None = None,
    season_codes: Sequence[str] | None = None,
) -> tuple[dict[str, Any], str, float | None]:
    base = (os.environ.get("OPENAI_COMPAT_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
    api_key = os.environ.get("OPENAI_COMPAT_API_KEY") or os.environ.get("OPENROUTER_API_KEY") or ""
    url = f"{base}/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    primary = os.environ.get("SQUAD_VISION_MODEL") or SQUAD_VISION_MODEL
    fallback = os.environ.get("SQUAD_VISION_FALLBACK") or SQUAD_VISION_FALLBACK
    if model_override:
        candidates = [model_override]
    else:
        candidates = [primary] if fallback == primary else [primary, fallback]

    user_prompt = "Extract the squad JSON from this FC Online screenshot."
    if verify_hint:
        user_prompt += (
            f"\n\nFirst-pass review hint:\n{verify_hint}\n"
            "Re-examine the image carefully for all 11 starters, especially the slots listed above. "
            "Only leave a field null if it is genuinely covered or unreadable."
        )

    messages = [
        {"role": "system", "content": _build_screenshot_prompt(season_codes)},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": user_prompt},
                {"type": "image_url", "image_url": {"url": image_data_url, "detail": "high"}},
            ],
        },
    ]

    last_exc: Exception | None = None
    for model_id in candidates:
        reasoning_cfg: dict[str, Any] = {"enabled": True, "effort": "low"} if model_override else {"enabled": False}
        body: dict[str, Any] = {
            "model": model_id,
            "messages": messages,
            "temperature": 0,
            "reasoning": reasoning_cfg,
            "response_format": {"type": "json_object"},
        }
        try:
            res = _http().post(url, headers=headers, json=body, timeout=45.0)
            if res.status_code == 400:
                body.pop("response_format", None)
                res = _http().post(url, headers=headers, json=body, timeout=45.0)
            if res.status_code == 400 and model_override:
                body["reasoning"] = {"enabled": False}
                res = _http().post(url, headers=headers, json=body, timeout=45.0)
            if res.status_code == 400:
                body.pop("reasoning", None)
                res = _http().post(url, headers=headers, json=body, timeout=45.0)
            res.raise_for_status()
            data = res.json()
            content = data["choices"][0]["message"]["content"]
            parsed = _parse_screenshot_json(content)
            cost = (data.get("usage") or {}).get("cost")
            return parsed, model_id, (float(cost) if cost is not None else None)
        except Exception as exc:
            last_exc = exc
            log.warning("screenshot vision attempt failed (%s): %s", model_id, exc)
    assert last_exc is not None
    raise last_exc
