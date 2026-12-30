"""Tools the chatbot calls (규칙 기반·LLM 공통). Every number in an answer must come from one of these."""

from __future__ import annotations

import inspect
import itertools
import json
import logging
import math
import random
import re
import sqlite3
import threading
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from contextlib import contextmanager, nullcontext
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from functools import lru_cache, wraps
from pathlib import Path
from typing import Any

import httpx

from ..analytics import query_squads as aggregate_squads
from ..analytics import (
    ALL_FORMATIONS,
    ALL_RANKERS,
    GROUP_BY,
    MATCH_STATS,
    RANKER_GROUP_BY,
    RANKER_SORT_BY,
    SEARCH_SORT_BY,
    SORT_BY,
    SQUAD_VALUE_BANDS,
    STAT_NAMES,
    TOP10000_STATS,
    SquadQuery,
    UsageStore,
    best_eleven,
    player_roles,
    query_rankers,
    ranker_profile,
    ranker_stats_summary,
    resolve_stat,
    role_slots,
    scope_match_metrics,
    search_rankers,
    snapshot_trend_deltas,
    squad_range,
    squad_snapshot,
    tier_cutlines,
    top_players,
    ranker_squad,
    top_ranker_squad,
    usage_history,
)
from ..analytics.formation_view import all_formation_matchups
from ..analytics.shop import (
    SHOP_CATEGORIES,
    SHOP_RECOMMEND_STYLES,
    query_shop_efficiency,
    recommend_shop_packages,
)
from ..analytics.query import _card_details, stat_value
from ..analytics.training import OFF_POSITION_DROP, position_ovrs
from ..analytics.usage import SPEND_GROUP, spend_shares
from .. import official
from ..crawler import teamcolor_info
from ..crawler.dailychart import SCHEMA as DAILY_CHART_SCHEMA
from ..crawler.models import TeamColor
from ..crawler.teamcolors import TeamColorCatalog, highest_stage_players, season_matches

from . import player_search
from .site_guide import lookup_site_guide
from ..market.money import format_bp, parse_bp
from ..market.roles import ROLE_GROUP_ALIASES, ROLES, resolve_roles
from ..market.storage import ensure_market_schema
from ..openapi import MATCH_TYPES
from ..pipeline.formation import FORMATIONS, FormationTable
from ..pipeline.ranker_stats import ensure_ranker_stats_schema
from ..storage import latest_unfiltered_snapshot, unfiltered_coverage
from ..tiers import resolve_tier_icon

log = logging.getLogger(__name__)

# 흔한 줄임말·다른 표기 → 팀컬러 목록의 이름 (data/team_color_aliases.json, 키는 공백 제거·소문자)
ALIASES_PATH = Path(__file__).resolve().parents[2] / "data" / "team_color_aliases.json"


def load_team_color_aliases(path: Path = ALIASES_PATH) -> dict[str, str]:
    raw = json.loads(path.read_text(encoding="utf-8"))["aliases"]
    return {"".join(k.split()).casefold(): v for k, v in raw.items()}


TEAM_COLOR_ALIASES = load_team_color_aliases()

MAX_LISTED_COMBOS = 40
CATEGORY_LABELS = {"club": "클럽", "nationality": "국가", "special": "특수"}
CATEGORY_CODES = {v: k for k, v in CATEGORY_LABELS.items()}
# team_color에 이 값들이 오면 팀컬러 무관 상위 랭커 전체 (공백·대소문자 무시)
ALL_RANKER_WORDS = {"", "0", "전체", "전체랭커", "랭커전체", "상위랭커", "상위랭커전체", "all", "allrankers", "*", "none", "null"}

ROLE_HELP = (
    "DM(볼란치: RDM/CDM/LDM), CAM(가운데 공미), RAM·LAM(오른쪽·왼쪽 공미), CM, RM, LM, RW, LW, ST, CF, CB, RB, LB, RWB, LWB, GK. "
    "여러 역할은 ['RW', 'LW']처럼 목록으로, 묶음 이름도 가능: 윙어(RW,LW,RM,LM,RAM,LAM), 공격수(ST,CF,RW,LW), 풀백(RB,LB), 윙백, 측면미드필더, "
    "미드필더, 수비수"
)
DEFAULT_MIN_USAGE_FOR_PRICE_SORT = 0.03  # 가성비(시세 낮은 순) 정렬에서 이보다 적게 쓰인 선수는 제외
TREND_MIN_RANKERS = 3  # 사용률 변화 목록에 넣을 최소 사용 랭커 수 (두 스냅샷 중 큰 쪽)
QUERY_MIN_RANKERS = 3  # query_squads를 평점·승률 등으로 정렬할 때 기본 최소 사용 랭커 수 (1명짜리 1위 방지)
QUERY_MAX_ROWS = 30
MAX_TEAM_COLOR_INFO = 10  # get_team_color_info가 상세까지 보여 줄 최대 팀컬러 수 (넘으면 이름만)
SALARY_CAP = 315  # 게임의 팀 급여 상한: 선발 11명은 사용자가 급여 합을 말하지 않으면 이 안에서 고른다 (더 크게 말하면 따르고 경고)
SALARY_FILL_GAP = 5  # 선발 11명은 급여를 (상한 − 이만큼) 이상 쓴다: 랭커처럼 급여를 남기지 않는다 (min_total_salary의 기본값)
def _grade(card: dict[str, Any]) -> int:
    """The grade a squad card is quoted at (its price's grade, else the rankers' most used)."""
    return (card.get("price_at_most_used_grade") or {}).get("grade") or card.get("most_used_grade") or 1


# 팀컬러 단계 (인원, 전체 능력치): 데이터센터 팀컬러 상세. 시즌은 11명 단계가 없다
CLUB_STAGES = ((11, 4), (6, 3), (3, 1))
SEASON_STAGES = ((8, 3), (6, 2), (3, 1))


def _stage(stages: tuple[tuple[int, int], ...], players: int) -> int:
    return next((bonus for need, bonus in stages if players >= need), 0)


def squad_bonuses(grades: list[int], teams: list[tuple[bool, list[bool]]]) -> list[int]:
    """선발 11명 각자에게 더해지는 능력치 (OVR·세부 스탯 모두): 선발 +4, 팀컬러, 강화 팀케미.
    teams: (시즌 단일인가, 선수마다 그 팀컬러 카드인가). 단계는 CLUB_STAGES·SEASON_STAGES (그 소속 선수만, 여러 팀컬러면 선수마다 높은 쪽 하나). 강화 팀케미: 백금(11강~) +5 · 금(8강~) +4 · 은(5강~) +3, 그 등급 이상이 8명 이상일 때
    그 등급 이상 선수가 받는다 (백금 8명 미만이면 백금카도 금카 팀케미를 받는 식으로 자기 등급 이하 중 가장 높은 것)."""
    tiers = [5 if g >= 11 else 4 if g >= 8 else 3 if g >= 5 else 0 for g in grades]
    out = []
    for i, t in enumerate(tiers):
        chem = next((k for k in (5, 4, 3) if k <= t and sum(x >= k for x in tiers) >= 8), 0)
        team = max((_stage(SEASON_STAGES if special else CLUB_STAGES, sum(m)) for special, m in teams if m[i]), default=0)
        out.append(4 + chem + team)
    return out


POSITION_ALIAS = {"DM": "CDM", "RAM": "CAM", "LAM": "CAM"}  # 스쿼드 역할 → 카드 상세의 포지션 이름
# 카드 포지션 → 그 자리가 포메이션에 없을 때 대신 보는 역할 (가까운 순)
# ponytail: 단순 대응표 — 선수 성향(윙어 성향의 CAM 등)은 못 본다
POSITION_NEAR = {
    "CAM": ("CM", "RAM", "LAM", "CF", "ST", "DM"), "CF": ("ST", "CAM", "RW", "LW"), "ST": ("CF", "RW", "LW"), "CM": ("DM", "CAM", "RM", "LM"),
    "CDM": ("CM", "CB"), "LW": ("LM", "LAM", "ST", "CF"), "RW": ("RM", "RAM", "ST", "CF"), "LM": ("LW", "LAM", "CM"), "RM": ("RW", "RAM", "CM"),
    "LB": ("LWB", "CB"), "RB": ("RWB", "CB"), "LWB": ("LB", "LM"), "RWB": ("RB", "RM"), "CB": ("DM", "LB", "RB"),
}  # fmt: skip
NAME_DOMINANT_RATIO = 5  # 여러 선수에 걸린 이름: 이 범위 랭커 수가 다음 선수의 이 배 이상이면 묻지 않고 그 선수 (맨시티 실바: 베르나르두 26 vs 다비드 2)
GRADE_OVR = (0, 0, 1, 2, 4, 6, 8, 11, 15, 17, 19, 21, 24, 27)  # 강화 등급(1~13) → 누적 OVR 상승 (게임의 강화 안내표)
SALARY_GAP = 2  # 자리 평균 급여가 랭커 평균과 이만큼 다르면 결과에 알린다
BUDGET_MIN_GRADE = 8  # 예산에 맞추느라 강화를 낮춰도 이 아래로는 안 내린다 (8강 미만은 요즘 쓰지 않음)
SQUAD_MAX_GRADE = 11  # 스쿼드 추천은 11강까지: 12·13강은 돈이 있어도 사기 어려운 카드라 넣지 않는다 (가진 카드는 그대로)
# 금액을 말하지 않은 교체: 나가는 카드 값의 70% ~ 나가는 카드 값 + 스쿼드 총액 × 자리별 한도 안의 카드·강화만 본다.
# 한도 = 랭커 스쿼드 9,751개에서 그 자리 한 장이 총액에서 차지하는 비중의 상위 10%.
# 랭커가 실제로 한 교체 3,741건(2026-12-08~19)에서 더 쓴 돈의 상위 5%와도 거의 같다
SWAP_FLOOR = 0.7
SWAP_CAP = {"GK": 0.05, **dict.fromkeys(("RB", "LB", "RWB", "LWB"), 0.10), "CB": 0.15, "DM": 0.15,
            **dict.fromkeys(("CM", "RW", "LW", "RM", "LM", "RAM", "LAM"), 0.20), "CAM": 0.30, "CF": 0.40, "ST": 0.40}
SPARE_SHARE = 0.10  # 11강을 못 채운 카드가 있어도(다음 강화가 너무 비쌈) 예산의 이만큼 이상 남으면 다른 자리를 더 좋게
TOP_GRADE = 13  # 다 11강인데도 예산이 남으면 12·13강도 — 랭커 스쿼드에 그 강화로 있는 카드만 (없으면 매물이 없을 수 있다)
TOP_GRADE_MIN_RANKERS = 2  # 12·13강은 랭커 이만큼 이상이 그 강화로 쓰는 카드만 (1명뿐이면 매물이 거의 없다)
# invest(돈을 몰 자리): 투자 자리들 합계 한도 = 예산 × (90% − 40% × ½^(자리 수 − 1)) → 1자리 50%, 2자리 70%, 3자리 80%, 4자리 85% …
INVEST_CEILING, INVEST_FIRST_GAP = 0.90, 0.40
INVEST_TRIES = 4  # 투자 자리 하나에 시도할 후보 수 (나머지를 예산 안에 다시 못 맞추면 다음 후보)
# 남은 예산은 랭커가 총액을 나누는 비율(analytics.spend_shares)에 돈이 많이 모자란 자리부터, 한 자리에 그 비율의 이 배까지 쓴다.
# 그러고도 남으면 SHARE_CAP배까지. 예산의 SPARE_SHARE 이상 남으면 몫에 못 미친 자리만 한도를 푼다 (키퍼는 언제나 SHARE_CAP_GK배까지)
SHARE_SLACK = 1.5
SHARE_CAP, SHARE_CAP_GK = 3, 2
MAX_RAISE_SLOTS, MAX_RAISE_CARDS = 3, 2  # 그래도 남은 돈으로 챗봇이 골라 올릴 자리 수, 자리마다 카드 수 (_raise_options)
# 12·13강으로 올려 보는 자리 순서 (비율이 아직 없을 때만): 키퍼 → 풀백 → 윙어 → 볼란치 → 나머지 (돈이 남는 동안 한 자리씩)
TOP_GRADE_ORDER = (("GK",), ("RB", "LB", "RWB", "LWB"), ("RW", "LW", "RM", "LM", "RAM", "LAM"), ("DM", "CDM"))
# 신규특성(금특·신특): 8강(금카) 이상이면 어떤 카드든 하나를 더 달 수 있다. 줄임말 → 카드 상세의 특성 이름
NEW_TRAITS = {
    "라인 브레이커": ["라브"], "체이서": ["체"], "파이터": ["파"], "트릭스터": ["트릭"], "스피드스터": ["스스"],
    "크로스 포쳐": ["크포", "크로스포처"], "아크로바틱 피니셔": ["아크로", "아크로바틱"], "타이탄": [], "블로커": [],
    "프레데터": [], "레이저 슈터": ["레이저"], "커맨더": [], "2개의 심장": ["두심", "두개의심장", "2심"],
    "와일드 태클러": ["와태"], "GK 빠른 반응": ["빠른반응"], "GK 공중볼 장악": ["공중볼장악"], "GK 데드아이": ["데드아이"],
}  # fmt: skip
# prefer의 자리가 포메이션에 없으면 같은 쪽의 이 자리로 (4-2-2-2의 윙은 RM·LM, 4-2-3-1은 RAM·LAM)
PREFER_FAMILIES = (("RW", "RM", "RAM"), ("LW", "LM", "LAM"), ("RB", "RWB"), ("LB", "LWB"))
SAME_SIDE = "측면·풀백은 같은 쪽 자리(RM·RAM·RW, LM·LAM·LW, RB·RWB, LB·LWB) 기록을 합친 값"  # 스쿼드 도구들의 usage_rate 정의
TRAIT_NAMES = {"".join(k.split()): k for k in NEW_TRAITS} | {a: k for k, v in NEW_TRAITS.items() for a in v}
ADD_TRAIT_GRADE = 8
MAX_TEAM_COLOR_NAMES = 40
# 포메이션을 지정해도 그 포메이션 스쿼드가 이보다 적으면 팀컬러 전체 포메이션의 같은 역할로 본다
# (롬바르디아 4-1-4-1 16명보다 롬바르디아 전체 479명의 ST가 낫다 — 원톱은 4-1-4-1이든 4-2-3-1이든 같은 역할)
FORMATION_MIN_SAMPLE = 50
RANKERS_MIN_FOR_SORT = 30  # query_rankers를 승률 등으로 정렬할 때 기본 최소 랭커 수 (10,000명 규모라 넉넉히)


def format_as_of(value: str | None) -> str:
    if not value:
        return "기준 시각 미상"
    return datetime.fromisoformat(value).strftime("%Y-%m-%d %H:%M 기준")


def normalize_formation(value: str | None) -> str | None:
    """"4231" / "4-2-3-1" / "4 4 2 (2)" → 게임 포메이션 이름. 비었거나 '전체'면 None, 모르는 값은 그대로."""
    text = "".join(str(value or "").split())
    if text in ("", "*", "전체"):
        return None
    if text in FORMATIONS:
        return text
    digits = re.sub(r"\D", "", text)
    matches = [f for f in FORMATIONS if re.sub(r"\D", "", f) == digits]
    return matches[0] if len(matches) == 1 else text


def _season_hits(want: str, items: list[Any], name_of: Callable[[Any], str | None], exact: bool = False) -> list[Any]:
    """The items whose season is `want` (spaces and case ignored): the exact code or full name ('ch' = CH, not
    'FAC (Football Association Champions)'); only when `want` is not itself a season (exact=False), any season
    containing it ('tots' → 25·26 TOTS)."""

    def parts(name: str | None) -> tuple[str, str]:
        code, _, long = "".join((name or "").split()).casefold().partition("(")
        return code, long.rstrip(")")

    hits = [x for x in items if want in parts(name_of(x))]
    if hits or exact:
        return hits
    return [x for x in items if want in "".join((name_of(x) or "").split()).casefold()]


ANY_TRAIT = "*"  # traits의 '아무': 신규특성이 하나라도 달린 카드
ANY_TRAIT_WORDS = {"아무", "아무거나", "any", "*", "신특", "신규특성"}


def parse_traits(text: str) -> list[str]:
    """"라브, 트릭" / "체 파" / "크로스 포처" → 신규특성 이름들. "아무" → [ANY_TRAIT] (하나라도 달린 카드)."""
    if "".join(text.split()).casefold() in ANY_TRAIT_WORDS:
        return [ANY_TRAIT]
    out = []
    for part in re.split(r"[,+/·]+", text):
        words = part.split()
        if not words:
            continue
        # 띄어 쓴 한 이름("크로스 포처")이면 붙여서, 아니면 낱말마다("체 파")
        for word in [w for w in ["".join(words)] if w in TRAIT_NAMES] or words:
            if word not in TRAIT_NAMES:
                raise ToolError(f"알 수 없는 신규특성: {word} (가능: {', '.join(NEW_TRAITS)})")
            out.append(TRAIT_NAMES[word])
    return list(dict.fromkeys(out))


def _items(value: list | str | None, separator: str = r"[,/+]") -> list:
    """Accept old text calls alongside structured lists."""
    if isinstance(value, str):
        return [part.strip() for part in re.split(separator, value) if part.strip()]
    if value is not None and not isinstance(value, list):
        raise ToolError("목록 인자가 필요합니다")
    return value or []


def _trait_names(value: list[str] | str | None) -> list[str]:
    names = list(dict.fromkeys(t for part in _items(value) for t in parse_traits(part)))
    return [ANY_TRAIT] if ANY_TRAIT in names else names


def _arg_name(key: str, known: Iterable[str]) -> str:
    """모델이 망가뜨린 인자 이름을 실제 이름으로: 'top_n`' / 'team_color」 string=' / 'Role' / 'team_color_rankers'
    → 'top_n' / 'team_color' / 'role' / 'team_color' (영문·숫자·밑줄 앞부분, 그래도 모르면 가장 길게 겹치는 실제 이름)."""
    m = re.match(r"\s*([A-Za-z_][A-Za-z0-9_]*)", key)
    name = m.group(1).lower() if m else key
    if name in known:
        return name
    return max((k for k in known if name.startswith(k + "_")), key=len, default=name)


def swap_range(role: str, price: int, total: int, change: str = "similar") -> tuple[int, int]:
    """(lowest, highest) price of the card that replaces one worth `price` in a squad worth `total`."""
    if change == "cheaper":
        return 0, price or round(total * SWAP_CAP[role])
    return (price if change == "upgrade" else round(price * SWAP_FLOOR)), round(price + total * SWAP_CAP[role])


def _price_bp(card: dict[str, Any]) -> int | None:
    price = card.get("price_at_most_used_grade")
    return price["price_bp"] if price else None


MIN_CARD_SHARE = 0.1  # 스쿼드 후보 카드: 그 선수를 쓴 랭커 중 이 비율 이상이 쓴 카드만 (UP 3강처럼 한두 명만 쓴 카드 제외)


def _common_cards(cards: list[dict[str, Any]], users: int, keep: Callable[[dict[str, Any]], bool] = lambda c: False) -> list[dict[str, Any]]:
    """Cards enough of the player's users picked — the most used one always stays, and so do cards `keep` asks for.

    Every card option scores the player's whole usage rate, so without this a card one ranker used (cheap, low grade)
    beats the card everyone uses as soon as there is a budget or salary limit."""
    top = max(cards, key=lambda c: c["rankers"], default=None)
    return [c for c in cards if c is top or c["rankers"] >= MIN_CARD_SHARE * users or keep(c)]


def _cost(card: dict[str, Any], kind: str) -> int | None:
    return _price_bp(card) if kind == "price" else card.get("salary")


def _card_usage(option: dict[str, Any]) -> float:
    """표본 랭커 중 이 시즌 카드를 이 자리에 쓴 비율 (선수 사용률 × 그 선수 사용자 중 이 카드 비중)."""
    e = option["entry"]
    return round(e["usage_rate"] * (option["card"]["rankers"] or 0) / max(e["rankers"], 1), 4)


def _score(option: dict[str, Any]) -> float:
    """What a squad option is worth: how many rankers use this season card there (_card_usage, set in _squad_setup),
    unless a squad knob (save, prefer, high_salary) set a score."""
    return option.get("score", option["entry"]["usage_rate"])


MAX_EXHAUSTIVE = 300_000  # 자리 조합 수가 이 이하면 전부 따져 최적 조합을 고른다 (보통 2~3자리)


def _same_side(role: str) -> tuple[str, ...]:
    """The roles rankers' squads record this spot as (PREFER_FAMILIES), or just the role itself."""
    return next((family for family in PREFER_FAMILIES if role in family), (role,))


def _seat(slot_options: list[tuple[str, list[dict[str, Any]]]], chosen: list[dict[str, Any] | None]) -> list[dict[str, Any] | None]:
    """`chosen` with its empty slots filled by moving chosen players to other slots they have options for (이분 매칭):
    a slot stays None only when no arrangement of these options fills it."""
    chosen = list(chosen)

    def place(i: int, seen: set[int]) -> bool:
        for o in sorted(slot_options[i][1], key=_score, reverse=True):
            pid = o["entry"]["pid"]
            if pid in seen:
                continue
            seen.add(pid)
            j = next((j for j, c in enumerate(chosen) if c and c["entry"]["pid"] == pid), None)
            if j is None or place(j, seen):
                chosen[i] = o
                return True
        return False

    for i, c in enumerate(chosen):
        if c is None:
            place(i, set())
    return chosen


def _cheapest_with_season(slot_options: list[tuple[str, list[dict[str, Any]]]], limits: dict[str, int], need: int) -> list[dict[str, Any] | None] | None:
    """The lineup with `need` season cards that uses the least of the limits (급여만 있으면 정확한 최소). Where _choose's swaps get stuck:
    26FSL 4-2-3-1은 급여가 높아 7명에서 멈췄다 (8명도 들어간다)."""
    cost = lambda o: sum((o[k] or 0) / max(v, 1) for k, v in limits.items())  # noqa: E731
    size, seats = len(slot_options), {}  # 선수 → {자리: 가장 싼 카드}
    others = [sorted((o for o in options if "season" not in o["tags"]), key=cost) for _, options in slot_options]
    for i, (_, options) in enumerate(slot_options):
        cheap: dict[int, dict[str, Any]] = {}
        for o in sorted((o for o in options if "season" in o["tags"]), key=cost):
            cheap.setdefault(o["entry"]["pid"], o)
        for pid, o in list(cheap.items())[:size]:  # 자리마다 가장 싼 11명이면 충분하다 (다른 자리가 써도 하나는 남는다)
            seats.setdefault(pid, {})[i] = o
    best: dict[int, tuple[float, dict[int, dict[str, Any]]]] = {0: (0.0, {})}  # 시즌 카드가 앉은 자리들(비트) → 가장 싼 배치
    for places in seats.values():
        for mask, (spent, lineup) in list(best.items()):
            for i, o in places.items():
                key = mask | 1 << i
                if not mask >> i & 1 and (key not in best or spent + cost(o) < best[key][0]):
                    best[key] = spent + cost(o), {**lineup, i: o}
    full = [(spent + sum(cost(others[i][0]) for i in range(size) if i not in lineup), mask) for mask, (spent, lineup) in best.items()
            if len(lineup) == need and all(others[i] for i in range(size) if i not in lineup)]  # fmt: skip
    if not full:
        return None
    lineup = dict(best[min(full)[1]][1])
    for i in (i for i in range(size) if i not in lineup):
        used = {o["entry"]["pid"] for o in lineup.values() if o}
        lineup[i] = next((o for o in others[i] if o["entry"]["pid"] not in used), None)
    return [lineup[i] for i in range(size)]


def _choose(
    slot_options: list[tuple[str, list[dict[str, Any]]]], limits: dict[str, int], reqs: dict[str, int] | None = None, salary_floor: int = 0
) -> list[dict[str, Any] | None]:
    """One option per slot, never the same player twice.

    Without limits: the most used player per slot. With limits (total price/salary): among the
    combinations within every limit, the one with the highest summed usage rate — exhaustively when
    the combinations are few, otherwise by greedy swaps that cut the overrun per usage lost.
    Unknown costs count as 0 (the caller reports those players). `reqs` (tag → n, 케미·시즌 단일): at least n chosen
    options whose "tags" hold the tag — a shortfall counts like going over a limit, so the same swaps fill it. Limits
    weigh far more, so a swap never buys a tag by going over the salary cap or budget.
    """
    reqs = reqs or {}
    chosen: list[dict[str, Any] | None] = []

    priority = _score
    if "season" in reqs:
        def priority(option):
            return ("season" in option["tags"], _score(option))

    for _, options in slot_options:
        used = {c["entry"]["pid"] for c in chosen if c}
        chosen.append(next((o for o in sorted(options, key=priority, reverse=True) if o["entry"]["pid"] not in used), None))
    if None in chosen:
        chosen = _seat(slot_options, chosen)
    if not limits and not reqs and not salary_floor:
        return chosen

    def overrun(combo) -> float:
        over = 100 * sum(max(0, sum(c[k] or 0 for c in combo if c) - v) / max(v, 1) for k, v in limits.items())
        if salary_floor:
            over += max(0, salary_floor - sum(c["salary"] or 0 for c in combo if c)) / salary_floor
        for tag, need in reqs.items():  # ponytail: 탐욕 교체라 조건을 채우는 최적 조합은 아닐 수 있음
            over += max(0, need - sum(1 for c in combo if c and tag in c["tags"])) / need
        return over

    if all(options for _, options in slot_options) and math.prod(len(o) for _, o in slot_options) <= MAX_EXHAUSTIVE:
        best, best_key = None, None
        for combo in itertools.product(*(options for _, options in slot_options)):
            pids = [o["entry"]["pid"] for o in combo]
            if len(set(pids)) < len(pids) or overrun(combo) > 0:
                continue
            key = (round(sum(_score(o) for o in combo), 6), sum(o["salary"] or 0 for o in combo))
            if best_key is None or key > best_key:
                best, best_key = list(combo), key
        if best is not None:
            return best

    current = overrun(chosen)
    while current > 0:
        best = None
        for i, (_, options) in enumerate(slot_options):
            cur = chosen[i]
            if cur is None:
                continue
            used = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
            for o in options:
                if o is cur or o["entry"]["pid"] in used:
                    continue
                after = overrun(chosen[:i] + [o] + chosen[i + 1:])
                if after >= current:
                    continue
                loss = max(_score(cur) - _score(o), 0.0)
                score = (current - after) / (loss + 0.01)
                if best is None or score > best[0]:
                    best = (score, i, o, after)
        if best is None:
            break
        _, i, o, current = best
        chosen[i] = o
    if current > 0 and "season" in reqs and (cheapest := _cheapest_with_season(slot_options, limits, reqs["season"])) and _fits(cheapest, limits, reqs, salary_floor):
        chosen, current = cheapest, 0
    return _fill(chosen, slot_options, overrun) if current == 0 else chosen


SMALL_SAMPLE = 30  # 스쿼드 표본이 이보다 적으면 참고용이라고 밝힌다 (small_sample)
CARD_MIN_RANKERS = 4  # 스쿼드 후보 카드: 그 자리에 이만큼 이상 랭커가 쓴 카드만 (안 되면 하한을 푼다)
CARD_MIN_SHARE_OF_TOP = 0.10  # 그리고 그 자리 1위 카드 사용 수의 이 비율 이상  # ponytail: 실측(팀컬러 34개)으로 고른 값


def _card_floor(slot_options: list[tuple[str, list[dict[str, Any]]]], rare_season: bool = False) -> list[tuple[str, list[dict[str, Any]]]]:
    """Each slot's options without the cards hardly any ranker uses there — cheap ones the salary cap would otherwise pick
    because dropping a 1-ranker card costs almost no score. Cards the user asked for (tags: include, chemistry, owned) stay;
    a 시즌 단일's own cards need CARD_MIN_RANKERS too (LB에 1명만 쓴 26FSL 아자르), unless `rare_season`;
    a slot where no card passes keeps all (팀컬러 랭커가 적은 경우)."""
    out, done = [], {}
    for role, options in slot_options:
        if id(options) not in done:  # 같은 역할의 자리들은 후보 목록을 함께 쓴다
            top = max((o["card"]["rankers"] or 0 for o in options), default=0)
            need = max(CARD_MIN_RANKERS, CARD_MIN_SHARE_OF_TOP * top)
            keep = [o for o in options if (o["card"]["rankers"] or 0) >= (CARD_MIN_RANKERS if "season" in o["tags"] and not rare_season else need)
                    or o["tags"] - (set() if rare_season else {"season"}) or o.get("owned")]  # fmt: skip
            done[id(options)] = keep if any((o["card"]["rankers"] or 0) >= need for o in keep) else options
        out.append((role, done[id(options)]))
    return out


def _pin_includes(slot_options: list[tuple[str, list[dict[str, Any]]]], must: list[str]) -> list[tuple[str, list[dict[str, Any]]]]:
    return _pin(slot_options, must)[0]


def _pin(slot_options: list[tuple[str, list[dict[str, Any]]]], must: list[str]) -> tuple[list[tuple[str, list[dict[str, Any]]]], dict[str, int]]:
    """Each player the user asked for gets one slot that holds only his cards (the slot where his best card scores most),
    so the rest is chosen around him. Otherwise _choose's one-swap search drops him rather than cheapen two other slots
    ("호나우두 26FSL 넣어줘" 50억: 비싼 키퍼를 그대로 두고 호나우두를 뺐다)."""
    out, taken, slot_of = list(slot_options), set(), {}
    for name in must:
        tag = f"include:{name}"
        best = max(((max(_score(o) for o in opts if tag in o["tags"]), -i) for i, (_, opts) in enumerate(out)
                    if i not in taken and any(tag in o["tags"] for o in opts)), default=None)  # fmt: skip
        if best:
            i = -best[1]  # 같으면 앞 자리
            taken.add(i)
            slot_of[name] = i
            out[i] = (out[i][0], [o for o in out[i][1] if tag in o["tags"]])
            pids = {o["entry"]["pid"] for o in out[i][1]}  # 다른 자리에서는 뺀다: 먼저 고르는 자리가 그 선수를 가져가면 이 자리가 빈다
            out = [(role, opts) if j == i else (role, [o for o in opts if o["entry"]["pid"] not in pids] or opts)
                   for j, (role, opts) in enumerate(out)]  # fmt: skip
    return out, slot_of


def _fits(combo: list[dict[str, Any] | None], limits: dict[str, int], reqs: dict[str, int], salary_floor: int = 0) -> bool:
    """Every slot filled, every limit and requirement (include, chemistry, season) met."""
    return (all(combo) and sum(c["salary"] or 0 for c in combo) >= salary_floor
            and all(sum(c[k] or 0 for c in combo) <= v for k, v in limits.items())
            and all(sum(1 for c in combo if tag in c["tags"]) >= n for tag, n in reqs.items()))  # fmt: skip


def _choose_floored(slot_options, limits: dict[str, int], reqs: dict[str, int], salary_floor: int = 0) -> tuple[list[dict[str, Any] | None], int]:
    """_choose among the cards rankers actually use there (_card_floor); when that cannot meet the limits or requirements,
    first with every card of the 시즌 단일, then among all cards. Returns (lineup, how far the floor was dropped: 0 = not at all,
    1 = for the season's cards, 2 = for all)."""
    tries = [(0, _card_floor(slot_options)), (2, slot_options)]
    if "season" in reqs:
        tries.insert(1, (1, _card_floor(slot_options, rare_season=True)))
    done = []
    for loose, options in tries:
        chosen = _choose(options, limits, reqs, salary_floor)
        if _fits(chosen, limits, reqs, salary_floor):
            return chosen, loose
        done.append((chosen, loose))
    # 다 안 맞으면 빈자리가 적은 쪽(한도를 넘어도 빈자리보다는 랭커가 쓴 카드), 그다음 시즌 팀컬러 단계가 높은 쪽 (DR은 6명까지만 된다)
    return min(done, key=lambda d: (d[0].count(None), -_stage(SEASON_STAGES, sum(1 for c in d[0] if c and "season" in c["tags"]))))


def _fill(chosen: list[dict[str, Any] | None], slot_options, overrun: Callable[[Any], float]) -> list[dict[str, Any] | None]:
    """Spend what the limits leave, as rankers do (급여 315면 313~315): keep swapping while every limit and
    requirement still holds and the summed usage goes up — or stays the same and the salary goes up, i.e. the same
    player's higher-salary (better) card. Usage first, so this never trades a popular player for a pricier one."""

    def key(combo) -> tuple[float, int]:
        return round(sum(_score(c) for c in combo if c), 6), sum(c["salary"] or 0 for c in combo if c)

    while True:
        best = None
        for i, (_, options) in enumerate(slot_options):
            used = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
            for o in options:
                if o is chosen[i] or o["entry"]["pid"] in used:
                    continue
                combo = chosen[:i] + [o] + chosen[i + 1:]
                if overrun(combo) == 0 and key(combo) > key(chosen) and (best is None or key(combo) > best[0]):
                    best = (key(combo), i, o)
        if best is None:
            return chosen
        chosen[best[1]] = best[2]


@dataclass
class _Squad:
    """What the squad tools share: scope, slots, rules and per slot the (player, card) options rankers used there."""

    tc: TeamColor | None
    tc_name: str
    fits: Callable[[int], bool] | None  # 클럽·국가·시즌 팀컬러 카드인가
    season_rule: bool  # 시즌 단일 팀컬러
    usage_id: int
    chem: dict[str, Any] | None
    derived: TeamColor | None  # 케미 이름에서 가져온 클럽 팀컬러
    include_clubs: list[TeamColor] | None  # 팀컬러 없이 include만 받았을 때 그 선수들이 뛴 클럽, 없으면 국적 (첫째로 짬), None = 해당 없음
    must: list[str]  # 꼭 넣을 선수 (이름, 띄어쓰기 없이)
    formation: str | None
    source: str
    layout: dict[str, int]
    layout_squads: int | None
    slots: list[str] | None
    strict: bool
    reqs: dict[str, int]
    limits: dict[str, int]
    slot_options: list[tuple[str, list[dict[str, Any]]]]
    first: Any  # 첫 자리의 top_players 결과 (표본·기준 시각)
    must_grade: dict[str, list[int]] = field(default_factory=dict)
    pinned_roles: dict[str, str] = field(default_factory=dict)
    must_season: dict[str, list[str]] = field(default_factory=dict)  # 넣을 선수 중 시즌을 정한 선수 (이름 → 시즌들)
    setup_notes: list[str] = field(default_factory=list)  # 인자를 그대로 반영하지 못한 것 (결과의 note에)
    must_roles: dict[str, dict[str, int]] = field(default_factory=dict)  # 넣을 선수를 랭커들이 쓴 자리 (이름 → 역할 → 랭커 수)
    picked: dict[str, Any] = field(default_factory=dict)  # 말하지 않아 사용률 비례나 카드 조건으로 고른 팀컬러
    include_resolved: dict[str, str] = field(default_factory=dict)  # 여러 선수에 걸린 이름 → 이 범위 랭커가 쓴 선수의 전체 이름
    card_roles: dict[str, str] = field(default_factory=dict)  # 자리를 안 줬고 랭커 기록도 없어 카드 주 포지션 자리에 넣은 선수 (이름 → 설명)
    targets: dict[str, float] = field(default_factory=dict)  # 역할 → 랭커 비율로 본 그 자리 한 장 값 (BP), 비율이 없으면 빈 값
    slack: float = SHARE_SLACK  # 한 장에 targets의 이 배까지
    knobs: dict[str, Any] = field(default_factory=dict)  # 같은 쪽 자리로 옮긴 카드 조건 포함


FILLING_TRIES = 12  # 빈자리가 생길 때 다 채워지는지 볼 다른 포메이션 수  # ponytail: 많이 쓰는 순 12개까지, 드문 포메이션은 보지 않는다
MAX_FILLING = 3  # 그중 사용자에게 권할 수
COMPARE_MIN_SAMPLE, MAX_COMPARED = 100, 3  # 카드 조건으로 팀컬러 비교: 팀·자리마다 필요한 표본 수, 보여 줄 팀 수
MAX_UPGRADES = 2  # recommend_squad의 upgrades: 자리마다 보여 줄 강화·시즌 선택지 수
MAX_SQUAD_CANDIDATES = 5  # squad_candidates: 자리마다 보여 줄 선수 수 (그 자리 인원 + 3, 많아야 5명)
_ATTACK_STATS = ("goal", "assist", "effective_shoot", "dribble_success_rate")
_MID_STATS = ("assist", "pass_try", "pass_success_rate", "tackle")
_BACK_STATS = ("tackle", "block", "pass_success_rate")
# squad_candidates의 TOP 10,000 경기 성적: 역할에 맞는 것만 (전부 주면 후보 40명에 입력이 너무 커진다)
ROLE_MATCH_STATS: dict[str, tuple[str, ...]] = {
    **dict.fromkeys(("ST", "CF", "RW", "LW", "CAM", "RAM", "LAM", "RM", "LM"), _ATTACK_STATS),
    **dict.fromkeys(("CM", "DM"), _MID_STATS),
    **dict.fromkeys(("CB", "RB", "LB", "RWB", "LWB"), _BACK_STATS),
    "GK": (),
}


_ISO_TIME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$")


def _is_rate(key: str) -> bool:
    # avg_season_win_rate_of_users·win_rate_of_those_matches·_top_pct처럼 비율·상위% 필드
    return (
        "rate" in key
        or "share" in key
        or key.endswith("coverage")
        or key == "change"
        or key.endswith("_pct")
        or key in ("shot_accuracy", "goal_conversion", "in_penalty", "out_penalty", "heading", "freekick", "penalty")
    )


def model_view(value: Any, key: str = "") -> Any:
    """A tool result as the model sees it: rates as "52.8%" (changes as "+3.4%p"), other decimals rounded
    (ELO 2769.9, 평점 6.21), times as "2026-10-01 09:00". The web and the number check use the raw result;
    the model then writes these values as they are instead of "사용률 0.528" or "ELO 2769.9251"."""
    if isinstance(value, dict):
        return {k: model_view(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [model_view(v, key) for v in value]
    if isinstance(value, float):
        if _is_rate(key) and -1 <= value <= 1:
            pct = round(value * 100, 1)
            return f"{pct:+.1f}%p" if key.endswith("change") else f"{pct:.1f}%"
        return round(value, 1) if abs(value) >= 100 else round(value, 2)
    if isinstance(value, str) and (m := _ISO_TIME_RE.match(value)):
        return f"{m.group(1)} {m.group(2)}"
    return value


# 화면·내부용 값: 모델의 답에는 쓰이지 않아 모델에게는 보내지 않는다 (입력 토큰을 줄인다)
SCREEN_ONLY = {"panel_open", "season_img", "sp_id", "pid", "fetched_at", "mode"}
MAX_DETAIL_ROLES, MAX_DETAIL_CARDS, MAX_DETAIL_USAGE = 6, 6, 10  # get_player_detail을 모델에게 줄 때 남기는 수
MAX_MATCHUP_OPPONENTS = 20  # 포메이션 상대 전적: 경기 많은 상대만 모델에게 (상위 20개가 경기의 ~97%, 나머지는 합계 한 줄. 화면은 전부)


def for_model(name: str, result: Any) -> Any:
    """A tool result as the model gets it: model_view without screen-only values (image URLs, ids, fetch times, BP
    integers next to their formatted price), short season names ("25 UCL"), and get_player_detail cut to what answers
    use. The web and the number check keep the full result."""
    if name == "get_card_reviews" and isinstance(result, dict):
        result = {key: value for key, value in result.items() if key != "source"}
    if name == "escalate" and isinstance(result, dict):
        result = {key: value for key, value in result.items() if key != "steps"}
    if name == "get_player_detail" and isinstance(result, dict):
        result = _brief_player_detail(result)
    if name == "get_formation_overview" and isinstance(result, dict) and isinstance(result.get("matchups"), dict):
        result = {**result, "matchups": _top_matchups(result["matchups"])}
    return model_view(_strip(result))


def _top_matchups(matchups: dict[str, Any]) -> dict[str, Any]:
    """The opponents with the most games; the long tail of rare formations as one summary line."""
    ops = sorted(matchups.get("opponents") or [], key=lambda o: -(o.get("games") or 0))
    if len(ops) <= MAX_MATCHUP_OPPONENTS:
        return matchups
    rest = ops[MAX_MATCHUP_OPPONENTS:]
    return {**matchups, "opponents": ops[:MAX_MATCHUP_OPPONENTS],
            "other_opponents": {"formations": len(rest), "games": sum(o.get("games") or 0 for o in rest)}}


def _strip(value: Any, key: str = "") -> Any:
    if isinstance(value, dict):
        return {k: _strip(v, k) for k, v in value.items()
                if k not in SCREEN_ONLY and not (k == "price_bp" and "price" in value)
                and not (k == "squad_value_bp" and "squad_value" in value)}  # fmt: skip
    if isinstance(value, list):
        return [_strip(v, key) for v in value]
    if key == "season" and isinstance(value, str):
        return value.split(" (")[0]  # "25 UCL (25 UEFA Champions League)" → "25 UCL"
    return value


def _brief_player_detail(result: dict[str, Any]) -> dict[str, Any]:
    """Roles the player is really used in (3+ rankers, at least the top one), their most used cards, the biggest
    per-formation rows, and each card's prices by grade as one map instead of a row per grade."""
    season_of: dict[int, str] = {}
    players = []
    for p in result.get("players", []):
        roles = sorted(p.get("roles", []), key=lambda r: -r.get("rankers", 0))
        kept = [r for i, r in enumerate(roles) if i == 0 or r.get("rankers", 0) >= 3][:MAX_DETAIL_ROLES]
        for r in roles:
            for c in r.get("cards", []):
                season_of[c.get("sp_id")] = c.get("season")
        for c in p.get("card_profiles") or []:
            season_of.setdefault(c.get("sp_id"), c.get("season"))
        if "roles" in p:
            p = {**p, "roles": [{**r, "cards": r["cards"][:MAX_DETAIL_CARDS]} if "cards" in r else r for r in kept]}
        players.append(p)
    prices: dict[str, dict[str, str]] = {}
    for row in result.get("prices", []):
        card = row.get("season") or season_of.get(row.get("sp_id")) or str(row.get("sp_id"))
        prices.setdefault(card, {})[str(row.get("grade"))] = row.get("price")
    out = dict(result)
    if "players" in result:
        out["players"] = players
    if "usage" in result:
        rows = sorted(result["usage"], key=lambda u: -u.get("rankers", 0))[:MAX_DETAIL_USAGE]
        # 행마다 같은 값(선수 한 명이면 이름, 모두 같은 기준 시각)은 반복하지 않는다
        same = [k for k in ("player", "data_as_of") if rows and len({r.get(k) for r in rows}) == 1]
        if same:
            out["usage_common"] = {k: rows[0].get(k) for k in same}
            rows = [{k: v for k, v in r.items() if k not in same} for r in rows]
        out["usage"] = rows
    if "prices" in result:
        out["prices"] = [{"season": season, "price_by_grade": by_grade} for season, by_grade in prices.items()]
    return out


def runs_without_db(name: str, tool_input: dict[str, Any]) -> bool:
    """데이터센터 HTTP만 쓰는 도구: DB 잠금 없이 다른 도구와 동시에 돌므로 공유 DB 연결을 건드리면 안 된다."""
    return name in ("search_players", "get_card_reviews") or tool_input.get("category") == "훈련코치·특성"


def _season_card(name, season):
    """The one data center card for name in season → (card, note); card is None when not exactly one matches."""
    cards = [c for c in player_search.season_cards(name, season) if _name_hit(name, c.name)]
    exact = [c for c in cards if _name_exact(name, c.name)]
    full = [c for c in exact if "".join(c.name.split()) == "".join(name.split())]
    cards = full or exact or cards
    if len(cards) != 1:
        return None, ("데이터센터에서 해당 카드를 찾지 못함" if not cards else
                      "선수 이름을 구체적으로 지정하세요: " + ", ".join(c.name for c in cards))
    return cards[0], None if exact else f"부분 이름 일치: {cards[0].name}. 요청한 선수인지 확인하세요."


def _live_season_card(name, season, wanted, position=None):
    info = {"season": season}
    try:
        card, note = _season_card(name, season)
        if card is None:
            info["note"] = note
            return info
        info.update(player=card.name, season=card.season_code)
        if note:
            info["note"] = note
        if "prices" in wanted:
            info["prices"] = {f"{g}강": format_bp(v) for g, v in card.prices.items() if v is not None}
        if "profile" in wanted:
            info.update(position=card.main_position, ovr=card.ovr, salary=card.salary)
        if "coach" in wanted:
            try:
                info["coach"] = official.coach_traits(position or card.main_position, card.spid)
            except (httpx.HTTPError, ValueError) as exc:
                info["coach"] = {"note": f"훈련코치·특성 조회 실패: {exc}"}
        if wanted - {"prices", "coach"}:
            d = player_search.card_preview(card.spid)
            if "stats" in wanted:
                info.update(stats_grade=d.grade, stats=d.stats, summary=d.summary, positions=d.positions, ovr_by_position=position_ovrs(d.stats))
            if "traits" in wanted:
                info.update(traits=d.traits, new_traits=[t for t in d.traits if t in NEW_TRAITS])
            if "profile" in wanted:
                info.update({k: getattr(d, k) for k in PROFILE_KEYS if hasattr(d, k)})
                info.update(left_foot=d.left_foot, right_foot=d.right_foot)
    except (httpx.HTTPError, ValueError) as exc:
        info["note"] = f"데이터센터 조회 실패: {exc}"
    return info


def _detail_fields(result, wanted, season):
    out = {k: result[k] for k in ("matched_names", "season_card", "name_check", "typo", "note") if k in result}
    if "usage" in wanted:
        out["usage"] = result.get("usage", [])
    if "prices" in wanted and not season:
        out["prices"] = result.get("prices", [])
    players = []
    for player in result.get("players", []):
        part = {"name": player["name"]}
        if "usage" in wanted and not season:
            part.update({k: player[k] for k in ("scope", "note") if k in player})
            part["roles"] = [{k: r[k] for k in ("role", "rank_in_role", "rankers", "usage_rate") if k in r}
                             for r in player.get("roles", [])]
        if "history" in wanted:
            part["usage_history"] = player.get("usage_history")
        if "seasons" in wanted or ("traits" in wanted and not season):
            part["season_cards"] = player.get("season_cards", [])
        if not season and wanted & {"profile", "stats"}:
            keys = {"season", "stats_grade"}
            if "profile" in wanted:
                keys.update(PROFILE_KEYS)
            if "stats" in wanted:
                keys.update(("positions", "ovr_by_position", "stats", "summary"))
            part["card_profiles"] = [{k: v for k, v in c.items() if k in keys} for c in player.get("card_profiles", [])]
        if len(part) > 1:
            players.append(part)
    if players:
        out["players"] = players
    return out


def _name_hit(query: str, name: str | None) -> bool:
    """이름 검색이 맞았는지: 한 단어 안에 있거나, 단어 첫머리에서 시작해 이어지는 부분이면 맞다 ('테리' → '존 테리', '판페르시' →
    '로빈 판 페르시'). 공백을 지우고 찾으면 '테리'가 '비셴테 리자라쥐'(비셴테리자라쥐)에도 걸리므로 단어 경계를 넘어 중간에서 시작하면 뺀다."""
    q = "".join(query.split())
    words = (name or "").split()
    joined = "".join(words)
    if not q or any(q in w for w in words):
        return bool(q)
    starts = [sum(len(w) for w in words[:i]) for i in range(len(words))]
    return any(joined.startswith(q, i) for i in starts)


def _name_exact(query: str, name: str | None) -> bool:
    """질문한 이름이 그 선수 이름 전체이거나 이름의 한 단어 ('테리' = '존 테리', '존테리' = '존 테리')."""
    q = "".join(query.split())
    return q == "".join((name or "").split()) or q in (name or "").split()


def _schema(properties: dict[str, Any], required: list[str]) -> dict[str, Any]:
    """Plain JSON Schema (LLM 제공자와 무관). 선택 항목은 required에서 뺀다."""
    return {"type": "object", "properties": properties, "required": required}


DETAIL_FIELDS = ("usage", "stats", "traits", "profile", "prices", "seasons", "history", "coach")
PROFILE_KEYS = ("position", "ovr", "salary", "height", "weight", "body_type", "skill_moves",
                "foot", "reputation", "birth", "clubs", "nation")


TOOLS: list[dict[str, Any]] = [
    {
        "name": "search_players",
        "description": "넥슨 데이터센터 전체 시즌 카드 조건 검색. 랭커 사용률과 무관. 오른발 4는 preferred_foot=왼발, weak_foot=4. "
                       "시즌·선수명·급여·OVR(대표 포지션)·능력치 4개(stats, show_stats로 고름)·기준가(price)를 반환. OVR·stats는 stats_grade강 기준(grade 생략 시 1강)이라 "
                       "다른 카드와 견줄 때는 같은 강화끼리 비교. 후보를 고르거나 능력치를 비교할 때는 이 값을 쓰고 카드마다 get_player_detail을 부르지 말 것. 지정한 grade의 가격이며 grade를 생략하거나 거래가 없는 카드면 null (공짜가 아님). possibly_truncated면 최대 200장 제한.",
        "input_schema": _schema(player_search.PROPERTIES, []),
    },
    {
        "name": "resolve_terms",
        "description": (
            "사용자가 쓴 팀컬러·역할 표현을 표준 값으로 바꾼다. 예: '아스날' → 아스널(1004), '볼란치' → DM. "
            "다른 도구가 '알 수 없는 팀컬러/역할' 오류를 돌려줬을 때만 호출한다 (다른 도구도 별칭을 스스로 해석한다)."
        ),
        "input_schema": _schema(
            {
                "team_color": {"type": "string", "description": "팀컬러 이름 또는 id"},
                "roles": {"type": "array", "items": {"type": "string"}, "description": "역할/포지션 표현 (예: ['볼란치'], ['RW', 'LW'])"},
            },
            [],
        ),
    },
    {
        "name": "list_available_data",
        "description": (
            "집계가 끝난 팀컬러×포메이션 조합과 표본 수, 기준 시각을 돌려준다. "
            "사용자가 데이터 범위·시점을 물었거나, 다른 도구가 데이터 없음·오류를 돌려줬을 때만 쓴다 "
            "(정상 결과의 표본·범위를 확인하려고 부르지 않는다 — 그 결과에 ranking_scope·sample_size가 있다)."
        ),
        "input_schema": _schema({}, []),
    },
    {
        "name": "list_formations",
        "description": (
            "랭커들의 포메이션 분포(최신 스냅샷)와 스쿼드 수집 여부. team_color를 생략하면 매일 수집하는 상위 랭커 전체."
        ),
        "input_schema": _schema(
            {
                "team_color": {"type": "string", "description": "팀컬러 이름 또는 id. 생략하면 전체 랭커"},
                "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억', '100억')"},
                "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '10억', '60억')"},
            }, []
        ),
    },
    {
        "name": "recommend_players",
        "description": (
            "팀컬러×포메이션 랭커들이 특정 역할(여러 역할 가능)에 선발로 기용한 선수 순위(사용률). 선수별 시즌 카드 내역, 강화 분포, "
            "사용 랭커 평균 ELO·시즌 승률, 시세·급여(수집된 경우)를 함께 준다. 표본이 적으면 팀컬러 전체 포메이션으로 자동 폴백하고 표시한다. "
            f"roles: {ROLE_HELP}. 한 장 예산은 max_price, 급여 상한은 max_salary로 걸러낸다. "
            "한 자리 업그레이드는 max_price=남은 예산+나갈 카드 시세, max_salary=남은 급여+나갈 카드 급여. "
            "신규특성 조건은 traits로 건다."
        ),
        "input_schema": _schema(
            {
                "team_color": {
                    "type": "string",
                    "description": (
                        "팀컬러 이름 또는 id (예: 아스널). 사용자가 팀컬러를 말하지 않았으면 생략하거나 '전체 랭커' → 상위 랭커 전체"
                    ),
                },
                "formation": {"type": "string", "description": "포메이션 (예: 4-2-3-1, 4231). 생략하면 팀컬러 전체"},
                "roles": {"type": "array", "items": {"type": "string"}, "description": "역할 (예: ['DM'], ['RW', 'LW'])"},
                "limit": {"type": "integer", "description": "몇 명까지 (기본 5, 최대 20)"},
                "strict": {
                    "type": "boolean",
                    "description": "true면 실제 경기 배치가 해당 포메이션과 일치한 스쿼드만 집계",
                },
                "max_price": {
                    "type": "string",
                    "description": "카드 1장 최대 가격. 질문에 적힌 금액 그대로('5억'), BP 정수도 됨. 랭커들이 가장 많이 쓴 강화 단계의 시세로 비교",
                },
                "max_salary": {"type": "integer", "description": "카드 1장 최대 급여 (예: '급여 29 미만' = 28)"},
                "sort_by": {
                    "type": "string",
                    "enum": ["usage", "price", "salary"],
                    "description": (
                        "usage(기본): 사용률 높은 순. price·salary: 가성비 — 사용률이 min_usage_rate 이상인 선수 중 "
                        "시세·급여 낮은 순 (미수집 카드는 제외)"
                    ),
                },
                "min_usage_rate": {
                    "type": "number",
                    "description": f"sort_by=price일 때 최소 사용률 (기본 {DEFAULT_MIN_USAGE_FOR_PRICE_SORT})",
                },
                "traits": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "신규특성(금특·신특) 조건 (예: ['라인 브레이커', '트릭스터'], 줄임말 ['라브', '트릭']). 여러 개면 그중 하나라도 "
                    "원래 달린 카드 (두 개 달린 카드는 아직 없다). 특성을 정하지 않은 '신특 있는'은 ['아무']. "
                    f"가능: {', '.join(NEW_TRAITS)}. 결과 카드의 addable_trait = 원하는 특성 중 그 카드에 없는 것 ({ADD_TRAIT_GRADE}강 이상이면 달 수 있음)",
                },
            },
            ["roles"],
        ),
    },
    {
        "name": "recommend_squad",
        "description": (
            "여러 자리를 한 번에 추천한다: 포메이션 선발 11명, 또는 slots로 준 일부 자리(예: 투볼란치 ['DM', 'DM'], 좌우 윙 ['RW', 'LW']). "
            "포지션 구성은 그 포메이션으로 실제 경기한 랭커 스쿼드에서 가져오고, 자리마다 사용률 높은 선수를 (같은 선수 중복 없이) 넣는다. "
            "자리별 대안, 카드 시세·급여, 총액·총 급여를 준다. max_total_price·max_total_salary를 주면 그 한도 안에서 "
            "사용률 합이 가장 큰 조합을 고른다 (자리가 적으면 모든 조합을 비교). '두 명 급여 합 54 미만' = slots ['DM', 'DM'], max_total_salary 53. "
            f"선발 11명은 max_total_salary를 안 주면 게임 급여 상한 {SALARY_CAP} 안에서 고른다 (사용자가 더 크게 말하면 그 값, 결과에 상한 초과 경고). "
            "예산을 줬으면 leftover(남은 예산·급여)와 upgrades(남은 예산으로 올릴 수 있는 강화·시즌)를 준다. "
            "lineup의 most_used_grade와 시세는 이 스쿼드에 넣은 강화와 그 강화의 시세다. ranker_grade가 있으면 랭커들이 주로 쓰는 강화는 그 값이다"
        ),
        "input_schema": _schema(
            {
                "team_color": {"type": "string", "description": "팀컬러. 클럽·국가면 11명 모두 그 소속 카드, 시즌 단일(예: 'WS')이면 그 시즌 카드를 최대한. 생략하면 상위 랭커 전체"},
                "formation": {"type": "string", "description": "포메이션 (예: 4-2-3-1). 생략하면 그 범위에서 가장 많이 쓰인 포메이션"},
                "strict": {"type": "boolean", "description": "true면 실제 배치가 포메이션과 일치한 스쿼드만 집계"},
                "max_total_price": {"type": "string", "description": "고른 선수들의 총 예산. 질문에 적힌 금액 그대로('20억', '1억 5천만'), BP 정수도 됨"},
                "max_total_salary": {"type": "integer", "description": "고른 선수들의 급여 합 상한 ('미만'이면 1 뺀 값)"},
                "slots": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "일부 자리만 고를 때, 자리마다 역할 하나 (예: ['DM', 'DM'], ['RW', 'LW']). 생략하면 포메이션 11명",
                },
                "chemistry": {
                    "type": "string",
                    "description": "관계(케미) 팀컬러 이름 (예: '19-20 FC 바르셀로나', '리버풀 중원 트리오'). 그 명단 선수를 발동 인원 이상 넣는다. "
                    "team_color를 생략하면 이름에 붙은 클럽·국가 소속도 지킨다. 결과의 chemistry.active로 발동 여부 확인",
                },
                "include": {
                    "type": "array",
                    "description": "꼭 넣을 선수들. 랭커들이 그 선수를 쓴 자리에 넣고 나머지를 한도 안에서 다시 고른다. 결과의 include로 들어갔는지 확인. "
                    "선수는 두고 강화만 예산에 맞출 때는 선발 11명 전원을 role(현재 자리)·seasons(현재 시즌)와 함께 넣고 max_total_price를 주면 "
                    "같은 선수로 강화만 조정한다 (grades를 준 선수는 그 강화 고정, 못 올린 자리는 budget.not_raised)",
                    "items": {
                        "type": "object",
                        "properties": {
                            "player": {"type": "string", "description": "선수 이름 (예: '슈케르', '반페르시')"},
                            "role": {"type": "string", "description": "사용자가 자리를 말했을 때만 (GK·CB·ST 같은 역할). 없으면 도구가 정함"},
                            "seasons": {"type": "array", "items": {"type": "string"},
                                        "description": "이 시즌 카드 중에서 (예: ['UC'], ['CH', '26 TOTS']). 여럿이면 그중 사용률·한도에 맞는 카드"},
                            "grades": {"type": "array", "items": {"type": "integer"},
                                       "description": "이 강화 중에서 (예: [11], [9, 11]). 여럿이면 한도 안의 가장 높은 강화부터"},
                        },
                        "required": ["player"],
                    },
                },
            },
            [],
        ),
    },
    {
        "name": "squad_candidates",
        "description": (
            "스쿼드 초안의 자리를 바꿀 때 보는 후보: 자리마다 랭커들이 쓴 선수 3~5명과 "
            "사용률, 사용 랭커 시즌 승률, 경기 평점, TOP 10,000 경기 성적, 능력치, 고를 수 있는 카드(시즌·강화·시세·급여). "
            "팀컬러·케미·포함 선수·예산 조건에 맞는 카드만 나온다. 바꿀 자리만 roles로 (예: ['GK'], ['ST', 'RW']). "
            "고른 뒤 check_squad로 검사한다. 조건 인자는 recommend_squad의 필수 조건과 같다 (trait_rules·exclude 포함)"
        ),
        "input_schema": None,  # 아래에서 recommend_squad의 인자를 그대로 쓴다
    },
    {
        "name": "check_squad",
        "description": (
            "초안을 바꾼 라인업 검사: 자리 수, 랭커들이 그 자리에 쓴 카드인지, 중복 선수, 총 급여(max_total_salary, 안 주면 게임 상한 "
            f"{SALARY_CAP})·총예산, 팀컬러 소속, 케미·시즌 발동, 포함 선수. ok=true면 통과, false면 problems를 고쳐 다시 검사한다. "
            "warnings(게임 상한 초과 등)는 막지 않고 알린다. 총 급여·총액·남은 예산(leftover)·발동 여부를 돌려준다. "
            "필수 조건 인자는 recommend_squad에 준 값 그대로 사용한다. picks의 시즌과 강화를 그대로 검사한다"
        ),
        "input_schema": None,
    },
    {
        "name": "diagnose_team",
        "description": (
            "사용자 팀(@구단주명 블록) 진단을 한 번에: 선발마다 그 팀컬러(·포메이션) 랭커들이 그 자리에 그 선수를 얼마나 쓰는지(사용률 순위)와 "
            "더 많이 쓰는 선수(최대 3명, 카드·시세·급여)를 준다. 팀 평가·약점·업그레이드할 자리 질문은 이 도구 한 번으로 시작한다 "
            "(선수마다 get_player_detail·recommend_players를 부르지 않는다). 급여를 비울 자리를 물으면 free_salary(비울 급여)를 "
            "주어 salary_savers(한 자리만 바꿔 그만큼 비우는 교체: 같은 선수의 급여 낮은 시즌, 급여 낮은 다른 선수)를 받는다"
        ),
        "input_schema": None,
    },
    {
        "name": "analyze_playstyle",
        "description": (
            "@구단주명으로 불러온 사용자 팀, 현재 연결된 전적 화면(view_context), 또는 nickname 인자로 지정한 구단주의 최근 경기"
            "(공식경기 최대 20·적으면 친선 포함, 감독모드 팀이면 감독모드 최대 20경기)를 넥슨 기록으로 집계한다: "
            "승무패(감독모드는 오류·승부차기 포함)·경기당 득점/실점, 득점·실점 경로(헤더·박스 안/밖·프리킥·PK), 슈팅 수·유효슈팅·결정률, "
            "패스 종류별 비중·성공률, 점유율, 태클·블록, 많이 넣은 선수, 키보드·패드 사용 여부(경기 수). "
            "플레이스타일·득실점·공격 루트·약점(실점 경로)·키보드/패드 질문에 한 번 부른다."
        ),
        "input_schema": _schema(
            {
                "nickname": {
                    "type": "string",
                    "description": "분석할 구단주 닉네임. 생략하면 대화에 붙은 @팀 또는 현재 연결된 전적 화면의 구단주를 사용한다",
                },
            },
            [],
        ),
    },
    {
        "name": "compare_players",
        "description": "웹에서 선수 또는 시즌 카드 두 장을 나란히 비교한다. 이름이 모호하면 사용자가 지정할 수 있게 안내한다.",
        "input_schema": _schema(
            {
                **{side: _schema({
                    "player": {"type": "string", "description": "선수 이름"},
                    "season": {"type": "string", "description": "요청에 명시된 시즌 약칭"},
                    "grade": {"type": "integer", "minimum": 1, "maximum": 13, "description": "요청에 명시된 강화 단계"},
                }, ["player"]) for side in ("left", "right")},
                "max_price_bp": {"type": "string", "description": "비교 선수 각각의 카드 한 장당 예산 (예: 10억). 지정 강화가 없으면 저장된 시세로 예산 내 최고 강화를 선택"},
                "role": {"type": "string", "description": "요청에 명시된 비교 포지션"},
                "team_color": {"type": "string", "description": "요청에 명시된 팀컬러 범위"},
                "formation": {"type": "string", "description": "요청에 명시된 포메이션 범위"},
            },
            ["left", "right"],
        ),
    },
    {
        "name": "get_player_detail",
        "description": (
            "선수 이름(일부 가능)으로 랭커 사용 현황을 조회한다: 역할별 사용률과 그 역할 내 순위, 경기 평점, 시즌 카드별 사용 수·강화·시세, "
            "날짜별 사용률 추이, 어떤 팀컬러·포메이션에서 썼는지. players의 season_cards에는 수집된 모든 시즌 카드의 급여와 신규특성이 있다. 선수 비교는 같은 team_color·formation으로 선수마다 호출한다."
        ),
        "input_schema": _schema(
            {
                "player": {"type": "string", "description": "선수 이름 (예: 라이스)"},
                "team_color": {"type": "string", "description": "팀컬러로 범위 제한. 생략하면 상위 랭커 전체"},
                "formation": {"type": "string", "description": "포메이션으로 범위 제한. 생략하면 전체 포메이션"},
                "fields": {"type": "array", "items": {"type": "string", "enum": list(DETAIL_FIELDS)},
                           "description": "필요한 항목만 선택. 생략·[]는 전체. stats=1강 능력치와 자리마다의 1강 OVR(ovr_by_position), usage=랭커 기용, traits=특성, "
                                          "profile=OVR·급여·신체, prices=강화별 가격, seasons=수집 시즌 목록, history=기용 추이. "
                                          "특정 카드의 능력치·가격은 season도 지정. "
                                          "coach=그 카드에 넥슨 전체 이용자가 많이 단 5·8강 신규특성과 11강 훈련코치 특성(season 필수, 명시할 때만)."},
                "position": {"type": "string", "description": "coach를 볼 포지션 약칭(예: ST, LW). 생략하면 카드의 주 포지션"},
                "season": {"type": "string", "description": "시즌 약칭(예: GR, 26 TOTS). 주면 season_card에 그 카드의 급여·OVR·포지션·강화별 시세를 "
                           "준다 — 랭커가 쓰지 않은 카드여도 ('GR 돈나룸마 급여')"},
            },
            ["player"],
        ),
    },
    {
        "name": "query_squads",
        "description": (
            "범용 조회: 다른 도구로 딱 맞지 않는 집계 질문에 쓴다. 최신 스냅샷 랭커들의 기준 경기 선발 명단을 조건으로 거른 뒤 "
            "group_by로 묶어 사용 수·사용률·경기 평점·승률·평균 강화·사용 랭커 평균 ELO·시세를 준다. 예: "
            "평점 높은 볼란치 = roles ['DM'], group_by player, sort_by avg_rating / 상위 100위가 쓰는 공미 = rank_max 100, roles ['CAM'], group_by player / "
            "라이스와 같이 쓰는 볼란치 = with_player 라이스, roles ['DM'], group_by player / 볼란치 강화 분포 = roles ['DM'], group_by grade / "
            "4-2-2-1-1 랭커들의 팀컬러 = formation 4-2-2-1-1, group_by team_color / 라이스를 쓰는 포메이션 = with_player 라이스, group_by formation / "
            "패드 랭커가 많이 쓰는 선수 = controller gamepad, group_by player / 라이스 쓰는 랭커의 패드·키보드 비율 = with_player 라이스, group_by controller"
        ),
        "input_schema": _schema(
            {
                "group_by": {
                    "type": "string", "enum": list(GROUP_BY),
                    "description": "묶는 기준: player(선수, 시즌 합산), card(시즌 카드), season(시즌), grade(강화), team_color, formation, role, controller(패드·키보드), squad_value_band(구단가치 구간)",
                },
                "sort_by": {
                    "type": "string", "enum": list(SORT_BY),
                    "description": (
                        "정렬: rankers(기본, 많이 쓰인 순), avg_rating, season_win_rate(랭커 시즌 승률, 승률은 보통 이것), win_rate(기준 경기 1경기), "
                        "avg_grade, avg_elo, avg_price, avg_salary, stat (높은 순), price(낮은 순, player·card만)"
                    ),
                },
                "team_color": {"type": "string", "description": "팀컬러로 랭커 제한. 생략하면 상위 랭커 전체"},
                "formation": {"type": "string", "description": "이 포메이션 랭커만"},
                "roles": {"type": "array", "items": {"type": "string"}, "description": "이 역할로 선발 출전한 선수만 센다 (예: ['DM'], ['RW', 'LW'])"},
                "with_player": {"type": "string", "description": "이 선수(이름 일부 가능)를 선발로 쓴 랭커만. 그 선수 자신은 player·card 결과에서 빠짐"},
                "controller": {
                    "type": "string", "enum": ["gamepad", "keyboard"],
                    "description": "패드(gamepad)·키보드(keyboard) 랭커만. 랭커마다 기준 경기 1경기의 컨트롤러 (모르는 랭커는 빠짐)",
                },
                "rank_min": {"type": "integer", "description": "랭킹 이 순위부터"},
                "rank_max": {"type": "integer", "description": "랭킹 이 순위까지 (예: 상위 100위 = 100)"},
                "elo_min": {"type": "number", "description": "랭킹 점수(ELO) 이상인 랭커만"},
                "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억', '100억')"},
                "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '10억', '60억')"},
                "strict": {"type": "boolean", "description": "true면 실제 배치가 스냅샷 포메이션과 일치한 스쿼드만"},
                "min_rankers": {
                    "type": "integer",
                    "description": f"사용 랭커가 이보다 적은 항목은 뺀다 (기본: rankers 정렬 1, 그 밖의 정렬 {QUERY_MIN_RANKERS})",
                },
                "limit": {"type": "integer", "description": f"결과 행 수 (기본 10, 최대 {QUERY_MAX_ROWS})"},
                "date": {"type": "string", "description": "YYYY-MM-DD: 그날 스냅샷으로 조회 (생략하면 최신)"},
                "stat": {
                    "type": "string",
                    "description": (
                        "카드 능력치(1강 기준)·신체 값: 행마다 평균(stat)을 내고 sort_by=stat으로 정렬. "
                        "세부 능력치(속력, 가속력, 골 결정력, 짧은 패스, 태클, 몸싸움 … 34개), 요약(스피드·슛·패스·수비·피지컬), 키, 몸무게, 개인기, 약발"
                    ),
                },
                "stat_min": {"type": "number", "description": "stat이 이 값 이상인 카드의 출전만 센다 (예: 속력 120 이상)"},
                "match_stat": {
                    "type": "string", "enum": list(MATCH_STATS),
                    "description": (
                        "경기 기록 값 (sort_by=match_stat): goal 골, assist 도움, shoot 슈팅, effective_shoot 유효 슈팅, pass_try 패스 시도, "
                        "pass_success_rate 패스 성공률, dribble 드리블 거리, dribble_success_rate 드리블 성공률, tackle 태클, block 블록 "
                        "(여기까지 top10000·rankers 모두), intercept 가로채기, defending 수비, aerial_success_rate 공중볼 성공률, "
                        "ball_possession_success_rate 볼 경합 성공률 (rankers만). 비율이 아닌 값은 경기당 평균"
                    ),
                },
                "match_stat_source": {
                    "type": "string", "enum": ["top10000", "rankers"],
                    "description": (
                        "top10000(기본): 그 카드·포지션의 TOP 10,000 랭커 최근 20경기 평균(넥슨 랭커 스탯, 표본 큼). "
                        "rankers: 우리 수집 랭커들의 기준 경기 1경기 기록(표본 작음, 가로채기·공중볼 등 더 많은 항목)"
                    ),
                },
            },
            ["group_by"],
        ),
    },
    {
        "name": "query_rankers",
        "description": (
            "랭킹 페이지 정보만으로 답하는 조회 — 웹에서 받은 랭킹 전체(보통 상위 10,000명) 기준. 랭커를 조건으로 거르고 "
            "팀컬러·포메이션·순위 구간으로 묶어 랭커 수·비율·시즌 승률(승/무/패 합산)·평균 ELO·평균 구단가치를 준다. "
            "선수 정보는 없음(선수는 상위 수백 명 스쿼드 기준인 다른 도구). 예: 10,000명 중 많이 쓰는 팀컬러 = group_by team_color / "
            "승률 높은 포메이션 = group_by formation, sort_by season_win_rate / 1,000~2,000위 포메이션 = rank_min 1000, rank_max 2000 / "
            "순위 구간별 4-2-3-1 비율 = formation 4-2-3-1, group_by rank_band / "
            "패드·키보드 랭커 수와 승률 = group_by controller / 포메이션별(팀컬러별·순위 구간별) 패드 비율 = controller gamepad, group_by formation → controller_share"
        ),
        "input_schema": _schema(
            {
                "group_by": {
                    "type": "string", "enum": list(RANKER_GROUP_BY),
                    "description": "team_color, formation, rank_band(순위 구간, band명 단위), controller(패드·키보드, 모르면 unknown), squad_value_band(구단가치 구간), tier(등급별 분포·컷라인)",
                },
                "sort_by": {
                    "type": "string", "enum": list(RANKER_SORT_BY),
                    "description": "rankers(기본), season_win_rate, avg_elo, avg_squad_value (높은 순). rank_band는 기본이 순위 순",
                },
                "team_color": {"type": "string", "description": "이 팀컬러 랭커만"},
                "formation": {"type": "string", "description": "이 포메이션 랭커만"},
                "rank_min": {"type": "integer", "description": "이 순위부터"},
                "rank_max": {"type": "integer", "description": "이 순위까지"},
                "elo_min": {"type": "number", "description": "랭킹 점수 이상"},
                "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억', '100억')"},
                "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '10억', '60억')"},
                "controller": {
                    "type": "string", "enum": ["gamepad", "keyboard"],
                    "description": "패드(gamepad)·키보드(keyboard) 랭커만. 랭커마다 기준 경기 1경기의 컨트롤러 (모르는 랭커는 빠짐)",
                },
                "band": {"type": "integer", "description": "rank_band 구간 크기 (기본 1000)"},
                "min_rankers": {"type": "integer", "description": f"랭커가 이보다 적은 묶음은 뺀다 (기본: rankers 정렬 1, 그 밖의 정렬 {RANKERS_MIN_FOR_SORT})"},
                "limit": {"type": "integer", "description": "결과 행 수 (기본 10, 최대 30)"},
            },
            ["group_by"],
        ),
    },
    {
        "name": "get_formation_overview",
        "description": (
            "포메이션 하나의 종합 정보: 랭킹 상위 10,000명 중 사용 순위·비율·시즌 승률(전체 평균 대비)·평균 ELO·구단가치·최고 순위, "
            "많이 쓰는 팀컬러, 순위 구간별 사용 비율, 그 포메이션을 쓰는 최상위 랭커의 실제 선발 11명, 랭커들의 베스트 11(자리별 최다 사용), "
            "상대 포메이션별 전적(수집된 경기 기준). '4-2-3-1 어때?', '4-2-2-2는 어떤 전술에 강해?' 같은 질문에 쓴다."
        ),
        "input_schema": _schema({
            "formation": {"type": "string", "description": "포메이션 (예: 4-2-3-1, 4231)"},
            "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억', '100억')"},
            "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '10억', '60억')"},
        }, ["formation"]),
    },
    {
        "name": "get_team_color_overview",
        "description": (
            "팀컬러 하나의 종합 정보: 랭킹 상위 10,000명 중 사용 순위·비율·시즌 승률(전체 평균 대비)·평균 ELO·구단가치·최고 순위, "
            "그 팀컬러 랭커들이 많이 쓰는 포메이션, 순위 구간별 비율, 그 팀컬러 최상위 랭커의 실제 선발 11명, 랭커들의 베스트 11(자리별 최다 사용). "
            "'레알 팀컬러 어때?', '아스널 쓰는 랭커들은 누구를 써?' 같은 질문에 쓴다."
        ),
        "input_schema": _schema({
            "team_color": {"type": "string", "description": "팀컬러 (별칭 가능, 예: 레알, AC밀란)"},
            "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억', '100억')"},
            "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '10억', '60억')"},
        }, ["team_color"]),
    },
    {
        "name": "get_team_color_info",
        "description": (
            "관계 팀컬러(특성, 예: 레드데블스 철벽라인)와 스페셜 팀컬러(시즌 클래스, 예: 19 UEFA Champions League)의 설명, "
            "단계별 필요 인원과 능력치 효과, 관계 팀컬러의 적용 선수(데이터센터 기준). 셋 중 하나 이상: "
            "team_color(이름 일부도 가능), player(그 선수가 들어간 관계 팀컬러), effect(그 능력치를 올려 주는 팀컬러, 예: 골 결정력). "
            "클럽·국가 팀컬러는 get_team_color_overview."
        ),
        "input_schema": _schema(
            {
                "team_color": {"type": "string", "description": "관계·스페셜 팀컬러 이름 (일부만 써도 됨)"},
                "player": {"type": "string", "description": "선수 이름 (예: 박지성)"},
                "effect": {"type": "string", "description": "능력치 이름 (예: 골 결정력, 전체 능력치)"},
            },
            [],
        ),
    },
    {
        "name": "get_ranker_squad",
        "description": (
            "랭킹 N위 또는 닉네임 한 명의 선발 11명(자리·시즌·강화)·포메이션·팀컬러. '랭킹 59등 스쿼드', '1등 선발' 같이 순위를 콕 집어 물을 때 이것 하나만 부른다. "
            "수집하지 않은 순위는 lineup이 없고 그 순위가 없다고 답한다 — 다른 랭커로 대신하거나 다른 도구로 채우지 않는다."
        ),
        "input_schema": _schema({
            "rank": {"type": "integer", "description": "랭킹 순위 (1위=1)"},
            "nickname": {"type": "string", "description": "구단주 닉네임 (rank 대신 사용 가능)"},
            "show": {"type": "boolean", "description": "선발을 보여 달라면 true(기본). 비교·분석 참고용 조회는 false(보기 버튼만 제공)."},
        }, []),
    },
    {
        "name": "search_rankers",
        "description": (
            "랭킹 상위 10,000명에서 닉네임 검색·최저/최고 구단가치 랭커 찾기·조건별 랭커 순위를 조회한다. "
            "각 랭커의 순위·닉네임·티어·점수(ELO)·전적·구단가치·상위 백분위(구단가치·승률)를 준다. "
            "예: '아스널 최저 구단가치 랭커', '감독모드 승률 높은 랭커', '구단주 OO 순위/점수'."
        ),
        "input_schema": _schema({
            "nickname": {"type": "string", "description": "구단주명 검색어(일부 포함)"},
            "team_color": {"type": "string", "description": "이 팀컬러 랭커만"},
            "formation": {"type": "string", "description": "이 포메이션 랭커만"},
            "tier": {"type": "string", "description": "등급 이름/약칭 (예: 슈퍼 챔피언스, 슈챔, 챔피언스, 슈챌)"},
            "squad_value_min": {"type": "string", "description": "구단가치 하한 이상 (예: '30억')"},
            "squad_value_max": {"type": "string", "description": "구단가치 상한 미만 (예: '100억')"},
            "rank_min": {"type": "integer", "description": "이 순위부터"},
            "rank_max": {"type": "integer", "description": "이 순위까지"},
            "sort_by": {"type": "string", "enum": list(SEARCH_SORT_BY),
                        "description": "정렬 기준: rank(기본), elo, win_rate, squad_value, games"},
            "order": {"type": "string", "enum": ["asc", "desc"],
                      "description": "정렬 방향 (기본: rank는 asc, 나머지는 desc. 최저 구단가치는 squad_value + asc)"},
            "limit": {"type": "integer", "description": "결과 수 (기본 10, 최대 30)"},
        }, []),
    },
    {
        "name": "get_ranker_profile",
        "description": (
            "특정 구단주(닉네임 또는 순위)의 종합 프로필: 현재 순위·티어·ELO·전적·구단가치, 상위 백분위(구단가치·승률), "
            "최근 30일 ELO/순위/티어 추이, 과거 시즌 마감 순위 기록, 수집된 최근 선발 스쿼드를 함께 준다."
        ),
        "input_schema": _schema({
            "nickname": {"type": "string", "description": "구단주 닉네임"},
            "rank": {"type": "integer", "description": "랭킹 순위 (nickname 대신 사용 가능)"},
            "show": {"type": "boolean", "description": "수집된 스쿼드가 있으면 화면에 열지 여부 (기본 true)"},
        }, []),
    },
    {
        "name": "show_squad",
        "description": "대화에서 이미 확인한 스쿼드를 원래 선발 그대로 화면에 연다. 질문에 제공된 목록의 ref를 사용한다.",
        "input_schema": _schema({"ref": {"type": "string", "description": "보여 줄 스쿼드의 ref"}}, ["ref"]),
    },
    {
        "name": "get_current_view",
        "description": (
            "사용자가 지금 왼쪽 화면에서 보고 있는 패널(전적검색의 구단주 티어·최근 경기·득점/실점 경로·패스·스쿼드, "
            "또는 홈 분포의 순위·구단가치 필터·상세 정보)의 정확한 수치를 가져온다. "
            "'이 사람', '지금 보고 있는', '이 통계', '이 포메이션'처럼 현재 화면 대상을 가리키는 질문에 사용한다."
        ),
        "input_schema": _schema(
            {
                "section": {
                    "type": "string",
                    "description": (
                        "확인할 세부 영역: concede_routes | score_routes | passing | scorers | "
                        "recent_matches | coach_squad | dist_row | detail_matchups | overview"
                    ),
                },
            },
            [],
        ),
    },
    {
        "name": "control_panel",
        "description": (
            "왼쪽 화면을 직접 열어 주거나 둘러보기·계정 설정 팝업을 실행한다. 구단주 전적 열기('○○ 감독모드 전적 보여줘', '공식경기도 볼래'), "
            "포메이션/팀컬러 분포·구단가치 필터 변경('감독모드 100억~200억 포메이션 보여줘', '공식경기도 같은 조건으로'), "
            "메뉴/도구 열기('오늘의 메타 열어줘', '수수료 계산기 열어줘', '상점 효율 보여줘'), "
            "둘러보기(화면을 돌며 사용법 안내) 시작('둘러보기 켜줘', '투어 켜줘', '화면 구경시켜줘', '사용법 직접 보여줘'), "
            "계정 설정 팝업 열기('내 구단주명 등록 열어줘', 'AI 맞춤 지침 열어줘')에 사용한다."
        ),
        "input_schema": _schema(
            {
                "action": {
                    "type": "string",
                    "enum": ["open_coach", "open_distribution", "open_nav", "start_tour", "open_account"],
                    "description": "수행할 화면 동작: open_coach(전적검색), open_distribution(홈 분포/필터), open_nav(사이드바 탭·오늘의 메타·계산기·효율), start_tour(둘러보기 시작), open_account(계정 창·내 구단주명·AI 맞춤 지침 팝업 열기)",
                },
                "mode": {
                    "type": "string",
                    "enum": ["official", "manager"],
                    "description": "공식경기(official) 또는 감독모드(manager). 생략하면 현재 화면 모드를 이어받는다",
                },
                "nickname": {
                    "type": "string",
                    "description": "open_coach용 구단주 닉네임. 생략하면 현재 보고 있거나 직전에 본 구단주 사용",
                },
                "dist_mode": {
                    "type": "string",
                    "enum": ["formation", "team"],
                    "description": "open_distribution용 분포 종류: formation(포메이션) 또는 team(팀컬러)",
                },
                "sv_min": {
                    "type": "integer",
                    "description": "open_distribution 최소 구단가치 (억 단위, 예: 100 = 100억)",
                },
                "sv_max": {
                    "type": "integer",
                    "description": "open_distribution 최대 구단가치 (억 단위, 예: 200 = 200억)",
                },
                "clear_sv": {
                    "type": "boolean",
                    "description": "true면 구단가치 필터를 전체로 초기화한다",
                },
                "selected": {
                    "type": "string",
                    "description": "open_distribution에서 선택·상세 조회할 포메이션(예: '4-2-3-1') 또는 팀컬러명",
                },
                "highlight": {
                    "type": "string",
                    "description": "화면에서 강조할 섹션 키(concede_routes 등) 또는 분포 행 이름",
                },
                "preserve_filters": {
                    "type": "boolean",
                    "description": "true(기본)면 모드만 바꿀 때 기존 구단가치 필터·분포 종류를 유지한다",
                },
                "nav": {
                    "type": "string",
                    "enum": ["home", "record", "tools", "efficiency", "squad-maker"],
                    "description": "open_nav용 사이드바 탭",
                },
                "sub_tab": {
                    "type": "string",
                    "enum": ["meta", "fee", "training", "upgrade", "shop", "coach", "prompt"],
                    "description": "open_nav/open_account 하위 탭: meta(홈 오늘의 메타), fee(수수료), training(집중훈련), upgrade(강화 효율), shop(상점 효율), coach(내 구단주명), prompt(AI 맞춤 지침)",
                },
            },
            ["action"],
        ),
    },
    {
        "name": "get_card_reviews",
        "description": (
            "시즌 카드 한 장의 이용자 후기: 인벤 선수 DB 카드 페이지의 댓글(최신순, 광고·한 줄 글 제외, 원문 그대로)을 준다. "
            "강화 단계·비교 대상은 글에 적힌 대로이며 다른 시즌 이야기가 섞일 수 있다. 시즌을 모르면 get_player_detail의 usage로 많이 쓰인 시즌을 먼저 확인"
        ),
        "input_schema": _schema(
            {
                "player": {"type": "string", "description": "선수 이름 (예: 즐라탄)"},
                "season": {"type": "string", "description": "시즌 약칭 (예: UC, TK, 26TS)"},
            },
            ["player", "season"],
        ),
    },
    {
        "name": "get_official_info",
        "description": (
            "넥슨 FC온라인 공식 홈페이지의 공지·이벤트·패치(업데이트) 게시물을 매일 수집한 자료에서 찾는다. "
            "제목·기간·링크, 검색어를 주면 그 말이 나온 원문 구절(excerpt)을 준다. total이 limit보다 크면 일부만 받은 것"
        ),
        "input_schema": _schema(
            {
                "category": {"type": "string", "enum": ["공지", "이벤트", "패치", "훈련코치·특성"],
                             "description": "게시판. 훈련코치·특성=포지션별 인기 5·8·11강 특성과 훈련코치 조합(넥슨 전체 이용자, 매일 갱신, position 필수)"},
                "position": {"type": "string", "description": "훈련코치·특성의 포지션 약칭 (예: ST, CB, GK)"},
                "query": {"type": "string", "description": "제목·본문 검색어 (띄어 쓴 말은 모두 포함). 목록만 보려면 생략"},
                "limit": {"type": "integer", "description": "받을 건수 1~10 (기본 5)"},
                "active_only": {"type": "boolean", "description": "이벤트: 진행 중인 것만"},
            },
            ["category"],
        ),
    },
    {
        "name": "get_site_guide",
        "description": (
            "FCLM 사이트의 모든 기능 위치·사용법·단축키/명령어(/help, /model, /trace)·둘러보기·"
            "무료/유료 요금제 정책·계정 동기화(보관함·관심 선수·내 구단주명·AI 맞춤 지침·유저 후기 AI 요약)·"
            "스크린샷 복구 지원 여부·데이터 출처·갱신 주기·문의처를 조회한다. 사이트 자체에 관한 질문은 추측하지 말고 먼저 호출"
        ),
        "input_schema": _schema(
            {
                "topic": {
                    "type": "string",
                    "enum": ["overview", "features", "pricing", "data", "faq", "all"],
                    "description": "조회 주제: overview(전체 소개·기능 목록), features(세부 기능·위치), pricing(무료·유료 요금제 정책), data(데이터 출처·문의처), faq(자주 묻는 질문), all(전체)",
                },
                "query": {
                    "type": "string",
                    "description": "특정 기능·정책 검색어 (예: '둘러보기', '오늘의 메타', '베스트 워스트', '후기 요약', '보관함 동기화', '내 구단주명', '스크린샷', '유료')",
                },
            },
            [],
        ),
    },
    {
        "name": "get_shop_efficiency",
        "description": (
            "웹상점 FC·마일리지·스페셜 상점 패키지의 기대 BP(평균·중간값·하위 10%·상위 10%), 효율 점수(score, 화면과 같은 값), 안정형/균형형/도박형 유형을 조회하고, "
            "보유 FC·마일리지 예산에 맞춘 최적 패키지 조합(구매제한·성향 반영)을 추천한다."
        ),
        "input_schema": _schema(
            {
                "category": {
                    "type": "string",
                    "enum": ["fc", "mileage", "special"],
                    "description": "상점 분류: fc(기본, FC 아이템), mileage(마일리지), special(스페셜 상점)",
                },
                "budget": {
                    "type": "integer",
                    "description": "보유 FC 또는 마일리지 예산 (예: 30000). 주면 구매제한을 반영한 최적 패키지 조합을 추천한다",
                },
                "style": {
                    "type": "string",
                    "enum": ["expected", "stable", "gamble"],
                    "description": "정렬·추천 성향: expected(기본, 평균 효율 최고), stable(안정형·하위 10% 우선), gamble(대박형·상위 10% 우선)",
                },
                "risk": {
                    "type": "string",
                    "enum": ["stable", "balanced", "gamble"],
                    "description": "특정 유형 상품만 필터링 (안정형 stable, 균형형 balanced, 도박형 gamble)",
                },
                "query": {
                    "type": "string",
                    "description": "특정 상품명 검색어",
                },
            },
            [],
        ),
    },
    {
        "name": "get_meta_trends",
        "description": (
            "랭커 메타 동향: 많이 쓰는 팀컬러(전체 랭커일 때)·포메이션 비율, 가장 많이 쓰인 선수 카드(시즌별), "
            "이전 스냅샷(약 days일 전) 대비 비율·사용률 변화(오른 선수·내린 선수)."
        ),
        "input_schema": _schema(
            {
                "team_color": {"type": "string", "description": "팀컬러로 범위 제한. 생략하면 상위 랭커 전체"},
                "days": {"type": "integer", "description": "며칠 전 스냅샷과 비교할지 (기본 7, 없으면 가장 가까운 이전 스냅샷)"},
            },
            [],
        ),
    },
    {
        "name": "get_daily_chart",
        "description": (
            "넥슨 데이터센터 데일리 차트(넥슨 공식 하루 집계, 랭킹 1~10,000위의 그날 경기): 포메이션·팀컬러 이용률과 days일 전 대비 변화, "
            "키보드·패드 비중, formation을 주면 상대 포메이션별 승무패, team_color를 주면 상대 팀컬러별 승무패(클럽·국가 팀컬러만). "
            "감독모드 메타·상성 질문, 그리고 팀컬러 상성('아스널은 어디에 약해?')에 쓴다. 선수 구성은 없음."
        ),
        "input_schema": _schema(
            {
                "formation": {"type": "string", "description": "이 포메이션의 상대 포메이션별 전적 (예: 4-1-2-3)"},
                "team_color": {"type": "string", "description": "이 팀컬러의 상대 팀컬러별 전적 (클럽·국가)"},
                "days": {"type": "integer", "description": "며칠 전과 비교할지 (기본 7, 없으면 가장 오래된 날)"},
            },
            [],
        ),
    },
    {
        "name": "edit_squad_maker",
        "description": (
            "스쿼드메이커의 11명 스쿼드를 직접 수정한다(포메이션 변경, 특정 자리에 선수 배치/교체, 선수 비우기, 자리 서로 바꾸기, 강화 변경, 일괄 수정, 초기화, 적응도·전술·후보 7명). "
            "스쿼드메이커 모드에서 수정 요청을 받으면 즉시 호출해 캔버스에 반영한다."
        ),
        "input_schema": _schema(
            {
                "action": {
                    "type": "string",
                    "enum": [
                        "set_formation", "set_player", "remove_player", "swap_slots", "set_grade", "batch", "clear",
                        "set_adap", "set_tactics", "set_sub", "remove_sub", "swap_sub",
                    ],
                    "description": "수행할 작업",
                },
                "formation": {"type": "string", "description": "set_formation 또는 batch용 포메이션 (예: '4-2-3-1', '4222')"},
                "slot": {"type": "string", "description": "대상 자리 이름 또는 인덱스 (예: 'ST', 'RCB', 'LDM', 'GK', '10', 또는 set_grade 시 'all')"},
                "slot_a": {"type": "string", "description": "swap_slots 첫 번째 자리"},
                "slot_b": {"type": "string", "description": "swap_slots 두 번째 자리"},
                "sub_index": {"type": "integer", "description": "후보 슬롯 인덱스 0~6 (후보1=0 .. 후보7=6)"},
                "adap": {"type": "integer", "description": "팀 적응도 1~5 (기본 5 = +4)"},
                "team_tactics": {"type": "object", "description": "set_tactics용 팀 전술 설정(defensivestyle, defwidth, defdepth, teammentality 등)"},
                "sp_id": {"type": "integer", "description": "카드 고유 sp_id (정확히 알 때)"},
                "player_name": {"type": "string", "description": "선수 이름 (예: '호나우두', '손흥민')"},
                "season": {"type": "string", "description": "카드 시즌 코드 (예: 'ICONTM', '25UCL', 'CU', 'DC'). 'ICON TM(제한)'은 ICONTM과 다른 카드이니 '(제한)'까지 그대로 넣을 것"},
                "grade": {"type": "integer", "description": "강화 단계 1~13"},
                "changes": {
                    "type": "array",
                    "description": "batch용 변경 목록",
                    "items": {
                        "type": "object",
                        "properties": {
                            "slot": {"type": "string"},
                            "sp_id": {"type": "integer"},
                            "player_name": {"type": "string"},
                            "season": {"type": "string"},
                            "grade": {"type": "integer"},
                            "remove": {"type": "boolean"},
                        },
                    },
                },
            },
            ["action"],
        ),
    },
    {
        "name": "get_previous_squad_context",
        "description": (
            "이전 스쿼드메이커 대화 턴의 답변 요약과 직전·그 이전 recommend_squad/check_squad 호출 조건"
            "(팀컬러·포메이션·예산·급여·include/exclude·신규특성 등) 및 라인업을 조회합니다. "
            "사용자가 '아까 조건에서', '방금 짠 거에서', '이전 스쿼드로 돌려놔'처럼 앞 턴의 조건이나 답변을 "
            "이어서 말할 때만 호출하세요(평소엔 호출하지 않습니다)."
        ),
        "input_schema": _schema(
            {
                "turns": {
                    "type": "integer",
                    "description": "조회할 최근 대화 턴 수 (기본 3, 최대 5)",
                },
            },
            [],
        ),
    },
    {
        "name": "show_team_import",
        "description": (
            "채팅에 '팀 가져오기' 입력 카드를 띄운다. 사용자가 카드에서 확인하고 '가져오기'를 눌러야 그 팀이 캔버스에 올라간다(직접 불러오지 않는다). "
            "사용자가 구단주 닉네임이나 #피드ID만 적었거나, 자기 팀을 불러와야 하는 요청인데 [사용자 팀: …] 블록이 없을 때 호출한다."
        ),
        "input_schema": _schema(
            {
                "mark": {"type": "string", "enum": ["@", "#"], "description": "@ 구단주 닉네임, # 스쿼드 피드 ID (기본 @)"},
                "value": {"type": "string", "description": "메시지에서 짐작한 닉네임 또는 피드 ID (@·# 없이). 모르면 비운다"},
                "mode": {"type": "string", "enum": ["official", "manager"], "description": "사용자가 모드를 말했을 때만"},
            },
            [],
        ),
    },
    {
        "name": "show_choice_card",
        "description": (
            "사용자에게 선택지가 있는 카드를 띄운다(택 1 또는 복수 선택 + 직접 입력 칸 자동 포함). "
            "시스템 지침이 되묻기를 허용한 경우에만 호출한다. "
            "설명·진단 결과와 되묻기 문장을 message에 담아 호출하면 message가 말풍선으로 출력되고 그 아래 선택 카드가 붙으며 턴이 끝난다."
        ),
        "input_schema": _schema(
            {
                "message": {"type": "string", "description": "말풍선에 출력할 안내·진단 요약과 질문 문장 (해요체 평문). 이 내용이 말풍선 본문이 되므로 진단·추천 요약이 있으면 여기에 함께 담아 보낸다."},
                "title": {"type": "string", "description": "카드 상단 제목 (예: '교체할 포지션 선택', '후보 선수 선택')"},
                "choices": {
                    "type": "array",
                    "description": "선택지 목록 (2~6개, '직접 입력/기타'는 화면이 자동 제공하므로 넣지 않는다)",
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string", "description": "선택지 주 제목 (짧고 명확하게, 예: 'ST · 호날두', '호나우두 (ICON TM +5)')"},
                            "desc": {"type": "string", "description": "한 줄 핵심 설명 (선택, 예: '급여 28 · 교체 시 급여 여유 확보')"},
                            "meta": {"type": "string", "description": "우측 짧은 수치·태그 (선택, 예: '142억', '급여 26')"},
                        },
                        "required": ["label"],
                    },
                },
                "multi": {"type": "boolean", "description": "false면 택 1(단일 선택, 기본), true면 복수 선택(여러 자리/조건을 함께 고를 때)"},
                "placeholder": {"type": "string", "description": "카드 하단 직접 입력 칸 안내 문구 (선택)"},
            },
            ["message", "title", "choices"],
        ),
    },
]


_SQUAD_ARGS = next(t for t in TOOLS if t["name"] == "recommend_squad")["input_schema"]
_PICKS = {
    "type": "array",
    "description": "고른 선수, 자리마다 하나 (선발 11명이면 11개)",
    "items": {
        "type": "object",
        "properties": {
            "role": {"type": "string", "description": "자리 (squad_candidates의 layout 역할, 예: ST, RAM, DM)"},
            "player": {"type": "string", "description": "선수 이름"},
            "season": {"type": "string", "description": "카드 시즌 (cards의 season, 예: '25 UCL'). 생략하면 가장 많이 쓰인 카드"},
            "grade": {"type": "integer", "description": "강화 단계. 생략하면 랭커들이 가장 많이 쓴 강화"},
            "owned": {"type": "boolean", "description": "사용자가 이미 가진 카드면 true (시세를 총액에서 뺀다)"},
        },
        "required": ["role", "player"],
    },
}
# 사용자의 바람을 옮기는 손잡이: recommend_squad만 (도구가 한 번에 최적 조합을 찾는다)
_KNOBS = {
    "exclude": {"type": "array", "items": {"type": "string"}, "description": "빼 달라는 선수 이름들 (예: ['벨링엄'])"},
    "owned": {"type": "array", "description": "사용자가 이미 가진 카드들. 그 카드로 고정하고 시세는 총액에서 뺀다",
              "items": {"type": "object", "required": ["player"], "properties": {
                  "player": {"type": "string"}, "season": {"type": "string", "description": "예: 'UC'"},
                  "grade": {"type": "integer", "description": "강화 (예: 10)"}}}},
    "min_grade": {"type": "integer", "description": "이 강화 이상 카드만 (예: 8). 랭커들이 덜 강화해 쓴 카드는 이 강화 시세로 센다"},
    "save": {"type": "array", "items": {"type": "string"}, "description": "최대한 싸게 채울 자리들 (예: ['GK']). 사용률보다 싼 카드 우선"},
    "invest": {"type": "array", "items": {"type": "string"}, "description": "돈(시세·강화)을 많이 쓸 자리들 (예: ['ST', 'RW', 'LW'], ['공격수']). "
               "급여가 아님 — 급여는 high_salary. "
               "예산이 없으면 기본 스쿼드 총액을 기준으로 돈을 이 자리로 옮긴다. 결과의 invest.changed가 바꾼 카드"},
    "min_total_salary": {"type": "integer", "description": "총 급여 하한 ('급여 꽉 채워' → 315 또는 max_total_salary와 같은 값, '급여 313 이상' → 313). "
                         "추천에서 생략하면 선발 11명의 급여를 상한 − 5까지 채우려고 한다. 추천 결과의 salary_floor에서 목표·달성 여부를 확인"},
    "high_salary": {"type": "array", "items": {"type": "string"}, "description": "급여가 높은 카드를 우선할 자리들 (예: ['GK']). 같은 자리에 prefer·save·invest와 함께 지정할 수 없음"},
    "min_salary": {"type": "array", "description": "자리별 카드 급여 하한 (예: [{'role': 'GK', 'min_salary': 25}]). 이 급여 이상인 카드만",
                   "items": {"type": "object", "required": ["role", "min_salary"], "properties": {
                       "role": {"type": "string"}, "min_salary": {"type": "integer"}}}},
    "min_weak_foot": {"type": "array", "description": "자리별 카드 약발 하한 (예: 양발 윙어 = [{'role': '윙어', 'min_weak_foot': 5}]). 이 약발 이상인 카드만. '양발'은 5. "
                      "결과 카드의 weak_foot이 약발",
                      "items": {"type": "object", "required": ["role", "min_weak_foot"], "properties": {
                          "role": {"type": "string"}, "min_weak_foot": {"type": "integer", "minimum": 1, "maximum": 5}}}},
    "prefer": {"type": "array", "description": "자리별로 원하는 능력치 (예: [{'role': 'ST', 'stat': '키'}]). 그 자리는 이 능력치가 높은 선수 우선. 결과 lineup의 preferred_stat이 그 능력치 값(1강 기준)",
               "items": {"type": "object", "required": ["role", "stat"], "properties": {"role": {"type": "string"}, "stat": {"type": "string"}}}},
    "trait_rules": {"type": "array", "description": "자리별 신규특성 조건들 (예: [{'roles': ['RAM', 'LAM', 'ST'], 'traits': ['라인 브레이커', '트릭스터']}, "
               "{'roles': ['CB'], 'traits': ['파이터']}]). roles를 빼면 모든 자리. 그 자리는 조건에 맞는 카드만 (여러 특성이면 그중 하나라도 달린 카드). "
               "'신특 있는'처럼 특성을 정하지 않았으면 traits ['아무'] — 하나라도 달린 카드 (특성을 다 나열하지 말 것)",
               "items": {"type": "object", "required": ["traits"], "properties": {
                   "roles": {"type": "array", "items": {"type": "string"}}, "traits": {"type": "array", "items": {"type": "string"}}}}},
    "spend": {"type": "boolean", "description": "예산(max_total_price, 안 주면 기본 스쿼드 총액)을 비슷한 금액대 랭커들이 자리마다 나누는 비율에 느슨하게 맞춰, 8강에서 시작해 덜 쓴 자리부터 강화를 올린다 "
              "(기본 true, 아끼라고 하면 false). 결과의 lowered·upgraded에 랭커가 주로 쓰는 강화와 달라진 카드"},
    "raise_to": {"type": "array", "items": {"type": "string"},
                 "description": "앞 결과의 budget.raise_options에서 고른 카드의 raise_to 값 그대로. 그 스쿼드에서 그 자리만 이 카드로 바꾸고 남은 돈을 이어서 쓴다"},
}  # fmt: skip
_HARD_SQUAD_ARGS = {k: _KNOBS[k] for k in ("exclude", "owned", "min_grade", "min_salary", "min_weak_foot", "min_total_salary", "trait_rules")}
for _tool in TOOLS:
    if _tool["name"] == "recommend_squad":
        _tool["input_schema"] = {**_SQUAD_ARGS, "properties": {**_SQUAD_ARGS["properties"], **_KNOBS}}
    if _tool["name"] == "squad_candidates":
        _tool["input_schema"] = {**_SQUAD_ARGS, "properties": {**_SQUAD_ARGS["properties"], "roles": {
            "type": "array", "items": {"type": "string"}, "description": "후보를 볼 자리만 (예: ['GK'], ['ST', 'RW']). 생략하면 모든 자리"},
            **_HARD_SQUAD_ARGS}}
    elif _tool["name"] == "check_squad":
        _tool["input_schema"] = {**_SQUAD_ARGS, "properties": {"picks": _PICKS, **_SQUAD_ARGS["properties"], **_HARD_SQUAD_ARGS},
                                 "required": ["picks"]}
    elif _tool["name"] == "diagnose_team":  # 블록의 선발을 그대로 picks로, 팀컬러 줄·포메이션을 조건으로
        _tool["input_schema"] = {**_SQUAD_ARGS, "properties": {"picks": _PICKS, **{k: _SQUAD_ARGS["properties"][k] for k in ("team_color", "formation")},
                                                               "free_salary": {"type": "integer", "description": "비워야 하는 급여 (예: '급여 1을 비워야' = 1)"}},
                                 "required": ["picks"]}  # fmt: skip

# 랭킹 모드: 도구 인자 → DB의 mode. 감독모드 랭커 스쿼드는 공식경기와 같은 테이블에 mode = 'manager'로 쌓인다
MODES = {"official": "1vs1", "manager": "manager"}
MODE_LABELS = {"1vs1": "공식경기", "manager": "감독모드"}
MANAGER_RE = re.compile(r"감독\s*모드|(?<![가-힣])감모")
OFFICIAL_RE = re.compile(r"공식\s*경기|1\s*vs\s*1|1\s*on\s*1", re.I)
MODE_TOOLS = (
    "list_available_data", "list_formations", "recommend_players", "recommend_squad", "squad_candidates", "check_squad",
    "diagnose_team", "compare_players", "get_player_detail", "get_meta_trends", "get_ranker_squad", "search_rankers", "get_ranker_profile",
    "query_squads", "query_rankers", "get_formation_overview", "get_team_color_overview", "get_daily_chart",
)  # fmt: skip
_MODE_ARG = {"type": "string", "enum": list(MODES),
             "description": "감독모드 질문이면 반드시 manager (기본 official = 공식경기)"}  # fmt: skip
for _tool in TOOLS:
    if _tool["name"] in MODE_TOOLS:
        _tool["input_schema"] = {**_tool["input_schema"], "properties": {**_tool["input_schema"]["properties"], "mode": _MODE_ARG}}


_CTX_LINE_PREFIXES = (
    "[현재 화면:",
    "[콕 집은 통계:",
    "[기준 팀(고정):",
    "[열 수 있는 스쿼드]",
    "[직전 답의 스쿼드:",
    "[되돌릴 스쿼드:",
    "[현재 스쿼드메이커 상태:",
)


def _strip_injected_context(question: str) -> str:
    """Drop server-injected UI/session context lines before intent/mode detection."""
    return "\n".join(line for line in question.splitlines() if not line.lstrip().startswith(_CTX_LINE_PREFIXES))


def question_mode(question: str) -> str | None:
    """'manager' when the question is solely about 감독모드 (the model's mode argument is then forced), else None."""
    clean = _strip_injected_context(question)
    return "manager" if MANAGER_RE.search(clean) and not OFFICIAL_RE.search(clean) else None


JUDGE_TOOLS = ("squad_candidates", "check_squad")  # 큰 모델: 도구의 초안을 사용자 요청에 맞게 고친다
WEB_ONLY_TOOLS = ("show_squad", "compare_players", "get_current_view", "control_panel")
SQUAD_MAKER_ONLY_TOOLS = frozenset({"edit_squad_maker", "get_previous_squad_context", "show_team_import", "show_choice_card"})
SQUAD_MAKER_LINEUP_TOOLS = {"recommend_squad", "check_squad", "get_ranker_squad"}
SQUAD_MAKER_TOOLS = frozenset({
    "edit_squad_maker",
    "get_previous_squad_context",
    "show_team_import",
    "show_choice_card",
    "recommend_squad",
    "recommend_players",
    "diagnose_team",
    "get_card_reviews",
    "query_squads",
    "get_formation_overview",
    "get_team_color_overview",
    "get_player_detail",
    "search_players",
    "get_team_color_info",
    "get_ranker_squad",
    "resolve_terms",
    "get_site_guide",
})


def tools_for(judge: bool, *, squad_panel: bool = False, squad_maker: bool = False) -> list[dict[str, Any]]:
    """Tools a model gets: judging models also get the tools to change the recommend_squad draft and check it."""
    if squad_maker:
        scoped = []
        for tool in TOOLS:
            if tool["name"] not in SQUAD_MAKER_TOOLS:
                continue
            if tool["name"] in SQUAD_MAKER_LINEUP_TOOLS:
                schema = tool["input_schema"]
                properties = {**schema["properties"], "apply_to_canvas": {
                    "type": "boolean",
                    "description": "조회·추천은 false(기본). 사용자가 이 라인업을 실제로 구성하거나 불러오라고 한 경우만 true.",
                }}
                if tool["name"] == "recommend_squad":
                    properties["formation"] = {
                        "type": "string",
                        "description": "포메이션 (예: 4-2-3-1). 사용자가 말하지 않았으면 생략 = 캔버스의 현재 포메이션 그대로",
                    }
                    properties["keep_gaps"] = {
                        "type": "boolean",
                        "description": "사용자가 빈자리가 있어도 이 포메이션 그대로 쓰겠다거나 빈자리를 채워 달라고 직접 말했을 때만 true. 빈자리를 비운 채 캔버스에 올린다",
                    }
                tool = {**tool, "input_schema": {**schema, "properties": properties}}
            elif tool["name"] == "recommend_players":
                schema = tool["input_schema"]
                properties = {**schema["properties"], "replace_slot": {
                    "type": "string",
                    "description": "캔버스에서 바꿀 카드의 자리(예: 'ST', 'LCB') 또는 인덱스. 넣으면 지금 스쿼드 금액대에 맞는 카드·강화만 오고, "
                                   "이미 선발인 선수는 빠진다. 사용자가 금액을 말하지 않았으면 max_price는 넣지 않는다",
                }, "price_change": {
                    "type": "string", "enum": ["similar", "upgrade", "cheaper"],
                    "description": "replace_slot과 함께. similar(기본): 비슷한 금액대. upgrade: 업그레이드·더 좋은 카드·돈을 더 써도 될 때. cheaper: 더 싸게·돈을 남기려 할 때",
                }}
                # 예산 계산은 replace_slot이 대신하므로 급여만 남긴다
                text = tool["description"].replace("한 자리 업그레이드는 max_price=남은 예산+나갈 카드 시세, max_salary=", "한 자리 교체는 replace_slot, max_salary=")
                tool = {**tool, "description": text, "input_schema": {**schema, "properties": properties}}
            scoped.append(tool)
        return scoped
    return [
        t
        for t in TOOLS
        if t["name"] not in SQUAD_MAKER_ONLY_TOOLS
        and (judge or t["name"] not in JUDGE_TOOLS)
        and (squad_panel or t["name"] not in WEB_ONLY_TOOLS)
    ]


class ToolError(Exception):
    """Invalid tool input; returned to the model as an error result."""


_CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
_JUNG = ["ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅗㅏ", "ㅗㅐ", "ㅗㅣ", "ㅛ", "ㅜ", "ㅜㅓ", "ㅜㅔ", "ㅜㅣ", "ㅠ", "ㅡ", "ㅡㅣ", "ㅣ"]
_JONG = ["", "ㄱ", "ㄲ", "ㄱㅅ", "ㄴ", "ㄴㅈ", "ㄴㅎ", "ㄷ", "ㄹ", "ㄹㄱ", "ㄹㅁ", "ㄹㅂ", "ㄹㅅ", "ㄹㅌ", "ㄹㅍ", "ㄹㅎ", "ㅁ", "ㅂ", "ㅂㅅ",
         "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"]


def _jamo(text: str) -> str:
    """Hangul split into letters, compound vowels too ('워' → ㅇㅜㅓ), so '베켄바우어' and '베켄바워' are one letter apart."""
    out = []
    for ch in text:
        code = ord(ch) - 0xAC00
        out.append(_CHO[code // 588] + _JUNG[code % 588 // 28] + _JONG[code % 28] if 0 <= code < 11172 else ch.casefold())
    return "".join(out)


def _typo_close(typed: str, name: str) -> bool:
    """`typed` is a small typo of `name` (spaces ignored): at most one Hangul letter off, two for 4+ syllables
    ('손흥미' ~ '손흥민', '룸바르디이' ~ '롬바르디아'), but not the same text."""
    a, b = "".join(typed.split()), "".join(name.split())
    if a == b:
        return False
    limit = 2 if len(a) >= 4 else 1
    x, y = _jamo(a), _jamo(b)
    if abs(len(x) - len(y)) > limit:
        return False
    row = list(range(len(y) + 1))
    for i, cx in enumerate(x, 1):
        prev, row[0] = row[0], i
        for j, cy in enumerate(y, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (cx != cy))
        if min(row) > limit:
            return False
    return row[-1] <= limit


@lru_cache(maxsize=4096)
def _club_keys(clubs: str) -> tuple[str, ...]:
    # Keyed by the stored JSON so refreshed card details are read immediately.
    return tuple("".join((c["club"] or "").split()).casefold() for c in json.loads(clubs))


CONTROLLER_NAMES = {"gamepad": "패드", "keyboard": "키보드"}
_CONTROLLER_ALIASES = {"gamepad": "gamepad", "pad": "gamepad", "패드": "gamepad", "keyboard": "keyboard", "키보드": "keyboard"}


def _controller(value: str | None) -> str | None:
    if not value:
        return None
    found = _CONTROLLER_ALIASES.get(str(value).strip().lower())
    if found is None:
        raise ToolError(f"controller는 gamepad(패드) 또는 keyboard(키보드): {value}")
    return found


def _controller_note(known: int, total: int | None, unit: str) -> str:
    """컨트롤러는 랭커마다 기준 경기 1경기 값이고, 저장 전에 받은 경기는 모른다 — 답에 함께 알린다."""
    count = "명" if unit == "랭커" else "개"
    base = f"컨트롤러는 랭커마다 기준 경기 1경기의 값(그날 다른 기기를 썼을 수 있음). 범위 안 {unit} 중 컨트롤러를 아는 {unit} {known}{count}"
    if total:
        base += f" ({known / total:.0%})"
    return base + " — 모르는 것은 unknown이거나 빠짐. 비율을 말할 때 이 범위를 함께 알린다"


def _parse_squad_value(value: int | str | None, name: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool):
        raise ToolError(f"{name}은 금액('30억') 또는 BP 정수로 지정하세요")
    if isinstance(value, (int, float)):
        v = int(value)
        if v < 0:
            raise ToolError(f"{name}은 0 이상이어야 합니다")
        return v
    text = str(value).strip()
    if not text:
        return None
    try:
        parsed = parse_bp(text)
    except ValueError:
        raise ToolError(f"알 수 없는 금액 형식({name}): {value} (예: '30억', '100억')") from None
    if parsed < 0:
        raise ToolError(f"{name}은 0 이상이어야 합니다")
    return parsed


def _parse_squad_value_range(squad_value_min: int | str | None, squad_value_max: int | str | None) -> tuple[int | None, int | None]:
    sv_min = _parse_squad_value(squad_value_min, "squad_value_min")
    sv_max = _parse_squad_value(squad_value_max, "squad_value_max")
    if sv_min is not None and sv_max is not None and sv_min >= sv_max:
        raise ToolError("squad_value_min은 squad_value_max보다 작아야 합니다")
    return sv_min, sv_max


def _squad_value_label(sv_min: int | None, sv_max: int | None) -> str | None:
    if sv_min is None and sv_max is None:
        return None
    for _, label, lo, hi in SQUAD_VALUE_BANDS:
        if lo == sv_min and hi == sv_max:
            return label
    if sv_min is not None and sv_max is not None:
        return f"구단가치 {format_bp(sv_min)} 이상 {format_bp(sv_max)} 미만"
    if sv_min is not None:
        return f"구단가치 {format_bp(sv_min)} 이상"
    return f"구단가치 {format_bp(sv_max)} 미만"


def _cached_tool(fn):
    """Ensure a direct or dispatcher Toolbox call checks PRAGMA data_version at most once."""

    @wraps(fn)
    def wrapper(self, *args, **kwargs):
        with self._cached_call():
            return fn(self, *args, **kwargs)

    return wrapper


class Toolbox:
    def __init__(
        self,
        conn: sqlite3.Connection,
        catalog: TeamColorCatalog | None = None,
        *,
        min_sample: int = FORMATION_MIN_SAMPLE,
        team_color_info: list[dict[str, Any]] | None = None,
        shop_catalog_path: Path | None = None,
        shop_prob_path: Path | None = None,
    ):
        self.conn = conn
        self.shop_catalog_path = Path(shop_catalog_path) if shop_catalog_path is not None else None
        self.shop_prob_path = Path(shop_prob_path) if shop_prob_path is not None else None
        self._local = threading.local()  # 도구 호출 하나의 랭킹 모드 (웹은 Toolbox 하나를 여러 스레드가 나눠 쓴다)
        self._matchups_cache: dict[int, tuple[tuple[Any, ...], dict[str, dict[str, Any]]]] = {}
        self._latest_usage_cache: dict[str, tuple[tuple[Any, ...], list[tuple[int, str]]]] = {}
        self._cache_ver: tuple[int, int] | None = None
        self._role_slots_cache: dict[tuple[str, str], tuple[dict[str, int], int]] = {}
        self._tc_cards_cache: dict[int, Callable[[int], bool] | None] = {}
        self._card_salary_cache: dict[int, int | None] = {}
        self._card_ovr_cache: dict[int, int | None] = {}
        self._card_traits_cache: dict[int, list[str] | None] = {}
        self._card_weak_foot_cache: dict[int, int | None] = {}
        self._card_positions_cache: dict[int, dict[str, int] | None] = {}
        self._position_ovrs_cache: dict[int, dict[str, int]] = {}
        self._price_cache: dict[tuple[int, int], dict[str, Any] | None] = {}
        self._price_loaded_spids: set[int] = set()
        self._season_names_cache: dict[int, str | None] | None = None
        self.min_sample = min_sample  # 이보다 표본이 적으면 팀컬러 전체 포메이션으로 폴백
        self.rng = random.Random()  # 팀컬러·포메이션을 말하지 않은 스쿼드: 사용률 비례로 뽑는다 (테스트는 시드를 고정)
        self.conn.row_factory = sqlite3.Row
        try:
            UsageStore(conn)
            ensure_market_schema(self.conn)  # 시세 미수집이어도 조인이 되도록
            self.conn.executescript(DAILY_CHART_SCHEMA)
            ensure_ranker_stats_schema(conn)
        except sqlite3.OperationalError:  # web 읽기 전용 연결이면 이미 생성돼 있음
            pass
        self.catalog = catalog or TeamColorCatalog.load()
        self.team_color_info = teamcolor_info.load() if team_color_info is None else team_color_info
        self._handlers: dict[str, Callable[..., dict[str, Any]]] = {
            "search_players": self.search_players,
            "resolve_terms": self.resolve_terms,
            "list_available_data": self.list_available_data,
            "list_formations": self.list_formations,
            "recommend_players": self.recommend_players,
            "recommend_squad": self.recommend_squad,
            "squad_candidates": self.squad_candidates,
            "check_squad": self.check_squad,
            "diagnose_team": self.diagnose_team,
            "get_player_detail": self.get_player_detail,
            "analyze_playstyle": self.analyze_playstyle,
            "get_meta_trends": self.get_meta_trends,
            "get_ranker_squad": self.get_ranker_squad,
            "search_rankers": self.search_rankers,
            "get_ranker_profile": self.get_ranker_profile,
            "query_squads": self.query_squads,
            "query_rankers": self.query_rankers,
            "get_formation_overview": self.get_formation_overview,
            "get_team_color_overview": self.get_team_color_overview,
            "get_team_color_info": self.get_team_color_info,
            "get_official_info": self.get_official_info,
            "get_site_guide": self.get_site_guide,
            "get_shop_efficiency": self.get_shop_efficiency,
            "get_card_reviews": self.get_card_reviews,
            "get_daily_chart": self.get_daily_chart,
        }

    @property
    def mode(self) -> str:
        """Ranking mode of the tool call running on this thread ('1vs1' unless the call asked for manager)."""
        return getattr(self._local, "mode", "1vs1")

    def run(self, name: str, tool_input: dict[str, Any], *, detail_db_lock=nullcontext) -> tuple[str, bool]:
        """Execute a tool call → (JSON text, is_error)."""
        handler = self._handlers.get(name)
        if handler is None:
            return json.dumps({"error": f"unknown tool {name}"}, ensure_ascii=False), True
        mode_keys = [k for k in tool_input if _arg_name(k, ("mode",)) == "mode"]
        mode = next((tool_input[k] for k in mode_keys), None) if name in MODE_TOOLS else None
        if mode is not None and mode not in MODES:
            return json.dumps({"error": f"mode는 official(공식경기) 또는 manager(감독모드): {mode}"}, ensure_ascii=False), True
        tool_input = {k: v for k, v in tool_input.items() if k not in mode_keys}
        self._local.mode = MODES[mode or "official"]
        try:
            content, is_error = self._run(name, handler, tool_input, detail_db_lock)
        finally:
            self._local.mode = "1vs1"
        if mode == "manager" and not is_error:  # 모델이 어느 모드 데이터인지 답에 밝히도록
            result = json.loads(content)
            if isinstance(result, dict):
                content = json.dumps({"mode": MODE_LABELS["manager"], **result}, ensure_ascii=False)
        return content, is_error

    def _run(self, name: str, handler: Callable[..., dict[str, Any]], tool_input: dict[str, Any], detail_db_lock) -> tuple[str, bool]:
        # 모델이 인자 이름에 표기 찌꺼기를 붙여 보낼 때가 있다 ("top_n`", "team_color」 string=", "Role") → 이름 부분만
        known = player_search.PROPERTIES if name == "search_players" else inspect.signature(handler).parameters
        aliases = {"roles": "role"} if name in ("recommend_players", "query_squads", "resolve_terms") else {}
        if name == "get_player_detail":
            aliases.update(player="name", field="fields")
        if name == "recommend_players":
            aliases.update(limit="top_n", sort_by="sort")
        aliases.update({k.removesuffix("_bp"): k for k in known if k.endswith("_bp")})
        if name in ("recommend_squad", "squad_candidates", "check_squad"):
            aliases["traits"] = "trait_rules"
        accepted = set(known) | aliases.keys()
        normalized = {_arg_name(k, accepted): v for k, v in tool_input.items()}
        tool_input = {aliases.get(k, k): v for k, v in normalized.items()}
        if name in ("check_squad", "squad_candidates"):  # callers may reuse the recommendation arguments
            tool_input = {k: v for k, v in tool_input.items() if k not in ("spend", "prefer", "high_salary", "save", "invest", "raise_to")}
        try:
            for k, v in tool_input.items():  # 금액은 '20억'처럼 받아 도구가 바꾼다 (모델이 0을 하나 더 붙이던 실수: 20억 → 200억)
                if k.endswith("_bp") and isinstance(v, str):
                    tool_input[k] = parse_bp(v.replace("천만", "000만").replace("천", "000"))
            if name == "get_player_detail":
                result = self._get_detail(detail_db_lock, **tool_input)
            elif runs_without_db(name, tool_input):  # 캐시 버전 확인도 DB 연결을 쓴다 (동시 사용 시 'NoneType' object is not subscriptable)
                result = handler(**tool_input)
            else:
                with self._cached_call():
                    result = handler(**tool_input)
            return json.dumps(result, ensure_ascii=False), False
        except (ToolError, TypeError, ValueError) as exc:  # 잘못된 인자·조합 → 모델이 고쳐 다시 부른다
            if isinstance(exc, TypeError):  # 인자 오류와 코드 버그('NoneType' object is not subscriptable)가 섞이므로 추적용으로 남긴다
                log.warning("tool %s(%s) TypeError", name, tool_input, exc_info=True)
            return json.dumps({"error": str(exc)}, ensure_ascii=False), True
        except Exception as exc:  # 예상 못 한 오류(DB 등): 답 전체를 실패시키지 않고 도구 오류로 돌려준다
            log.exception("tool %s(%s) failed", name, tool_input)
            error = f"도구 실행 중 오류({type(exc).__name__}) — 조건을 바꿔 다시 부르거나 이 도구 없이 답할 것"
            return json.dumps({"error": error}, ensure_ascii=False), True

    def get_card_reviews(self, player, season):
        try:
            card, note = _season_card(player, season)
            if card is None:
                return {"note": note}
            out = {"card": f"{card.season_code} {card.name}", **player_search.inven_reviews(card.spid)}
        except (httpx.HTTPError, ET.ParseError, ValueError) as exc:
            return {"note": f"후기 조회 실패: {exc}"}
        if note:
            out["note"] = note
        if not out["reviews"]:
            out["note"] = "이 카드 페이지에 후기 댓글이 없음"
        return out

    def get_official_info(self, category, query="", limit=5, active_only=False, position=None):
        if category == "훈련코치·특성":
            try:
                return official.coach_traits(position)
            except httpx.HTTPError as exc:
                return {"note": f"데이터센터 조회 실패: {exc}"}
        return official.lookup(self.conn, category, query, limit, active_only)

    def get_site_guide(self, topic: str = "", query: str = "") -> dict[str, Any]:
        return lookup_site_guide(topic=topic, query=query)

    def get_shop_efficiency(
        self,
        category: str = "fc",
        budget: int | None = None,
        style: str = "expected",
        risk: str | None = None,
        query: str | None = None,
    ) -> dict[str, Any]:
        if category not in SHOP_CATEGORIES:
            raise ToolError(f"category는 {', '.join(SHOP_CATEGORIES)} 중 하나여야 합니다: {category}")
        if style not in SHOP_RECOMMEND_STYLES:
            raise ToolError(f"style은 {', '.join(SHOP_RECOMMEND_STYLES)} 중 하나여야 합니다: {style}")
        if risk is not None and risk not in ("stable", "balanced", "gamble"):
            raise ToolError(f"risk는 stable, balanced, gamble 중 하나여야 합니다: {risk}")
        metric = {"stable": "bottom10", "gamble": "top10"}.get(style, "expected")
        res = query_shop_efficiency(
            self.conn,
            category=category,
            metric=metric,
            per_currency=True,
            q=query,
            catalog_path=self.shop_catalog_path,
            prob_path=self.shop_prob_path,
        )
        keep_fields = (
            "id", "name", "price", "currency", "limit", "max_purchases", "coverage",
            "risk", "risk_label", "floor_ratio",
            "expected_bp", "median_bp", "bottom10_bp", "top10_bp",
            "expected", "median", "bottom10", "top10",
            "score",
        )
        include_components = bool(query and query.strip())
        products = []
        for p in res.get("products") or []:
            if risk is not None and p.get("risk") != risk:
                continue
            item = {k: p[k] for k in keep_fields if k in p}
            if include_components and p.get("components"):
                item["components"] = [
                    {ck: cv[ck] for ck in ("name", "qty", "status", "total_expected_bp", "total_expected") if ck in cv}
                    for cv in p["components"]
                ]
            products.append(item)

        out: dict[str, Any] = {
            "category": category,
            "style": style,
            "risk_filter": risk,
            "status": res.get("status"),
            "updated_at": res.get("updated_at"),
            "prob_updated_at": res.get("prob_updated_at"),
            "exact_count": res.get("exact_count", 0),
            "partial_count": res.get("partial_count", 0),
            "pending_count": res.get("pending_count", 0),
            "non_bp_count": res.get("non_bp_count", 0),
            "products": products,
        }
        if res.get("note"):
            out["note"] = res["note"]
        if budget is not None:
            budget_i = int(budget)
            if budget_i < 1:
                raise ToolError("budget은 1 이상의 정수여야 합니다")
            rec = recommend_shop_packages(
                self.conn,
                budget_i,
                category=category,
                style=style,
                catalog_path=self.shop_catalog_path,
                prob_path=self.shop_prob_path,
            )
            # 화면과 같은 효율 점수(score)만 넘긴다. 1 FC당 BP(*_eff)는 뺀다
            for row in (rec, *(rec.get("picks") or []), *(rec.get("alternatives") or [])):
                for key in [k for k in row if k.endswith("_eff")]:
                    del row[key]
            out["recommendation"] = rec
        return out

    # --- helpers -----------------------------------------------------------

    def search_players(self, **args):
        for key in ("team_color", "club"):
            if key in args:
                value = args[key]
                args[key] = TEAM_COLOR_ALIASES.get("".join(str(value).split()).casefold(), value)
        return player_search.search_players(**args)

    def _season_named(self, text: str) -> tuple[str, Any] | None:
        """"26FSL 단일" → ("26FSL", its 시즌 단일 team color or None: 팀컬러 목록을 갱신하기 전의 새 시즌)."""
        code = "".join(re.sub(r"\s*(?:단일\s*(?:팀)?|팀)$", "", text.strip()).split()).casefold()
        for (cls,) in self.conn.execute("SELECT class_name FROM meta_season"):
            short = cls.partition(" (")[0]
            if "".join(short.split()).casefold() == code:
                return short, self._season_color(cls)
        return None

    def _season_color(self, class_name: str):
        """"WS (Winning Streak)" → its 시즌 단일 team color."""
        code, _, long_name = class_name.partition(" (")
        return next((t for t in self.catalog.entries if t.category == "special" and season_matches(t.name, code, long_name.rstrip(")"))), None)

    def _lookup_team_color(self, value: str | int):
        """Name / id / alias → TeamColor. "대한민국"처럼 클럽·국가에 같은 이름이 있으면
        "(국가)"·"(클럽)" 표기를 따르고, 없으면 실제로 집계된 데이터가 있는 쪽을 고른다."""
        if isinstance(value, int) or str(value).strip().isdigit():
            return self.catalog.resolve(value)
        text = str(value).strip()
        text = re.sub(r"^\d(?:-?\d){2,4}\s*(?=\D)", "", text)  # "4141룸바르디이": 붙여 쓴 포메이션은 떼어낸다 ("25 UCL"은 두 자리라 그대로)
        category = None
        if m := re.fullmatch(r"(.+?)\s*\((클럽|국가|특수)\)", text):
            text, category = m.group(1), CATEGORY_CODES[m.group(2)]
        candidates = self.catalog.find(text)
        if not candidates:
            alias = TEAM_COLOR_ALIASES.get("".join(text.split()).casefold())
            candidates = self.catalog.find(alias) if alias else []
        if not candidates:  # 시즌 약칭 → 시즌 단일 팀컬러 ("WS" → "WS (Winning Streak)" → Winning Streak)
            if season := self._season_named(text):
                return season[1]  # 아직 목록에 없으면 None: 비슷한 이름의 다른 시즌으로 바꾸지 않는다
        if not candidates:
            # "롬바르디아" → "롬바르디아 FC": 이름 일부가 한 팀컬러 이름에만 들어 있으면 그 팀컬러
            key = "".join(text.split()).casefold()
            partial = {t.name for t in self.catalog.entries if len(key) >= 2 and key in "".join(t.name.split()).casefold()}
            if len(partial) == 1:
                candidates = self.catalog.find(partial.pop())
        if not candidates:  # 오타 ("챌시" → 첼시, "룸바르디이" → 롬바르디아 FC): 이름이나 그 한 단어가 비슷한 팀컬러가 하나뿐이면
            near = {t.name for t in self.catalog.entries if len("".join(text.split())) >= 2
                    and any(_typo_close(text, w) for w in [t.name, *t.name.split()])}  # fmt: skip
            if len(near) == 1:
                candidates = self.catalog.find(near.pop())
        if category:
            candidates = [t for t in candidates if t.category == category] or candidates
        if len(candidates) > 1:
            squads = {
                tc_id: n
                for tc_id, n in self.conn.execute(
                    f"SELECT team_color_id, MAX(squads) FROM usage_sample WHERE mode = ? AND team_color_id IN"
                    f" ({','.join('?' * len(candidates))}) GROUP BY team_color_id",
                    [self.mode, *(t.id for t in candidates)],
                )
            }
            with_data = [t for t in candidates if squads.get(t.id)]
            if with_data:
                return max(with_data, key=lambda t: squads[t.id])
        return candidates[0] if candidates else None

    def _team_color_candidates(self, value: str) -> list[str]:
        key = "".join(value.split())
        found = [t for t in self.catalog.entries if key and key in "".join(t.name.split())]
        return [f"{t.name}({t.id}, {t.category})" for t in found[:8]]

    def _team_color(self, value: str | int | None):
        if value is None or str(value).strip() == "":
            raise ToolError("team_color가 필요합니다")
        tc = self._lookup_team_color(value)
        if tc is None and (season := self._season_named(str(value))):
            raise ToolError(f"{season[0]}은(는) 아직 팀컬러 목록에 없는 새 시즌이라 단일 스쿼드로 짤 수 없음. 다른 시즌으로 바꾸지 말고 그대로 알릴 것")
        if tc is None:
            hint = self._team_color_candidates(str(value))
            raise ToolError(
                f"알 수 없는 팀컬러: {value}" + (f". 후보: {', '.join(hint)}" if hint else "")
                + ". 사용자가 말하지 않은 팀컬러면 team_color를 생략(상위 랭커 전체). 사용자가 말한 팀컬러면 생략하거나"
                " 다른 팀컬러로 바꿔 답하지 말고 어느 팀컬러인지 사용자에게 되물을 것"
                + (" (후보를 제시)" if hint else "")
            )
        return tc

    def _scope(self, value: str | int | None) -> tuple[int, str]:  # noqa: D401
        """(team_color_id, 표시 이름). 비어 있거나 '전체 랭커'(list_available_data가 쓰는 이름) 등이면 상위 랭커 전체(0)."""
        if value is None or "".join(str(value).split()).casefold() in ALL_RANKER_WORDS:
            return ALL_RANKERS, "전체 랭커"
        tc = self._team_color(value)
        return tc.id, self._scope_name(tc.id)

    @contextmanager
    def _cached_call(self):
        already = getattr(self._local, "cache_synced", False)
        if not already:
            self._sync_caches()
            self._local.cache_synced = True
        try:
            yield
        finally:
            if not already:
                self._local.cache_synced = False

    def _db_version(self) -> tuple[int, int]:
        return (self.conn.total_changes, self.conn.execute("PRAGMA data_version").fetchone()[0])

    def _sync_caches(self) -> tuple[int, int]:
        if getattr(self._local, "cache_synced", False) and self._cache_ver is not None:
            return self._cache_ver
        ver = self._db_version()
        if self._cache_ver != ver:
            self._cache_ver = ver
            self._latest_usage_cache.clear()
            self._role_slots_cache.clear()
            self._tc_cards_cache.clear()
            self._card_salary_cache.clear()
            self._card_ovr_cache.clear()
            self._card_traits_cache.clear()
            self._card_weak_foot_cache.clear()
            self._card_positions_cache.clear()
            self._position_ovrs_cache.clear()
            self._price_cache.clear()
            self._price_loaded_spids.clear()
            self._season_names_cache = None
            if hasattr(self, "_season_imgs"):
                delattr(self, "_season_imgs")
            if hasattr(self, "_season_keys"):
                delattr(self, "_season_keys")
        return ver

    def _season_names(self) -> dict[int, str | None]:
        self._sync_caches()
        if self._season_names_cache is None:
            try:
                self._season_names_cache = dict(self.conn.execute("SELECT season_id, class_name FROM meta_season"))
            except sqlite3.OperationalError:
                self._season_names_cache = {}
        return self._season_names_cache

    def _role_slots(self, formation: str) -> tuple[dict[str, int], int]:
        self._sync_caches()
        key = (formation, self.mode)
        if key not in self._role_slots_cache:
            if len(self._role_slots_cache) >= 64:
                self._role_slots_cache.pop(next(iter(self._role_slots_cache)))
            self._role_slots_cache[key] = role_slots(self.conn, formation, self.mode)
        return self._role_slots_cache[key]

    def _prefetch_cards(self, sp_ids: Iterable[int], *, with_prices: bool = True) -> None:
        uniq = sorted({int(sp) for sp in sp_ids if sp is not None})
        if not uniq:
            return
        self._sync_caches()
        if len(self._card_salary_cache) + len(uniq) > 10_000:
            self._card_salary_cache.clear()
            self._card_ovr_cache.clear()
            self._card_traits_cache.clear()
            self._card_weak_foot_cache.clear()
            self._card_positions_cache.clear()
            self._position_ovrs_cache.clear()
        if len(self._price_cache) > 20_000 or len(self._price_loaded_spids) + len(uniq) > 10_000:
            self._price_cache.clear()
            self._price_loaded_spids.clear()

        missing_card = [sp for sp in uniq if sp not in self._card_salary_cache]
        for i in range(0, len(missing_card), 500):
            chunk = missing_card[i : i + 500]
            for sp in chunk:
                self._card_salary_cache[sp] = None
                self._card_ovr_cache[sp] = None
            marks = ",".join("?" * len(chunk))
            try:
                for sp, sal, ovr in self.conn.execute(f"SELECT spid, salary, ovr FROM card WHERE spid IN ({marks})", chunk):
                    self._card_salary_cache[sp] = sal
                    self._card_ovr_cache[sp] = ovr
            except sqlite3.OperationalError:
                pass

        missing_detail = [sp for sp in uniq if sp not in self._card_traits_cache]
        for i in range(0, len(missing_detail), 500):
            chunk = missing_detail[i : i + 500]
            for sp in chunk:
                self._card_traits_cache[sp] = None
                self._card_weak_foot_cache[sp] = None
                self._card_positions_cache[sp] = None
                self._position_ovrs_cache[sp] = {}
            marks = ",".join("?" * len(chunk))
            try:
                for sp, traits_raw, pos_raw, stats_raw, left, right in self.conn.execute(
                    f"SELECT spid, traits, positions, stats, left_foot, right_foot FROM card_detail WHERE spid IN ({marks})", chunk
                ):
                    self._card_weak_foot_cache[sp] = min(left, right) if left and right else None
                    self._card_traits_cache[sp] = [t for t in json.loads(traits_raw) if t in NEW_TRAITS]
                    self._card_positions_cache[sp] = json.loads(pos_raw) if pos_raw else {}
                    self._position_ovrs_cache[sp] = position_ovrs(json.loads(stats_raw or "{}"))
            except sqlite3.OperationalError:
                pass

        if with_prices:
            missing_price = [sp for sp in uniq if sp not in self._price_loaded_spids]
            for i in range(0, len(missing_price), 500):
                chunk = missing_price[i : i + 500]
                self._price_loaded_spids.update(chunk)
                marks = ",".join("?" * len(chunk))
                try:
                    for sp, grade, price, fetched_at in self.conn.execute(
                        f"SELECT spid, grade, price, fetched_at FROM card_price_latest WHERE spid IN ({marks}) AND price IS NOT NULL",
                        chunk,
                    ):
                        self._price_cache[(sp, grade)] = {
                            "grade": grade, "price_bp": price, "price": format_bp(price), "fetched_at": fetched_at
                        }
                except sqlite3.OperationalError:
                    pass

    def _team_color_cards(self, tc: TeamColor) -> Callable[[int], bool] | None:
        """sp_id → belongs to the team color: club = club history (loans count), nation = nationality (card details),
        special = its season(s) (e.g. "Winning Streak" = WS). Cards without details count as outside."""
        self._sync_caches()
        if tc.id in self._tc_cards_cache:
            return self._tc_cards_cache[tc.id]
        key = lambda t: "".join((t or "").split()).casefold()  # noqa: E731
        want = key(tc.name)
        if tc.category == "special":
            seasons = set()
            for season_id, cls in self.conn.execute("SELECT season_id, class_name FROM meta_season"):
                code, _, long = cls.partition(" (")  # "WS (Winning Streak)", "19 TOTY (19 Team Of The Year)"
                if season_matches(tc.name, code, long.rstrip(")")):
                    seasons.add(season_id)
            fn: Callable[[int], bool] = lambda sp_id, _seasons=frozenset(seasons): sp_id // 1_000_000 in _seasons
        elif tc.category == "club":
            ok = {spid for spid, clubs in self.conn.execute("SELECT spid, clubs FROM card_detail")
                  if want in _club_keys(clubs)}  # fmt: skip
            fn = ok.__contains__
        else:
            try:
                ok = {spid for spid, nation in self.conn.execute("SELECT spid, nation FROM card_detail") if key(nation) == want}
            except sqlite3.OperationalError:  # 국적 칸이 생기기 전의 DB
                ok = set()
            fn = ok.__contains__
        if len(self._tc_cards_cache) >= 64:
            self._tc_cards_cache.pop(next(iter(self._tc_cards_cache)))
        self._tc_cards_cache[tc.id] = fn
        return fn

    def _special_need(self, name: str) -> int:
        """Players needed for a special (시즌 단일) team color's top level, from the official stages."""
        entry = next((e for e in self.team_color_info if e["type"] == "special" and e["name"] == name), None)
        if not entry or not entry.get("levels"):
            raise ToolError(f"{name} 시즌 팀컬러의 공식 발동 인원을 확인할 수 없습니다")
        return highest_stage_players(entry)

    def _chemistry(self, name: str) -> dict[str, Any]:
        """관계(케미) 팀컬러 이름 → 수집한 정보 (이름이 정확히 같거나, 한 팀컬러 이름에만 들어 있으면)."""
        key = lambda t: "".join(t.split()).casefold()  # noqa: E731
        relation = [e for e in self.team_color_info if e["type"] == "relation"]
        if not relation:
            raise ToolError("관계(케미) 팀컬러 정보를 아직 수집하지 않음 — chemistry 없이 다시 호출")
        want = key(name)
        hits = [e for e in relation if key(e["name"]) == want] or [e for e in relation if want in key(e["name"])]
        if not hits and (m := re.fullmatch(r"(현역|최신|\d{2}-(\d{2})|\d{2}(\d{2}))\s*(.+)", name.strip())):
            # 클럽 케미는 '25-26 레알 마드리드', 국가 케미는 '2026 프랑스' — "현역"·다른 시즌 표기도 그 팀의 같은(없으면 최신) 시즌 케미로
            year = int(m[2] or m[3]) if m[2] or m[3] else None
            same = []
            for e in relation:
                if (n := re.fullmatch(r"(?:\d{2}-(\d{2})|\d{2}(\d{2}))\s*(.+)", e["name"])) and key(n[3]) == key(m[4]):
                    same.append((int(n[1] or n[2]), e))
            pick = [x for x in same if x[0] == year] or (same if year is None else [])
            hits = [max(pick, key=lambda x: x[0])[1]] if pick else []
        if len(hits) != 1:
            names = ", ".join(e["name"] for e in hits[:10])
            raise ToolError(f"케미 팀컬러 '{name}'를 하나로 정할 수 없음" + (f": {names} 중 하나로" if hits else " — get_team_color_info로 이름 확인"))
        return hits[0]

    def _chemistry_club(self, chem: dict[str, Any]):
        """The club or nation a chemistry is named after: the name without its leading season/year, then shorter and
        shorter word prefixes ('21-22 롬바르디아 FC' → 롬바르디아 FC, '리버풀 중원 트리오' → 리버풀, '2002 대한민국' →
        대한민국), or None when no prefix names one ('아버지와 아들')."""
        words = [re.sub(r"의$", "", w) for w in re.sub(r"^(\d{2}-\d{2}|\d{2,4})\s+", "", chem["name"]).split()]  # '바이언의' → '바이언'
        for n in range(len(words), 0, -1):
            tc = self._lookup_team_color(" ".join(words[:n]))
            if tc and tc.category in ("club", "nationality"):
                return tc
        return None

    def _include_clubs(self, names: list[str]) -> list[TeamColor]:
        """Team colors for a squad built around `names` (띄어쓰기 없는 이름) when no team color was given
        ('굴리트 포함 스쿼드' → AC 밀란): clubs in every named player's career (card details) whose rankers used
        them, most used first; when they share no such club, their shared nation ('굴리트+반 바스텐+...' → 네덜란드).
        Empty when neither."""
        key = lambda t: "".join((t or "").split()).casefold()  # noqa: E731
        latest = dict(self.conn.execute("SELECT team_color_id, MAX(data_as_of) FROM usage_sample WHERE mode = ? GROUP BY team_color_id", (self.mode,)))
        careers, nations, used = [], [], []
        for name in names:
            # 이름 → 카드 먼저 (meta_spid는 작다), 그 카드로만 큰 usage_stats를 스냅샷(기본 키 앞자리)별로 본다
            spids = [r[0] for r in self.conn.execute("SELECT sp_id FROM meta_spid WHERE REPLACE(name, ' ', '') LIKE ?", (f"%{name}%",))]
            marks = ",".join("?" * len(spids))
            rows = self.conn.execute(f"SELECT clubs, nation FROM card_detail WHERE spid IN ({marks})", spids).fetchall()
            careers.append({key(c["club"]) for clubs, _ in rows for c in json.loads(clubs)})
            nations.append({key(n) for _, n in rows if n})
            count: dict[int, int] = {}
            for as_of in set(latest.values()):
                for tc_id, n in self.conn.execute(
                    f"SELECT team_color_id, SUM(ranker_count) FROM usage_stats WHERE data_as_of = ? AND mode = ? AND formation = ? AND strict = 0"
                    f" AND sp_id IN ({marks}) GROUP BY team_color_id", (as_of, self.mode, ALL_FORMATIONS, *spids)
                ):  # fmt: skip
                    if latest.get(tc_id) == as_of:
                        count[tc_id] = n
            used.append(count)
        for category, sets in (("club", careers), ("nationality", nations)):
            score = {t.id: min(u.get(t.id, 0) for u in used) for t in self.catalog.entries
                     if t.category == category and all(key(t.name) in c for c in sets)}  # fmt: skip
            if found := sorted((t for t in self.catalog.entries if score.get(t.id)), key=lambda t: -score[t.id]):
                return found
        return []

    def team_color_icons(self) -> dict[str, str]:
        """Team color display name → its icon on the ranking pages (path under the Nexon CDN's externalAssets/common):
        club crest, special team color icon, or the nation's flag (saved since team_color_flag was added).
        A 시즌 단일 without its own ranking icon gets the full URL of its season's emblem (tcImg in web-ui.js falls back to the card badge)."""
        cols = {r[1] for r in self.conn.execute("PRAGMA table_info(ranker_snapshot)")}
        flag_col = "team_color_flag" if "team_color_flag" in cols else "NULL"
        out: dict[str, str] = {}
        for name, crest, boost, flag in self.conn.execute(
            f"SELECT DISTINCT team_color_name, team_color_crest, team_color_boost, {flag_col} FROM ranker_snapshot"
            " WHERE team_color_name IS NOT NULL"
        ):
            found = {t.category: t for t in reversed(self.catalog.find(name))}
            if boost and not crest:  # 엠블럼과 함께 있으면 그 랭커의 두 번째 팀컬러 것이다 (WG 이름에 24EP 아이콘)
                tc, path = found.get("special"), f"teamcolorboost/icon/medium/{boost}.png"
            elif crest:
                tc, path = found.get("club"), f"crests/light/medium/{crest}.png"
            elif flag:  # 엠블럼 없이 국기가 보이면 국가 팀컬러 (crawler/membership.py와 같은 판단)
                tc, path = found.get("nationality") or found.get("club"), f"countries/largeflags/{flag}.png"
            else:
                continue
            if tc:
                out.setdefault(self._scope_name(tc.id), path)
        emblems = {}
        for cls, img in self.conn.execute("SELECT class_name, season_img FROM meta_season WHERE season_img IS NOT NULL ORDER BY season_id"):
            if tc := self._season_color(cls):  # 여러 시즌이 묶인 팀컬러(HEROES 등)는 가장 최근 시즌
                base, _, file = img.rpartition("/")
                emblems[self._scope_name(tc.id)] = f"{base}/{file.removesuffix('.png').upper()}_big.png"
        return emblems | out

    def _scope_name(self, team_color_id: int) -> str:
        """Display name that `_scope` resolves back to the same team color."""
        if team_color_id == ALL_RANKERS:
            return "전체 랭커"
        tc = next((t for t in self.catalog.entries if t.id == team_color_id), None)
        if tc is None:
            return str(team_color_id)
        if len({t.category for t in self.catalog.find(tc.name)}) > 1:
            return f"{tc.name}({CATEGORY_LABELS[tc.category]})"
        return tc.name

    def _season_known(self, text: str) -> bool:
        """Whether `text` names a season (its code or full name, spaces and case ignored: 'PTG', '25ucl', 'Winning Streak')."""
        self._sync_caches()
        key = "".join(text.split()).casefold()
        if not hasattr(self, "_season_keys"):
            self._season_keys = [
                ("".join(code.split()).casefold(), "".join(rest.rstrip(")").split()).casefold())
                for (name,) in self.conn.execute(
                    "SELECT class_name FROM meta_season WHERE class_name IS NOT NULL"
                    " UNION SELECT DISTINCT season_code FROM card WHERE season_code != ''"
                )
                for code, _, rest in [name.partition(" (")]
            ]  # fmt: skip
        return any(key in code or key == long for code, long in self._season_keys)

    def _season_is_exact(self, text: str) -> bool:
        """Whether `text` is itself a season's code or full name ('ch', '26tots') — then only that season, never others containing it."""
        self._season_known(text)
        key = "".join(text.split()).casefold()
        return any(key in (code, long) for code, long in self._season_keys)

    def _player_known(self, name: str) -> bool:
        """Whether any card's name holds `name` (spaces ignored)."""
        key = "".join(name.split())
        return any(
            self.conn.execute(f"SELECT 1 FROM {t} WHERE REPLACE(name, ' ', '') LIKE ? LIMIT 1", (f"%{key}%",)).fetchone()
            for t in ("meta_spid", "card")
        )

    def analyze_playstyle(self) -> dict[str, Any]:
        """Runs only in the web chat (it needs the attached @team and the NEXON API) — see web.app._SessionTools."""
        raise ToolError("플레이스타일 분석은 웹에서 @구단주명으로 팀을 불러온 대화에서만 쓸 수 있음")

    def _require_one_player(self, name: str, team_color: Any) -> str | None:
        """'실바'처럼 이름이 여러 선수에 걸리면 (정확히 같은 이름이 없을 때) — 팀컬러가 있으면 그 소속 카드가 있는 선수만 세고 —
        이 범위 랭커가 쓴 선수가 딱 1명이면 그 선수의 전체 이름(띄어쓰기 없이)을 돌려주고, 그 외(2명 이상·0명)는 오류."""
        rows = self.conn.execute(
            "SELECT pid, name, spid FROM card WHERE REPLACE(name, ' ', '') LIKE ?", (f"%{name}%",)
        ).fetchall()
        if any("".join(r[1].split()) == name for r in rows):
            return None
        fits = None
        if (tc_id := self._scope(team_color)[0]) != ALL_RANKERS and (tc := next((t for t in self.catalog.entries if t.id == tc_id), None)):
            fits = self._team_color_cards(tc)
        players: dict[int, list[Any]] = {}
        for pid, pname, spid in rows:
            if fits is None or fits(spid):
                players.setdefault(pid, []).append(pname)
        if len(players) < 2:  # 팀컬러로 한 명만 남음: 카드 전체로는 여러 선수였으면 그 선수로 확정 (뒤에서 다른 선수 카드가 끼지 않게)
            only = next(iter(players.values()), None)
            return "".join(max(set(only), key=only.count).split()) if only and len({r[0] for r in rows}) > 1 else None
        # 시즌 단일 팀컬러는 후보를 전체 랭커 기록에서 찾는다 (_squad_setup의 usage_id와 같게)
        usage_id = ALL_RANKERS if tc_id != ALL_RANKERS and tc and tc.category == "special" else tc_id
        marks = ",".join("?" * len(players))
        used = dict(self.conn.execute(
            f"SELECT pid, SUM(ranker_count) FROM usage_stats WHERE team_color_id = ? AND mode = ? AND formation = ? AND strict = 0 AND pid IN ({marks})"
            " AND data_as_of = (SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ? AND mode = ?) GROUP BY pid",
            (usage_id, self.mode, ALL_FORMATIONS, *players, usage_id, self.mode)
        ).fetchall())  # fmt: skip
        top = sorted(used, key=used.get, reverse=True)
        if top and (len(top) == 1 or used[top[0]] >= NAME_DOMINANT_RATIO * used[top[1]]):  # 한 명만 쓰였거나 한쪽이 압도적
            return "".join(max(set(v := players[top[0]]), key=v.count).split())
        names = [max(set(v), key=v.count) for v in sorted(players.values(), key=len, reverse=True)[:6]]
        raise ToolError(f"'{name}'(은)는 여러 선수: {', '.join(names)} — 사용자에게 어느 선수인지 물을 것")

    def _why_not_included(self, name: str, sq: _Squad) -> str:
        """넣지 못한 이유 한 줄: 그 팀컬러 소속 카드가 없는지, 그 시즌 카드가 없는지를 확인하고 아니면 일반 문구."""
        pid = self.conn.execute("SELECT pid FROM card WHERE REPLACE(name, ' ', '') LIKE ? GROUP BY pid ORDER BY COUNT(*) DESC LIMIT 1", (f"%{name}%",)).fetchone()
        cards = self._owned_cards(pid[0], "", sq.fits if not sq.season_rule else None) if pid else []
        if not cards:
            return f"그 선수의 {sq.tc_name} 카드가 없음"
        if (seasons := sq.must_season.get(name)) and not any(self._owned_cards(pid[0], s, sq.fits if not sq.season_rule else None) for s in seasons):
            return f"그 선수의 {'/'.join(seasons).upper()} 시즌 카드가 {sq.tc_name} 소속으로는 없음"
        return "시세가 수집된 카드가 없거나, 제외·보유·강화 조건에 맞는 카드가 없거나, 자리가 겹침"

    def _name_hint(self, name: str) -> str:
        """Error text for a player name that matches no card: if its last chunk looks like a season or an upgrade level
        ('반페르시 UC', '음바페11강'), say which call to make instead; the tool never splits the name itself."""
        words = str(name).split()
        compact = "".join(words)
        m = re.search(r"([A-Za-z0-9]+(?:강|카)?)$", compact)
        tails = [(" ".join(words[:-n]), " ".join(words[-n:])) for n in (1, 2) if len(words) > n]
        tails += [(compact[: m.start()], m[1])] if m else []
        hint = f"이름 확인 — 오타면 고쳐서 다시 호출 ('{name}')"
        for head, tail in tails:
            head = "".join(head.split())
            if not head or not self._player_known(head):
                continue
            if (g := re.fullmatch(r"(\d{1,2})(?:강|카)?", tail)) and 1 <= int(g[1]) <= TOP_GRADE:
                hint = f"'{tail}'은 강화로 보임 — player '{head}', grades [{int(g[1])}]로 다시 호출"
                break
            if self._season_known(tail):
                hint = f"'{tail}'는 시즌으로 보임 — player '{head}', seasons ['{tail}']로 다시 호출"
                break
        return f"선수를 찾지 못함: {hint}. 이렇게 고쳐도 찾지 못하면 다시 부르지 말고 사용자에게 선수 이름(과 시즌)을 물어볼 것"

    def _roles(self, value: str | list[str]) -> tuple[str, ...]:
        roles = tuple(dict.fromkeys(r for item in value for r in self._roles(item))) if isinstance(value, list) else resolve_roles(str(value))
        if not roles:
            raise ToolError(f"알 수 없는 역할: {value}. 가능한 값: {ROLE_HELP}")
        return roles

    def _season_img(self, season_id: int) -> str | None:
        """Season icon URL from seasonid.json metadata (웹 화면용)."""
        self._sync_caches()
        if not hasattr(self, "_season_imgs"):
            try:
                self._season_imgs = dict(self.conn.execute("SELECT season_id, season_img FROM meta_season"))
            except sqlite3.OperationalError:  # 메타데이터 전
                self._season_imgs = {}
        return self._season_imgs.get(season_id) or None

    def _latest_usage(self, mode: str) -> list[tuple[int, str]]:
        """(team_color_id, newest data_as_of) of usage_stats, kept until the data changes.
        Reads the tiny usage_sample table first (~400 rows vs 1.4M in usage_stats)."""
        version = self._sync_caches()
        cached = self._latest_usage_cache.get(mode)
        if cached is None or cached[0] != version:
            rows = self.conn.execute(
                "SELECT team_color_id, MAX(data_as_of) FROM usage_sample WHERE mode = ? AND strict = 0 GROUP BY team_color_id",
                (mode,),
            ).fetchall()
            if not rows:
                rows = self.conn.execute(
                    "SELECT team_color_id, MAX(data_as_of) FROM usage_stats WHERE mode = ? GROUP BY team_color_id", (mode,)
                ).fetchall()
            cached = self._latest_usage_cache[mode] = (version, [(r[0], r[1]) for r in rows])
        return cached[1]

    def _price(self, sp_id: int, grade: int) -> dict[str, Any] | None:
        self._sync_caches()
        if sp_id in self._price_loaded_spids:
            return self._price_cache.get((sp_id, grade))
        if (sp_id, grade) in self._price_cache:
            return self._price_cache[(sp_id, grade)]
        row = self.conn.execute(
            "SELECT price, fetched_at FROM card_price_latest WHERE spid = ? AND grade = ?",
            (sp_id, grade),
        ).fetchone()
        val = (
            {"grade": grade, "price_bp": row["price"], "price": format_bp(row["price"]), "fetched_at": row["fetched_at"]}
            if row is not None and row["price"] is not None
            else None
        )
        if len(self._price_cache) >= 20_000:
            self._price_cache.clear()
            self._price_loaded_spids.clear()
        self._price_cache[(sp_id, grade)] = val
        return val

    def _at_grade(self, card: dict[str, Any], grade: int) -> dict[str, Any]:
        return {"ranker_grade": card["most_used_grade"], **card, "most_used_grade": grade, "price_at_most_used_grade": self._price(card["sp_id"], grade)}

    # --- tools -------------------------------------------------------------

    def resolve_terms(self, team_color: str | None = None, role: str | None = None) -> dict[str, Any]:
        out: dict[str, Any] = {}
        if team_color:
            tc = self._lookup_team_color(team_color)
            candidates = [] if tc else self._team_color_candidates(team_color)
            out["team_color"] = {"id": tc.id, "name": tc.name, "category": tc.category} if tc else None
            if candidates:
                out["team_color_candidates"] = candidates
        if role:
            resolved = self._roles(role) if isinstance(role, list) else resolve_roles(role)
            out["role"] = (
                {"code": "+".join(resolved), "roles": list(resolved), "positions": [p for r in resolved for p in ROLES[r]]}
                if resolved else None
            )  # fmt: skip
        return out

    def list_available_data(self) -> dict[str, Any]:
        # 팀컬러별 가장 최근 스냅샷만, 표본 많은 순
        rows = self.conn.execute(
            "SELECT u.data_as_of, u.mode, u.team_color_id, u.formation, u.combo_rankers, u.squads FROM usage_sample u"
            " WHERE u.strict = 0 AND u.mode = ? AND (u.team_color_id, u.mode, u.data_as_of) IN"
            " (SELECT team_color_id, mode, MAX(data_as_of) FROM usage_sample GROUP BY team_color_id, mode)"
            " ORDER BY (u.team_color_id = 0) DESC, u.squads DESC LIMIT ?",
            (self.mode, MAX_LISTED_COMBOS),
        ).fetchall()
        combos = [
            {
                "team_color": self._scope_name(r["team_color_id"]),
                "formation": "전체" if r["formation"] == ALL_FORMATIONS else r["formation"],
                "rankers": r["combo_rankers"],
                "squads_collected": r["squads"],
                "data_as_of": r["data_as_of"],
                "mode": r["mode"],
            }
            for r in rows
        ]
        out: dict[str, Any] = {"combos": combos, "note": f"표본 많은 순 최대 {MAX_LISTED_COMBOS}개. 없는 조합은 아직 수집되지 않음"}
        latest = latest_unfiltered_snapshot(self.conn, self.mode)
        if latest:
            # 스쿼드는 전체 랭킹보다 이른 스냅샷에 있을 수 있다 (랭킹만 따로 새로 받은 경우)
            squad_as_of = squad_snapshot(self.conn, mode=self.mode) or latest[0]
            scope = squad_range(self.conn, squad_as_of, self.mode)
            squads = self.conn.execute(
                "SELECT COUNT(*) FROM ranker_squad_status WHERE data_as_of = ? AND mode = ? AND rank <= ? AND status IN ('ok', 'provisional')",
                (squad_as_of, self.mode, scope),
            ).fetchone()[0]
            out["daily_scope"] = {
                "data_as_of": latest[0], "top_rankers": latest[1],
                "squads_collected": squads, "squad_range": scope, "squads_as_of": squad_as_of,
            }  # fmt: skip
        return out

    def list_formations(
        self,
        team_color: str | None = None,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
    ) -> dict[str, Any]:
        tc_id, name = self._scope(team_color)
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        sv_label = _squad_value_label(sv_min, sv_max)
        sv_sql = (
            " AND (:sv_min IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= :sv_min))"
            " AND (:sv_max IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < :sv_max))"
        )
        if tc_id == ALL_RANKERS:
            latest = latest_unfiltered_snapshot(self.conn, self.mode)
            if latest is None:
                return {"team_color": name, "formations": [], "note": "필터 없이 수집한 랭킹 스냅샷이 없음"}
            as_of, covered = latest
            rows = self.conn.execute(
                f"SELECT s.formation, COUNT(*) AS rankers FROM ranker_snapshot s"
                f" WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered{sv_sql}"
                " GROUP BY s.formation ORDER BY rankers DESC",
                {"as_of": as_of, "mode": self.mode, "covered": covered, "sv_min": sv_min, "sv_max": sv_max},
            ).fetchall()
            note = f"랭킹 상위 {covered}명 기준"
        else:
            as_of = self.conn.execute(
                "SELECT MAX(data_as_of) FROM ranker_team_color WHERE team_color_id = ? AND mode = ?", (tc_id, self.mode)
            ).fetchone()[0]
            if as_of is None:
                return {"team_color": name, "formations": [], "note": "이 팀컬러의 랭킹 스냅샷이 없음"}
            rows = self.conn.execute(
                "SELECT s.formation, COUNT(*) AS rankers FROM ranker_snapshot s"
                " JOIN ranker_team_color m USING (data_as_of, mode, rank)"
                f" WHERE m.team_color_id = :tc AND s.data_as_of = :as_of AND s.mode = :mode{sv_sql}"
                " GROUP BY s.formation ORDER BY rankers DESC",
                {"tc": tc_id, "as_of": as_of, "mode": self.mode, "sv_min": sv_min, "sv_max": sv_max},
            ).fetchall()
            covered = unfiltered_coverage(self.conn, as_of, self.mode)
            note = (
                f"랭킹 상위 {covered}명 중 이 팀컬러를 쓰는 랭커"
                if covered
                else "팀컬러×포메이션 조건으로 수집한 랭커만 포함할 수 있음 (전체 분포가 아닐 수 있음)"
            )
        collected = {
            r[0]: r[1]
            for r in self.conn.execute(
                "SELECT formation, squads FROM usage_sample WHERE team_color_id = ? AND data_as_of = ? AND mode = ? AND strict = 0",
                (tc_id, as_of, self.mode),
            )
        }
        rankers_total = sum(r["rankers"] for r in rows)
        total = rankers_total or 1
        deltas = (
            snapshot_trend_deltas(
                self.conn, mode=self.mode, group_by="formation", squad_value_min=sv_min, squad_value_max=sv_max
            )
            if tc_id == ALL_RANKERS
            else {}
        )
        if sv_label:
            note = f"{note} · {sv_label} ({rankers_total:,}명)"
        out: dict[str, Any] = {
            "team_color": name,
            "data_as_of": as_of,
            "note": note,
            "formations": [
                {
                    "formation": r["formation"],
                    "rankers": r["rankers"],
                    "share": round(r["rankers"] / total, 4),
                    "squads_collected": collected.get(r["formation"], 0),
                    **(
                        {
                            "rank_change": deltas[r["formation"]]["rank_change"],
                            "share_change": deltas[r["formation"]]["share_change"],
                        }
                        if r["formation"] in deltas
                        else {}
                    ),
                }
                for r in rows
            ],
        }
        if sv_label:
            out["squad_value"] = sv_label
            out["rankers"] = rankers_total
        return out


    @_cached_tool
    def recommend_players(
        self,
        role: str,
        team_color: str | None = None,
        formation: str | None = None,
        top_n: int = 5,
        strict: bool = False,
        max_price_bp: int | None = None,
        max_salary: int | None = None,
        sort: str = "usage",
        min_usage_rate: float | None = None,
        traits: str | None = None,
        swap: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """swap: the canvas card being replaced (squad_maker.swap_context) → only cards in the squad's price range."""
        tc_id, tc_name = self._scope(team_color)
        wanted = _trait_names(traits)
        roles = self._roles(role)
        role_label = "+".join(roles)
        if swap:  # 캔버스 카드 교체는 스쿼드를 짤 때와 같은 후보에서 고른다
            roles = tuple(dict.fromkeys(r for role in roles for r in _same_side(role)))
        formation = normalize_formation(formation)
        top_n = max(1, min(int(top_n or 5), 20))
        # LLM이 숫자를 실수(5.0)로 넘기는 경우가 있어 정수로 맞춘다
        max_price_bp = int(max_price_bp) if max_price_bp is not None else None
        max_salary = int(max_salary) if max_salary is not None else None
        sort = sort or "usage"
        if sort not in ("usage", "price", "salary"):
            raise ToolError(f"sort는 usage, price, salary 중 하나: {sort}")
        min_usage = float(min_usage_rate) if min_usage_rate is not None else DEFAULT_MIN_USAGE_FOR_PRICE_SORT
        budget_bp = None if swap else max_price_bp  # swap이면 가격은 아래 _swap_players가 맞춘다
        need_price = budget_bp is not None or sort == "price"
        need_salary = max_salary is not None or sort == "salary"
        # 예산·급여 필터와 가격순 정렬은 후보를 넉넉히 받아 거른다
        res = top_players(
            self.conn, tc_id, formation or ALL_FORMATIONS, roles,
            top=200 if (need_price or need_salary or wanted or swap) else top_n, by="sp_id", strict=bool(strict), min_sample=self.min_sample,
            mode=self.mode,
        )  # fmt: skip  # 시즌 카드 단위: 같은 선수라도 시즌이 다르면 다른 추천 (랭커들이 그 카드를 쓴 수로 순위)
        if not res.players:
            out_empty: dict[str, Any] = {
                "team_color": tc_name, "formation": formation, "role": role_label, "players": [],
                "sample_size": res.sample_size, "data_as_of": res.data_as_of,
            }  # fmt: skip
            if res.sample_size:
                out_empty["note"] = (
                    f"표본 {res.sample_size}명의 스쿼드에 이 역할({role_label})로 선발 출전한 선수가 없음."
                    " 표본이 매우 작으면 수집이 덜 된 것 — 사용자에게 그대로 알린다"
                )
            else:
                out_empty["note"] = "이 조합은 스쿼드가 수집·집계되지 않음. 다른 조합을 찾기보다 사용자에게 그대로 알린다"
            return out_empty

        def affordable(c: dict[str, Any]) -> dict[str, Any] | None:
            """The card at a grade the limits allow: 랭커들이 주로 쓰는 강화가 예산을 넘으면 강화를 낮춰 (BUDGET_MIN_GRADE까지)."""
            salary = c["salary"]
            if need_salary and (salary is None or (max_salary is not None and salary > max_salary)):
                return None
            if budget_bp is not None and c["most_used_grade"] and (_price_bp(c) is None or _price_bp(c) > budget_bp):
                for g in range(c["most_used_grade"] - 1, BUDGET_MIN_GRADE - 1, -1):
                    if (price := self._price(c["sp_id"], g)) and price["price_bp"] <= budget_bp:
                        c = {**c, "ranker_grade": c["most_used_grade"], "most_used_grade": g, "price_at_most_used_grade": price}
                        break
            price = _price_bp(c)
            if need_price and (price is None or (budget_bp is not None and price > budget_bp)):
                return None
            return c

        self._prefetch_cards([s.sp_id for p in res.players for s in p.seasons], with_prices=True)
        players = []
        for p in res.players:
            entry = self._player_entry(res, roles, p)
            if wanted:
                entry["cards"] = [c for c in entry["cards"] if self._with_traits(c, wanted)]
                if not entry["cards"]:
                    continue
            if need_price or need_salary:
                entry["cards"] = [x for c in entry["cards"] if (x := affordable(c))]
                if not entry["cards"]:
                    continue
            if sort != "usage" and entry["usage_rate"] < min_usage:
                continue
            entry["season"] = entry["cards"][0]["season"]
            players.append(entry)
        price_range = None
        if swap:
            players, price_range = self._swap_players(players, swap, max_price_bp)
        if sort == "price":
            players.sort(key=lambda e: (min(_price_bp(c) for c in e["cards"]), -e["rankers"]))
        elif sort == "salary":
            players.sort(key=lambda e: (min(c["salary"] for c in e["cards"]), -e["rankers"]))
        players = players[:top_n]

        out: dict[str, Any] = {
            "team_color": tc_name,
            "requested_formation": formation or "전체",
            "formation_used": "전체" if res.formation == ALL_FORMATIONS else res.formation,
            "fallback_to_all_formations": res.fallback,
            "role": role_label,
            "positions": [p for r in roles for p in ROLES[r]],
            "strict": bool(strict),
            "sort": sort,
            "data_as_of": res.data_as_of,
            "sample_size": res.sample_size,
            "combo_rankers": res.combo_rankers,
            "players": players,
            "definitions": {
                "players": "추천 단위는 시즌 카드 (같은 선수라도 시즌이 다르면 다른 줄). season = 그 카드의 시즌",
                "usage_rate": "표본 랭커 중 이 시즌 카드를 이 역할(들)로 선발 기용한 비율 (rankers = 그 랭커 수)" + (f". {SAME_SIDE}" if swap else ""),
                "win_rate_of_those_matches": "그 카드를 쓴 랭커의 기준 경기 1경기씩의 승률 (표본 작음, 참고용)",
                "avg_season_win_rate_of_users": "그 카드를 쓴 랭커들의 이번 시즌 승률(랭킹 페이지 승/무/패) 평균",
                "most_used_grade": "랭커들이 가장 많이 쓴 강화 (11강 넘게 쓰면 11강으로 셈). 예산·금액대를 주면 그 안에 들도록 맞춘 강화이고 "
                                   "그때 ranker_grade가 랭커들이 주로 쓰는 강화",
                "price_at_most_used_grade": "그 강화의 최근 수집 시세 (없으면 미수집)",
                "salary": "카드 급여 (데이터센터, 없으면 미수집)",
            },
        }
        if sort in ("price", "salary"):
            what = "시세" if sort == "price" else "급여"
            out["definitions"]["sort"] = (
                f"가성비: 사용률 {min_usage:.0%} 이상인 선수 중 ({what}가 수집된 카드의) 최저 {what} 낮은 순. {what} 미수집 선수는 빠짐"
            )
        if tc_id == ALL_RANKERS and res.data_as_of:
            out["ranking_scope"] = squad_range(self.conn, res.data_as_of, self.mode)  # 스쿼드를 수집한 랭킹 범위 (상위 몇 명)
        if price_range:
            out = {"price_range": price_range, **out}  # 뒤에 두면 모델이 안내를 놓친다
        if max_price_bp is not None or max_salary is not None:
            out["budget"] = {
                "max_price_bp": max_price_bp, "max_price": format_bp(max_price_bp) if max_price_bp is not None else None,
                "max_salary": max_salary,
            }  # fmt: skip
        out["definitions"]["new_traits"] = "카드가 원래 가진 신규특성 (카드 상세 기준, 상세 미수집 카드는 이 칸이 없음, 빈 목록 = 없음)"
        if wanted:
            out["traits"] = {"wanted": wanted}
            out["definitions"]["addable_trait"] = f"원하는 특성 중 이 카드에 없는 것: {ADD_TRAIT_GRADE}강(금카) 이상이면 하나를 더 달 수 있다 (가격은 그대로)"
        notes = []
        if need_price and not self._has_prices(res):
            notes.append("이 역할 카드의 시세가 수집되지 않아 예산·가격으로 거를 수 없음")
        if need_salary and not self._has_salaries(res):
            notes.append("이 역할 카드의 급여가 수집되지 않아 급여로 거를 수 없음")
        if notes:
            out["note"] = " / ".join(notes)
        return out

    def _grades(self, card: dict[str, Any]) -> list[dict[str, Any]]:
        """The card at every grade that has a price: the grade rankers use first, then lower (to BUDGET_MIN_GRADE), then higher."""
        top = card["most_used_grade"]
        if not top:
            return []
        out = []
        for g in (top, *range(top - 1, BUDGET_MIN_GRADE - 1, -1), *range(top + 1, SQUAD_MAX_GRADE + 1)):
            if (price := self._price(card["sp_id"], g)) and price["price_bp"]:  # 0 = 거래가 없는 카드
                out.append({**card, **({} if g == top else {"ranker_grade": top}), "most_used_grade": g, "price_at_most_used_grade": price})
        return out

    def _in_range(self, card: dict[str, Any], low: int, high: int) -> dict[str, Any] | None:
        return next((c for c in self._grades(card) if low <= _price_bp(c) <= high), None)

    def _swap_players(self, players: list[dict[str, Any]], swap: dict[str, Any], max_price_bp: int | None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """`players` that keep the squad in its price range when they replace the `swap` card, the best first → (players, range)."""
        price, total, change = swap["price"], swap["total"], swap["change"]
        low, high = swap_range(swap["role"], price, total, change)
        if max_price_bp is not None:  # 사용자가 말한 금액이 먼저
            low, high = (low if low <= max_price_bp else 0), max_price_bp
        players = [e for e in players if (sp := e["cards"][0]["sp_id"]) != swap["sp_id"] and sp % 1_000_000 not in swap["exclude"]]
        fitted = [{**e, "cards": [c]} for e in players if (c := self._in_range(e["cards"][0], low, high))]
        info = {"replacing": f"{swap['player']} {format_bp(price) if price else '시세 없음'}", "squad_total": format_bp(total),
                "range": f"{format_bp(low)} ~ {format_bp(high)}" if low else f"{format_bp(high)} 이하"}
        if not fitted:
            off = lambda c: max(low / _price_bp(c), _price_bp(c) / high)  # noqa: E731 — 범위에서 몇 배 벗어났나
            fitted = [{**e, "cards": [min(g, key=off)]} for e in players if (g := self._grades(e["cards"][0]))]
            info["note"] = ("이 금액대에 맞는 카드가 없어 가격이 가장 가까운 순서로 줌. 맞는 카드가 없었다는 것과 바뀐 카드의 값을 답에 꼭 밝힐 것"
                            if fitted else "시세가 있는 카드가 없음")
            return sorted(fitted, key=lambda e: off(e["cards"][0])), info
        if change == "similar" and max_price_bp is None:
            # 비슷하게 쓰이면 총액이 덜 늘어나는 카드 먼저. 한도의 절반보다 세게 누르면 랭커가 실제로 고른 카드를 덜 맞힌다
            scale = SWAP_CAP[swap["role"]] / 2 * total
            fitted.sort(key=lambda e: e["rankers"] * math.exp(-((max(0, _price_bp(e["cards"][0]) - price) / scale) ** 2) / 2), reverse=True)
        info["order"] = ("사용률과 가격이 덜 늘어나는 정도를 함께 본 추천 순서라 맨 위가 사용률 1위는 아닐 수 있음. "
                         "'가장 많이 쓰는'·'사용률이 가장 높은'이라고 쓰지 말고(이 금액대에서라도) '랭커 N명이 쓰는 카드'처럼 rankers 수로 쓸 것")
        return fitted, info

    def _player_entry(self, res, roles: tuple[str, ...], p) -> dict[str, Any]:
        """One player of a `top_players` result with per-card usage, most used grade, its price and salary."""
        return {
            "name": p.name,
            "pid": p.key,
            "rankers": p.ranker_count,
            "usage_rate": p.usage_rate,
            "avg_grade": p.avg_grade,
            "avg_rating_in_match": p.avg_rating,
            "win_rate_of_those_matches": p.win_rate,
            "avg_season_win_rate_of_users": p.avg_ranker_win_rate,
            "avg_elo_of_users": p.avg_elo,
            "cards": self._cards((res.data_as_of, res.team_color_id, res.formation, res.strict), roles, p.seasons),
        }

    def _cards(self, key: tuple[str, int, str, bool], roles: tuple[str, ...], seasons) -> list[dict[str, Any]]:
        """key = (data_as_of, team_color_id, formation, strict) of the usage rows the seasons came from."""
        self._prefetch_cards([s.sp_id for s in seasons], with_prices=True)
        cards = []
        for s in seasons:
            dist = s.grade_dist if getattr(s, "grade_dist", None) is not None else self._grade_dist(key, roles, s.sp_id)
            grades = Counter(dist)
            typical_grade = min(grades.most_common(1)[0][0], SQUAD_MAX_GRADE) if grades else None  # 12·13강은 돈으로 사기 어려워 11강으로
            cards.append({
                "sp_id": s.sp_id,
                "season": s.season,
                "season_img": self._season_img(s.season_id),
                "rankers": s.ranker_count,
                "avg_grade": s.avg_grade,
                "most_used_grade": typical_grade,
                "price_at_most_used_grade": self._price(s.sp_id, typical_grade) if typical_grade else None,
                "salary": self._salary(s.sp_id),
                **({"new_traits": traits} if (traits := self._new_traits(s.sp_id)) is not None else {}),  # 추천 표의 신규특성 칸
            })  # fmt: skip
        return cards

    def _new_traits(self, sp_id: int) -> list[str] | None:
        """The card's own new traits (금특·신특), or None when its details are not collected."""
        self._sync_caches()
        if sp_id not in self._card_traits_cache:
            self._prefetch_cards([sp_id], with_prices=False)
        return self._card_traits_cache.get(sp_id)

    def _weak_foot(self, sp_id: int) -> int | None:
        """The card's weaker foot (1~5, 5 = 양발), or None when its details are not collected."""
        self._sync_caches()
        if sp_id not in self._card_weak_foot_cache:
            self._prefetch_cards([sp_id], with_prices=False)
        return self._card_weak_foot_cache.get(sp_id)

    def _with_traits(self, card: dict[str, Any], wanted: list[str]) -> bool:
        """Keep a card that has one of the wanted new traits (none has two yet: "트릭 스스" = 트릭 or 스스); a wanted one
        it lacks is noted as addable_trait (8강+ can add one more)."""
        own = self._new_traits(card["sp_id"])
        if own is None:
            return False
        card["new_traits"] = own
        if wanted == [ANY_TRAIT]:  # "신특 있는": 원래 달린 특성이 하나라도
            return bool(own)
        missing = [t for t in wanted if t not in own]
        if len(missing) == len(wanted):  # 원하는 특성이 하나도 없음
            return False
        if missing:
            card["addable_trait"] = missing[0]
        return True

    def _card_profile(self, sp_id: int) -> dict[str, Any] | None:
        """Card details (1강 기준): 포지션별 능력치·신체·개인기·주발·특성·요약/세부 능력치·클럽 경력."""
        row = self.conn.execute("SELECT * FROM card_detail WHERE spid = ?", (sp_id,)).fetchone()
        if row is None:
            return None
        return {
            "stats_grade": row["grade"], "positions": json.loads(row["positions"]),
            "ovr_by_position": position_ovrs(json.loads(row["stats"])), "height": row["height"],
            "weight": row["weight"], "body_type": row["body_type"], "skill_moves": row["skill_moves"],
            "foot": f"L{row['left_foot']}-R{row['right_foot']}", "reputation": row["reputation"], "birth": row["birth"],
            "traits": json.loads(row["traits"]), "summary": json.loads(row["summary"]), "stats": json.loads(row["stats"]),
            "clubs": json.loads(row["clubs"]),
        }  # fmt: skip

    def _grade_dist(self, key: tuple[str, int, str, bool], roles: tuple[str, ...], sp_id: int) -> dict[int, int]:
        data_as_of, team_color_id, formation, strict = key
        dist: Counter[int] = Counter()
        for (raw,) in self.conn.execute(
            "SELECT grade_dist FROM usage_stats WHERE data_as_of = ? AND mode = ? AND team_color_id = ?"
            f" AND formation = ? AND strict = ? AND sp_id = ? AND role IN ({','.join('?' * len(roles))})",
            (data_as_of, self.mode, team_color_id, formation, int(strict), sp_id, *roles),
        ):
            dist.update({int(g): c for g, c in json.loads(raw).items()})
        return dict(dist)

    def _add_bonuses(self, lineup: list[dict[str, Any]], sq: _Squad) -> None:
        """Each starter's bonus (squad_bonuses) onto its OVR: the squad's team color, and every season, club and nation 3+ cards share."""
        picked = [p for p in lineup if p.get("player")]
        ids = [p["card"]["sp_id"] for p in picked]
        teams = [(sq.season_rule, [sq.fits(i) for i in ids])] if sq.fits else []
        classes = dict(self.conn.execute("SELECT season_id, class_name FROM meta_season"))
        color = {s: self._season_color(classes.get(s, "")) or s for s in {i // 1_000_000 for i in ids}}  # 22HR·24HR처럼 여러 시즌이 한 팀컬러이기도 하다
        colors = [color[i // 1_000_000] for i in ids]
        teams += [(True, [c == k for c in colors]) for k in set(colors)]
        marks = ",".join("?" * len(ids))
        own = {spid: {*_club_keys(clubs), *([("국가", nation)] if nation else [])} for spid, clubs, nation in
               self.conn.execute(f"SELECT spid, clubs, nation FROM card_detail WHERE spid IN ({marks})", ids)}  # fmt: skip
        teams += [(False, [k in own.get(i, ()) for i in ids]) for k in set().union(*own.values())]
        grades = [_grade(p["card"]) for p in picked]
        for p, bonus in zip(picked, squad_bonuses(grades, teams)):
            p["bonus"] = bonus
            if p.get("ovr") is not None:
                p["ovr"] += bonus

    def _card_positions(self, sp_id: int) -> dict[str, int]:
        self._sync_caches()
        if sp_id not in self._card_positions_cache:
            self._prefetch_cards([sp_id], with_prices=False)
        return self._card_positions_cache.get(sp_id) or {}

    def _ovr(self, sp_id: int, role: str, grade: int) -> int | None:
        """The card's OVR in this role at this grade: its 1강 OVR at that position (position_ovrs) plus the grade's OVR gain;
        a card whose stats are not collected counts with its main position's OVR."""
        if not hasattr(self, "_sync_caches"):
            row = self.conn.execute(
                "SELECT c.ovr, d.positions FROM card c LEFT JOIN card_detail d ON d.spid = c.spid WHERE c.spid = ?",
                (sp_id,),
            ).fetchone()
            if not row:
                return None
            pos_map = json.loads(row[1]) if row[1] else {}
            base = pos_map.get(POSITION_ALIAS.get(role, role))
            if base is None:
                base = row[0]
            return None if base is None else base + GRADE_OVR[min(grade, len(GRADE_OVR) - 1)]
        self._sync_caches()
        if sp_id not in self._card_traits_cache or sp_id not in self._card_ovr_cache:
            self._prefetch_cards([sp_id], with_prices=False)
        pos_map = self._card_positions_cache.get(sp_id)
        here = POSITION_ALIAS.get(role, role)
        base = (pos_map or {}).get(here, self._position_ovrs_cache.get(sp_id, {}).get(here))
        if base is None:
            base = self._card_ovr_cache.get(sp_id)
        return None if base is None else base + GRADE_OVR[min(grade, len(GRADE_OVR) - 1)]

    def _off_position(self, sp_id: int, role: str) -> str | None:
        """"주 포지션 LW보다 28 낮음" when this card loses OFF_POSITION_DROP or more OVR in this role."""
        listed, here = self._card_positions(sp_id), self._ovr(sp_id, role, 1)
        if not listed or here is None:
            return None
        main = max(listed, key=listed.get)
        drop = listed[main] - here
        return f"주 포지션 {main}보다 OVR {drop} 낮음 (ovr에 반영됨)" if drop >= OFF_POSITION_DROP else None

    def _salary(self, sp_id: int) -> int | None:
        self._sync_caches()
        if sp_id not in self._card_salary_cache:
            self._prefetch_cards([sp_id], with_prices=False)
        return self._card_salary_cache.get(sp_id)

    def _has_prices(self, res) -> bool:
        ids = [s.sp_id for p in res.players for s in p.seasons]
        if not ids:
            return False
        marks = ",".join("?" * len(ids))
        return self.conn.execute(
            f"SELECT 1 FROM card_price_latest WHERE spid IN ({marks}) AND price IS NOT NULL LIMIT 1", ids
        ).fetchone() is not None

    def _has_salaries(self, res) -> bool:
        ids = [s.sp_id for p in res.players for s in p.seasons]
        marks = ",".join("?" * len(ids))
        return bool(ids) and self.conn.execute(
            f"SELECT 1 FROM card WHERE spid IN ({marks}) AND salary IS NOT NULL LIMIT 1", ids
        ).fetchone() is not None

    def _random_team_color(self) -> dict[str, Any] | None:
        """A club or national team color drawn in proportion to how many rankers use it now (only those with squads
        collected), with its share and usage rank — so an unnamed team color is not always the top one."""
        snaps = self._unfiltered_snapshots()
        if not snaps:
            return None
        counts = self._team_color_counts(*snaps[0])
        kinds = {t.id: t.category for t in self.catalog.entries}
        have = {r[0] for r in self.conn.execute(
            "SELECT DISTINCT team_color_id FROM usage_sample WHERE strict = 0 AND formation = '*' AND squads > 0 AND mode = :mode"
            " AND data_as_of = (SELECT MAX(data_as_of) FROM usage_sample WHERE mode = :mode)", {"mode": self.mode})}  # fmt: skip
        pool = sorted(((tc, n) for tc, n in counts.items() if kinds.get(tc) in ("club", "nationality") and tc in have),
                      key=lambda x: -x[1])  # fmt: skip
        if not pool:
            return None
        tc = self.rng.choices([t for t, _ in pool], weights=[n for _, n in pool])[0]
        total = sum(n for _, n in pool)
        return {"id": tc, "share": round(counts[tc] / total, 4), "usage_rank": [t for t, _ in pool].index(tc) + 1}

    def _teams_by_card_rules(self, knobs: dict[str, Any]) -> list[dict[str, Any]]:
        """Club and national team colors, best match first, by the share of their rankers' starters that meet the card
        conditions (min_weak_foot, trait_rules). Each condition is counted over its own spots and the shares are multiplied:
        a squad mixes cards of different rankers, so one ranker's winger and another's striker both count."""
        rules = {k: knobs[k] for k in ("min_weak_foot", "trait_rules") if knobs.get(k)}
        foot, traits = rules.get("min_weak_foot", {}), rules.get("trait_rules", {})
        by_rule: dict[str, list[str]] = {}
        for role in ROLES:
            named = foot.get(role), traits.get(role, [])
            if any(named):
                by_rule.setdefault(repr(named), []).append(role)
        spots: dict[str, tuple[list[str], set[str]]] = {}  # 자리 묶음 이름 → (조건을 말한 역할들, 기록을 셀 역할들)
        for rem in by_rule.values():
            rem_set = set(rem)
            for group in ("미드필더", "윙어", "수비수", "공격수", "측면공격수", "측면수비수", "풀백", "윙백", "측면미드필더"):
                members = ROLE_GROUP_ALIASES[group]
                if set(members) <= rem_set:
                    spots[group] = (list(members), {r for role in members for r in _same_side(role)})
                    rem_set -= set(members)
            left: dict[str, list[str]] = {}
            for role in rem:
                if role in rem_set:
                    kind = next((k for k in ("윙어", "측면수비수") if role in ROLE_GROUP_ALIASES[k]), role)
                    left.setdefault(kind, []).append(role)
            for roles in left.values():
                spots["·".join(roles)] = (roles, {r for role in roles for r in _same_side(role)})
        if "*" in traits:
            claimed = {r for _, family in spots.values() for r in family}
            rest = [r for r in ROLES if r not in claimed]
            if rest:
                spots["모든 자리" if not spots else "나머지 자리"] = (rest, set(rest))
        if not spots:
            return []
        counted = sorted({r for _, family in spots.values() for r in family})
        teams = {t.id for t in self.catalog.entries if t.category in ("club", "nationality")}
        rows = [
            r
            for r in self.conn.execute(
                "SELECT s.team_color_id, s.squads, u.role, u.sp_id, u.ranker_count FROM usage_sample s"
                " JOIN usage_stats u USING (data_as_of, mode, team_color_id, formation, strict)"
                " WHERE s.data_as_of = (SELECT MAX(data_as_of) FROM usage_sample WHERE mode = ?) AND s.mode = ?"
                f" AND s.formation = '*' AND s.strict = 0 AND s.squads >= ? AND u.role IN ({','.join('?' * len(counted))})",
                (self.mode, self.mode, COMPARE_MIN_SAMPLE, *counted),
            )
            if r[0] in teams
        ]  # fmt: skip
        self._prefetch_cards((sp_id for _, _, _, sp_id, _ in rows), with_prices=False)
        squads, total, met = {}, Counter(), Counter()
        for tc, n, role, sp_id, count in rows:
            squads[tc] = n
            for spot, (roles, family) in spots.items():
                if role in family:
                    total[tc, spot] += count
                    if self._matches_card_rules(roles[0], {"sp_id": sp_id, "salary": None}, rules):
                        met[tc, spot] += count
        out = [{"id": tc, "team_color": self._scope_name(tc), "squads": n, "roles": [family for _, family in spots.values()],
                "share": {spot: round(met[tc, spot] / total[tc, spot], 4) for spot in spots}}
               for tc, n in squads.items() if all(met[tc, spot] and total[tc, spot] >= COMPARE_MIN_SAMPLE for spot in spots)]
        return sorted(out, key=lambda t: (-math.prod(t["share"].values()), t["team_color"]))

    def _most_used_formation(self, team_color_id: int) -> str | None:
        row = self.conn.execute(
            "SELECT formation FROM usage_sample WHERE team_color_id = :tc AND mode = :mode AND strict = 0 AND formation != '*'"
            " AND data_as_of = (SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = :tc AND mode = :mode)"
            " ORDER BY squads DESC, formation LIMIT 1",
            {"tc": team_color_id, "mode": self.mode},
        ).fetchone()
        return row[0] if row else None

    def _formations_that_fill(self, sq: _Squad, setup: Callable[[str], _Squad | dict[str, Any]], need: Iterable[set[str]] = ()) -> list[tuple[_Squad, int]]:
        """Other formations whose 11 slots all have a card rankers used under the same conditions (`setup`), with how many
        of this team color's rankers play it: the ones they play first, then the most used overall. At most MAX_FILLING."""
        from ..web.squadfeed import SLOTS  # 화면(경기장·스쿼드메이커)에 있는 포메이션만 권한다. web이 이 모듈을 불러오므로 여기서 부른다

        rows = self.conn.execute(
            "SELECT formation, SUM(CASE WHEN team_color_id = :tc THEN squads ELSE 0 END) AS own FROM usage_sample"
            " WHERE mode = :mode AND strict = 0 AND formation NOT IN ('*', '-') AND formation != :fm"
            " AND data_as_of = (SELECT MAX(data_as_of) FROM usage_sample WHERE mode = :mode)"
            " GROUP BY formation ORDER BY own DESC, SUM(squads) DESC, formation",
            {"tc": sq.usage_id, "mode": self.mode, "fm": sq.formation},
        ).fetchall()
        fms = [r for r in rows if r[0] in SLOTS and (not need or all(roles & set(self._role_slots(r[0])[0]) for roles in need))]
        out = []
        for fm, own in fms[:FILLING_TRIES]:
            other = setup(fm)
            if isinstance(other, _Squad) and None not in _seat(other.slot_options, [None] * len(other.slot_options)):
                out.append((other, own))
                if len(out) == MAX_FILLING:
                    break
        return out

    def _slots(self, slots: list[str]) -> dict[str, int]:
        """"DM,DM" / "RW LW" → {"DM": 2} / {"RW": 1, "LW": 1} (자리마다 역할 하나)."""
        layout: Counter[str] = Counter()
        for part in _items(slots, r"[,+/\s]+"):
            roles = self._roles(part)
            if len(roles) != 1:
                raise ToolError(f"slots는 자리마다 역할 하나씩 (예: ['DM', 'DM'], ['RW', 'LW']): {part}")
            layout[roles[0]] += 1
        if not layout:
            raise ToolError("slots가 비어 있음 (예: ['DM', 'DM'])")
        order = list(ROLES)
        return dict(sorted(layout.items(), key=lambda kv: order.index(kv[0])))

    @_cached_tool
    def recommend_squad(
        self,
        team_color: str | None = None,
        formation: str | None = None,
        strict: bool = False,
        max_total_price_bp: int | None = None,
        max_total_salary: int | None = None,
        slots: list[str] | None = None,
        chemistry: str | None = None,
        include: list[dict[str, Any]] | str | None = None,
        exclude: list[str] | None = None,
        owned: list[dict[str, Any]] | None = None,
        min_grade: int | None = None,
        save: list[str] | None = None,
        invest: list[str] | None = None,
        prefer: list[dict[str, Any]] | None = None,
        spend: bool | None = None,
        trait_rules: list[dict[str, Any]] | None = None,
        high_salary: list[str] | None = None,
        min_salary: list[dict[str, Any]] | None = None,
        min_weak_foot: list[dict[str, Any]] | None = None,
        min_total_salary: int | None = None,
        raise_to: list[str] | None = None,
    ) -> dict[str, Any]:
        knobs = self._squad_knobs(exclude, owned, min_grade, save, invest, prefer, trait_rules, high_salary, min_salary, min_total_salary, min_weak_foot)
        requested_floor = knobs.get("min_total_salary", 0)

        def setup(fm: str | None) -> _Squad | dict[str, Any]:
            return self._squad_setup(
                team_color, fm, strict, max_total_price_bp, max_total_salary, slots, chemistry, include, knobs=knobs, pick=True
            )

        def unfilled(sq: _Squad) -> bool:  # 랭커가 쓴 카드로 11명이 안 채워진다
            return None in _seat(sq.slot_options, [None] * len(sq.slot_options))

        compared: list[dict[str, Any]] = []
        picked_sq: _Squad | None = None
        filling, switched = [], None
        if team_color is None and not (slots or chemistry or include or owned):  # 카드 조건만 말했으면 그 조건에 가장 맞는 팀컬러로
            for team in self._teams_by_card_rules(knobs):
                team_color = team["id"]
                cand = setup(formation)
                has_spots = lambda s: all(roles & set(s.layout) for roles in team["roles"])  # noqa: E731
                from_fm, from_fill = None, False
                if isinstance(cand, _Squad) and formation is None and (unfilled(cand) or not has_spots(cand)):
                    if filled := self._formations_that_fill(cand, setup, need=team["roles"]):
                        from_fm = cand.formation if unfilled(cand) else None
                        cand, from_fill = filled[0][0], True
                # 조건을 건 자리가 있는 포메이션으로 11명이 채워지는 팀만
                if isinstance(cand, _Squad) and not unfilled(cand) and has_spots(cand):
                    compared.append(team)
                    if picked_sq is None:
                        picked_sq, switched = cand, from_fm
                        if from_fill:
                            picked_sq.source = "filled"
                    if len(compared) == MAX_COMPARED:
                        break
            team_color = compared[0]["id"] if compared else None
        sq = picked_sq if picked_sq is not None else setup(formation)
        if isinstance(sq, dict):
            return sq
        if compared:
            sq.picked = {"teams": [{k: team[k] for k in ("team_color", "squads", "share")} for team in compared]}
            if formation is None:
                formation = sq.formation
        if not slots and unfilled(sq):
            if sq.picked:  # 뽑은 팀컬러를 다시 뽑지 않는다
                team_color = sq.tc.id
            filling = self._formations_that_fill(sq, setup)
            if formation is None and filling:  # 포메이션을 말하지 않았으면 묻지 않고 채워지는 포메이션으로
                switched, picked = sq.formation, sq.picked
                sq = filling[0][0]
                sq.picked, sq.source, formation = picked, "filled", sq.formation
        if min_total_salary is None and not slots and "salary" in sq.limits:  # 말하지 않아도 급여를 (상한 − 5) 이상은 채운다
            knobs["min_total_salary"] = max(0, sq.limits["salary"] - SALARY_FILL_GAP)
        budget = "price" in sq.limits
        moved, base = None, None  # 예산이 없으면 기본 스쿼드 총액을 예산으로 삼아 투자 자리로 옮기거나 랭커들의 자리별 비율대로 나눈다
        if not budget and (knobs.get("invest") or (spend is not False and not slots)):
            whole = sq  # 선수 교체(exclude)로 총액이 달라지면 말하지 않은 자리까지 다시 나뉜다 → 총액은 빼기 전 스쿼드로 잰다
            if knobs.get("exclude") and not knobs.get("invest") and not sq.picked:
                keep = {k: v for k, v in knobs.items() if k != "exclude"}
                whole = self._squad_setup(team_color, formation, strict, None, max_total_salary, None, chemistry, include, knobs=keep, pick=True)
                whole = sq if isinstance(whole, dict) else whole
            base, _ = _choose_floored(_pin_includes(whole.slot_options, whole.must), whole.limits, whole.reqs, requested_floor)
            base = self._raise_salary(whole, base, knobs)
            if _fits(base, whole.limits, whole.reqs, requested_floor) and all(c["price"] is not None for c in base):
                sq.limits["price"] = sum(c["price"] or 0 for c in base)
                if knobs.get("invest") or self._spend_targets(sq):
                    moved, budget = sq.limits["price"], True
                else:  # 비율이 아직 수집되지 않았다
                    del sq.limits["price"]
        if budget:  # 누구를·어느 시즌 카드를 쓸지는 (자리 몫에 맞는 카드 중) 랭커 사용률이, 강화는 예산이 정한다
            sq.slot_options = self._budget_grades(sq.slot_options, knobs)
            for role, options in dict(sq.slot_options).items():
                if role in knobs.get("save", ()):
                    self._score_options(role, options, knobs)
        sq.slot_options = _pin_includes(sq.slot_options, sq.must)  # 넣을 선수는 한 자리를 그 선수로 고정하고 나머지를 맞춘다
        if budget and spend is not False:
            sq.targets = self._spend_targets(sq)
        for options in self._share_options(sq, knobs):  # 자리 몫에 맞는 카드로 못 짜면 다음 후보 (마지막은 전체 후보)
            chosen, loose = _choose_floored(options, sq.limits, sq.reqs, requested_floor)
            if not loose and _fits(chosen, sq.limits, sq.reqs, requested_floor):
                break
        sq.slot_options = options
        if loose < 2:  # 랭커 사용 수 하한 안에서 맞췄으면 급여·강화 올리기도 그 카드들 안에서
            sq.slot_options = _card_floor(sq.slot_options, rare_season=loose == 1)
        chosen = self._raise_salary(sq, chosen, knobs)  # 급여 하한: 사용률을 가장 적게 잃는 교체로 급여를 올린다
        if sq.season_rule and not slots and (n := sum("season" in c["tags"] for c in chosen if c)) * 2 <= len(chosen):
            raise ToolError(f"{sq.tc_name} 단일은 짤 수 없음: 랭커가 이 포메이션 자리에 쓴 카드로는 급여·예산 안에서 {len(chosen)}명 중 {n}명까지만 채워짐."
                            " 다른 시즌으로 바꾸지 말고 그대로 알릴 것")  # fmt: skip
        if budget and spend is not False:  # 예산이 남으면 그대로 두지 않는다
            chosen = self._use_leftover(sq, chosen, knobs, top=moved is None)  # 금액을 말하지 않았으면 구하기 어려운 12·13강은 쓰지 않는다
        invested = None
        if knobs.get("invest") and budget and spend is not False:  # 짠 뒤에 투자 자리를 한도 안의 더 좋은 카드로 고정하고 나머지를 다시
            sq, chosen, invested = self._invest(sq, base if moved is not None else chosen, knobs)  # 예산 없으면 진짜 기본 스쿼드에서
        offers = self._raise_options(sq, chosen, knobs) if budget and spend is not False and moved is None else []
        raised = []
        for i, cards in offers if raise_to else []:  # 챗봇이 raise_options에서 고른 카드: 다시 짜지 않고 그 자리만 바꾼다
            role = sq.slot_options[i][0]
            new = next((o for o in cards if self._raise_key(role, o) in _items(raise_to)), None)
            if new and new["entry"]["pid"] not in {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i} and self._upgrade_fits(sq, chosen, i, new, knobs):
                raised.append((i, chosen[i]))
                chosen = chosen[:i] + [{**new, "fixed_grade": True}] + chosen[i + 1:]  # 이어지는 _use_leftover가 원래 카드로 되돌리지 않게
        if raised:
            chosen = self._use_leftover(sq, chosen, knobs)
        split = moved is not None and not knobs.get("invest")
        if split:  # 사용자가 말한 예산이 아니니 결과에 예산·남은 금액을 싣지 않는다
            del sq.limits["price"]
            budget = False
        out = self._squad_result(sq, chosen)
        if switched:
            out["formation_note"] = (f"이 범위에서 가장 많이 쓴 {switched}는 랭커가 쓴 카드로 11명이 채워지지 않아, 채워지는 {sq.formation}로 짬."
                                     " 답에서 한 줄로 밝힐 것")
        if empty := [role for (role, _), c in zip(sq.slot_options, chosen) if c is None]:
            out["unfilled"] = {
                "slots": empty,
                "formations_that_fill": [{"formation": other.formation, "rankers": own} for other, own in filling],
                "note": "이 자리에 랭커가 쓴 카드(사용자 조건 포함)가 없어 비워 둠. 다른 도구로 찾은 카드로 임의로 채우지 말 것(사용자가 직접 채우라고 했을 때만)."
                        + (" formations_that_fill은 같은 조건으로 11명이 모두 채워지는 포메이션(rankers = 이 팀컬러에서 쓰는 랭커 수)이니,"
                           " 라인업 대신 이 포메이션으로 짤지 물을 것" if filling else " 빈자리를 그대로 두고 비어 있다고 알릴 것"),
            }  # fmt: skip
        if problems := self._squad_problems(sq, chosen, out, knobs if min_total_salary is not None else {**knobs, "min_total_salary": 0}):
            out["problems"] = problems
        if sq.picked:  # 말하지 않은 팀컬러를 카드 조건이나 사용률 비례로 골랐다
            why = (f"스쿼드 {COMPARE_MIN_SAMPLE}개 이상 수집된 클럽·국가 팀컬러를 카드 조건(약발·특성)으로 비교한 상위 팀이고, 스쿼드는 1위 팀으로 짬."
                   " share = 그 자리에 선발로 쓴 카드 중 조건에 맞는 비율(자리마다 따로 셈 — 한 스쿼드가 조건을 다 갖춘 비율이 아님), 순위는 비율의 곱."
                   " 답에서 teams의 자리별 비율을 먼저 비교하고 1위 팀 스쿼드를 설명할 것" if compared
                   else "팀컬러는 랭커 사용률에 비례해 무작위로 고름")  # fmt: skip
            out["picked"] = {**sq.picked, "note": f"{why}. 다시 부를 때는 결과의 team_color·formation을 넘길 것"}
        if invested is not None:
            out["invest"] = invested
        if "min_total_salary" in knobs:
            floor = knobs["min_total_salary"]
            out["salary_floor"] = {"target": floor, "met": out["total_salary"] >= floor, "automatic": min_total_salary is None}
        if moved is not None and invested is not None:
            out["invest"]["budget_from_base"] = (f"예산을 주지 않아 기본 스쿼드 총액 {format_bp(moved)}을 기준으로 투자 자리로 돈을 옮김."
                                                 " 사용자가 예산을 말하지 않았으니 답에 예산·남은 금액을 쓰지 말 것")  # fmt: skip
        if budget and spend is not False and out["budget"]["within_budget"] and (stuck := self._not_raised(sq, chosen, knobs)):
            out["budget"]["not_raised"] = stuck  # 돈이 남았는데 11강 아래인 카드: 다음 강화가 남은 돈보다 비싸다
        if raise_to:
            out["raised"] = {
                "cards": [self._raise_view(sq, i, was, chosen[i]) for i, was in raised],
                "note": "이 자리만 바꾼 결과. 무엇을 무엇으로 바꿨는지와 낮아진 사용률을 이 값 그대로 한 줄로 밝히고, 더 올리려고 다시 부르지 말 것" if raised
                        else "raise_to의 카드는 지금 조건의 raise_options에 없어 바꾸지 않음",
            }  # fmt: skip
        elif offers and out["budget"]["within_budget"]:
            out["budget"]["raise_options"] = {
                "slots": [[self._raise_view(sq, i, chosen[i], o) for o in cards] for i, cards in offers],
                "note": f"예산의 {SPARE_SHARE:.0%} 이상이 남았고, 이 자리들은 랭커들이 쓰는 돈보다 덜 쓴 자리. 사용자는 이 예산을 쓰려는 것이니 답하기 전에 여기서 올리는 것이 기본"
                        " (사용률이 낮아지는 것만으로 그만두지 말 것). 사용률·OVR·값을 비교해 자리마다 가장 나은 카드를 판단해 고르고(extra 합이 leftover를 넘지 않게),"
                        " 그 raise_to 값들을 앞 호출의 인자에 더해 recommend_squad를 한 번만 다시 부를 것(팀컬러·포메이션을 안 줬으면 결과의 값을 넣는다)."
                        " 여기 없는 자리는 올리지 말 것(키퍼는 돈이 남아도 올리지 않는다)",
            }  # fmt: skip
        if top := [f"{role} {c['entry']['name']} {c['card']['most_used_grade']}강 (랭커 {c['top_grade_rankers']}명이 그 강화로 씀)"
                   for (role, _), c in zip(sq.slot_options, chosen) if c and c.get("top_grade_rankers")]:  # fmt: skip
            out["top_grades"] = {"cards": top, "note": "11강까지 올리고도 예산이 남아, 랭커 스쿼드에 실제로 있는 12·13강으로 올림."
                                                        " 매물이 적을 수 있다고 한 줄로 알릴 것"}
        if budget or split:
            out.update(self._grade_changes(sq, chosen))
        if split:
            out["split_from_base"] = ("사용자가 금액을 말하지 않아, 랭커가 많이 쓰는 카드로 짠 스쿼드의 총액을 랭커들이 자리마다 나누는 비율에 느슨하게 맞춤"
                                      " (강화도 거기에 맞춘 추천 강화). 답에 예산·남은 금액을 쓰지 말 것")  # fmt: skip
        if gaps := self._salary_vs_rankers(sq, chosen):
            out["salary_vs_rankers"] = gaps
        if loose and (rare := [f"{c['entry']['name']} {(c['card']['season'] or '').split(' (')[0]}" for c in chosen
                               if c and (c["card"]["rankers"] or 0) < CARD_MIN_RANKERS]):  # fmt: skip
            out["rarely_used"] = {"cards": rare, "why": f"랭커 {CARD_MIN_RANKERS}명 이상이 쓴 카드만으로는 급여·예산·팀컬러 조건을 맞출 수 없어 "
                                                      "랭커가 몇 명만 쓴 카드도 넣음 (표본이 적은 범위)"}
        if knobs := {k: v for k, v in knobs.items() if k != "min_total_salary" or min_total_salary is not None}:  # 기본 급여 하한은 사용자의 바람이 아니다
            out["applied"] = {k: sorted(v) if isinstance(v, set) else v for k, v in knobs.items()}
        return out

    def _raise_salary(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[dict[str, Any] | None]:
        """min_total_salary ("급여 꽉 채워"): while the total salary is under the floor (never above the salary limit), swap
        one slot to a higher-salary card rankers use there — the swap that loses the least usage per salary point gained,
        keeping every limit and requirement. Owned and pinned cards stay."""
        floor = knobs.get("min_total_salary")
        if not floor:
            return chosen
        floor, chosen = min(floor, sq.limits.get("salary", floor)), list(chosen)

        def total(lineup) -> int:
            return sum(c["salary"] or 0 for c in lineup if c)

        while total(chosen) < floor:
            best = None
            for i, (_, options) in enumerate(sq.slot_options):
                now = chosen[i]
                if now is None or now.get("owned") or now.get("fixed_grade"):
                    continue
                used = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
                for o in options:
                    if o["entry"]["pid"] in used or (o["salary"] or 0) <= (now["salary"] or 0):
                        continue
                    combo = chosen[:i] + [o] + chosen[i + 1:]
                    if not _fits(combo, sq.limits, sq.reqs):
                        continue
                    gain = min(o["salary"] - (now["salary"] or 0), floor - total(chosen))  # 하한을 넘는 급여는 쳐 주지 않는다
                    key = (max(_score(now) - _score(o), 0) / gain, -gain)
                    if best is None or key < best[0]:
                        best = (key, i, o)
            if best is None:
                return chosen
            chosen[best[1]] = best[2]
        return chosen

    def _invest(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> tuple[_Squad, list[dict[str, Any] | None], dict[str, Any]]:
        """invest ("공격수에 돈을 많이"): after the usual lineup, each invest slot (the most used first) takes the most used
        card rankers start there — at the highest grade (12·13강 only if TOP_GRADE_MIN_RANKERS own it) — that costs more
        than its card now and fits what is left of the invest ceiling; it is pinned and the rest is chosen and spent
        again. A candidate the rest can't be fitted around gives way to the next (INVEST_TRIES)."""
        slots = [i for i, ((role, _), c) in enumerate(zip(sq.slot_options, chosen))
                 if role in knobs["invest"] and c and c["price"] is not None and not c.get("owned") and not c.get("fixed_grade")]  # fmt: skip
        ceiling = int(sq.limits["price"] * (INVEST_CEILING - INVEST_FIRST_GAP * 0.5 ** (len(slots) - 1))) if slots else 0
        seen, changed, base = self._ranker_top_grades(), [], chosen

        def spent(lineup) -> int:  # 투자 자리 전체 합계 (한도는 이 합계로 본다)
            return sum(lineup[j]["price"] or 0 for j in slots)

        already = slots and spent(chosen) >= ceiling  # 기본 스쿼드가 이미 한도 이상을 투자 자리에 쓴다
        done: set[int] = set()  # 이미 고정한 투자 자리 (그 선수는 다른 투자 자리 후보에서 뺀다)
        for i in [] if already else sorted(slots, key=lambda i: -_card_usage(chosen[i])):
            done.add(i)
            role, options = sq.slot_options[i]
            # 아직 고정하지 않은 다른 투자 자리의 선수도 후보 (그 자리는 다시 고른다): 빼면 가장 많이 쓰는 비싼 카드를 놓친다 (리버풀 ST 마네)
            now = chosen[i]
            others = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i and (j not in slots or j in done)}
            cands = []
            for o in options:
                if o["entry"]["pid"] in others or o.get("owned") or o.get("fixed_grade"):
                    continue
                for grade in range(max(BUDGET_MIN_GRADE, knobs.get("min_grade", 0)), TOP_GRADE + 1):
                    if grade > SQUAD_MAX_GRADE and (seen.get((o["card"]["sp_id"], grade)) or 0) < TOP_GRADE_MIN_RANKERS:
                        continue
                    price = self._price(o["card"]["sp_id"], grade)
                    if price and now["price"] < price["price_bp"] and spent(chosen) - now["price"] + price["price_bp"] <= ceiling:
                        cands.append((_card_usage(o), price["price_bp"], o, price))
            for _, bp, o, price in sorted(cands, key=lambda t: (-t[0], -t[1]))[:INVEST_TRIES]:  # 많이 쓰는 카드, 같으면 높은 강화
                new = {**o, "price": bp, "fixed_grade": True, "card": {**o["card"], "most_used_grade": price["grade"], "price_at_most_used_grade": price}}
                trial = [(r, [new]) if j == i else (r, [x for x in opts if x["entry"]["pid"] != o["entry"]["pid"]] or opts)
                         for j, (r, opts) in enumerate(sq.slot_options)]  # fmt: skip
                got, _ = _choose_floored(trial, sq.limits, sq.reqs)
                if not _fits(got, sq.limits, sq.reqs):
                    continue
                tsq = replace(sq, slot_options=trial)
                got = self._raise_salary(tsq, got, knobs)
                got = self._use_leftover(tsq, got, knobs)
                if (spent(got) > ceiling
                        or sum(c["salary"] or 0 for c in got if c) < min(knobs.get("min_total_salary", 0), sum(c["salary"] or 0 for c in chosen if c))):  # 다시 짜며 남은 돈이 다른 투자 자리까지 올려 합계 한도를 넘으면 다음 후보
                    continue
                sq, chosen = tsq, got
                break
        # 기본 스쿼드와 견준다: 한 자리를 고정할 때마다 나머지를 다시 짜서, 중간 스쿼드와 견주면 같은 선수를 두 번 뺐다고 적힌다
        old, new = ([(sq.slot_options[j][0], lineup[j]) for j in slots] for lineup in (base, chosen))
        gone = [(role, c) for role, c in old if c["entry"]["pid"] not in {n["entry"]["pid"] for _, n in new}]
        for role, c in new:
            was = next((o for _, o in old if o["entry"]["pid"] == c["entry"]["pid"]), None) or gone.pop(next((k for k, (r, _) in enumerate(gone) if r == role), 0))[1]
            if (was["card"]["sp_id"], was["price"]) != (c["card"]["sp_id"], c["price"]):
                changed.append(f"{role} {was['entry']['name']} {format_bp(was['price'])} → {c['entry']['name']} "
                               f"{(c['card']['season'] or '').split(' (')[0]} {c['card']['most_used_grade']}강 {format_bp(c['price'])}")  # fmt: skip
        total, budget = spent(chosen), sq.limits["price"]
        note = {"ceiling": format_bp(ceiling), "slots": len(slots), "changed": changed,
                "spent": f"{format_bp(total)} · 예산의 {round(100 * total / budget)}%" if budget else format_bp(total)}  # fmt: skip
        if already:
            note["note"] = f"기본 스쿼드가 이미 투자 자리에 예산의 {round(100 * total / budget)}%를 써서(한도 {format_bp(ceiling)}) 그대로 둠"
        elif slots and not changed:
            note["note"] = "투자 자리에 지금보다 비싸면서 한도 안에 드는 카드가 없거나, 넣으면 나머지를 예산 안에 맞출 수 없어 그대로 둠"
        return sq, chosen, note

    def _squad_knobs(
        self, exclude=None, owned=None, min_grade=None, save=None, invest=None, prefer=None,
        trait_rules=None, high_salary=None, min_salary=None, min_total_salary=None, min_weak_foot=None,
    ) -> dict[str, Any]:
        knobs: dict[str, Any] = {}
        if exclude:
            for n in _items(exclude):
                if not self._player_known(n):
                    raise ToolError(f"exclude의 {self._name_hint(n)}")
            knobs["exclude"] = ["".join(n.split()) for n in _items(exclude)]
        if owned:
            specs = []
            for item in _items(owned, ","):
                if isinstance(item, str):
                    player, season, grade = (item.split(":") + ["", ""])[:3]
                    item = {"player": player, "season": season, "grade": re.sub(r"\D", "", grade)}
                player, season, grade = item["player"], item.get("season"), item.get("grade")
                if season and not self._season_known(season):
                    raise ToolError(f"owned의 '{season}'는 알 수 없는 시즌")
                specs.append({"name": "".join(player.split()), "season": "".join(season.split()).casefold() if season else None,
                              "grade": int(grade) if grade else None})
            knobs["owned"] = specs
        for key, value in (("min_grade", min_grade), ("min_total_salary", min_total_salary)):
            if value is not None:
                knobs[key] = int(value)
                if knobs[key] < 0 or (key == "min_grade" and not 1 <= knobs[key] <= TOP_GRADE):
                    raise ToolError(f"{key}: 범위를 벗어난 값 {value}")
        for key, value in (("save", save), ("invest", invest)):
            if value:
                knobs[key] = set(self._roles(_items(value, r"[,/\s]+")))
        if high_salary:  # 옛 high_salary의 하한은 min_salary로 옮긴다
            if isinstance(high_salary, dict):
                high_salary = [{"role": r, "min_salary": v} for r, v in high_salary.items()]
            ranking, old_floors = [], []
            for item in _items(high_salary):
                if isinstance(item, str):
                    role, _, floor = item.partition(":")
                    item = {"role": role, "min_salary": floor or None}
                if item.get("min_salary"):
                    old_floors.append(item)
                else:
                    ranking.append(item["role"])
            if ranking:
                knobs["high_salary"] = set(self._roles(ranking))
            if old_floors:
                min_salary = _items(min_salary) + old_floors
        for key, value in (("min_salary", min_salary), ("min_weak_foot", min_weak_foot)):
            if value:
                if isinstance(value, dict):
                    value = [{"role": r, key: v} for r, v in value.items()]
                floors = {}
                for rule in _items(value):
                    if isinstance(rule, str):
                        role, _, num = rule.partition(":")
                        rule = {"role": role, key: num}
                    if not isinstance(rule, dict) or not rule.get("role") or rule.get(key) is None:
                        raise ToolError(f"{key}는 [{{'role': '윙어', '{key}': 5}}] 형식이어야 합니다")
                    try:
                        floor = int(rule[key])
                    except (TypeError, ValueError):
                        raise ToolError(f"{key}의 값은 정수여야 합니다: {rule[key]}") from None
                    if floor < 1:
                        raise ToolError(f"{key}는 양수여야 합니다")
                    if key == "min_weak_foot" and floor > 5:
                        raise ToolError("min_weak_foot는 1~5입니다 (양발 = 5)")
                    for role in self._roles(rule["role"]):
                        floors[role] = max(floors.get(role, 0), floor)
                knobs[key] = floors
        if prefer:
            if isinstance(prefer, dict):
                prefer = [{"role": r, "stat": v} for r, v in prefer.items()]
            pref = {}
            for item in _items(prefer):
                if isinstance(item, str):
                    role, _, stat = item.partition(":")
                    item = {"role": role, "stat": stat}
                if not (stat := resolve_stat(item["stat"].strip())):
                    raise ToolError(f"알 수 없는 능력치: {item['stat']} (예: 키, 속력, 몸싸움, 골 결정력)")
                for role in self._roles(item["role"]):
                    if role in pref and pref[role] != stat:
                        raise ToolError(f"{role}: prefer 능력치가 겹칩니다")
                    pref[role] = stat
            knobs["prefer"] = pref
        if trait_rules:
            rules = {}
            items = _items(trait_rules, ";")
            if isinstance(trait_rules, list) and all(isinstance(item, str) for item in items):
                items = [{"traits": items}]
            for item in items:
                if isinstance(item, str):
                    roles, _, traits = item.rpartition(":")
                    item = {"roles": _items(roles, r"[,/\s]+"), "traits": traits}
                traits = _trait_names(item["traits"])
                if not traits:
                    raise ToolError("trait_rules의 traits는 비어 있을 수 없습니다")
                for role in self._roles(item["roles"]) if item.get("roles") else ("*",):
                    rules.setdefault(role, []).append(traits)
            knobs["trait_rules"] = rules
        return knobs

    def _budget_grades(self, slot_options, knobs: dict[str, Any]) -> list[tuple[str, list[dict[str, Any]]]]:
        """The options with every card at the lowest grade a budget may buy it at (BUDGET_MIN_GRADE, or the min_grade
        wish — never above the grade rankers use; owned cards as they are), so a tight
        budget lowers grades before it gives up the card rankers use. _spend raises them again with what is left."""
        lowest = max(BUDGET_MIN_GRADE, knobs.get("min_grade") or 0)

        def low(o: dict[str, Any]) -> dict[str, Any]:
            grade = o["card"]["most_used_grade"] or 0
            price = None if o.get("owned") or o.get("fixed_grade") or grade <= lowest else self._price(o["card"]["sp_id"], lowest)
            if price is None:
                return {**o, "ranker_grade": grade}
            return {**o, "ranker_grade": grade, "price": price["price_bp"],
                    "card": {**o["card"], "most_used_grade": lowest, "price_at_most_used_grade": price}}  # fmt: skip

        done: dict[int, list[dict[str, Any]]] = {}  # 같은 역할의 자리들은 후보 목록을 함께 쓴다
        for _, options in slot_options:
            if id(options) not in done:
                done[id(options)] = [low(o) for o in options]
        return [(role, done[id(options)]) for role, options in slot_options]

    def _salary_vs_rankers(self, sq: _Squad, chosen: list[dict[str, Any] | None]) -> list[dict[str, Any]]:
        """Roles where the lineup's average salary is SALARY_GAP or more away from what the scope's rankers spend there
        (their cards' salaries weighed by use) — where this lineup saves or spends salary unlike they do."""
        first = sq.first
        rankers = dict(self.conn.execute(
            "SELECT u.role, SUM(c.salary * u.ranker_count) * 1.0 / SUM(u.ranker_count) FROM usage_stats u"
            " JOIN card c ON c.spid = u.sp_id AND c.salary IS NOT NULL"
            " WHERE u.data_as_of = ? AND u.mode = ? AND u.team_color_id = ? AND u.formation = ? AND u.strict = ? GROUP BY u.role",
            (first.data_as_of, self.mode, first.team_color_id, first.formation, int(first.strict)),
        ).fetchall())  # fmt: skip
        mine: dict[str, list[int]] = {}
        for (role, _), c in zip(sq.slot_options, chosen):
            if c and c["salary"] is not None:
                mine.setdefault(role, []).append(c["salary"])
        return [
            {"role": role, "rankers_avg": round(rankers[role], 1), "squad_avg": round(sum(v) / len(v), 1)}
            for role, v in mine.items() if role in rankers and abs(sum(v) / len(v) - rankers[role]) >= SALARY_GAP
        ]  # fmt: skip

    def _spend_targets(self, sq: _Squad) -> dict[str, float]:
        """role → what one card there costs when the budget is split as rankers with a squad of that value split it, scaled so
        the slots this budget pays for (not owned) add up to it. {} for a few slots only, or before the shares are collected."""
        shares = {} if sq.slots else spend_shares(self.conn, sq.limits["price"], self.mode)
        roles = [role for role, options in sq.slot_options if not all(o.get("owned") for o in options)]
        if not roles or any(r not in shares for r in roles):
            return {}
        return {r: sq.limits["price"] * shares[r] / sum(shares[x] for x in roles) for r in roles}

    def _share_options(self, sq: _Squad, knobs: dict[str, Any]) -> list[list[tuple[str, list[dict[str, Any]]]]]:
        """Slot options to try in turn. First without the cards that do not suit their slot's share of the budget: too cheap
        even at SQUAD_MAX_GRADE (1000억 스쿼드의 88억 톱), or over it at the lowest grade; for ST·CAM also those with no grade
        near it (목표 92억에 10강 29억·11강 180억 → 29억에서 멈춘다. 싼 자리는 남은 돈으로 다음 강화를 산다). Then with all cards back one role at
        a time, the smallest share first; last sq.slot_options as they are (the only one without targets). A role the user
        ranks another way, or with too few players left to fill its slots, keeps all its cards."""
        slots, suited = Counter(role for role, _ in sq.slot_options), {}
        for i, (role, options) in enumerate(_card_floor(sq.slot_options)):
            if role not in sq.targets or any(role in knobs.get(k, ()) for k in ("prefer", "high_salary", "save")):
                continue
            left = []
            for o in options:
                top = self._price(o["card"]["sp_id"], SQUAD_MAX_GRADE)
                if top and top["price_bp"] >= sq.targets[role] * SWAP_FLOOR and not self._over_share(sq, role, o["price"] or 0, knobs):
                    left.append(o)
            near = [o for o in left if o.get("owned") or any(t.startswith("include:") for t in o["tags"])  # 넣어 달라는 선수는 랭커가 쓴 카드가 먼저
                    or self._near_share(sq, role, o, knobs)] if SPEND_GROUP.get(role, role) in ("ST", "CAM") else left  # fmt: skip
            players = lambda opts: len({o["entry"]["pid"] for o in opts})  # noqa: E731
            for kept in (near, left):
                if players(kept) >= min(slots[role], players(options)):  # 넣을 선수로 고정한 자리는 그 선수 한 명이면 된다
                    suited[i] = kept
                    break
        roles = sorted({sq.slot_options[i][0] for i in suited}, key=sq.targets.get)
        return [[(role, suited.get(i, options) if role in roles[k:] else options) for i, (role, options) in enumerate(sq.slot_options)]
                for k in range(len(roles) + 1)]  # fmt: skip

    def _near_share(self, sq: _Squad, role: str, o: dict[str, Any], knobs: dict[str, Any]) -> bool:
        """Whether some grade _spend can bring this card to costs about its slot's share of the budget."""
        prices = (self._price(o["card"]["sp_id"], grade) for grade in range(o["card"]["most_used_grade"] or 0, SQUAD_MAX_GRADE + 1))
        return any(p and p["price_bp"] >= sq.targets[role] * SWAP_FLOOR and not self._over_share(sq, role, p["price_bp"], knobs) for p in prices)

    @staticmethod
    def _over_share(sq: _Squad, role: str, price: int, knobs: dict[str, Any]) -> bool:
        """Whether a card at this price takes too much of the budget for its slot (never in a slot the user invests in)."""
        return (role in sq.targets and role not in knobs.get("invest", ())
                and price > sq.targets[role] * (min(sq.slack, SHARE_CAP_GK) if role == "GK" else sq.slack))

    def _use_leftover(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any], *, top: bool = True) -> list[dict[str, Any] | None]:
        """Leftover budget → higher grades, then better cards, then 12·13강 (top): within SHARE_SLACK of the rankers' shares first, then up to
        SHARE_CAP, then without a limit for the slots below their share (but GK) if SPARE_SHARE of the budget is still left."""
        for slack in (sq.slack, SHARE_CAP, float("inf")) if sq.targets else (sq.slack,):
            if slack == float("inf") and sum(c["price"] or 0 for c in chosen if c) > sq.limits["price"] * (1 - SPARE_SHARE):
                break
            now = replace(sq, slack=slack)
            chosen = self._spend(now, chosen, knobs)
            chosen = self._better_cards(now, chosen, knobs)  # 다 11강인데도 남으면 더 좋은 카드로
            if top:
                chosen = self._top_grades(now, chosen, knobs)  # 그래도 남으면 12·13강
        return chosen

    def _spend(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[dict[str, Any] | None]:
        """Leftover budget → higher grades of the picked cards, one grade at a time: the slot the most BP
        below the rankers' share (targets), or without shares the one that buys the most OVR per BP (GRADE_OVR); the more
        used slot on a tie; never the save slots, owned or pinned cards. Stops when no step fits the budget."""
        chosen = list(chosen)
        slots = self._free_slots(sq, chosen, knobs)
        slots.sort(key=lambda i: -_score(chosen[i]))
        while True:
            left = sq.limits["price"] - sum(c["price"] or 0 for c in chosen if c)
            best = None
            for i in slots:
                c, grade = chosen[i], chosen[i]["card"]["most_used_grade"] or 0
                price = self._price(c["card"]["sp_id"], grade + 1) if grade < SQUAD_MAX_GRADE else None
                role = sq.slot_options[i][0]
                if price is None or price["price_bp"] - c["price"] > left or self._over_share(sq, role, price["price_bp"], knobs):
                    continue
                value = (sq.targets[role] - c["price"] if sq.targets
                         else (GRADE_OVR[grade + 1] - GRADE_OVR[grade]) / max(price["price_bp"] - c["price"], 1))  # fmt: skip
                if best is None or value > best[0]:
                    best = (value, i, price)
            if best is None:
                return chosen
            _, i, price = best
            chosen[i] = {**chosen[i], "price": price["price_bp"],
                         "card": {**chosen[i]["card"], "most_used_grade": price["grade"], "price_at_most_used_grade": price}}  # fmt: skip

    @staticmethod
    def _owned_fixes(slot_options, chosen: list[dict[str, Any] | None], limits: dict[str, int]) -> list[dict[str, Any]]:
        """Over a limit only because owned cards are kept: single swaps of one owned card for a card rankers use in that
        slot that bring every limit back, the most used first (at most 3)."""
        total = lambda combo, k: sum(c[k] or 0 for c in combo if c)  # noqa: E731
        out = []
        for i, ((role, options), now) in enumerate(zip(slot_options, chosen)):
            if not now or not now.get("owned"):
                continue
            others = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
            for o in options:
                if o.get("owned") or o["entry"]["pid"] in others:
                    continue
                combo = chosen[:i] + [o] + chosen[i + 1:]
                if all(total(combo, k) <= v for k, v in limits.items()):
                    season = lambda c: (c["card"]["season"] or "").split(" (")[0]  # noqa: E731
                    out.append({"role": role, "from": f"{now['entry']['name']} {season(now)} (급여 {now['salary']})",
                                "to": f"{o['entry']['name']} {season(o)} (급여 {o['salary']})", "usage_rate": _card_usage(o),
                                "price": (o["card"].get("price_at_most_used_grade") or {}).get("price"),
                                "total_salary_after": total(combo, "salary")})  # fmt: skip
        return sorted(out, key=lambda f: -f["usage_rate"])[:3]

    def _free_slots(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[int]:
        """Slots the leftover budget may change: priced, not owned, not saved, not pinned (fixed_grade: include 강화, invest 카드);
        without a limit (_use_leftover's last pass) only those below the rankers' share."""
        save = knobs.get("save", set())
        return [i for i, ((role, _), c) in enumerate(zip(sq.slot_options, chosen))
                if c and c["price"] is not None and not c.get("owned") and not c.get("fixed_grade") and role not in save
                and (not sq.targets or sq.slack < float("inf") or c["price"] < sq.targets[role])]  # fmt: skip

    def _spare(self, sq: _Squad, chosen: list[dict[str, Any] | None], slots: list[int]) -> bool:
        """Whether the leftover budget may go past 11강 (better cards, 12·13강): every card is at 11강 (or has no higher
        price), or SPARE_SHARE of the budget is still left (a card's next grade costs far too much, e.g. 72억 → 440억)."""
        left = sq.limits["price"] - sum(c["price"] or 0 for c in chosen if c)
        if left >= sq.limits["price"] * SPARE_SHARE:
            return True
        return all((chosen[i]["card"]["most_used_grade"] or 0) >= SQUAD_MAX_GRADE
                   or self._price(chosen[i]["card"]["sp_id"], (chosen[i]["card"]["most_used_grade"] or 0) + 1) is None for i in slots)

    def _not_raised(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[dict[str, str]]:
        """Cards left below 11강 although money is left: their next grade costs more than what is left."""
        left = sq.limits["price"] - sum(c["price"] or 0 for c in chosen if c)
        out = []
        for i in self._free_slots(sq, chosen, knobs):
            c = chosen[i]
            grade = c["card"]["most_used_grade"] or 0
            nxt = self._price(c["card"]["sp_id"], grade + 1) if grade < SQUAD_MAX_GRADE else None
            if nxt and nxt["price_bp"] - c["price"] > left:
                out.append({"role": sq.slot_options[i][0], "card": f"{c['entry']['name']} {(c['card'].get('season') or '').split(' (')[0]} {grade}강",
                            "next": f"{grade + 1}강 {format_bp(nxt['price_bp'])} (+{format_bp(nxt['price_bp'] - c['price'])}, 남은 돈 {format_bp(left)})"})  # fmt: skip
        return out

    def _raise_options(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[tuple[int, list[dict[str, Any]]]]:
        """SPARE_SHARE of the budget still left → (slot, cards to raise it to) for the roles furthest below the rankers' share
        (never GK; of two such slots of a role the less used card): the most used cards of a higher OVR that cost about that
        share and fit every limit. Fewer rankers use them than the card picked, so the chatbot weighs it (raise_to)."""
        left = sq.limits["price"] - sum(c["price"] or 0 for c in chosen if c)
        if not sq.targets or left < sq.limits["price"] * SPARE_SHARE:
            return []
        slots: dict[str, int] = {}
        for i in self._free_slots(sq, chosen, knobs):
            role = sq.slot_options[i][0]
            if role != "GK" and chosen[i]["price"] < sq.targets[role] * SWAP_FLOOR:
                slots[role] = min(i, slots.get(role, i), key=lambda j: _card_usage(chosen[j]))
        out = []
        for role, i in sorted(slots.items(), key=lambda s: chosen[s[1]]["price"] - sq.targets[s[0]]):
            now, target = chosen[i], sq.targets[role]
            now_ovr = self._ovr(now["card"]["sp_id"], role, now["card"]["most_used_grade"] or 0) or 0
            others = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
            cards = []
            for o in sorted(sq.slot_options[i][1], key=_card_usage, reverse=True):
                if o["entry"]["pid"] in others or o.get("owned") or o.get("fixed_grade"):
                    continue
                for grade in range(SQUAD_MAX_GRADE, max(BUDGET_MIN_GRADE, knobs.get("min_grade", 0)) - 1, -1):  # 몫 안의 가장 높은 강화
                    price, ovr = self._price(o["card"]["sp_id"], grade), self._ovr(o["card"]["sp_id"], role, grade)
                    if not price or (ovr or 0) <= now_ovr or not target * SWAP_FLOOR <= price["price_bp"] <= min(now["price"] + left, target * SHARE_SLACK):
                        continue
                    new = {**o, "price": price["price_bp"], "card": {**o["card"], "most_used_grade": grade, "price_at_most_used_grade": price}}
                    if self._upgrade_fits(sq, chosen, i, new, knobs):
                        cards.append(new)
                        break
            if cards:
                out.append((i, cards[:MAX_RAISE_CARDS]))
        return out[:MAX_RAISE_SLOTS]

    @staticmethod
    def _raise_key(role: str, o: dict[str, Any]) -> str:
        return f"{role}:{o['entry']['name']}:{(o['card']['season'] or '').split(' (')[0]}:{o['card']['most_used_grade']}"

    def _raise_view(self, sq: _Squad, i: int, was: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
        """One slot's card before and after, for raise_options and raised. OVR only as a difference: the lineup's OVR has the team bonus."""
        role = sq.slot_options[i][0]
        name = lambda o: f"{o['entry']['name']} {(o['card']['season'] or '').split(' (')[0]} {o['card']['most_used_grade']}강"  # noqa: E731
        ovr = [self._ovr(o["card"]["sp_id"], role, o["card"]["most_used_grade"] or 0) or 0 for o in (was, new)]
        return {"raise_to": self._raise_key(role, new), "role": role, "from": name(was), "to": name(new), "price": f"{format_bp(was['price'])} → {format_bp(new['price'])}",
                "extra": format_bp(new["price"] - was["price"]), "usage_rate": f"{_card_usage(was):.1%} → {_card_usage(new):.1%}", "ovr_change": f"{ovr[1] - ovr[0]:+d}"}  # fmt: skip

    @staticmethod
    def _upgrade_fits(sq, chosen, i, new, knobs) -> bool:
        combo = chosen[:i] + [new] + chosen[i + 1:]
        before = sum(c["salary"] or 0 for c in chosen if c)
        return (_fits(combo, sq.limits, sq.reqs)
                and sum(c["salary"] or 0 for c in combo) >= min(before, knobs.get("min_total_salary", 0)))

    def _better_cards(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[dict[str, Any] | None]:
        """Money left after _spend with every card at SQUAD_MAX_GRADE → swap a slot to another card rankers use there
        with a higher OVR at SQUAD_MAX_GRADE, the most OVR per BP first, while every limit and requirement (include,
        chemistry, team color) still holds."""
        chosen, cache = list(chosen), {}

        def variants(o: dict[str, Any], role: str) -> list[tuple[dict[str, Any], int]]:
            """[(option at SQUAD_MAX_GRADE, its OVR)], or [] without a price or OVR."""
            key = (o["card"]["sp_id"], role)
            if key not in cache:
                price = self._price(o["card"]["sp_id"], SQUAD_MAX_GRADE)
                ovr = self._ovr(o["card"]["sp_id"], role, SQUAD_MAX_GRADE) if price else None
                cache[key] = [] if ovr is None else [({**o, "price": price["price_bp"], "card": {
                    **o["card"], "most_used_grade": SQUAD_MAX_GRADE, "price_at_most_used_grade": price}}, ovr)]  # fmt: skip
            return cache[key]

        slots = self._free_slots(sq, chosen, knobs)
        if knobs.get("min_grade", 0) > SQUAD_MAX_GRADE or not self._spare(sq, chosen, slots):  # 예산이 빠듯해 강화를 다 못 올렸으면 카드를 바꾸지 않는다
            return chosen
        while True:
            left = sq.limits["price"] - sum(c["price"] or 0 for c in chosen if c)
            best = None
            for i in slots:
                role, options = sq.slot_options[i]
                now = chosen[i]
                now_ovr = self._ovr(now["card"]["sp_id"], role, now["card"]["most_used_grade"] or 0) or 0
                others = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
                for o in options:
                    if (o["entry"]["pid"] in others or o["card"]["sp_id"] == now["card"]["sp_id"]
                            or o.get("owned") or o.get("fixed_grade") or _score(o) < _score(now)):
                        continue
                    for new, ovr in variants(o, role):  # 남은 돈을 쓰는 단계: 더 비싸고 OVR 높은 카드로만 (싼 카드로 바꾸면 사용률만 떨어진다)
                        if ovr <= now_ovr or not 0 < new["price"] - now["price"] <= left or self._over_share(sq, role, new["price"], knobs):
                            continue
                        if not self._upgrade_fits(sq, chosen, i, new, knobs):
                            continue
                        value = (ovr - now_ovr) / max(new["price"] - now["price"], 1)
                        if best is None or value > best[0]:
                            best = (value, i, new)
            if best is None:
                return chosen
            chosen[best[1]] = best[2]

    def _top_grades(self, sq: _Squad, chosen: list[dict[str, Any] | None], knobs: dict[str, Any]) -> list[dict[str, Any] | None]:
        """Still money left → one slot at a time, the one furthest below the rankers' share first (without shares:
        TOP_GRADE_ORDER, then the rest): its card, or another card rankers
        use there, at 13강 if some ranker starts it at 13강 and it fits (else 12강), the highest OVR at equal or higher objective score; then the next slot."""
        chosen = list(chosen)
        free = self._free_slots(sq, chosen, knobs)
        if not self._spare(sq, chosen, free):
            return chosen
        seen = self._ranker_top_grades()
        rank = {role: n for n, group in enumerate(TOP_GRADE_ORDER) for role in group}

        def order(i: int) -> float:
            role = sq.slot_options[i][0]
            return chosen[i]["price"] / sq.targets[role] if sq.targets else rank.get(role, len(TOP_GRADE_ORDER))

        for i in sorted(free, key=order):
            role, options = sq.slot_options[i]
            now = chosen[i]
            left = sq.limits["price"] - sum(x["price"] or 0 for x in chosen if x)
            if left <= 0:
                break
            now_ovr = self._ovr(now["card"]["sp_id"], role, now["card"]["most_used_grade"] or 0) or 0
            others = {c["entry"]["pid"] for j, c in enumerate(chosen) if c and j != i}
            for grade in range(TOP_GRADE, max(SQUAD_MAX_GRADE + 1, knobs.get("min_grade", 0)) - 1, -1):  # 13강을 먼저, 없으면 12강
                best, best_ovr = None, now_ovr
                for o in [now, *options]:
                    if o is not now and (o["entry"]["pid"] in others or o["card"]["sp_id"] == now["card"]["sp_id"]
                                         or o.get("owned") or o.get("fixed_grade") or _score(o) < _score(now)):
                        continue
                    owners = seen.get((o["card"]["sp_id"], grade))
                    owners = owners if (owners or 0) >= TOP_GRADE_MIN_RANKERS else None
                    price = self._price(o["card"]["sp_id"], grade) if owners else None
                    ovr = self._ovr(o["card"]["sp_id"], role, grade) if price else None
                    if not price or ovr is None or ovr <= best_ovr or price["price_bp"] - now["price"] > left or self._over_share(sq, role, price["price_bp"], knobs):
                        continue
                    new = {**o, "price": price["price_bp"], "top_grade_rankers": owners,
                           "card": {**o["card"], "most_used_grade": grade, "price_at_most_used_grade": price}}  # fmt: skip
                    if self._upgrade_fits(sq, chosen, i, new, knobs):
                        best, best_ovr = new, ovr
                if best:
                    chosen[i] = best
                    break
        return chosen

    def _ranker_top_grades(self) -> dict[tuple[int, int], int]:
        """(sp_id, grade) → rankers who start that card at that 12·13강 in the latest squad snapshot — a 12·13강 card
        some ranker owns is one that can be bought. Cached per snapshot (one query, ~0.05초 over 10,000 squads)."""
        latest = (self.mode, self.conn.execute("SELECT MAX(data_as_of) FROM ranker_squad WHERE mode = ?", (self.mode,)).fetchone()[0])
        if getattr(self, "_top_cache", (None,))[0] != latest:
            rows = self.conn.execute(
                "SELECT p.sp_id, p.sp_grade, COUNT(DISTINCT p.ouid) FROM match_player p"
                " JOIN ranker_squad s ON s.match_id = p.match_id AND s.ouid = p.ouid AND s.mode = ? AND s.data_as_of = ?"
                " WHERE p.sp_grade > ? AND p.starter = 1 GROUP BY 1, 2",
                (*latest, SQUAD_MAX_GRADE),
            ).fetchall()
            self._top_cache = (latest, {(sp, g): n for sp, g, n in rows})
        return self._top_cache[1]

    @staticmethod
    def _grade_changes(sq: _Squad, chosen: list[dict[str, Any] | None]) -> dict[str, list[dict[str, Any]]]:
        """Where the budget put a card's grade above (upgraded) or below (lowered) the grade rankers use most."""
        out: dict[str, list[dict[str, Any]]] = {}
        for (role, _), c in zip(sq.slot_options, chosen):
            if c is None or c.get("ranker_grade") in (None, c["card"]["most_used_grade"]):
                continue
            season, was, now = (c["card"]["season"] or "").split(" (")[0], c["ranker_grade"], c["card"]["most_used_grade"]
            out.setdefault("upgraded" if now > was else "lowered", []).append(
                {"role": role, "player": c["entry"]["name"], "from": f"{season} {was}강", "to": f"{season} {now}강"}
            )
        return out

    @_cached_tool
    def squad_candidates(
        self,
        team_color: str | None = None,
        formation: str | None = None,
        strict: bool = False,
        max_total_price_bp: int | None = None,
        max_total_salary: int | None = None,
        slots: list[str] | None = None,
        chemistry: str | None = None,
        include: list[dict[str, Any]] | str | None = None,
        roles: list[str] | None = None,
        exclude: list[str] | None = None,
        owned: list[dict[str, Any]] | None = None,
        min_grade: int | None = None,
        min_salary: list[dict[str, Any]] | None = None,
        min_weak_foot: list[dict[str, Any]] | None = None,
        min_total_salary: int | None = None,
        trait_rules: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Per slot 3~5 players with the data to judge them; the model picks and check_squad verifies.

        Include the players of a feasible combination when found."""
        knobs = self._squad_knobs(exclude=exclude, trait_rules=trait_rules, min_grade=min_grade, min_salary=min_salary, min_total_salary=min_total_salary, owned=owned,
                                 min_weak_foot=min_weak_foot)
        sq = self._squad_setup(team_color, formation, strict, max_total_price_bp, max_total_salary, slots, chemistry, include, knobs=knobs)
        if isinstance(sq, dict):
            return sq
        if "price" in sq.limits:
            sq.slot_options = self._budget_grades(sq.slot_options, knobs)
        feasible = _choose(sq.slot_options, sq.limits, sq.reqs, knobs.get("min_total_salary", 0))
        wanted = set(self._roles(roles)) if roles else set()  # 바꿀 자리만
        candidates: dict[str, list[dict[str, Any]]] = {}
        for role, n in sq.layout.items():
            if wanted and role not in wanted:
                continue
            options = next(o for r, o in sq.slot_options if r == role)
            by_pid: dict[int, list[dict[str, Any]]] = {}  # 선수마다 그 카드들, 가장 많이 쓰인 시즌 카드 순
            for o in sorted(options, key=_card_usage, reverse=True):
                by_pid.setdefault(o["entry"]["pid"], []).append(o)
            keep = [c["entry"]["pid"] for (r, _), c in zip(sq.slot_options, feasible) if r == role and c]
            keep += [pid for pid, opts in by_pid.items() if any(t.startswith("include:") for o in opts for t in o["tags"])]
            for pid in by_pid:
                if len(set(keep)) >= min(MAX_SQUAD_CANDIDATES, n + 3):
                    break
                keep.append(pid)
            candidates[role] = [self._candidate(role, opts) for pid, opts in by_pid.items() if pid in keep]
        out: dict[str, Any] = {
            "team_color": sq.tc_name, "formation": sq.formation, "formation_source": sq.source, "layout": sq.layout,
            "data_as_of": sq.first.data_as_of, "sample_size": sq.first.sample_size,
            "fallback_to_all_formations": sq.first.fallback,
            "limits": {"max_total_salary": sq.limits.get("salary"),
                       "max_total_price": format_bp(sq.limits["price"]) if "price" in sq.limits else None},
            "candidates": candidates,
            "definitions": {
                "candidates": "자리마다 랭커들이 그 자리에 쓴 선수, 가장 많이 쓰인 시즌 카드 순 (조건에 맞는 카드만)",
                "usage_rate": f"cards마다: 표본 랭커 중 이 시즌 카드를 이 역할로 선발 기용한 비율 (rankers = 그 랭커 수). {SAME_SIDE}",
                "avg_season_win_rate_of_users": "이 선수를 쓴 랭커들의 이번 시즌 승률 평균",
                "avg_rating_in_match": "이 역할 선발 출전의 경기 평점 평균",
                "top10000_stats": "이 선수 카드를 이 자리로 쓴 TOP 10,000 랭커 최근 20경기의 경기당 평균 (matches = 경기 수)",
                "profile": "가장 많이 쓰인 카드의 1강 기준 요약 능력치·키·개인기·주발·신규특성",
                "cards": "고를 수 있는 시즌 카드: 시즌, 그 카드를 쓴 랭커 수·비율, 추천 강화(grade), 그 강화 시세, 급여",
            },
            "note": "고른 선수는 check_squad에 같은 조건과 picks로 넘겨 검사하고, ok인 라인업만 답한다",
        }
        if sq.usage_id == ALL_RANKERS and sq.first.data_as_of:
            out["ranking_scope"] = squad_range(self.conn, sq.first.data_as_of, self.mode)
        if sq.fits and not sq.season_rule:
            out["team_color_rule"] = f"{sq.tc_name}: 모두 그 {'클럽 경력(임대 포함)' if sq.tc.category == 'club' else '국적'} 카드 (후보는 이미 그 카드만)"
        if sq.season_rule:
            out["season_rule"] = {"team_color": sq.tc_name, "target": sq.reqs["season"], "need": self._special_need(sq.tc.name),
                                  "how": "cards의 season_team_color가 true인 카드가 그 시즌 카드"}  # fmt: skip
        if sq.chem:
            out["chemistry"] = {"team_color": sq.chem["name"], "need": sq.reqs["chem"], "levels": sq.chem["levels"],
                                "how": "chemistry_member가 true인 선수가 케미 명단"}  # fmt: skip
        if sq.must:
            out["include"] = sq.must
            if sq.include_resolved:
                out["include_resolved"] = {**sq.include_resolved, "note": "이름이 여러 선수에 걸려 이 팀컬러 소속·이 범위 랭커 기록으로 한 명을 골라 넣음. 답에서 한 줄로 밝힐 것"}
        return out

    def _candidate(self, role: str, options: list[dict[str, Any]]) -> dict[str, Any]:
        """One player of squad_candidates: usage, win rate, rating, match stats, card profile — in that order."""
        e = options[0]["entry"]
        out: dict[str, Any] = {
            "player": e["name"], "avg_season_win_rate_of_users": e.get("avg_season_win_rate_of_users"), "avg_rating_in_match": e.get("avg_rating_in_match"),
        }  # fmt: skip
        if ROLE_MATCH_STATS.get(role) and (stats := ranker_stats_summary(self.conn, {o["card"]["sp_id"] for o in options}, set(ROLES[role]), match_type=MATCH_TYPES[self.mode])):
            out["top10000_stats"] = {"matches": stats["matches"], **{k: stats[k] for k in ROLE_MATCH_STATS[role]}}
        if profile := self._card_profile(options[0]["card"]["sp_id"]):
            out["profile"] = {
                **profile["summary"], "height": profile["height"], "skill_moves": profile["skill_moves"], "foot": profile["foot"],
                "new_traits": [t for t in profile["traits"] if t in NEW_TRAITS],
            }  # fmt: skip
        if any("chem" in o["tags"] for o in options):
            out["chemistry_member"] = True
        out["cards"] = [
            {"season": o["card"]["season"], "rankers": o["card"]["rankers"], "usage_rate": _card_usage(o), "grade": o["card"]["most_used_grade"],
             "price": (o["card"]["price_at_most_used_grade"] or {}).get("price"), "salary": o["salary"],
             **({"season_team_color": True} if "season" in o["tags"] else {})}
            for o in options[:3]
        ]  # fmt: skip
        return out

    def _upgrades(self, sq: _Squad, chosen, left_bp: int, left_salary: int | None) -> dict[str, dict[str, Any]]:
        """What the leftover budget could buy per lineup card: the next grades of the same card and the player's other
        cards rankers used there (price and salary changes). Only what fits the leftover budget, a few per slot; for GK only
        up to SHARE_CAP_GK (the chatbot took a keeper from this list: 첼시 20억 → 10강 3억)."""
        out: dict[str, dict[str, Any]] = {}
        for (role, options), c in zip(sq.slot_options, chosen):
            if c is None or c["price"] is None:
                continue
            card, base = c["card"], c["price"]
            most = base + left_bp if role != "GK" or role not in sq.targets else min(base + left_bp, sq.targets[role] * SHARE_CAP_GK)
            grades = []
            for g in range((card["most_used_grade"] or 0) + 1, SQUAD_MAX_GRADE + 1):
                price = self._price(card["sp_id"], g)
                if price is None or price["price_bp"] > most or len(grades) == MAX_UPGRADES:
                    break
                if price["price_bp"] <= base:  # 시세가 거꾸로인 강화(매물 차이)는 올리는 비용이 아니라 건너뛴다
                    continue
                grades.append({"grade": g, "price": price["price"], "extra": format_bp(price["price_bp"] - base)})
            seasons = [
                {"season": o["card"]["season"], "grade": o["card"]["most_used_grade"],
                 "price": o["card"]["price_at_most_used_grade"]["price"], "extra": format_bp(o["price"] - base),
                 "salary": o["salary"], "extra_salary": (o["salary"] or 0) - (c["salary"] or 0)}
                for o in options
                if o["entry"]["pid"] == c["entry"]["pid"] and o["card"]["sp_id"] != card["sp_id"]
                and o["price"] is not None and base < o["price"] <= most
            ][:MAX_UPGRADES]  # fmt: skip
            if grades or seasons:
                key = f"{role} {c['entry']['name']}"
                out[key] = {"now": f"{(card['season'] or '').split(' (')[0]} {card['most_used_grade']}강", **({"grade_up": grades} if grades else {}),
                            **({"other_seasons": seasons} if seasons else {})}  # fmt: skip
        if out and left_salary is not None:
            out["_note"] = {"text": f"강화는 급여가 그대로, 시즌을 바꾸면 extra_salary만큼 급여가 바뀐다 (남은 급여 {left_salary})"}
        return out

    @_cached_tool
    def check_squad(
        self,
        picks: list[dict[str, Any]],
        team_color: str | None = None,
        formation: str | None = None,
        strict: bool = False,
        max_total_price_bp: int | None = None,
        max_total_salary: int | None = None,
        slots: list[str] | None = None,
        chemistry: str | None = None,
        include: list[dict[str, Any]] | str | None = None,
        exclude: list[str] | None = None,
        owned: list[dict[str, Any]] | None = None,
        min_grade: int | None = None,
        min_salary: list[dict[str, Any]] | None = None,
        min_weak_foot: list[dict[str, Any]] | None = None,
        min_total_salary: int | None = None,
        trait_rules: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Validate the submitted lineup and grades against the hard squad rules."""
        if not isinstance(picks, list) or not all(isinstance(p, dict) for p in picks):
            raise ToolError("picks는 [{role, player, season, grade}] 목록 (예: [{'role': 'ST', 'player': '홀란', 'season': '25 UCL'}])")
        names = ["".join(str(p.get("player") or "").replace("★", "").split()) for p in picks]  # 답 표의 케미 표시 ★는 이름이 아니다
        knobs = self._squad_knobs(exclude=exclude, trait_rules=trait_rules, min_grade=min_grade, min_salary=min_salary,
                                 min_total_salary=min_total_salary, owned=owned, min_weak_foot=min_weak_foot)
        sq = self._squad_setup(team_color, formation, strict, max_total_price_bp, max_total_salary, slots, chemistry, include, names,
                               knobs=knobs, checking=True)
        if isinstance(sq, dict):
            return {"ok": False, "problems": [sq["note"]], **sq}
        free: dict[str, list[int]] = defaultdict(list)  # 역할 → 아직 빈 자리
        for i, (role, _) in enumerate(sq.slot_options):
            free[role].append(i)
        chosen: list[dict[str, Any] | None] = [None] * len(sq.slot_options)
        problems = []
        for pick, name in zip(picks, names):
            label = f"{pick.get('role')} {pick.get('player')}"
            roles = resolve_roles(str(pick.get("role") or ""))
            role = roles[0] if roles and len(roles) == 1 else None
            if role not in free:
                problems.append(f"{label}: 이 포메이션의 자리가 아님 (자리: {', '.join(f'{r}×{n}' for r, n in sq.layout.items())})")
                continue
            if not free[role]:
                problems.append(f"{label}: {role} 자리는 {sq.layout[role]}개뿐")
                continue
            options = sq.slot_options[free[role][0]][1]
            matches = [o for o in options if name and name in "".join((o["entry"]["name"] or "").split())]
            season = "".join(str(pick.get("season") or "").split()).casefold()
            if matches and season:
                same = _season_hits(season, matches, lambda o: o["card"]["season"], self._season_is_exact(season))
                if not same and pick.get("owned") and not matches[0].get("owned"):  # 가진 카드: 랭커들이 이 자리에 안 쓴 시즌이어도 수집된 카드에서 (recommend_squad의 owned와 같게)
                    found = self._owned_cards(matches[0]["entry"]["pid"], season, sq.fits if not sq.season_rule else None)
                    same = [{**matches[0], "card": c, "salary": c["salary"], "price": None,
                             "tags": {"chem"} & matches[0]["tags"] | ({"season"} if sq.season_rule and sq.fits(c["sp_id"]) else set())}
                            for c in found[:1] if self._matches_card_rules(role, c, sq.knobs)]  # fmt: skip
                matches = same
                if not matches:
                    problems.append(f"{label}: '{pick.get('season')}' 카드는 이 범위 랭커들이 이 자리에 쓴 카드가 아님 "
                                    "(squad_candidates의 cards에서 고르거나, 사용자가 가진 카드면 owned: true)")
                    continue
            if not matches:
                problems.append(f"{label}: 이 범위 랭커들이 {role}에 쓴 선수가 아니거나 조건(팀컬러 소속 등)에 맞는 카드가 없음")
                continue
            o = matches[0]
            if pick.get("grade") is not None:
                grade = int(pick["grade"])
                if not 1 <= grade <= TOP_GRADE:
                    problems.append(f"{label}: 강화는 1~{TOP_GRADE} 사이여야 함")
                    continue
                if grade != o["card"]["most_used_grade"]:
                    if o.get("owned") and any(own["grade"] for own in knobs.get("owned", []) if own["name"] in "".join(o["entry"]["name"].split())):
                        problems.append(f"{label}: 가진 카드의 강화와 다름")
                        continue
                    card = self._at_grade(o["card"], grade)
                    o = {**o, "price": _price_bp(card), "card": card}
            if pick.get("owned") or o.get("owned"):
                o = {**o, "price": 0, "owned": True}
            card = o["card"]
            include_tags = {f"include:{n}" for n in sq.must if n in "".join(o["entry"]["name"].split())
                            and sq.pinned_roles.get(n, role) == role
                            and (not sq.must_grade.get(n) or _grade(card) in sq.must_grade[n])
                            and (not sq.must_season.get(n) or any(
                                _season_hits(season, [card], lambda c: c["season"], self._season_is_exact(season))
                                for season in sq.must_season[n]))}  # fmt: skip
            o = {**o, "tags": {t for t in o["tags"] if not t.startswith("include:")} | include_tags}
            chosen[free[role].pop(0)] = o
        out = self._squad_result(sq, chosen, checking=True)
        problems += self._squad_problems(sq, chosen, out, knobs)
        if owned := [c["entry"]["name"] for c in chosen if c and c.get("owned")]:
            out["owned"] = {"players": owned, "note": "이미 가진 카드라 총액·남은 예산에서 시세를 뺌"}
        return {"ok": not problems, "problems": problems, **out}

    @staticmethod
    def _squad_problems(sq: _Squad, chosen, out: dict[str, Any], knobs: dict[str, Any]) -> list[str]:
        missing = Counter(role for (role, _), c in zip(sq.slot_options, chosen) if c is None)
        problems = [f"{role} {n}자리가 비었음" for role, n in missing.items()]
        counts = Counter(c["entry"]["pid"] for c in chosen if c)
        twice = {c["entry"]["name"] for c in chosen if c and counts[c["entry"]["pid"]] > 1}
        if twice:
            problems.append(f"같은 선수를 두 자리에: {', '.join(sorted(twice))}")
        for kind, cap in sq.limits.items():
            spent = sum(c[kind] or 0 for c in chosen if c)
            if spent > cap:
                problems.append(f"총 급여 {spent} > 상한 {cap}" if kind == "salary" else f"총액 {format_bp(spent)} > 예산 {format_bp(cap)}")
        if (rule := out.get("season_rule")) and not rule["active"]:
            problems.append(f"{rule['team_color']} 시즌 카드 {rule['players']}명 — 최고 단계 {rule['need']}명 미달 (지금 {rule['effect']})")
        if (c := out.get("chemistry")) and not c["active"]:
            problems.append(f"{c['team_color']} 케미 명단 {len(c['players_in_lineup'])}명 — 발동 인원 {c['need']}명 미달")
        problems += [f"'{n}'를 넣어 달라고 했는데 빠짐" for n, got in (out.get("include") or {}).items() if got is None]
        if out["total_salary"] < (floor := knobs.get("min_total_salary", 0)):
            problems.append(f"총 급여 {out['total_salary']} < 하한 {floor}")
        if grade := knobs.get("min_grade"):
            problems += [f"{role} {c['entry']['name']}: {grade}강 미만" for (role, _), c in zip(sq.slot_options, chosen)
                         if c and _grade(c["card"]) < grade]
        return problems

    @_cached_tool
    def diagnose_team(self, picks: list[dict[str, Any]], team_color: str | None = None, formation: str | None = None,
                      free_salary: int | None = None) -> dict[str, Any]:  # fmt: skip
        """A user's starting XI against the rankers of its team color, in one call: per starter, its rank among the players
        rankers use in that role and the players they use more (not already in the team). With `free_salary`: also the
        single swaps that free that much salary (salary_savers)."""
        if not isinstance(picks, list) or not all(isinstance(p, dict) for p in picks):
            raise ToolError("picks는 [{role, player, season, grade}] 목록 (사용자 팀 블록의 선발)")
        roles = []
        for p in picks:
            found = resolve_roles(str(p.get("role") or ""))
            if not found or len(found) != 1:
                raise ToolError(f"'{p.get('role')}'는 자리 하나가 아님 (예: ST, RW, CB)")
            roles.append(found[0])
        names = ["".join(str(p.get("player") or "").replace("★", "").split()) for p in picks]  # 답 표의 케미 표시 ★는 이름이 아니다
        sq = self._squad_setup(team_color, formation, False, None, None, roles, None, None, names)
        if isinstance(sq, dict):
            return sq
        by_role = dict(sq.slot_options)
        mine = [n for n in names if n]

        def card(o: dict[str, Any]) -> dict[str, Any]:
            c = o["card"]
            return {"season": c["season"], "grade": c["most_used_grade"], "price": (c["price_at_most_used_grade"] or {}).get("price"), "salary": o["salary"]}

        def same(o: dict[str, Any], name: str, season: str) -> bool:  # 사용자의 그 카드인가 (시즌을 모르면 선수만)
            if not name or name not in "".join((o["entry"]["name"] or "").split()):
                return False
            return not season or season in "".join((o["card"]["season"] or "").split()).casefold()

        # 사용자 카드의 급여: 랭커가 쓰지 않은 카드여도 카드 표에서 (없으면 아래에서 랭커 카드의 값)
        cards = [self._season_card(n, str(p.get("season"))) if n and p.get("season") else {} for p, n in zip(picks, names)]
        own = [c.get("salary") for c in cards]
        # 권하는 카드는 이 팀 금액대에서만 (팀의 시세를 하나도 모르면 거르지 않는다)
        prices = [parse_bp(c.get("prices", {}).get(f"{p.get('grade')}강", "0")) for p, c in zip(picks, cards)]
        total = sum(prices)
        slots, savers = [], []
        used_by_role: dict[str, list[dict[str, Any]]] = {}
        for pick, name, role in zip(picks, names, roles):
            if role not in used_by_role:
                # 같은 역할의 자리들은 시즌 카드 후보와 사용 순위를 함께 쓴다.
                used, seen = [], set()
                for o in by_role.get(role, []):
                    for c in o["entry"]["cards"]:
                        if c["sp_id"] not in seen and (not sq.fits or sq.season_rule or sq.fits(c["sp_id"])):
                            seen.add(c["sp_id"])
                            used.append({**o, "card": c, "salary": c["salary"]})
                used_by_role[role] = sorted(used, key=_card_usage, reverse=True)
            used = used_by_role[role]
            season = "".join(str(pick.get("season") or "").split()).casefold()
            at = next((i for i, o in enumerate(used) if same(o, name, season)), None)
            row: dict[str, Any] = {"role": role, "player": pick.get("player"), "season": pick.get("season"), "grade": pick.get("grade")}
            if at is None:
                row["note"] = "이 범위 랭커들이 이 자리에 이 시즌 카드를 쓴 기록이 없음 (또는 이 팀컬러 소속 카드가 아님)"
                if other := next((o for o in used if same(o, name, "")), None):  # 같은 선수의 다른 시즌 카드는 쓰였으면 알린다
                    row["note"] += f". 랭커들은 이 자리에 이 선수를 {other['card']['season']} 카드로 씀 ({_card_usage(other):.1%})"
            else:
                o = used[at]
                row.update(usage_rank=at + 1, usage_rate=_card_usage(o), rankers=o["card"]["rankers"], rankers_card=card(o))
            others = [o for o in used[:at] if not any(n in "".join((o["entry"]["name"] or "").split()) for n in mine)]
            if total:
                low, high = swap_range(role, prices[len(slots)], total)
                others = [{**o, "card": c} for o in others if (c := self._in_range(o["card"], low, high))]
            row["used_more"] = [{"player": o["entry"]["name"], "usage_rate": _card_usage(o), **card(o)} for o in others[:3]]
            slots.append(row)
            now = own[len(slots) - 1] if own[len(slots) - 1] is not None else (used[at]["salary"] if at is not None else None)
            if free_salary and now is not None:
                # 급여를 그만큼 덜 쓰는 카드: 같은 선수의 다른 시즌 먼저, 그다음 많이 쓰인 순 (팀의 다른 자리 선수는 제외)
                cheaper = [(same(o, name, ""), o) for o in used  # 랭커 한두 명만 쓴 카드는 근거가 약해 뺀다
                           if o["salary"] is not None and o["salary"] <= now - int(free_salary) and o["card"]["rankers"] >= 3]
                cheaper = [(own, o) for own, o in cheaper if own or not any(n in "".join((o["entry"]["name"] or "").split()) for n in mine)]
                if total:
                    cheaper = [(own, {**o, "card": c}) for own, o in cheaper if (c := self._in_range(o["card"], 0, high))]
                cheaper = [x for x in cheaper if x[0]][:1] + [x for x in cheaper if not x[0]][:2]  # used는 많이 쓰인 순
                savers += [{"role": role, "from": f"{pick.get('player')} {pick.get('season') or ''} (급여 {now})".replace("  ", " "),
                            "to": o["entry"]["name"], **card(o), "saves": now - o["salary"], "usage_rate": _card_usage(o),
                            "rankers": o["card"]["rankers"], "same_player": own}
                           for own, o in cheaper]  # fmt: skip
        extra: dict[str, Any] = {}
        if free_salary:
            extra["salary_savers"] = sorted(savers, key=lambda s: (not s["same_player"], -s["usage_rate"]))[:10]
            extra["salary_savers_note"] = (
                f"한 자리만 바꿔 급여 {free_salary} 이상을 비우는 교체 (같은 선수의 다른 시즌 먼저, 그다음 사용률 순. 랭커 3명 이상이 쓴 카드만). "
                "사용자가 빼거나 바꾸려는 선수의 자리는 답에서 제외. 표: 자리 | 지금 카드(급여) | 바꿀 카드(급여) | 줄어드는 급여 | 사용률 | 시세"
            )
        return {
            "team_color": sq.tc_name, "formation": sq.formation or "전체", "data_as_of": sq.first.data_as_of,
            "sample_size": sq.first.sample_size, "fallback_to_all_formations": sq.first.fallback, "slots": slots, **extra,
            "definitions": {
                "usage_rank": "이 범위 랭커들이 그 자리에 쓴 시즌 카드 중 사용 순위 (1 = 가장 많이 씀, 같은 선수도 시즌이 다르면 다른 카드)",
                "usage_rate": f"표본 랭커 중 이 시즌 카드를 이 자리에 선발로 쓴 비율 (선수가 아니라 그 시즌 카드 기준). {SAME_SIDE}",
                "rankers_card": "순위를 매긴 카드: 시즌·랭커들이 가장 많이 쓴 강화와 그 시세·급여",
                "used_more": "이 자리에 이 카드보다 많이 쓰이는 시즌 카드 (사용자 팀에 이미 있는 선수와 이 팀 금액대를 벗어난 카드 제외, 강화도 금액대에 맞춤, 최대 3장)",
            },
            "note": "사용률 순위가 낮은 자리가 랭커 기준 약점 후보 (능력치가 아니라 사용 기록 기준). 대안은 used_more, 더 찾을 때만 그 자리로 recommend_players",
        }  # fmt: skip

    def _unused_options(self, name: str, season: str | None, grade: int, fixed: bool, fits: Callable[[int], bool] | None, owned: bool = False) -> list[dict[str, Any]]:
        """Options for a player to include beyond the cards rankers used in that slot: his collected cards (of `season`)
        at `grade` that have a price, higher OVR scored a little higher (no ranker usage, so ranker cards that fit win).
        owned: the user's own cards — price 0, no market price needed, every season if `season` is empty."""
        rows = self.conn.execute(
            "SELECT pid, name FROM card WHERE REPLACE(name, ' ', '') LIKE ? GROUP BY pid ORDER BY COUNT(*) DESC", (f"%{name}%",)
        ).fetchall()  # ponytail: 이름이 겹치면(_require_one_player를 통과한 경우) 그 팀컬러 카드가 있는 선수 중 카드가 가장 많은 선수
        row = next((r for r in rows if fits is None or any(fits(c[0]) for c in self.conn.execute("SELECT spid FROM card WHERE pid = ?", (r["pid"],)))), None)
        if row is None:
            return []
        entry = {"name": row["name"], "pid": row["pid"], "rankers": 0, "usage_rate": 0.0, "cards": []}
        ovr = dict(self.conn.execute("SELECT spid, ovr FROM card WHERE pid = ?", (row["pid"],)).fetchall())
        options = []
        for c in self._owned_cards(row["pid"], season or "", fits):
            price = self._price(c["sp_id"], grade)
            if price is None and not owned:
                continue
            card = {**c, "most_used_grade": grade, "price_at_most_used_grade": price}
            options.append({"entry": entry, "card": card, "price": 0 if owned else price["price_bp"], "salary": c["salary"],
                            "tags": {f"include:{name}"}, **({"fixed_grade": True} if fixed else {}), **({"owned": True, **({"season_assumed": True} if not season else {})} if owned else {}),
                            "score": (ovr.get(c["sp_id"]) or 0) * 1e-6})  # fmt: skip
        return options

    def _owned_cards(self, pid: int, season: str, fits: Callable[[int], bool] | None) -> list[dict[str, Any]]:
        """A card the user owns that rankers did not use there: looked up among all collected cards of the player."""
        cards = []
        rows = self.conn.execute(
            "SELECT c.spid, c.salary, c.season_id, COALESCE(s.class_name, c.season_code) FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
            " WHERE c.pid = ?", (pid,),
        ).fetchall()  # fmt: skip
        for sp_id, salary, season_id, name in _season_hits(season, rows, lambda r: r[3], self._season_is_exact(season)) if season else rows:
            if fits is None or fits(sp_id):
                cards.append({"sp_id": sp_id, "season": name, "season_img": self._season_img(season_id), "rankers": 0,
                              "avg_grade": None, "most_used_grade": None, "price_at_most_used_grade": None, "salary": salary})  # fmt: skip
        return cards

    def _matches_card_rules(self, role: str, card: dict[str, Any], knobs: dict[str, Any]) -> bool:
        floor = knobs.get("min_salary", {}).get(role, 0)
        if foot := knobs.get("min_weak_foot", {}).get(role):
            card["weak_foot"] = self._weak_foot(card["sp_id"])
            if (card["weak_foot"] or 0) < foot:
                return False
        rules = knobs.get("trait_rules", {})
        return ((card["salary"] or 0) >= floor
                and all(self._with_traits(card, traits) for traits in rules.get("*", []) + rules.get(role, [])))

    def _score_options(self, role: str, options: list[dict[str, Any]], knobs: dict[str, Any]) -> None:
        """Apply the single requested ranking preference for this role."""
        if not options:
            return
        top_usage = max(_card_usage(o) for o in options) or 1
        if stat := knobs.get("prefer", {}).get(role):
            details = _card_details(self.conn, {o["card"]["sp_id"] for o in options})
            values = {o["card"]["sp_id"]: stat_value(details.get(o["card"]["sp_id"]), stat) for o in options}
            known = [v for v in values.values() if v is not None]
            low, high = (min(known), max(known)) if known else (0, 0)
            for o in options:
                v = values[o["card"]["sp_id"]]
                level = (v - low) / (high - low) if v is not None and high > low else 0.0
                o["score"] = 0.7 * level + 0.3 * _card_usage(o) / top_usage  # ponytail: 고정 가중치 0.7/0.3
                o["preferred_stat"] = {stat: v if v is not None else "미수집"}  # 답의 표에 그 능력치 열로 (1강 기준)
        if role in knobs.get("high_salary", ()):  # 고급여: 급여 높은 카드부터 (사용률도 조금)
            low, high = min(o["salary"] or 0 for o in options), max(o["salary"] or 0 for o in options)
            for o in options:
                level = ((o["salary"] or 0) - low) / (high - low) if high > low else 0.0
                o["score"] = 0.7 * level + 0.3 * _card_usage(o) / top_usage  # ponytail: prefer와 같은 고정 가중치
        if role in knobs.get("save", ()):
            most = max((o["price"] or 0) for o in options) or 1
            for o in options:
                o["score"] = 0.001 * (1 - (o["price"] or 0) / most)  # 사용률은 거의 보지 않고 싼 카드부터

    def _include_specs(self, include: Any) -> list[dict[str, Any]]:
        """include as a list of {player, role, seasons, grades} — also the older text form '이름:자리:시즌:11강, 이름'."""
        if not include:
            return []
        if isinstance(include, list):
            return [x if isinstance(x, dict) else {"player": x} for x in include]
        specs = []
        for n in re.split(r"[,/+]", str(include)):
            name, *rest = n.split(":")
            spec: dict[str, Any] = {"player": name}
            for part in filter(None, ("".join(x.split()) for x in rest)):
                if (resolved_roles := resolve_roles(part)) and len(resolved_roles) == 1:
                    spec["role"] = resolved_roles[0]
                elif m := re.fullmatch(r"(\d{1,2})(?:강|카)?", part):
                    spec.setdefault("grades", []).append(int(m[1]))
                elif self._season_known(part):
                    spec.setdefault("seasons", []).append(part)
                else:  # 모르는 값을 시즌으로 받아 조용히 빼지 않는다 ("음바페:11"이 "11 시즌 카드 없음"이 되던 일)
                    raise ToolError(
                        f"include의 '{part}'는 자리·시즌·강화 중 무엇인지 알 수 없음. include는 [{{player, role, seasons, grades}}] 목록으로"
                        " 넘길 것. 사용자의 바람이 이 형식으로 안 되면 억지로 넣지 말고 답에서 반영하지 못했다고 말할 것"
                    )
            specs.append(spec)
        return specs

    def _squad_setup(
        self, team_color, formation, strict, max_total_price_bp, max_total_salary, slots, chemistry, include,
        names: Iterable[str] = (), knobs: dict[str, Any] | None = None, pick: bool = False, checking: bool = False,
    ) -> _Squad | dict[str, Any]:
        """Scope, slots, rules and options shared by the squad tools; a dict = nothing to choose from (the tool's
        result as it is). `names` (띄어쓰기 없는 이름): players to look up beyond the usual top candidates (check_squad).
        A wide or full-back slot takes the players rankers used anywhere in its PREFER_FAMILIES family: the same spot is
        recorded as RM, RAM or RW from squad to squad (4-2-2-2의 오른쪽: RM 62%, RAM 34%, RW 4%)."""
        names = [n for n in names if n]
        chem = self._chemistry(chemistry) if chemistry else None
        # 꼭 넣을 선수 (이름 일부, 띄어쓰기 무시): role이면 그 자리에만, seasons면 그 시즌 카드 중에서, grades면 그 강화 중에서
        must, pinned, wanted_season, wanted_grade, resolved = [], {}, {}, {}, {}
        for spec in self._include_specs(include):
            if not (name := "".join(str(spec.get("player") or "").split())):
                continue
            if not self._player_known(name):
                raise ToolError(f"include의 {self._name_hint(spec['player'])}")
            if full := self._require_one_player(name, team_color):
                resolved[name] = full
                name = full
            must.append(name)
            if role := "".join(str(spec.get("role") or "").split()).upper():
                resolved_roles = resolve_roles(role)
                if not resolved_roles or len(resolved_roles) != 1:
                    raise ToolError(f"include의 role '{role}'는 역할이 아님 (GK·CB·RB·DM·CAM·ST 같은 역할)")
                pinned[name] = resolved_roles[0]
            for season in spec.get("seasons") or []:
                # 도구 결과의 표기 "LOL (LEGEND OF THE LOAN)"을 그대로 넘겨도 코드("LOL")만 쓴다
                key = "".join(str(season).partition(" (")[0].split()).casefold()
                # 캔버스의 카드 시즌 코드(EVO_CU, ICONTM_B)는 랭커 기록의 시즌 이름(EVO-CU, ICON TM(제한))과 달라 그 이름으로 바꾼다
                row = self.conn.execute(
                    "SELECT s.class_name FROM card c JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE LOWER(c.season_code) = ? AND s.class_name IS NOT NULL LIMIT 1", (key,)).fetchone()  # fmt: skip
                if row:
                    key = "".join(row[0].partition(" (")[0].split()).casefold()
                if not self._season_known(key):
                    raise ToolError(f"include의 시즌 '{season}'을 알 수 없음 (예: 'UC', '26 TOTS'). get_player_detail로 그 선수의 시즌을 확인할 것")
                wanted_season.setdefault(name, []).append(key)
            for grade in spec.get("grades") or []:
                if not 1 <= int(grade) <= TOP_GRADE:
                    raise ToolError(f"include의 강화 {grade}는 1~{TOP_GRADE} 사이여야 함")
                wanted_grade.setdefault(name, []).append(int(grade))
        knobs = knobs or {}
        owned = knobs.get("owned", [])
        include_clubs = None
        if must and not chem and not slots and self._scope(team_color)[0] == ALL_RANKERS:
            # "굴리트 포함 스쿼드"처럼 팀컬러 없이 선수만 받았으면 그 선수가 뛴 클럽 중 랭커가 그 선수를 가장 많이 쓰는 클럽 팀컬러
            include_clubs = self._include_clubs(must)
            if include_clubs:
                team_color = include_clubs[0].id
        for o in owned:
            if o["name"] not in must and (full := self._require_one_player(o["name"], team_color)):
                resolved[o["name"]] = o["name"] = full
        must += [o["name"] for o in owned if o["name"] not in must]  # 가진 카드도 꼭 넣는다
        derived = self._chemistry_club(chem) if chem and self._scope(team_color)[0] == ALL_RANKERS else None
        if derived:  # "21-22 롬바르디아 FC"·"리버풀 중원 트리오" 케미만 받았으면 그 클럽 팀컬러도 지킨다 (나머지도 그 클럽 경력)
            team_color = derived.id
        picked: dict[str, Any] = {}
        if pick and team_color is None and not must and not chem and not slots and (drawn := self._random_team_color()):
            team_color = drawn["id"]  # 팀컬러를 말하지 않은 스쿼드: 랭커 사용 인원에 비례해 클럽·국가 팀컬러 하나
            picked["team_color"] = {"share": drawn["share"], "usage_rank": drawn["usage_rank"]}
        tc_id, tc_name = self._scope(team_color)
        tc = next((t for t in self.catalog.entries if t.id == tc_id), None)
        if "team_color" in picked:
            picked["team_color"]["name"] = tc_name
        # 팀컬러 규칙: 클럽·국가는 11명 전원 그 소속 카드만, 시즌 단일(스페셜)은 11명을 노리되 발동 인원 이상
        fits = self._team_color_cards(tc) if tc else None
        season_rule = tc is not None and tc.category == "special"
        # 시즌 단일은 그 팀컬러 랭커가 적은 경우가 많아, 후보는 전체 랭커가 쓴 카드에서 그 시즌 카드를 찾는다
        usage_id = ALL_RANKERS if season_rule else tc_id
        members = frozenset(p["pid"] for p in chem["players"]) if chem else frozenset()
        formation = normalize_formation(formation)
        source = "requested"
        layout_squads = None
        if slots is not None:
            layout = self._slots(slots)
            source = "slots"
        else:
            if formation is None:
                formation, source = self._most_used_formation(usage_id), "most_used"
            if formation is None:
                return {"team_color": tc_name, "lineup": [], "note": "이 범위는 스쿼드가 수집·집계되지 않음"}
            layout, layout_squads = self._role_slots(formation)
            if not layout:
                return {
                    "team_color": tc_name, "formation": formation, "lineup": [],
                    "note": f"{formation}으로 실제 경기한 스쿼드가 수집되지 않아 포지션 구성을 알 수 없음",
                }  # fmt: skip
        setup_notes = []
        if pref := knobs.get("prefer"):  # "RW:크로스"인데 4-2-2-2면 RM에: 같은 쪽 자리로 옮기고, 없는 자리는 알린다 (조용히 버리지 않는다)
            moved = {r: stat for r, stat in pref.items() if r in layout}
            for r, stat in pref.items():
                if r not in layout:
                    twin = next((t for family in PREFER_FAMILIES if r in family for t in family if t in layout), None)
                    if twin:
                        if twin in moved and moved[twin] != stat:
                            raise ToolError(f"{twin}: prefer 능력치가 겹칩니다")
                        moved[twin] = stat
                    else:
                        setup_notes.append(f"prefer의 {r}는 이 포메이션에 없는 자리라 반영하지 않음 (자리: {', '.join(layout)})")
            knobs = {**knobs, "prefer": moved}
        if foot := knobs.get("min_weak_foot"):  # "RW 양발"인데 4-2-2-2면 RM에: 없는 자리의 카드 조건도 같은 쪽 자리로 합친다
            moved = dict(foot)
            for r, v in foot.items():
                if r not in layout:
                    for twin in _same_side(r):
                        if twin in layout:
                            moved[twin] = max(moved.get(twin, 0), v)
            knobs = {**knobs, "min_weak_foot": moved}
        if traits := knobs.get("trait_rules"):
            moved = {r: list(v) for r, v in traits.items()}
            for r, v in traits.items():
                if r not in layout:
                    for twin in _same_side(r):
                        if twin in layout:
                            bucket = moved.setdefault(twin, [])
                            bucket.extend(x for x in v if x not in bucket)
            knobs = {**knobs, "trait_rules": moved}
        for role in layout:
            preferences = [k for k in ("prefer", "high_salary", "save", "invest") if role in knobs.get(k, ())]
            if len(preferences) > 1:
                raise ToolError(f"{role}: 순위 조건이 겹칩니다 ({', '.join(preferences)})")
        reqs = {"chem": min(lv["players"] for lv in chem["levels"])} if chem else {}  # 케미: 첫 단계 발동 인원
        reqs.update({f"include:{name}": 1 for name in must})  # 꼭 넣을 선수: 이름이 맞는 선수 한 명씩
        if season_rule:
            reqs["season"] = min(sum(layout.values()), self._special_need(tc.name))
        auto_cap = not slots and max_total_salary is None
        if auto_cap:  # 선발 11명은 사용자가 말하지 않으면 게임의 팀 급여 상한 (말하면 그 값을 따르고 결과에 경고)
            max_total_salary = SALARY_CAP
        limits = {
            k: int(v) for k, v in (("price", max_total_price_bp), ("salary", max_total_salary)) if v is not None
        }  # fmt: skip

        # 자리마다 후보 = (선수, 카드). 제약이 없으면 선수당 가장 많이 쓰인 카드, 있으면 그 값이 수집된 모든 카드
        # (사용자가 말하지 않은 자동 급여 상한은 급여 미수집 카드도 후보로 둔다 — 0으로 셈)
        known = [k for k in limits if not (auto_cap and k == "salary")]
        slot_options: list[tuple[str, list[dict[str, Any]]]] = []

        def fallback(name: str, own: dict[str, Any] | None, options: list[dict[str, Any]]) -> list[dict[str, Any]]:
            """그 선수의 다른 카드들 (시즌·강화 지정, 보유, 팀컬러, 제외 조건은 그대로)."""
            return [o for season in ([own["season"]] if own else wanted_season.get(name) or [None])
                    for grade in ([own["grade"] or knobs.get("min_grade") or 8] if own else sorted(set(wanted_grade.get(name) or [knobs.get("min_grade") or 8]), reverse=True))
                    for o in self._unused_options(name, season, grade, name in wanted_grade, fits if not season_rule else None, bool(own))
                    if (not own or not any(x["card"]["sp_id"] == o["card"]["sp_id"] for x in options))
                    and not any(x in "".join(o["entry"]["name"].split()) for x in knobs.get("exclude", ()))]  # fmt: skip

        def target_role(ovrs: dict[str, int], roles: set[str]) -> str | None:
            """카드의 포지션 OVR이 높은 자리 → 가까운 자리 (roles 안에서)."""
            by_ovr = sorted(ovrs, key=lambda x: -ovrs[x])
            codes = {"CDM": "DM"}  # 카드의 포지션 이름 → 역할
            return next((codes.get(x, x) for x in by_ovr if codes.get(x, x) in roles), None) or next(
                (r for x in by_ovr for r in POSITION_NEAR.get(x, ()) if r in roles), None)  # fmt: skip

        first = None
        for role, n in layout.items():
            top = n + (25 if slots else 8)
            roles = _same_side(role)
            res = top_players(
                self.conn, usage_id, formation or ALL_FORMATIONS, roles, top=200 if (chem or fits or must or names) else top, by="pid",
                strict=bool(strict), min_sample=self.min_sample, mode=self.mode,
            )  # fmt: skip
            first = first or res
            options = []
            picked_players = []
            for i, p in enumerate(res.players):
                pname = "".join((p.name or "").split())
                if any(x in pname for x in knobs.get("exclude", ())):
                    continue
                wanted = {f"include:{name}" for name in must if name in pname and pinned.get(name, role) == role}
                listed = any(n in pname for n in names)
                if not (i < top or p.key in members or wanted or listed or (fits and any(fits(x.sp_id) for x in p.seasons))):
                    continue
                picked_players.append((p, pname, wanted))
            self._prefetch_cards([s.sp_id for p, _, _ in picked_players for s in p.seasons], with_prices=True)
            # 상위 후보에 더해, 사용률이 낮아도 그 자리에 쓰인 케미 명단 선수·팀컬러 카드는 모두 후보
            for p, pname, wanted in picked_players:
                entry = self._player_entry(res, roles, p)
                cards = entry["cards"]
                if fits and not season_rule:  # 클럽·국가: 그 소속 카드만
                    cards = [c for c in cards if fits(c["sp_id"])]
                    if not cards:
                        continue
                seasons = next((wanted_season[n] for n in must if f"include:{n}" in wanted and n in wanted_season), None)
                if seasons:
                    # 넣을 선수의 시즌을 정했으면 그 시즌 카드들만 (이 자리에 랭커가 안 쓴 카드면 전체 카드에서, 강화는 8강 시세로)
                    matched = list({c["sp_id"]: c for s in seasons for c in _season_hits(s, cards, lambda c: c["season"], self._season_is_exact(s))}.values())
                    if not matched:  # ponytail: 랭커가 안 쓴 카드는 8강(또는 min_grade)으로 셈 — 강화 지정 인자가 생기면 그 값으로
                        g = knobs.get("min_grade") or 8
                        matched = list({c["sp_id"]: self._at_grade(c, g) for s in seasons
                                        for c in self._owned_cards(p.key, s, fits if not season_rule else None)}.values())  # fmt: skip
                    if not matched:  # 그 시즌 카드가 없으면 이 선수는 넣지 못함 (결과의 include가 null)
                        continue
                    cards = matched
                own = next((o for o in owned if o["name"] in pname), None)
                if own:  # 가진 카드: 그 시즌·강화로 고정, 시세는 0 (랭커가 적게 쓴 카드여도)
                    if own["season"]:
                        cards = _season_hits(own["season"], cards, lambda c: c["season"], self._season_is_exact(own["season"]))
                        if not cards:
                            cards = self._owned_cards(p.key, own["season"], fits if not season_rule else None)
                            if seasons:
                                cards = [c for c in cards if any(_season_hits(s, [c], lambda c: c["season"], self._season_is_exact(s)) for s in seasons)]
                    else:  # 시즌을 말하지 않았다: 그 선수 카드 전부를 후보로 (급여 상한에 맞는 시즌을 솔버가 고른다)
                        seen = {c["sp_id"] for c in cards}
                        cards = cards + [c for c in self._owned_cards(p.key, "", fits if not season_rule else None) if c["sp_id"] not in seen]
                        if seasons:
                            cards = [c for c in cards if any(_season_hits(s, [c], lambda c: c["season"], self._season_is_exact(s)) for s in seasons)]
                    if own["grade"] or not own["season"]:  # ponytail: 강화를 말하지 않은 카드는 min_grade(없으면 8강)로 셈
                        g = own["grade"] or knobs.get("min_grade") or 8
                        cards = [self._at_grade(c, g) if own["grade"] or c["most_used_grade"] is None else c for c in cards]
                    fixed = next((wanted_grade[n] for n in must if f"include:{n}" in wanted and n in wanted_grade), None)
                    cards = [c for c in cards if (not fixed or _grade(c) in fixed) and self._matches_card_rules(role, c, knobs)]
                    for c in cards if not own["season"] else cards[:1]:
                        tags = wanted | {t for t, ok in (("chem", p.key in members), ("season", season_rule and fits(c["sp_id"]))) if ok}
                        o = {"entry": entry, "card": c, "price": 0, "salary": c["salary"], "tags": tags, "owned": True,
                             **({"season_assumed": True} if not own["season"] else {})}
                        options.append({**o, "score": _card_usage(o)} if not own["season"] else o)  # 시즌 미정: 랭커가 많이 쓴 시즌 먼저
                    continue
                cards = [c for c in cards if self._matches_card_rules(role, c, knobs)]
                if not checking:
                    cards = _common_cards(cards, entry["rankers"], keep=lambda c: season_rule and fits(c["sp_id"]))
                    cards = [c if (c["most_used_grade"] or 0) <= SQUAD_MAX_GRADE else
                             self._at_grade(c, SQUAD_MAX_GRADE)
                             for c in cards]  # fmt: skip
                if not checking and knobs.get("min_grade"):  # 이 강화 이상: 덜 강화해 쓴 카드는 그 강화 시세로
                    g = knobs["min_grade"]
                    cards = [c if (c["most_used_grade"] or 0) >= g else
                             self._at_grade(c, g) for c in cards]  # fmt: skip
                fixed = next((wanted_grade[n] for n in must if f"include:{n}" in wanted and n in wanted_grade), None)
                if fixed and not checking:  # "음바페 11카": 그 강화들로 고정 (예산 맞추기·남은 예산 쓰기가 바꾸지 않는다), 높은 강화부터
                    cards = [self._at_grade(c, g) for c in cards for g in sorted(set(fixed), reverse=True)]
                if limits and not checking:
                    cards = [c for c in cards if all(_cost(c, k) is not None for k in known)] or cards[:1]
                for card in cards if checking or limits or knobs else cards[:1]:
                    tags = {t for t, ok in (("chem", p.key in members), ("season", season_rule and fits(card["sp_id"]))) if ok} | wanted
                    if "season" in tags and not wanted and not checking and card["rankers"] < CARD_MIN_RANKERS and self._off_position(card["sp_id"], role):
                        continue  # 8명을 채우려고 거의 안 쓰인 데다 자리도 안 맞는 카드를 넣지 않는다 (LB 아자르, RB 오언)
                    # 추천 단위는 시즌 카드: 랭커들이 이 자리에 그 카드를 쓴 비율 (신특·체감 같은 메타가 사용 수에 담긴다)
                    o = {"entry": entry, "card": card, "price": _price_bp(card), "salary": card["salary"], "tags": tags,
                         **({"fixed_grade": True} if fixed else {})}
                    options.append({**o, "score": _card_usage(o)})
            # 넣을 선수는 랭커가 이 자리에 쓴 카드가 없거나 한도에 안 맞아도 그 선수의 다른 카드로 넣는다 ("호날두를 톱에" 5억):
            # 자리를 정했으면 그 자리, 아니면 랭커가 그 선수를 쓴 자리에. 사용률이 없어 랭커가 쓴 카드가 맞으면 그쪽이 먼저
            for name in must:
                mine = [o for o in options if f"include:{name}" in o["tags"]]
                own = next((o for o in owned if o["name"] == name), None)
                if (own and mine) or not (pinned.get(name) == role or (name not in pinned and mine)):
                    continue
                have = {o["card"]["sp_id"] for o in mine}
                options += [o for o in fallback(name, own, options) if o["card"]["sp_id"] not in have and self._matches_card_rules(role, o["card"], knobs)]
            if not checking:
                options = [o for o in options if _grade(o["card"]) >= knobs.get("min_grade", 0)]
            self._score_options(role, options, knobs)
            slot_options += [(role, options)] * n
        # 자리를 안 줬는데 어느 자리에도 후보가 없는 선수 (랭커가 이 조합에서 안 씀): 카드의 주 포지션 자리에서 폴백으로 넣는다
        card_roles: dict[str, str] = {}
        for name in must:
            if name in pinned or any(f"include:{name}" in o["tags"] for _, opts in slot_options for o in opts):
                continue
            own = next((o for o in owned if o["name"] == name), None)
            extra = fallback(name, own, [o for _, opts in slot_options for o in opts])
            if not extra:
                continue
            best = max(extra, key=lambda o: o["score"])
            ovrs = self._card_positions(best["card"]["sp_id"])
            by_ovr = sorted(ovrs, key=lambda x: -ovrs[x])
            target = target_role(ovrs, set(layout))
            if target is None:
                setup_notes.append(f"'{name}'은 랭커 기록이 없고 카드 주 포지션({'/'.join(by_ovr[:2]) or '미수집'})에 맞는 자리가 이 포메이션에 없어 자리를 정하지 못함")
                continue
            options = next(opts for r, opts in slot_options if r == target)  # 같은 자리 칸들이 이 리스트 하나를 나눠 쓴다
            options += [o for o in extra if self._matches_card_rules(target, o["card"], knobs) and (checking or _grade(o["card"]) >= knobs.get("min_grade", 0))]
            self._score_options(target, options, knobs)
            card_roles[name] = f"{target}에 넣음 (이 조합 랭커 기록이 없어 카드의 주 포지션 {by_ovr[0]}({ovrs[by_ovr[0]]})로 자리를 정함)"
        # 같은 자리 선수가 자리 수보다 많아 한 자리도 못 얻은 선수: 아직 넣을 선수가 안 잡은 자리에 그 선수 카드를 후보로 더한다
        # (카드 포지션 OVR 높은 자리 → 가까운 자리 → 아무 필드 자리, GK는 GK끼리). 결과는 include_used_elsewhere로 알린다
        skip: set[str] = set()
        for _ in range(2 * len(must)):
            slot_of = _pin(slot_options, must)[1]
            lost = [n for n in must if n not in slot_of and n not in skip]
            if not lost:
                break
            name = lost[0]
            skip.add(name)
            free = [r for i, (r, _) in enumerate(slot_options) if i not in slot_of.values()]
            extra = fallback(name, next((o for o in owned if o["name"] == name), None), [])
            if not extra or not free:
                continue
            best = max(extra, key=lambda o: o["score"])
            ovrs = self._card_positions(best["card"]["sp_id"])
            keeper = max(ovrs, key=ovrs.get, default="") == "GK"
            free = [r for r in free if (r == "GK") == keeper]
            target = target_role(ovrs, set(free)) or next(iter(free), None)
            if target is None:
                continue
            options = next(opts for r, opts in slot_options if r == target)
            options += [o for o in extra if self._matches_card_rules(target, o["card"], knobs) and (checking or _grade(o["card"]) >= knobs.get("min_grade", 0))]
            self._score_options(target, options, knobs)
            skip.discard(name)  # 다시 돌려 이 선수가 자리를 얻었는지, 다른 선수가 밀렸는지 본다
        if first is None or not first.sample_size:
            return {"team_color": tc_name, "formation": formation, "lineup": [], "note": "이 조합은 스쿼드가 수집·집계되지 않음"}

        return _Squad(
            tc=tc, tc_name=tc_name, fits=fits, season_rule=season_rule, usage_id=usage_id, chem=chem, derived=derived,
            include_clubs=include_clubs, must=must, formation=formation, source=source, layout=layout, layout_squads=layout_squads, slots=slots,
            strict=bool(strict), reqs=reqs, limits=limits, slot_options=slot_options, first=first, must_season=wanted_season, must_grade=wanted_grade, pinned_roles=pinned,
            setup_notes=setup_notes, picked=picked, card_roles=card_roles, include_resolved=resolved, knobs=knobs,
            must_roles={name: {role: max(o["entry"]["rankers"] for o in mine) for role, opts in dict(slot_options).items()
                               if (mine := [o for o in opts if name in "".join((o["entry"]["name"] or "").split())])} for name in must},
        )  # fmt: skip

    @staticmethod
    def _squad_value(chosen: list[dict[str, Any] | None], buying: int) -> dict[str, Any]:
        """{'total_value_bp', 'total_value'} when the lineup has owned cards: what they are worth at their grade added to
        the buying total (total_price leaves them at 0, so the budget is only what is bought)."""
        owned = [c for c in chosen if c and c.get("owned")]
        if not owned:
            return {}
        value = buying + sum(_price_bp(c["card"]) or 0 for c in owned)
        return {"total_value_bp": value, "total_value": format_bp(value)}

    def _squad_result(
        self, sq: _Squad, chosen: list[dict[str, Any] | None], checking: bool = False
    ) -> dict[str, Any]:
        """The squad tool result for one pick per slot: lineup, totals and whether every rule held
        (checking = check_squad: the model picked, so no alternatives and no 'cheapest swaps' note)."""
        slot_options, limits, reqs, chem, fits, tc, tc_name = sq.slot_options, sq.limits, sq.reqs, sq.chem, sq.fits, sq.tc, sq.tc_name
        season_rule, slots, must, first = sq.season_rule, sq.slots, sq.must, sq.first

        def total(kind: str) -> int:
            return sum(c[kind] for c in chosen if c and c[kind] is not None)

        lineup, unpriced, no_salary = [], [], []
        for (role, _), c in zip(slot_options, chosen):
            if c is None:
                lineup.append({"role": role, "player": None, "note": "이 자리에 쓸 후보가 부족함"})
                continue
            e, card = c["entry"], c["card"]
            ranker_grade = card.get("ranker_grade") or c.get("ranker_grade")  # most_used_grade는 이 스쿼드에 넣은 강화라, 다르면 랭커들이 주로 쓰는 강화도 준다
            if c["price"] is None:
                unpriced.append(e["name"])
            if c["salary"] is None:
                no_salary.append(e["name"])
            lineup.append({
                **({"owned": True} if c.get("owned") else {}),
                **({"preferred_stat": c["preferred_stat"]} if "preferred_stat" in c else {}),
                "role": role, "player": e["name"], "pid": e["pid"], "season": card["season"], "rankers": card["rankers"], "usage_rate": _card_usage(c),
                "ovr": self._ovr(card["sp_id"], role, _grade(card)),
                **({"off_position": off} if (off := self._off_position(card["sp_id"], role)) else {}),
                "rating": round(e["avg_rating_in_match"], 1) if e.get("avg_rating_in_match") is not None else None,
                "card": {**{k: card[k] for k in ("sp_id", "season", "season_img", "rankers", "most_used_grade",
                                                 "price_at_most_used_grade", "salary", "new_traits", "addable_trait", "weak_foot") if k in card},
                         **({"ranker_grade": ranker_grade} if ranker_grade and ranker_grade != card["most_used_grade"] else {})},
            })  # fmt: skip
        picked = {c["entry"]["pid"] for c in chosen if c}
        alternatives: dict[str, list[dict[str, Any]]] = {}
        for role, options in [] if checking else slot_options:
            if role in alternatives:
                continue
            seen: set[int] = set()
            alts = []
            for o in sorted(options, key=_card_usage, reverse=True):  # 많이 쓰인 시즌 카드 순
                e = o["entry"]
                if e["pid"] in picked or o["card"]["sp_id"] in seen:
                    continue
                seen.add(o["card"]["sp_id"])
                price = o["card"]["price_at_most_used_grade"]
                alts.append({"player": e["name"], "season": o["card"]["season"], "usage_rate": _card_usage(o), "grade": o["card"]["most_used_grade"],
                             "price": price["price"] if price else None, "salary": o["salary"]})  # fmt: skip
            alternatives[role] = alts[:3]

        self._add_bonuses(lineup, sq)
        out: dict[str, Any] = {
            "team_color": tc_name,
            "formation": sq.formation,
            "formation_source": sq.source,
            "layout": sq.layout,
            "layout_from_squads": sq.layout_squads,
            "strict": sq.strict,
            "data_as_of": first.data_as_of,
            "sample_size": first.sample_size,
            "fallback_to_all_formations": first.fallback,
            **({"small_sample": f"{tc_name} 기록은 랭커 {first.sample_size}명뿐이라 참고용이에요."} if first.sample_size < SMALL_SAMPLE else {}),
            "lineup": lineup,
            **({} if checking else {"alternatives": alternatives}),
            "total_price_bp": total("price"),
            "total_price": format_bp(total("price")),
            "total_salary": total("salary"),
            **self._squad_value(chosen, total("price")),
            "definitions": {
                "usage_rate": f"표본 랭커 중 이 시즌 카드를 이 역할로 선발 기용한 비율 (rankers = 그 랭커 수). {SAME_SIDE}",
                "price_at_most_used_grade": "랭커들이 그 카드를 가장 많이 쓴 강화 단계의 최근 수집 시세",
                "layout": "slots로 준 자리, 아니면 그 포메이션으로 실제 경기한 랭커 스쿼드에서 가장 흔한 역할 구성",
                "total_price·total_salary": "시세·급여가 수집된 선수만 더한 값. total_price는 새로 살 카드만 (가진 카드 owned는 0)",
                "total_value": "가진 카드가 있을 때만: 가진 카드의 그 강화 시세까지 더한 스쿼드 전체 시세",
                "ovr·bonus": "ovr = 그 자리·강화의 OVR에 bonus를 더한 경기 속 OVR. bonus = 선발 +4, 팀컬러(클럽·국가 11명 +4·6명+ +3·3명+ +1, "
                             "같은 시즌 8명+ +3·6명+ +2·3명+ +1), 강화 팀케미(백금 +5·금 +4·은 +3, 그 등급 이상 8명+)로 모든 능력치에 더해지는 값",
            },
        }
        notes = list(sq.setup_notes)
        if unpriced:
            out["unpriced_players"] = unpriced
            notes.append(f"시세 미수집 {len(unpriced)}명은 총액에서 빠짐")
        if no_salary:
            out["no_salary_players"] = no_salary
            notes.append(f"급여 미수집 {len(no_salary)}명은 총 급여에서 빠짐")
        if sq.usage_id == ALL_RANKERS and first.data_as_of:
            out["ranking_scope"] = squad_range(self.conn, first.data_as_of, self.mode)
        if fits and not season_rule:
            empty = sum(1 for c in chosen if c is None)
            who = "고른 선수 모두" if slots else "11명 모두"  # slots면 그 자리들만
            out["team_color_rule"] = f"{tc_name}: {who} 그 {'클럽 경력(임대 포함)' if tc.category == 'club' else '국적'} 카드"
            if empty:
                notes.append(f"{tc_name} 소속 카드 중 랭커들이 그 자리에 쓴 선수가 없어 {empty}자리를 비움")
        if season_rule:
            count = sum(1 for c in chosen if c and "season" in c["tags"])
            least = self._special_need(tc.name)
            out["season_rule"] = {"team_color": tc_name, "players": count, "target": reqs["season"], "need": least,
                                  "active": count >= least, "effect": f"전체 능력치 +{_stage(SEASON_STAGES, count)}"}  # fmt: skip
            if count < reqs["season"]:
                notes.append(f"{tc_name} 카드로 {count}명 (최고 단계 {least}명 {'충족' if count >= least else '미달'}, 지금 전체 능력치 +{_stage(SEASON_STAGES, count)})")
        if assumed := [c["entry"]["name"] for c in chosen if c and c.get("season_assumed")]:
            out["owned_season_assumed"] = {
                "players": assumed,
                "note": "사용자가 시즌을 말하지 않아 급여 상한 안에서 랭커가 많이 쓴 시즌으로 가정함. 답에서 한 줄로 밝히고 실제 시즌을 물을 것",
            }
        if must:
            got = {name: next((c["entry"]["name"] for c in chosen if c and f"include:{name}" in c["tags"]), None) for name in must}
            out["include"] = got
            if sq.include_resolved:
                out["include_resolved"] = {**sq.include_resolved, "note": "이름이 여러 선수에 걸려 이 팀컬러 소속·이 범위 랭커 기록으로 한 명을 골라 넣음. 답에서 한 줄로 밝힐 것"}
            if sq.include_clubs:
                out["team_color_from_include"] = {
                    "team_color": tc_name, "by": "클럽 경력" if tc.category == "club" else "국적",
                    "others": [t.name for t in sq.include_clubs[1:5]],
                    "why": "팀컬러를 말하지 않아 넣을 선수의 클럽 경력(함께 뛴 클럽이 없으면 국적) 중 그 팀컬러 랭커들이 그 선수를 가장 많이 쓴"
                           " 팀컬러로 짬 (11명 모두 그 소속)",
                }  # fmt: skip
            elif sq.include_clubs == []:
                notes.append("넣을 선수들이 함께 뛴 클럽·같은 국적 중 랭커 데이터가 있는 팀컬러가 없어 전체 랭커 기준으로 짬")
            if unused := [f'{c["entry"]["name"]} {c["card"]["season"]}' for c in chosen  # 시즌을 정한 카드도 랭커가 안 썼으면 (rankers 0)
                       if c and not c.get("owned") and not c["card"]["rankers"] and any(t.startswith("include:") for t in c["tags"])]:
                out["include_without_ranker_data"] = {
                    "players": unused,
                    "note": "사용자가 원해 넣었지만 이 팀컬러·포메이션 랭커들이 그 자리에 이 카드를 쓴 기록이 없음 (사용률 없음, 랭커가 쓴 카드가 없거나 한도에 안 맞아 시세가 있는 다른 카드로 넣음)."
                            " 거절하지 말고 넣은 스쿼드를 보여 주며 기록이 없다고 한 번만 말할 것",
                }  # fmt: skip
            if placed := {got[n]: v for n, v in sq.card_roles.items() if got.get(n)}:
                out["include_placed_by_card"] = {**placed, "note": "자리를 말하지 않았고 랭커 기록도 없어 카드의 주 포지션 자리에 넣었음. 답에서 이 사실을 한 문장으로 알릴 것"}
            elsewhere = {}  # "압데를 LM에": 넣긴 하되 랭커들은 주로 다른 자리에 쓴다고 알린다
            for (role, _), c in zip(slot_options, chosen):
                for name in must if c else ():
                    by_role = sq.must_roles.get(name, {})
                    top = max(by_role, key=by_role.get, default=None)
                    if f"include:{name}" in c["tags"] and top and top != role and by_role[top] > by_role.get(role, 0):
                        elsewhere[c["entry"]["name"]] = f"{role}에 넣음 (이 자리 랭커 {by_role.get(role, 0)}명). 랭커들은 주로 {top}에 씀 ({by_role[top]}명)"
            if elsewhere:
                out["include_used_elsewhere"] = {**elsewhere, "note": "요청대로 그 자리에 넣었음. 답에서 이 사실을 한 문장으로 알릴 것"}
            for name, player in got.items():
                if player is None:
                    card = f" {'/'.join(sq.must_season[name]).upper()} 카드" if name in sq.must_season else ""
                    notes.append(f"'{name}'{card}를 넣지 못함 ({self._why_not_included(name, sq)})")
        if chem:
            need = reqs["chem"]
            if sq.derived:
                out["team_color_from_chemistry"] = f"{chem['name']} 케미라 {tc_name} 팀컬러도 지킴 (11명 모두 그 소속)"
            inside = [c["entry"]["name"] for c in chosen if c and "chem" in c["tags"]]
            out["chemistry"] = {"team_color": chem["name"], "need": need, "players_in_lineup": inside, "count": len(inside),
                                "active": len(inside) >= need, "levels": chem["levels"]}  # fmt: skip
            for row in out["lineup"]:  # 표에 그대로 옮기면 ★가 남도록 이름에 붙인다 (모델이 ★ 규칙을 잊을 때가 있다)
                if row.get("player") in inside:
                    row["player"] += " ★"
            if len(inside) < need:
                notes.append(f"케미 발동 인원 {need}명 중 {len(inside)}명만 넣음 (명단 선수 중 이 범위 랭커들이 그 자리에 쓴 선수가 부족하거나 급여·예산 한도 때문)")
        if limits:
            within = all(total(k) <= v for k, v in limits.items())
            out["budget"] = {
                "max_total_price_bp": limits.get("price"),
                "max_total_price": format_bp(limits["price"]) if "price" in limits else None,
                "max_total_salary": limits.get("salary"),
                "salary_cap": None if slots else SALARY_CAP,
                "within_budget": within,
            }
            fixes = self._owned_fixes(slot_options, chosen, limits) if not within else None
            if fixes:  # 가진 카드를 그대로 두어 넘었다: 어느 자리를 바꾸면 맞는지 도구가 찾아 준다
                out["over_limit_fixes"] = {
                    "over": {k: (format_bp(total(k) - v) if k == "price" else total(k) - v) for k, v in limits.items() if total(k) > v},
                    "fixes": fixes,
                    "note": "가진 카드를 그대로 두면 한도를 넘음. 넘었다고만 하지 말고 fixes(가진 카드 한 자리를 그 자리 랭커 픽으로 바꾸면 한도 안)를"
                            " 해결안으로 바로 제시할 것",
                }  # fmt: skip
            elif not within and not checking:
                notes.append("후보를 가장 싸게 바꿔도 예산·급여 한도를 넘음")
            out["leftover"] = {"price": format_bp(limits["price"] - total("price")) if "price" in limits else None,
                               "salary": limits["salary"] - total("salary") if "salary" in limits else None}  # fmt: skip
            if not checking and "price" in limits and limits["price"] > total("price"):
                left_salary = limits["salary"] - total("salary") if "salary" in limits else None
                if ups := self._upgrades(sq, chosen, limits["price"] - total("price"), left_salary):
                    out["upgrades"] = ups
        if not slots and total("salary") > SALARY_CAP:
            out["warnings"] = [f"총 급여 {total('salary')}: 게임 급여 상한 {SALARY_CAP} 초과 (사용자가 요청한 값)"]
        notes += [c["owned_note"] for c in chosen if c and c.get("owned_note")]
        if notes:
            out["note"] = " / ".join(notes)
        return out

    def _typo_name(self, name: str) -> str | None:
        """The player rankers used whose name, or one word of it, is a small typo away from `name` ('손흥미' → '손흥민',
        '베켄바우어' → '베켄바워'), or None. 3글자 미만이면 고치지 않고, 후보가 여럿이면 랭커가 3배 이상 더 쓴 선수일 때만."""
        key = "".join(name.split())
        if len(key) < 3:
            return None
        as_of_row = self.conn.execute(
            "SELECT MAX(data_as_of) FROM usage_stats WHERE team_color_id = 0 AND formation = '*' AND strict = 0 AND mode = ?",
            (self.mode,),
        ).fetchone()
        if as_of_row and as_of_row[0]:
            used = self.conn.execute(
                "SELECT sp.name, SUM(u.ranker_count) FROM usage_stats u JOIN meta_spid sp ON sp.sp_id = u.sp_id"
                " WHERE u.team_color_id = 0 AND u.formation = '*' AND u.strict = 0 AND u.mode = ? AND u.data_as_of = ?"
                " GROUP BY sp.name",
                (self.mode, as_of_row[0]),
            ).fetchall()
        else:
            used = self.conn.execute(
                "SELECT sp.name, SUM(u.ranker_count) FROM usage_stats u JOIN meta_spid sp ON sp.sp_id = u.sp_id"
                " WHERE u.formation = '*' AND u.strict = 0 AND u.mode = ? GROUP BY sp.name",
                (self.mode,),
            ).fetchall()
        near = sorted(((n or 0, full) for full, n in used if full and any(_typo_close(key, w) for w in [full, *full.split()])),
                      reverse=True)  # fmt: skip
        if near and (len(near) == 1 or near[0][0] >= 3 * near[1][0]):
            return near[0][1]
        return None

    def _season_card(self, name: str, season: str) -> dict[str, Any]:
        """That season's card of the player (any card, used by rankers or not): salary, OVR, position, price per grade."""
        norm = lambda v: re.sub(r"[\W_]", "", v or "").upper()  # noqa: E731 — 'EVO-CU' = 'EVO_CU', '25 UCL' = '25UCL'
        key = norm(season)
        rows = [r for r in self.conn.execute(
            "SELECT spid, name, season_code, main_position, ovr, salary FROM card WHERE REPLACE(name, ' ', '') LIKE ?",
            (f"%{''.join(name.split())}%",)) if norm(r["season_code"]) == key and _name_hit(name, r["name"])]  # fmt: skip
        if not rows:
            return {"season": season, "note": f"'{name}' 선수의 {season} 카드를 찾지 못함"}
        r = rows[0]
        prices = self.conn.execute("SELECT grade, price FROM card_price_latest WHERE spid = ? AND price IS NOT NULL ORDER BY grade", (r["spid"],))
        return {"player": r["name"], "season": r["season_code"], "position": r["main_position"], "ovr": r["ovr"], "salary": r["salary"],
                "prices": {f"{g}강": format_bp(v) for g, v in prices}, **({"note": "같은 이름의 다른 선수 카드도 있음"} if len(rows) > 1 else {})}

    def get_player_detail(self, name: str, team_color: str | None = None, formation: str | None = None,
                          season: str | None = None, fields: list[str] | None = None, position: str | None = None) -> dict[str, Any]:
        return self._get_detail(nullcontext, name, team_color, formation, season, fields, position)

    def _get_detail(self, db_lock, name, team_color=None, formation=None, season=None, fields=None, position=None):
        if isinstance(fields, str):
            fields = [fields]
        if fields is not None and (not isinstance(fields, list) or any(f not in DETAIL_FIELDS for f in fields)):
            raise ToolError("fields 허용값: " + ", ".join(DETAIL_FIELDS))
        if not name.strip():
            raise ToolError("선수 이름이 필요합니다.")
        wanted = set(fields or DETAIL_FIELDS) - ({"coach"} if not fields else set())  # 외부 조회라 요청할 때만
        if "coach" in wanted and not season:
            raise ToolError("coach는 카드별 정보라 season이 필요합니다. 모르면 usage로 많이 쓰인 시즌을 먼저 확인")
        card_fields = wanted & {"stats", "profile", "traits", "prices", "coach"}
        need_db = not season or bool(wanted - card_fields)
        out = {}
        if need_db:
            with db_lock(), self._cached_call():
                if fields and not (wanted & {"usage", "history"}):
                    if team_color:
                        self._scope(team_color)
                    out = self._player_cards_only(name, wanted, season)
                else:
                    out = self._player_detail(
                        name, team_color, formation, False,
                        usage_season=season if fields and "usage" in wanted else None,
                        wanted=wanted if fields else None,
                        season=season,
                    )
        if season and card_fields:
            out["season_card"] = _live_season_card(name, season, card_fields, position)
        names = out.get("matched_names") or []
        if names and "typo" not in out and not any(_name_exact(name, n) for n in names):
            out["name_check"] = (f"'{name}'과(와) 이름이 정확히 같은 선수가 없어 {', '.join(names)}(으)로 찾음 — 다른 선수일 수 있음. "
                                 f"사용자가 말한 선수가 맞는지 모르면 답하지 말고 되묻는다. 답한다면 첫 줄에 어느 선수 기준인지 밝힌다")
        elif len(names) > 1 and not any("".join(name.split()) == "".join(n.split()) for n in names):
            out["name_check"] = (f"'{name}'이(가) 여러 선수에 걸림: {', '.join(names)}. 질문·대화로 누군지 정해지지 않으면 "
                                 f"답하지 말고 되묻는다 (랭커가 훨씬 많이 쓰는 선수가 하나면 그 선수로 답하고 첫 줄에 밝힌다)")
        out.setdefault("definitions", {}).update({
            "season_card": "요청한 시즌을 넥슨 데이터센터에서 조회한 값. 능력치는 1강 기준, prices는 조회 당시 강화별 기준가.",
            "prices": "최상위 prices는 DB에 수집된 시세. 지정 시즌의 현재 조회값은 season_card.prices.",
            "players_scope": "players 각 선수의 scope가 그 선수의 roles 통계 범위",
            "usage_scope": "usage 각 행의 team_color·formation·sample_size가 해당 행만의 범위. 서로 다른 행·도구의 표본을 합치지 않음",
        })
        if fields:
            return _detail_fields(out, wanted, season)
        return out

    def _player_cards_only(self, name: str, wanted: set[str], season: str | None, *, _typo_retry: bool = False) -> dict[str, Any]:
        """Fast path for get_player_detail when fields exclude usage/history (skips usage_stats scans)."""
        name = name.strip()
        if not name:
            raise ToolError("name이 필요합니다")
        like = f"%{name.replace(' ', '')}%"
        collected = [
            (int(pid), n)
            for pid, n in self.conn.execute(
                "SELECT pid, MIN(name) FROM card WHERE REPLACE(name, ' ', '') LIKE ?"
                " GROUP BY pid ORDER BY MIN(LENGTH(name)), MIN(name), pid",
                (like,),
            )
            if _name_hit(name, n)
        ]
        if not collected:
            collected = [
                (int(pid), n)
                for pid, n in self.conn.execute(
                    "SELECT sp_id % 1000000, MIN(name) FROM meta_spid WHERE REPLACE(name, ' ', '') LIKE ?"
                    " GROUP BY sp_id % 1000000 ORDER BY MIN(LENGTH(name)), MIN(name)",
                    (like,),
                )
                if _name_hit(name, n)
            ]
        query = name.replace(" ", "")
        exact = lambda n: (n or "").replace(" ", "") == query or query in (n or "").split()  # noqa: E731
        if any(exact(n) for _, n in collected):
            collected = [(pid, n) for pid, n in collected if exact(n)]
        collected = collected[:5]
        if not collected:
            if not _typo_retry and (fixed := self._typo_name(name)):
                out = self._player_cards_only(fixed, wanted, season, _typo_retry=True)
                out["typo"] = f"'{name}'을 찾지 못해 비슷한 이름 '{fixed}'로 찾음 (답 첫 줄에 '{fixed}' 기준이라고 밝힐 것)"
                return out
            return {"name": name, "usage": [], "note": "수집된 랭커 스쿼드에서 이 이름의 선수를 찾지 못함"}
        need_seasons = "seasons" in wanted or ("traits" in wanted and not season)
        need_profiles = not season and bool(wanted & {"profile", "stats"})
        players = []
        for pid, player_name in collected:
            p: dict[str, Any] = {"name": player_name, "pid": pid, "roles": []}
            if need_seasons:
                p["season_cards"] = self._season_cards(pid)
            if need_profiles:
                top_cards = self.conn.execute(
                    "SELECT c.spid, COALESCE(s.class_name, c.season_code) FROM card c"
                    " LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE c.pid = ? ORDER BY COALESCE(c.ovr, 0) DESC, c.season_id DESC LIMIT 3",
                    (pid,),
                ).fetchall()
                profiles = []
                for sp_id, sc_name in top_cards:
                    if profile := self._card_profile(sp_id):
                        profiles.append({"sp_id": sp_id, "season": sc_name, **profile})
                p["card_profiles"] = profiles
            players.append(p)
        prices = []
        if not season and "prices" in wanted:
            pid_marks = ",".join("?" * len(collected))
            card_rows = self.conn.execute(
                f"SELECT c.spid, COALESCE(s.class_name, c.season_code) FROM card c"
                f" LEFT JOIN meta_season s ON s.season_id = c.season_id WHERE c.pid IN ({pid_marks})",
                [pid for pid, _ in collected],
            ).fetchall()
            season_names = {int(r[0]): r[1] for r in card_rows}
            sp_ids = sorted(season_names)
            if sp_ids:
                sp_marks = ",".join("?" * len(sp_ids))
                prices = [
                    {"season": season_names.get(p["spid"]), "sp_id": p["spid"], "grade": p["grade"], "price_bp": p["price"], "price": format_bp(p["price"])}
                    for p in self.conn.execute(
                        f"SELECT spid, grade, price FROM card_price_latest WHERE spid IN ({sp_marks}) AND price IS NOT NULL ORDER BY spid, grade",
                        sp_ids,
                    )
                ]
        names = sorted({n for _, n in collected})
        return {"matched_names": names, "players": players, "usage": [], "prices": prices}

    def _player_detail(
        self,
        name: str,
        team_color: str | None,
        formation: str | None,
        _typo_retry: bool,
        usage_season: str | None = None,
        wanted: set[str] | None = None,
        season: str | None = None,
    ) -> dict[str, Any]:
        name = name.strip()
        if not name:
            raise ToolError("name이 필요합니다")
        formation = normalize_formation(formation)
        tc_id, tc_name = self._scope(team_color)
        like = f"%{name.replace(' ', '')}%"
        sp_candidates = [
            (int(r[0]), r[1])
            for r in self.conn.execute("SELECT sp_id, name FROM meta_spid WHERE REPLACE(name, ' ', '') LIKE ?", (like,))
            if _name_hit(name, r[1])
        ]
        sp_name_map = {sp_id: rname for sp_id, rname in sp_candidates}
        matched_pids = sorted({sp_id % 1_000_000 for sp_id in sp_name_map})
        latest = self._latest_usage(self.mode)
        if team_color:
            latest = [pair for pair in latest if pair[0] == tc_id]
        filters, filter_args = "", []
        if team_color:
            filters += " AND u.team_color_id = ?"
            filter_args.append(tc_id)
        if formation:
            filters += " AND u.formation = ?"
            filter_args.append(formation)
        if usage_season:
            season_key = player_search._key(usage_season, "strSeason")
            season_ids = [sid for sid, label, img in self.conn.execute("SELECT season_id, class_name, season_img FROM meta_season")
                          if season_key in {player_search._key(v, "strSeason") for v in
                                            ((label or "").split(" (")[0], Path(img or "").stem, str(sid))}]
            filters += f" AND u.season_id IN ({','.join('?' for _ in season_ids)})"
            filter_args.extend(season_ids)
        rows: list[Any] = []
        if matched_pids and latest:
            season_map = self._season_names()
            if len(matched_pids) <= 500:
                pid_marks = ",".join("?" * len(matched_pids))
                raw_rows = self.conn.execute(
                    f"WITH latest(team_color_id, as_of) AS (VALUES {','.join('(?, ?)' for _ in latest)})"
                    " SELECT u.team_color_id, u.formation, u.role, u.sp_id, u.pid, u.season_id, u.ranker_count, u.sample_size,"
                    " u.usage_rate, u.avg_grade, u.data_as_of"
                    " FROM usage_stats u JOIN latest l ON l.team_color_id = u.team_color_id AND u.data_as_of = l.as_of"
                    f" WHERE u.pid IN ({pid_marks}) AND u.mode = ? AND u.strict = 0 AND u.formation != '*'{filters}"
                    " ORDER BY u.ranker_count DESC",
                    [*(v for pair in latest for v in pair), *matched_pids, self.mode, *filter_args],
                ).fetchall()
                rows = [
                    {**dict(r), "name": sp_name_map[r["sp_id"]], "class_name": season_map.get(r["season_id"])}
                    for r in raw_rows
                    if r["sp_id"] in sp_name_map
                ][:40]
            else:
                raw_rows = self.conn.execute(
                    f"WITH latest(team_color_id, as_of) AS (VALUES {','.join('(?, ?)' for _ in latest)})"
                    " SELECT u.team_color_id, u.formation, u.role, u.sp_id, u.pid, u.ranker_count, u.sample_size,"
                    " u.usage_rate, u.avg_grade, u.data_as_of, sp.name, ss.class_name"
                    " FROM usage_stats u JOIN latest l ON l.team_color_id = u.team_color_id AND u.data_as_of = l.as_of"
                    " JOIN meta_spid sp ON sp.sp_id = u.sp_id"
                    " LEFT JOIN meta_season ss ON ss.season_id = u.season_id"
                    f" WHERE u.mode = ? AND u.strict = 0 AND u.formation != '*' AND REPLACE(sp.name, ' ', '') LIKE ?{filters}"
                    " ORDER BY u.ranker_count DESC LIMIT 40",
                    [*(v for pair in latest for v in pair), self.mode, like, *filter_args],
                ).fetchall()
                rows = [r for r in raw_rows if _name_hit(name, r["name"])]
        players = [
            p
            for p in self._player_summaries(
                like, tc_id, tc_name, formation,
                matched_pids=matched_pids, sp_name_map=sp_name_map, wanted=wanted, season=season,
            )
            if _name_hit(name, p["name"])
        ]
        need_seasons = wanted is None or "seasons" in wanted or ("traits" in wanted and not season)
        if not players:  # 랭커가 쓰지 않은 선수: 수집된 카드, 그다음 넥슨 선수 이름 목록 전체에서
            collected = [(pid, n) for pid, n in self.conn.execute(
                "SELECT pid, MIN(name) FROM card WHERE REPLACE(name, ' ', '') LIKE ?"
                " GROUP BY pid ORDER BY MIN(LENGTH(name)), MIN(name), pid", (like,),
            ) if _name_hit(name, n)][:5]  # fmt: skip
            if not collected and not rows:
                collected = [(pid, n) for pid, n in self.conn.execute(
                    "SELECT sp_id % 1000000, MIN(name) FROM meta_spid WHERE REPLACE(name, ' ', '') LIKE ?"
                    " GROUP BY sp_id % 1000000 ORDER BY MIN(LENGTH(name)), MIN(name)", (like,),
                ) if _name_hit(name, n)][:5]  # fmt: skip
            players = [{"name": player_name, "pid": pid, "roles": [],
                        "season_cards": self._season_cards(pid) if need_seasons else [],
                        **({} if rows else {"note": "랭커 사용 기록 없음 (수집된 랭커 스쿼드에 없음)"})} for pid, player_name in collected]
        # '라이스'가 '브라이스 삼바'에도 걸린다: 이름의 한 단어(또는 전체)와 정확히 맞는 선수가 있으면 단어 중간에만 걸린 선수는 뺀다
        query = name.replace(" ", "")
        exact = lambda n: (n or "").replace(" ", "") == query or query in (n or "").split()  # noqa: E731
        if any(exact(r["name"]) for r in rows) or any(exact(p["name"]) for p in players):
            rows = [r for r in rows if exact(r["name"])]
            players = [p for p in players if exact(p["name"])]
        if not rows and not players:
            if (fixed := self._typo_name(name)) and not _typo_retry:
                out = self._player_detail(fixed, team_color, formation, True, usage_season, wanted=wanted, season=season)
                out["typo"] = f"'{name}'을 찾지 못해 비슷한 이름 '{fixed}'로 찾음 (답 첫 줄에 '{fixed}' 기준이라고 밝힐 것)"
                return out
            return {"name": name, "usage": [], "note": "수집된 랭커 스쿼드에서 이 이름의 선수를 찾지 못함"}
        names = sorted({r["name"] for r in rows} | {p["name"] for p in players})
        usage = []
        for r in rows:
            usage.append({
                "player": r["name"],
                "team_color": self._scope_name(r["team_color_id"]),
                "formation": r["formation"],
                "role": r["role"],
                "season": r["class_name"],
                "sp_id": r["sp_id"],
                "rankers": r["ranker_count"],
                "sample_size": r["sample_size"],
                "usage_rate": r["usage_rate"],
                "avg_grade": r["avg_grade"],
                "data_as_of": r["data_as_of"],
            })  # fmt: skip
        sp_ids = sorted({r["sp_id"] for r in rows})
        season_names = {r["sp_id"]: r["class_name"] for r in rows}
        need_prices = wanted is None or ("prices" in wanted and not season)
        prices = []
        if need_prices and sp_ids:
            sp_marks = ",".join("?" * len(sp_ids))
            prices = [
                {"season": season_names.get(p["spid"]), "sp_id": p["spid"], "grade": p["grade"], "price_bp": p["price"], "price": format_bp(p["price"])}
                for p in self.conn.execute(
                    f"SELECT spid, grade, price FROM card_price_latest WHERE spid IN ({sp_marks}) AND price IS NOT NULL ORDER BY spid, grade",
                    sp_ids,
                )
            ]
        out: dict[str, Any] = {"matched_names": names, "players": players, "usage": usage, "prices": prices}
        if players:
            out["definitions"] = {
                "roles": "범위 안 우리 랭커들의 사용 현황 (rank_in_role = 그 역할에서 사용 랭커 수 순위)",
                "top10000_stats": "이 선수 카드들을 그 역할 포지션으로 쓴 TOP 10,000 랭커 최근 20경기의 경기당 평균 (matches = 합친 기록의 경기 수, 카드·포지션마다 최근 20경기. 비율은 성공/시도)",
                "card_profiles": "많이 쓰인 카드 최대 3장의 능력치·신체·특성 (1강 기준)",
                "season_cards": "카드 표에 수집된 이 선수의 모든 시즌. 급여나 신규특성이 null이면 해당 정보 미수집, 신규특성 []는 확인된 특성 없음.",
            }
        if len(names) > 1:
            out["note"] = "이름이 여러 선수와 일치함 — 어느 선수인지 사용자에게 확인 필요할 수 있음"
        return out

    def _player_summaries(
        self,
        like: str,
        tc_id: int,
        tc_name: str,
        formation: str | None,
        *,
        matched_pids: list[int] | None = None,
        sp_name_map: dict[int, str] | None = None,
        wanted: set[str] | None = None,
        season: str | None = None,
    ) -> list[dict[str, Any]]:
        """Per matched player: roles in the scope (usage, rank in role, cards with prices) and usage by snapshot."""
        fm = formation or ALL_FORMATIONS
        if matched_pids is not None and sp_name_map is not None and len(matched_pids) <= 500:
            if not matched_pids:
                return []
            latest_row = self.conn.execute(
                "SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ? AND formation = ? AND strict = 0 AND mode = ?",
                (tc_id, fm, self.mode),
            ).fetchone()
            latest_as_of = latest_row[0] if latest_row else None
            pid_marks = ",".join("?" * len(matched_pids))
            date_clause = " AND u.data_as_of = ?" if latest_as_of is not None else ""
            date_args = [latest_as_of] if latest_as_of is not None else []
            pid_rows = self.conn.execute(
                f"SELECT u.pid, u.sp_id, SUM(u.ranker_count) AS cnt FROM usage_stats u"
                f" WHERE u.pid IN ({pid_marks}) AND u.mode = ? AND u.team_color_id = ? AND u.formation = ? AND u.strict = 0{date_clause}"
                " GROUP BY u.pid, u.sp_id",
                [*matched_pids, self.mode, tc_id, fm, *date_args],
            ).fetchall()
            by_pid_cnt: Counter[int] = Counter()
            by_pid_name: dict[int, str] = {}
            for r in pid_rows:
                if r["sp_id"] in sp_name_map:
                    by_pid_cnt[r["pid"]] += r["cnt"]
                    nm = sp_name_map[r["sp_id"]]
                    if r["pid"] not in by_pid_name or nm < by_pid_name[r["pid"]]:
                        by_pid_name[r["pid"]] = nm
            pids = [(pid, by_pid_name[pid]) for pid, _ in by_pid_cnt.most_common(5)]
        else:
            pids = self.conn.execute(
                "SELECT u.pid, MIN(sp.name) FROM usage_stats u JOIN meta_spid sp ON sp.sp_id = u.sp_id"
                " WHERE REPLACE(sp.name, ' ', '') LIKE ? AND u.team_color_id = ? AND u.formation = ? AND u.strict = 0 AND u.mode = ?"
                " GROUP BY u.pid ORDER BY SUM(u.ranker_count) DESC LIMIT 5",
                (like, tc_id, fm, self.mode),
            ).fetchall()
        need_history = wanted is None or "history" in wanted
        need_stats = wanted is None
        need_cards = wanted is None
        need_profiles = wanted is None or (not season and bool(wanted & {"profile", "stats"}))
        need_seasons = wanted is None or "seasons" in wanted or ("traits" in wanted and not season)
        out = []
        for pid, player_name in pids:
            as_of, sample, roles = player_roles(self.conn, tc_id, fm, pid, mode=self.mode)
            if not roles:
                continue
            history = usage_history(self.conn, tc_id, fm, pid, mode=self.mode) if need_history else []
            key = (as_of, tc_id, fm, False)
            if need_cards:
                self._prefetch_cards([s.sp_id for r in roles for s in r.usage.seasons], with_prices=True)
            out.append({
                "name": player_name,
                "pid": pid,
                "scope": {"team_color": tc_name, "formation": formation or "전체", "sample_size": sample, "data_as_of": as_of},
                "roles": [
                    {
                        "role": r.role,
                        "rank_in_role": r.rank,
                        "players_in_role": r.players_in_role,
                        "rankers": r.usage.ranker_count,
                        "usage_rate": r.usage.usage_rate,
                        "avg_rating_in_match": r.usage.avg_rating,
                        "win_rate_of_those_matches": r.usage.win_rate,
                        "avg_grade": r.usage.avg_grade,
                        **({"top10000_stats": ranker_stats_summary(
                            self.conn, {s.sp_id for s in r.usage.seasons}, set(ROLES[r.role]), match_type=MATCH_TYPES[self.mode]
                        )} if need_stats else {}),
                        **({"cards": self._cards(key, (r.role,), r.usage.seasons)} if need_cards else {}),
                    }
                    for r in roles
                ],
                "usage_history": history if len(history) > 1 else None,
                "card_profiles": self._card_profiles(roles) if need_profiles else [],
                "season_cards": self._season_cards(pid) if need_seasons else [],
            })  # fmt: skip
        return out

    def _season_cards(self, pid: int) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT COALESCE(s.class_name, c.season_code), c.salary, d.traits FROM card c"
            " LEFT JOIN meta_season s ON s.season_id = c.season_id"
            " LEFT JOIN card_detail d ON d.spid = c.spid WHERE c.pid = ? ORDER BY c.season_id, c.spid", (pid,),
        )
        return [{"season": season, "salary": salary, "new_traits": None if traits is None else [t for t in json.loads(traits) if t in NEW_TRAITS]}
                for season, salary, traits in rows]

    def _card_profiles(self, roles) -> list[dict[str, Any]]:
        """Full details of the player's most used cards (up to 3) in the scope."""
        used: Counter[int] = Counter()
        seasons: dict[int, str | None] = {}
        for r in roles:
            for s in r.usage.seasons:
                used[s.sp_id] += s.ranker_count
                seasons[s.sp_id] = s.season
        out = []
        for sp_id, _ in used.most_common(3):
            if profile := self._card_profile(sp_id):
                out.append({"sp_id": sp_id, "season": seasons[sp_id], **profile})
        return out

    # --- meta trends -------------------------------------------------------

    def _unfiltered_snapshots(self) -> list[tuple[str, int]]:
        """(data_as_of, covered ranks) of every snapshot with an unfiltered crawl, newest first."""
        out = []
        for (as_of,) in self.conn.execute(
            "SELECT DISTINCT data_as_of FROM crawl_run WHERE mode = ? AND status = 'ok' AND data_as_of IS NOT NULL"
            " ORDER BY data_as_of DESC", (self.mode,)
        ):
            if covered := unfiltered_coverage(self.conn, as_of, self.mode):
                out.append((as_of, covered))
        return out

    def _formation_counts(self, tc_id: int, as_of: str, covered: int) -> Counter[str]:
        member = (
            "" if tc_id == ALL_RANKERS else
            " AND EXISTS (SELECT 1 FROM ranker_team_color m WHERE m.data_as_of = s.data_as_of AND m.mode = s.mode"
            " AND m.rank = s.rank AND m.team_color_id = :tc)"
        )  # fmt: skip
        return Counter(dict(self.conn.execute(
            "SELECT s.formation, COUNT(*) FROM ranker_snapshot s WHERE s.data_as_of = :as_of AND s.mode = :mode"
            f" AND s.rank <= :covered AND s.formation IS NOT NULL{member} GROUP BY s.formation",
            {"as_of": as_of, "covered": covered, "tc": tc_id, "mode": self.mode},
        ).fetchall()))  # fmt: skip

    def _team_color_counts(self, as_of: str, covered: int) -> Counter[int]:
        return Counter(dict(self.conn.execute(
            "SELECT team_color_id, COUNT(DISTINCT rank) FROM ranker_team_color WHERE data_as_of = ? AND mode = ?"
            " AND rank <= ? GROUP BY team_color_id",
            (as_of, self.mode, covered),
        ).fetchall()))  # fmt: skip

    def _player_usage(self, tc_id: int, as_of: str) -> tuple[int, dict[int, dict[str, Any]]]:
        """(표본, 시즌 카드 sp_id → 이름·시즌·사용 랭커 수·주 역할) from the all-formation stats of one snapshot."""
        sample = self.conn.execute(
            "SELECT squads FROM usage_sample WHERE data_as_of = ? AND mode = ? AND team_color_id = ?"
            " AND formation = '*' AND strict = 0",
            (as_of, self.mode, tc_id),
        ).fetchone()
        if sample is None:
            return 0, {}
        players: dict[int, dict[str, Any]] = {}
        by_role: dict[int, Counter[str]] = defaultdict(Counter)
        for pid, role, n, name, season in self.conn.execute(  # pid 자리에 시즌 카드(sp_id): 같은 선수라도 시즌이 다르면 따로
            "SELECT u.sp_id, u.role, SUM(u.ranker_count), MIN(sp.name), MIN(ss.class_name) FROM usage_stats u"
            " LEFT JOIN meta_spid sp ON sp.sp_id = u.sp_id LEFT JOIN meta_season ss ON ss.season_id = u.season_id"
            " WHERE u.data_as_of = ? AND u.mode = ?"
            " AND u.team_color_id = ? AND u.formation = '*' AND u.strict = 0 GROUP BY u.sp_id, u.role",
            (as_of, self.mode, tc_id),
        ):
            p = players.setdefault(pid, {"name": name, "season": (season or "").split(" (")[0], "rankers": 0})
            p["rankers"] += n
            by_role[pid][role] += n
        for pid, p in players.items():
            p["main_role"] = by_role[pid].most_common(1)[0][0]
            p["usage_rate"] = round(p["rankers"] / sample[0], 4)
        return sample[0], players

    def get_ranker_squad(self, rank: int | None = None, nickname: str | None = None, show: bool = True) -> dict[str, Any]:
        if rank is None and not (nickname and nickname.strip()):
            raise ToolError("rank 또는 nickname이 필요합니다 (예: rank=1)")
        if rank is None and nickname:
            prof = ranker_profile(self.conn, nickname=nickname, mode=self.mode)
            if prof is None or not prof.get("current"):
                return {"nickname": nickname.strip(), "lineup": None, "note": f"'{nickname.strip()}' 구단주를 최신 랭킹에서 찾지 못함"}
            rank = prof["current"]["rank"]
        return {**ranker_squad(self.conn, int(rank), self.mode), "panel_open": show is True}

    def search_rankers(
        self,
        nickname: str | None = None,
        team_color: str | None = None,
        formation: str | None = None,
        tier: str | None = None,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
        rank_min: int | None = None,
        rank_max: int | None = None,
        sort_by: str = "rank",
        order: str | None = None,
        limit: int = 10,
    ) -> dict[str, Any]:
        tc_id, _ = self._scope(team_color)
        fm = normalize_formation(formation)
        tier_icon = resolve_tier_icon(tier)
        if tier and tier_icon is None:
            raise ToolError(f"알 수 없는 등급입니다: {tier} (예: 슈퍼 챔피언스, 챔피언스, 슈퍼 챌린지)")
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        res = search_rankers(
            self.conn,
            mode=self.mode,
            nickname=nickname,
            team_color_id=tc_id,
            formation=fm,
            tier_icon=tier_icon,
            squad_value_min=sv_min,
            squad_value_max=sv_max,
            rank_min=int(rank_min) if rank_min is not None else None,
            rank_max=int(rank_max) if rank_max is not None else None,
            sort_by=sort_by or "rank",
            order=order,
            page=1,
            size=max(1, min(int(limit or 10), QUERY_MAX_ROWS)),
        )
        return {
            "data_as_of": res["data_as_of"],
            "ranking_scope": res["covered"],
            "total": res["total"],
            "rankers": [
                {
                    "rank": r["rank"],
                    "nickname": r["nickname"],
                    "tier": r["tier"],
                    "elo": r["elo"],
                    "win_rate": r["win_rate"],
                    "wins": r["wins"],
                    "draws": r["draws"],
                    "losses": r["losses"],
                    "squad_value": r["squad_value"],
                    "formation": r["formation"],
                    "team_color": r["team_color"],
                    "squad_value_top_pct": r["squad_value_top_pct"],
                    "win_rate_top_pct": r["win_rate_top_pct"],
                    "has_squad": r["has_squad"],
                }
                for r in res["rankers"]
            ],
        }

    def get_ranker_profile(
        self,
        nickname: str | None = None,
        rank: int | None = None,
        show: bool = True,
    ) -> dict[str, Any]:
        if rank is None and not (nickname and nickname.strip()):
            raise ToolError("nickname 또는 rank가 필요합니다")
        prof = ranker_profile(self.conn, nickname=nickname, rank=int(rank) if rank is not None else None, mode=self.mode)
        if prof is None:
            target = f"'{nickname}'" if nickname else f"{rank}위"
            return {"found": False, "note": f"{target} 랭커 기록을 찾지 못함"}
        squad = prof.get("squad") or {}
        out: dict[str, Any] = {
            "found": True,
            "nickname": prof["nickname"],
            "ranked": prof["ranked"],
            "current": prof["current"],
            "summary_30d": prof["summary_30d"],
            "season_history": prof["season_history"],
        }
        if squad.get("lineup"):
            out.update({
                "rank": squad["rank"],
                "data_as_of": squad["data_as_of"],
                "formation": squad.get("formation"),
                "team_color": squad.get("team_color"),
                "played_formation": squad.get("played_formation"),
                "total_salary": squad.get("total_salary"),
                "squad_value": squad.get("squad_value"),
                "lineup": squad["lineup"],
                "panel_open": show is True,
            })
        return out

    def get_daily_chart(self, formation: str | None = None, team_color: str | None = None, days: int = 7) -> dict[str, Any]:
        match_type = MATCH_TYPES[self.mode]
        dates = [r[0] for r in self.conn.execute(
            "SELECT DISTINCT date FROM daily_formation WHERE match_type = ? ORDER BY date DESC", (match_type,))]  # fmt: skip
        if not dates:
            return {"note": "데일리 차트가 아직 수집되지 않음 (python -m fco_meta.daily chart)"}
        latest = dates[0]
        cutoff = (datetime.fromisoformat(latest) - timedelta(days=max(int(days or 7), 1))).date().isoformat()
        before = next((d for d in dates if d <= cutoff), dates[-1] if len(dates) > 1 else None)

        def usage(table: str, key: str, date: str) -> dict[Any, dict[str, Any]]:
            name = ", name" if table == "daily_team_color" else ""
            return {r[0]: {"users": r[1], "rate": r[2], **({"name": r[3]} if name else {})} for r in self.conn.execute(
                f"SELECT {key}, users, rate{name} FROM {table} WHERE date = ? AND match_type = ? ORDER BY users DESC", (date, match_type))}  # fmt: skip

        def with_change(table: str, key: str, label: str) -> list[dict[str, Any]]:
            now, old = usage(table, key, latest), usage(table, key, before) if before else {}
            return [{label: v.get("name", k), "users": v["users"], "share": v["rate"],
                     **({"share_change": round(v["rate"] - old[k]["rate"], 4)} if k in old else {})} for k, v in now.items()]  # fmt: skip

        def matchups(kind: str, subject: str) -> list[dict[str, Any]]:
            rows = self.conn.execute(
                "SELECT opponent, wins, draws, losses FROM daily_vs WHERE date = ? AND match_type = ? AND kind = ? AND subject = ?"
                " ORDER BY wins + draws + losses DESC", (latest, match_type, kind, subject)).fetchall()  # fmt: skip
            return [{"opponent": o, "games": w + d + lo, "wins": w, "draws": d, "losses": lo,
                     "win_rate": round(w / (w + d + lo), 4) if w + d + lo else None} for o, w, d, lo in rows]  # fmt: skip

        out: dict[str, Any] = {
            "date": latest, "compared_with": before,
            "source": "넥슨 데이터센터 데일리 차트: 그날 하루 랭킹 1~10,000위 구단주의 경기 (매일 낮 12시에 전날 기록 갱신)",
        }
        if name := normalize_formation(formation):
            row = usage("daily_formation", "formation", latest).get(name)
            out["formation"] = {"formation": name, **({"users": row["users"], "share": row["rate"]} if row else {"note": "그날 이용률 상위 10개에 없음"})}
            out["formation"]["matchups"] = matchups("formation", name)
        if team_color:
            tc_id, tc_name = self._scope(team_color)
            row = usage("daily_team_color", "team_color_id", latest).get(tc_id)
            out["team_color"] = {"team_color": tc_name, **({"users": row["users"], "share": row["rate"]} if row else {"note": "그날 이용률 상위 30개에 없음"})}
            out["team_color"]["matchups"] = matchups("team_color", row["name"]) if row else []
        if not name and not team_color:
            out["formations"] = with_change("daily_formation", "formation", "formation")
            out["team_colors"] = with_change("daily_team_color", "team_color_id", "team_color")[:15]
            out["controllers"] = [{"controller": c, "share": r, "vs_other": {"wins": w, "draws": d, "losses": lo}} for c, r, w, d, lo in self.conn.execute(
                "SELECT controller, rate, wins, draws, losses FROM daily_controller WHERE date = ? AND match_type = ?", (latest, match_type))]  # fmt: skip
        return out

    def get_meta_trends(self, team_color: str | None = None, days: int = 7) -> dict[str, Any]:
        tc_id, tc_name = self._scope(team_color)
        snaps = self._unfiltered_snapshots()
        if not snaps:
            return {"scope": tc_name, "note": "필터 없이 수집한 랭킹 스냅샷이 없음 (매일 수집을 먼저 실행)"}
        as_of, covered = snaps[0]
        target = datetime.fromisoformat(as_of) - timedelta(days=int(days or 7))
        older = snaps[1:]
        prev = next((s for s in older if datetime.fromisoformat(s[0]) <= target), older[-1] if older else None)

        def shares(now: Counter, before: Counter | None, now_total: int, before_total: int, top: int) -> list[tuple[Any, dict]]:
            rows = []
            for key, n in now.most_common(top):
                row = {"rankers": n, "share": round(n / now_total, 4)}
                if before is not None:
                    row["share_change"] = round(n / now_total - before.get(key, 0) / before_total, 4)
                rows.append((key, row))
            return rows

        out: dict[str, Any] = {
            "scope": tc_name, "data_as_of": as_of, "ranking_scope": covered,
            "compared_with": prev[0] if prev else None,
        }  # fmt: skip
        if tc_id == ALL_RANKERS:
            now_tc = self._team_color_counts(as_of, covered)
            before_tc = self._team_color_counts(*prev) if prev else None
            cats = {t.id: CATEGORY_LABELS.get(t.category, t.category) for t in self.catalog.entries}
            out["team_colors"] = [
                {"team_color": self._scope_name(tc), "category": cats.get(tc), **r}
                for tc, r in shares(now_tc, before_tc, covered, prev[1] if prev else 1, 10)
            ]
        now_f = self._formation_counts(tc_id, as_of, covered)
        before_f = self._formation_counts(tc_id, *prev) if prev else None
        total_now = sum(now_f.values()) or 1
        total_before = (sum(before_f.values()) or 1) if before_f is not None else 1
        out["formations"] = [{"formation": f, **r} for f, r in shares(now_f, before_f, total_now, total_before, 8)]

        sample, now_p = self._player_usage(tc_id, as_of)
        out["player_sample_size"] = sample
        out["top_players"] = [
            {"player": p["name"], "season": p["season"], "main_role": p["main_role"], "rankers": p["rankers"], "usage_rate": p["usage_rate"]}
            for p in sorted(now_p.values(), key=lambda p: -p["rankers"])[:10]
        ]
        prev_sample, before_p = self._player_usage(tc_id, prev[0]) if prev else (0, {})
        # 이전 표본이 지금의 절반도 안 되면(예: 그날 스쿼드 1명만 집계) 비교하면 모든 선수가 "급상승"으로 보인다
        comparable = prev_sample and prev_sample * 2 >= sample
        if comparable:
            out["player_compared_sample_size"] = prev_sample
            changes = []
            for pid in now_p.keys() | before_p.keys():
                a, b = now_p.get(pid), before_p.get(pid)
                if max((a or {}).get("rankers", 0), (b or {}).get("rankers", 0)) < TREND_MIN_RANKERS:
                    continue
                cur = a["usage_rate"] if a else 0.0
                old = b["usage_rate"] if b else 0.0
                changes.append({
                    "sp_id": pid, "player": (a or b)["name"], "season": (a or b)["season"], "main_role": (a or b)["main_role"],
                    "usage_rate": cur, "previous_usage_rate": old, "change": round(cur - old, 4),
                })  # fmt: skip
            out["rising"] = sorted((c for c in changes if c["change"] > 0), key=lambda c: -c["change"])[:5]
            out["falling"] = sorted((c for c in changes if c["change"] < 0), key=lambda c: c["change"])[:5]
        notes = []
        if prev is None:
            notes.append("비교할 이전 스냅샷이 없어 변화량은 없음 (매일 수집이 쌓이면 생김)")
        elif not prev_sample:
            notes.append("이전 스냅샷은 스쿼드가 집계되지 않아 선수 사용률 변화는 없음")
        elif not comparable:
            notes.append(f"이전 스냅샷은 스쿼드가 {prev_sample}명만 집계돼(지금 {sample}명) 선수 사용률 변화는 비교하지 않음")
        notes.append(f"share_change·change는 이전 스냅샷 대비 차이(%p). 선수 변화는 사용 랭커 {TREND_MIN_RANKERS}명 이상만")
        out["note"] = " / ".join(notes)
        return out

    # --- 범용 조회 -----------------------------------------------------------

    def _resolve_player(self, name: str) -> tuple[int, str, list[str]]:
        """이름(일부) → (가장 많이 선발로 쓰인 pid, 이름, 같이 일치한 다른 선수 이름들)."""
        rows = self.conn.execute(
            "SELECT p.pid, MIN(sp.name), COUNT(*) FROM match_player p JOIN meta_spid sp ON sp.sp_id = p.sp_id"
            " WHERE p.starter = 1 AND REPLACE(sp.name, ' ', '') LIKE ? GROUP BY p.pid ORDER BY 3 DESC LIMIT 5",
            (f"%{name.replace(' ', '')}%",),
        ).fetchall()
        if not rows:
            raise ToolError(f"수집된 랭커 스쿼드에서 '{name}' 선수를 찾지 못함")
        return rows[0][0], rows[0][1], [r[1] for r in rows[1:]]

    def _lookup(self, table: str, key: str, value: str, id_: int) -> str | None:
        row = self.conn.execute(f"SELECT {value} FROM {table} WHERE {key} = ?", (id_,)).fetchone()
        return row[0] if row else None

    def query_squads(
        self,
        group_by: str,
        sort_by: str = "rankers",
        team_color: str | None = None,
        formation: str | None = None,
        role: str | None = None,
        with_player: str | None = None,
        rank_min: int | None = None,
        rank_max: int | None = None,
        elo_min: float | None = None,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
        strict: bool = False,
        min_rankers: int | None = None,
        limit: int = 10,
        date: str | None = None,
        stat: str | None = None,
        stat_min: float | None = None,
        match_stat: str | None = None,
        match_stat_source: str | None = None,
        controller: str | None = None,
    ) -> dict[str, Any]:
        sort_by = sort_by or "rankers"
        controller = _controller(controller)
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        sv_label = _squad_value_label(sv_min, sv_max)
        if group_by not in GROUP_BY:
            raise ToolError(f"group_by는 {', '.join(GROUP_BY)} 중 하나: {group_by}")
        if sort_by not in SORT_BY:
            raise ToolError(f"sort_by는 {', '.join(SORT_BY)} 중 하나: {sort_by}")
        if sort_by == "price" and group_by not in ("player", "card"):
            raise ToolError("sort_by=price는 group_by가 player 또는 card일 때만 쓸 수 있음")
        tc_id, tc_name = self._scope(team_color)
        role_codes = self._roles(role) if role else None
        formation = normalize_formation(formation)
        as_of = squad_snapshot(self.conn, date, self.mode)
        if as_of is None:
            raise ToolError(f"{date}에 수집된 스쿼드가 없음" if date else "수집된 스쿼드가 없음")
        pid, player_name, other_names = self._resolve_player(with_player) if with_player else (None, None, [])
        rank_min = int(rank_min) if rank_min is not None else None
        rank_max = int(rank_max) if rank_max is not None else None
        min_rankers = int(min_rankers) if min_rankers is not None else (1 if sort_by == "rankers" else QUERY_MIN_RANKERS)
        limit = max(1, min(int(limit or 10), QUERY_MAX_ROWS))
        stat_name = None
        if stat:
            stat_name = resolve_stat(stat)
            if stat_name is None:
                raise ToolError(f"알 수 없는 능력치: {stat}. 가능한 값: {', '.join(STAT_NAMES)}")
        if (sort_by == "stat" or stat_min is not None) and stat_name is None:
            raise ToolError("sort_by=stat이나 stat_min을 쓰려면 stat(능력치 이름)이 필요함")
        source = match_stat_source or "top10000"
        if sort_by == "match_stat" and not match_stat:
            raise ToolError("sort_by=match_stat을 쓰려면 match_stat이 필요함")
        if match_stat and match_stat not in MATCH_STATS:
            raise ToolError(f"알 수 없는 match_stat: {match_stat}. 가능한 값: {', '.join(MATCH_STATS)}")
        if match_stat and source == "top10000" and match_stat not in TOP10000_STATS:
            raise ToolError(f"{match_stat}은 top10000에 없음 — match_stat_source='rankers'로 (기준 경기 1경기 기록)")
        query = SquadQuery(
            team_color_id=tc_id, formation=formation, rank_min=rank_min, rank_max=rank_max,
            elo_min=float(elo_min) if elo_min is not None else None,
            squad_value_min=sv_min, squad_value_max=sv_max,
            strict=bool(strict), with_pid=pid,
            roles=role_codes, data_as_of=as_of, stat=stat_name, stat_min=float(stat_min) if stat_min is not None else None,
            match_stat=match_stat, match_stat_source=source, controller=controller, mode=self.mode,
        )  # fmt: skip
        res = aggregate_squads(self.conn, query, group_by, sort_by=sort_by, min_rankers=min_rankers, limit=limit)

        parts = [
            (f"스쿼드 수집 랭커(랭킹 상위 {squad_range(self.conn, as_of, self.mode)}명)" if res["covered"] else "수집된 전체 랭커")
            if tc_id == ALL_RANKERS else f"{tc_name} 랭커"
        ]
        if formation:
            parts.append(f"포메이션 {formation}")
        if rank_min or rank_max:
            parts.append(f"순위 {rank_min or 1}~{rank_max or ''}위")
        if elo_min is not None:
            parts.append(f"ELO {elo_min:g} 이상")
        if sv_label:
            parts.append(sv_label if sv_label.startswith("구단가치") else f"구단가치 {sv_label}")
        if strict:
            parts.append("배치 일치 스쿼드만")
        if player_name:
            parts.append(f"{player_name}을(를) 선발로 쓴 랭커만")
        if role_codes:
            parts.append(f"{'+'.join(role_codes)} 자리만")
        if stat_min is not None:
            parts.append(f"{stat_name} {stat_min:g} 이상 카드만")
        if controller:
            parts.append(f"{CONTROLLER_NAMES[controller]} 랭커만")

        rows = [self._query_row(group_by, r) for r in res["rows"]]
        notes = []
        if controller or group_by == "controller":
            notes.append(_controller_note(res["controller_known"], res["squads"] if not controller else None, "스쿼드"))
        if not res["squads"]:
            notes.append("조건에 맞는 스쿼드가 없음 — 조건을 완화하거나 사용자에게 그대로 알린다")
        elif res["squads"] < 30:
            notes.append(f"표본 {res['squads']}개로 작아 참고용")
        if res["total_groups"] > len(rows) and min_rankers > 1:
            notes.append(f"사용 랭커 {min_rankers}명 미만 항목은 뺌 (전체 {res['total_groups']}개 항목)")
        if player_name and group_by in ("player", "card"):
            notes.append(f"기준 선수({player_name}) 자신은 결과에서 뺌")
        if group_by == "team_color":
            notes.append("랭커 한 명이 여러 팀컬러(클럽·국가)에 속할 수 있어 비율 합이 100%를 넘을 수 있음")
        if other_names:
            notes.append(f"'{with_player}'와 일치하는 다른 선수: {', '.join(other_names)} (가장 많이 쓰인 {player_name}로 조회)")
        out: dict[str, Any] = {
            "scope": {"description": " · ".join(parts), "data_as_of": as_of},
            "squads": res["squads"],
            "group_by": group_by,
            "sort_by": sort_by,
            "min_rankers": min_rankers,
            "total_groups": res["total_groups"],
            "rows": rows,
            "definitions": {
                "squads": "조건에 맞는 랭커 스쿼드 수 = usage_rate의 분모" + (" (그 선수를 쓴 랭커 수)" if player_name else ""),
                "rankers": "그 항목이 선발(역할 조건이 있으면 그 자리)에 있는 스쿼드 수",
                "avg_rating·avg_grade": "해당 선발 출전들의 경기 평점·강화 평균",
                "season_win_rate": "그 랭커들의 이번 시즌 전적(랭킹 페이지 승/무/패)을 합친 승률, season_games = 경기 수 합",
                "win_rate": "그 랭커들의 기준 경기 1경기씩의 승률 (참고용, 승률 질문에는 season_win_rate)",
                "avg_price·avg_salary": "해당 선발 출전들의 카드 시세(그 강화)·급여 평균. coverage = 값이 수집된 비율",
                "stat": "해당 선발 출전 카드들의 그 능력치 평균 (1강 기준, 강화 보너스 미포함). stat_coverage = 상세가 수집된 비율",
                "match_stat": (
                    "top10000: 그 카드·포지션을 쓴 TOP 10,000 랭커 최근 20경기의 경기당 평균(비율은 성공/시도), match_stat_matches = 합친 기록의 경기 수(카드·포지션마다 최근 20경기). "
                    "rankers: 우리 랭커들의 기준 경기 1경기 기록 평균, match_stat_matches = 기록이 있는 출전 수. coverage = 값이 있는 출전 비율"
                ),
                "avg_elo": "그 랭커들의 평균 랭킹 점수",
                "price": "가장 많이 쓰인 카드의 가장 많이 쓰인 강화 단계 최근 수집 시세 (없으면 미수집)",
            },
        }
        if notes:
            out["note"] = " / ".join(notes)
        return out

    def query_rankers(
        self,
        group_by: str,
        sort_by: str = "rankers",
        team_color: str | None = None,
        formation: str | None = None,
        rank_min: int | None = None,
        rank_max: int | None = None,
        elo_min: float | None = None,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
        band: int = 1000,
        min_rankers: int | None = None,
        limit: int = 10,
        controller: str | None = None,
    ) -> dict[str, Any]:
        sort_by = sort_by or "rankers"
        controller = _controller(controller)
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        sv_label = _squad_value_label(sv_min, sv_max)
        if group_by not in RANKER_GROUP_BY:
            raise ToolError(f"group_by는 {', '.join(RANKER_GROUP_BY)} 중 하나: {group_by}")
        if sort_by not in RANKER_SORT_BY:
            raise ToolError(f"sort_by는 {', '.join(RANKER_SORT_BY)} 중 하나: {sort_by}")
        tc_id, tc_name = self._scope(team_color)
        formation = normalize_formation(formation)
        band = max(int(band or 1000), 1)
        min_rankers = int(min_rankers) if min_rankers is not None else (1 if sort_by == "rankers" else RANKERS_MIN_FOR_SORT)
        res = query_rankers(
            self.conn, group_by, mode=self.mode, team_color_id=tc_id, formation=formation,
            rank_min=int(rank_min) if rank_min is not None else None, rank_max=int(rank_max) if rank_max is not None else None,
            elo_min=float(elo_min) if elo_min is not None else None,
            squad_value_min=sv_min, squad_value_max=sv_max,
            band=band, sort_by=sort_by, min_rankers=min_rankers,
            limit=max(1, min(int(limit or 10), QUERY_MAX_ROWS)), controller=controller,
        )  # fmt: skip
        if res["data_as_of"] is None:
            return {"rows": [], "note": "필터 없이 수집한 랭킹이 없음 (매일 수집을 먼저 실행)"}
        parts = [f"랭킹 상위 {res['covered']}명"]
        if tc_id != ALL_RANKERS:
            parts.append(f"{tc_name} 랭커")
        if formation:
            parts.append(f"포메이션 {formation}")
        if rank_min or rank_max:
            parts.append(f"순위 {rank_min or 1}~{rank_max or res['covered']}위")
        if elo_min is not None:
            parts.append(f"ELO {elo_min:g} 이상")
        if sv_label:
            parts.append(sv_label if sv_label.startswith("구단가치") else f"구단가치 {sv_label}")
        if controller:
            parts.append(f"{CONTROLLER_NAMES[controller]} 랭커만")
        deltas = (
            snapshot_trend_deltas(
                self.conn, mode=self.mode, group_by=group_by, squad_value_min=sv_min, squad_value_max=sv_max
            )
            if group_by in ("formation", "team_color")
            and tc_id == ALL_RANKERS
            and formation is None
            and rank_min is None
            and rank_max is None
            and elo_min is None
            and controller is None
            else {}
        )
        rows = []
        for r in res["rows"]:
            key = r["key"]
            label = {
                "team_color": lambda: {"team_color": self._scope_name(key)},
                "formation": lambda: {"formation": key},
                "rank_band": lambda: {"rank_band": f"{key}~{key + band - 1}위"},
                "controller": lambda: {"controller": key},
                "squad_value_band": lambda: {"squad_value_band": key},
                "tier": lambda: {
                    "tier": r["tier"] or str(key),
                    "min_rank": r["min_rank"],
                    "max_rank": r["max_rank"],
                    "min_elo": r["min_elo"],
                    "max_elo": r["max_elo"],
                },
            }[group_by]()
            value = r["avg_squad_value"]
            extras: dict[str, Any] = {}
            if group_by in ("team_color", "formation"):
                med = r.get("median_squad_value")
                extras["median_squad_value"] = format_bp(int(med)) if med is not None else None
                extras["super_champions_count"] = r.get("super_champions_count", 0)
                extras["super_champions_rate"] = r.get("super_champions_rate", 0.0)
                extras["cheapest_ranker"] = self._fmt_extreme(r.get("cheapest_ranker"))
                extras["expensive_ranker"] = self._fmt_extreme(r.get("expensive_ranker"))
                if key in deltas:
                    extras["rank_change"] = deltas[key]["rank_change"]
                    extras["share_change"] = deltas[key]["share_change"]
            rows.append({**label, **{k: r[k] for k in ("rankers", "share", "season_win_rate", "season_games", "avg_elo")},
                         "avg_squad_value": format_bp(int(value)) if value is not None else None,
                         **extras,
                         **({"controller_share": r["controller_share"]} if "controller_share" in r else {})})  # fmt: skip
            if group_by == "rank_band":  # 그 구간(순위 범위로 잘린 만큼) 랭커 중 조건에 맞는 비율
                last = min(key + band - 1, res["covered"], int(rank_max) if rank_max else res["covered"])
                rows[-1]["share_of_band"] = round(r["rankers"] / max(last - max(key, int(rank_min or 1)) + 1, 1), 4)
        notes = []
        if res["total_groups"] > len(rows) and min_rankers > 1:
            notes.append(f"랭커 {min_rankers}명 미만 묶음은 뺌 (전체 {res['total_groups']}개)")
        if controller or group_by == "controller":
            notes.append(_controller_note(res["controller_known"], None if controller else res["rankers"], "랭커"))
        if group_by == "team_color" or tc_id != ALL_RANKERS:
            notes.append("팀컬러는 랭킹 화면에 표시된 팀컬러·엠블럼으로 추정한 소속 (특수 팀컬러가 표시되면 원래 클럽을 엠블럼으로 추정)")
        return {
            "scope": {"description": " · ".join(parts), "data_as_of": res["data_as_of"]},
            "rankers": res["rankers"],
            "groups": res["total_groups"],
            "group_by": group_by,
            "sort_by": sort_by,
            "rows": rows,
            "definitions": {
                "rankers·share": "조건에 맞는 랭커 중 그 묶음의 랭커 수와 비율",
                **({"share_of_band": "그 순위 구간 랭커 전체 중 조건(포메이션·팀컬러 등)에 맞는 랭커 비율 — '구간별로 몇 %가 쓰나'는 이 값"}
                   if group_by == "rank_band" else {}),
                "season_win_rate": "그 랭커들의 이번 시즌 전적(승/무/패)을 합친 승률, season_games = 경기 수 합",
                "avg_squad_value": "랭킹 화면의 구단가치 평균",
                **({"controller_share": "그 묶음에서 컨트롤러를 아는 랭커 중 이 컨트롤러 비율 — '포메이션별 패드 비율'은 이 값"} if controller else {}),
                "note": "선수·스쿼드 정보는 없음 — 선수 질문은 스쿼드 기반 도구(상위 수백 명)",
            },
            **({"note": " / ".join(notes)} if notes else {}),
        }

    def _formation_matchups(self, name: str) -> dict[str, Any]:
        table = FormationTable.load()
        match_type = MATCH_TYPES[self.mode]
        if self.conn.in_transaction:
            # A rollback can discard rows without changing total_changes.
            return all_formation_matchups(self.conn, table, match_type).get(name, {"games": 0, "opponents": []})
        version = (self.conn.total_changes, self.conn.execute("PRAGMA data_version").fetchone()[0], table.known)
        cached = self._matchups_cache.get(match_type)
        if cached is None or cached[0] != version:
            self._matchups_cache[match_type] = (version, all_formation_matchups(self.conn, table, match_type))
        return deepcopy(self._matchups_cache[match_type][1].get(name, {"games": 0, "opponents": []}))

    def get_formation_overview(
        self,
        formation: str,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
    ) -> dict[str, Any]:
        name = normalize_formation(formation)
        if not name:
            raise ToolError("formation이 필요합니다 (예: 4-2-3-1)")
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        sv_label = _squad_value_label(sv_min, sv_max)
        everyone = query_rankers(
            self.conn, mode=self.mode, group_by="formation",
            squad_value_min=sv_min, squad_value_max=sv_max, limit=1000,
        )
        if everyone["data_as_of"] is None:
            return {"formation": name, "note": "필터 없이 수집한 랭킹이 없음"}
        ranked = everyone["rows"]  # 랭커 많은 순
        row = next((r for r in ranked if r["key"] == name), None)
        wins_games = [(r["season_win_rate"] or 0) * r["season_games"] for r in ranked]
        total_games = sum(r["season_games"] for r in ranked)
        out: dict[str, Any] = {
            "formation": name,
            **({"squad_value": sv_label} if sv_label else {}),
            "data_as_of": everyone["data_as_of"],
            "ranking_scope": everyone["covered"],
            "all_formations_win_rate": round(sum(wins_games) / total_games, 4) if total_games else None,
        }
        if row is None:
            out["note"] = (
                f"랭킹 상위 {everyone['covered']}명 중 {sv_label}에서 {name}을 쓰는 랭커가 없음"
                if sv_label else f"랭킹 상위 {everyone['covered']}명 중 {name}을 쓰는 랭커가 없음"
            )
        else:
            best = self.conn.execute(
                "SELECT MIN(rank) FROM ranker_snapshot WHERE data_as_of = ? AND mode = ? AND formation = ?"
                " AND (? IS NULL OR (squad_value IS NOT NULL AND squad_value >= ?))"
                " AND (? IS NULL OR (squad_value IS NOT NULL AND squad_value < ?))",
                (everyone["data_as_of"], self.mode, name, sv_min, sv_min, sv_max, sv_max),
            ).fetchone()[0]
            deltas = snapshot_trend_deltas(
                self.conn, mode=self.mode, group_by="formation", squad_value_min=sv_min, squad_value_max=sv_max
            )
            delta = deltas.get(name) or {}
            out["ranking"] = self._ranking_summary(row, ranked, "formations", best, delta)
            teams = query_rankers(
                self.conn, mode=self.mode, group_by="team_color", formation=name,
                squad_value_min=sv_min, squad_value_max=sv_max, limit=5,
            )
            out["team_colors"] = [
                {"team_color": self._scope_name(r["key"]), "rankers": r["rankers"], "share": r["share"]} for r in teams["rows"]
            ]
            out["rank_bands"] = self._rank_bands(
                everyone["data_as_of"], everyone["covered"], squad_value_min=sv_min, squad_value_max=sv_max, formation=name,
            )
            out["tier_distribution"] = tier_cutlines(
                self.conn, mode=self.mode, formation=name, squad_value_min=sv_min, squad_value_max=sv_max,
            )["tiers"]
        out["top_ranker_squad"] = top_ranker_squad(
            self.conn, name, self.mode, squad_value_min=sv_min, squad_value_max=sv_max,
        )
        out["best_eleven"] = best_eleven(
            self.conn, name, self.mode, squad_value_min=sv_min, squad_value_max=sv_max,
        )
        out["matchups"] = self._formation_matchups(name)
        if mm := scope_match_metrics(self.conn, mode=self.mode, formation=name, squad_value_min=sv_min, squad_value_max=sv_max):
            out["match_metrics"] = mm
        out["definitions"] = {
            "ranking": "랭킹 상위 10,000명(웹) 기준. season_win_rate = 그 랭커들의 시즌 승/무/패 합산, usage_rank = 사용 랭커 수 순위",
            "top_ranker_squad": "스쿼드 수집 랭커 중 이 포메이션을 쓰는 가장 높은 순위 랭커의 스냅샷 직전 경기 선발 (squad_value = 선발 최신 시세 합, unpriced = 시세 몰라 뺀 선수 수)",
            "best_eleven": "이 포메이션으로 실제 경기한 스쿼드들의 가장 흔한 배치에서 자리마다 가장 많이 쓰인 시즌 카드 (rankers = 그 카드를 그 자리에 쓴 수)",
            "matchups": "수집된 경기(이 모드) 중 양쪽 선발을 아는 경기의 상대 포메이션별 결과 (포메이션은 배치로 추론, 표본 작으면 참고용)",
        }
        return out

    def get_team_color_overview(
        self,
        team_color: str,
        squad_value_min: int | str | None = None,
        squad_value_max: int | str | None = None,
    ) -> dict[str, Any]:
        tc_id, tc_name = self._scope(team_color)
        if tc_id == ALL_RANKERS:
            raise ToolError("team_color가 필요합니다 (예: 레알 마드리드, 아스널)")
        sv_min, sv_max = _parse_squad_value_range(squad_value_min, squad_value_max)
        sv_label = _squad_value_label(sv_min, sv_max)
        everyone = query_rankers(
            self.conn, mode=self.mode, group_by="team_color",
            squad_value_min=sv_min, squad_value_max=sv_max, limit=1000,
        )
        if everyone["data_as_of"] is None:
            return {"team_color": tc_name, "note": "필터 없이 수집한 랭킹이 없음"}
        ranked = everyone["rows"]  # 랭커 많은 순 (랭커 한 명이 팀컬러 여럿일 수 있음)
        row = next((r for r in ranked if r["key"] == tc_id), None)
        overall = query_rankers(
            self.conn, mode=self.mode, group_by="rank_band", band=everyone["covered"],
            squad_value_min=sv_min, squad_value_max=sv_max, limit=1,
        )["rows"]  # 랭커 전체 한 묶음
        out: dict[str, Any] = {
            "team_color": tc_name,
            **({"squad_value": sv_label} if sv_label else {}),
            "data_as_of": everyone["data_as_of"],
            "ranking_scope": everyone["covered"],
            "all_rankers_win_rate": overall[0]["season_win_rate"] if overall else None,
        }
        if row is None:
            out["note"] = (
                f"랭킹 상위 {everyone['covered']}명 중 {sv_label}에서 {tc_name} 팀컬러 랭커가 없음"
                if sv_label else f"랭킹 상위 {everyone['covered']}명 중 {tc_name} 팀컬러 랭커가 없음"
            )
        else:
            if sv_min is None and sv_max is None:
                best = self.conn.execute(
                    "SELECT MIN(rank) FROM ranker_team_color WHERE data_as_of = ? AND mode = ? AND team_color_id = ?",
                    (everyone["data_as_of"], self.mode, tc_id),
                ).fetchone()[0]
            else:
                best = self.conn.execute(
                    "SELECT MIN(m.rank) FROM ranker_team_color m JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
                    " WHERE m.data_as_of = ? AND m.mode = ? AND m.team_color_id = ?"
                    " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= ?))"
                    " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < ?))",
                    (everyone["data_as_of"], self.mode, tc_id, sv_min, sv_min, sv_max, sv_max),
                ).fetchone()[0]
            deltas = snapshot_trend_deltas(
                self.conn, mode=self.mode, group_by="team_color", squad_value_min=sv_min, squad_value_max=sv_max
            )
            delta = deltas.get(tc_id) or {}
            out["ranking"] = self._ranking_summary(row, ranked, "team_colors", best, delta)
            forms = query_rankers(
                self.conn, mode=self.mode, group_by="formation", team_color_id=tc_id,
                squad_value_min=sv_min, squad_value_max=sv_max, limit=5,
            )
            out["formations"] = [{"formation": r["key"], "rankers": r["rankers"], "share": r["share"], "season_win_rate": r["season_win_rate"],
                                  "season_games": r["season_games"], "avg_elo": r["avg_elo"]} for r in forms["rows"]]  # fmt: skip
            out["rank_bands"] = self._rank_bands(
                everyone["data_as_of"], everyone["covered"], squad_value_min=sv_min, squad_value_max=sv_max, team_color_id=tc_id,
            )
            out["tier_distribution"] = tier_cutlines(
                self.conn, mode=self.mode, team_color_id=tc_id, squad_value_min=sv_min, squad_value_max=sv_max,
            )["tiers"]
        out["top_ranker_squad"] = top_ranker_squad(
            self.conn, mode=self.mode, team_color_id=tc_id, squad_value_min=sv_min, squad_value_max=sv_max,
        )
        out["best_eleven"] = best_eleven(
            self.conn, mode=self.mode, team_color_id=tc_id, squad_value_min=sv_min, squad_value_max=sv_max,
        )
        if mm := scope_match_metrics(self.conn, mode=self.mode, team_color_id=tc_id, squad_value_min=sv_min, squad_value_max=sv_max):
            out["match_metrics"] = mm
        out["definitions"] = {
            "ranking": "랭킹 상위 10,000명(웹) 기준. season_win_rate = 그 팀컬러 랭커들의 시즌 승/무/패 합산, usage_rank = 사용 랭커 수 순위",
            "formations": "그 팀컬러 랭커들이 랭킹 화면에서 쓰는 포메이션. season_win_rate = 그 포메이션 랭커들의 시즌 승/무/패 합산(season_games 경기), avg_elo = 그 랭커들의 평균 ELO",
            "top_ranker_squad": "스쿼드 수집 랭커 중 이 팀컬러의 가장 높은 순위 랭커의 스냅샷 직전 경기 선발 (squad_value = 선발 최신 시세 합, unpriced = 시세 몰라 뺀 선수 수)",
            "best_eleven": "이 팀컬러 랭커들의 스쿼드(포메이션 무관)에서 가장 흔한 배치의 자리마다 가장 많이 쓰인 시즌 카드",
        }
        return out

    def _ranking_summary(self, row: dict[str, Any], ranked: list[dict[str, Any]], count_key: str, best: Any,
                         delta: dict[str, Any]) -> dict[str, Any]:
        """formation_overview·team_color_overview 공용: 랭커 집계 한 줄 → 답변용 ranking 블록."""
        value, med = row["avg_squad_value"], row.get("median_squad_value")
        return {
            "usage_rank": ranked.index(row) + 1, count_key: len(ranked), "rankers": row["rankers"], "share": row["share"],
            "season_win_rate": row["season_win_rate"], "season_games": row["season_games"], "avg_elo": row["avg_elo"],
            "avg_squad_value": format_bp(int(value)) if value is not None else None,
            "median_squad_value": format_bp(int(med)) if med is not None else None,
            "best_rank": best,
            "super_champions_count": row.get("super_champions_count", 0),
            "super_champions_rate": row.get("super_champions_rate", 0.0),
            "cheapest_ranker": self._fmt_extreme(row.get("cheapest_ranker")),
            "expensive_ranker": self._fmt_extreme(row.get("expensive_ranker")),
            **({"rank_change": delta.get("rank_change"), "share_change": delta.get("share_change")} if delta else {}),
        }  # fmt: skip

    @staticmethod
    def _fmt_extreme(item: dict[str, Any] | None) -> dict[str, Any] | None:
        if not item:
            return None
        bp = item.get("squad_value_bp")
        return {
            "nickname": item.get("nickname"),
            "rank": item.get("rank"),
            "elo": item.get("elo"),
            "squad_value": format_bp(int(bp)) if bp is not None else None,
            "formation": item.get("formation"),
            "tier": item.get("tier"),
        }

    def _rank_bands(
        self,
        as_of: str,
        covered: int,
        *,
        squad_value_min: int | None = None,
        squad_value_max: int | None = None,
        formation: str | None = None,
        team_color_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """Share of each 2,000-rank band (formation or team_color_id scope)."""
        band = 2000
        if team_color_id is None:
            member = "s.formation = :formation"
        else:
            member = (
                "EXISTS (SELECT 1 FROM ranker_team_color m WHERE m.data_as_of = s.data_as_of"
                " AND m.mode = s.mode AND m.rank = s.rank AND m.team_color_id = :tc)"
            )
        rows = self.conn.execute(
            f"SELECT (s.rank - 1) / :band * :band + 1 AS start, COUNT(*) AS total,"
            f" COUNT(*) FILTER (WHERE {member}) AS members FROM ranker_snapshot s"
            " WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered"
            " AND (:lo IS NULL OR s.squad_value >= :lo) AND (:hi IS NULL OR s.squad_value < :hi)"
            " GROUP BY start HAVING members > 0 ORDER BY start LIMIT 30",
            {"band": band, "as_of": as_of, "mode": self.mode, "covered": covered, "lo": squad_value_min,
             "hi": squad_value_max, "formation": formation, "tc": team_color_id},
        )
        out = []
        for start, total, members in rows:
            end = min(start + band - 1, covered)
            denom = end - start + 1 if squad_value_min is None and squad_value_max is None else total
            out.append({
                "rank_band": f"{start}~{end}위",
                "rankers": members,
                "share_of_band": round(members / denom, 4),
            })
        return out

    def _query_row(self, group_by: str, r: dict[str, Any]) -> dict[str, Any]:
        key = r["key"]
        if group_by == "player":
            label = {"player": self._lookup("meta_spid", "sp_id", "name", r["top_sp_id"]), "pid": key}
        elif group_by == "card":
            label = {"player": self._lookup("meta_spid", "sp_id", "name", key), "sp_id": key}
        elif group_by == "season":
            label = {"season": self._lookup("meta_season", "season_id", "class_name", key) or str(key)}
        elif group_by == "team_color":
            label = {"team_color": self._scope_name(key)}
        else:
            label = {group_by: key}
        metrics = {
            k: r[k] for k in ("rankers", "usage_rate", "avg_rating", "season_win_rate", "season_games", "win_rate",
                              "avg_grade", "avg_elo", "avg_salary", "salary_coverage", "price_coverage")
        }  # fmt: skip
        # 평균은 만 단위로 ("23억 821만 2,756"처럼 원 단위까지 쓰지 않게)
        avg_price = r["avg_price"]
        if avg_price is not None:
            avg_price = int(round(avg_price, -4) if avg_price >= 100_000 else round(avg_price))
        metrics["avg_price"] = format_bp(avg_price) if avg_price is not None else None
        if "stat" in r:
            metrics["stat"], metrics["stat_coverage"] = r["stat"], r["stat_coverage"]
        if "match_stat" in r:
            for k in ("match_stat", "match_stat_coverage", "match_stat_matches"):
                metrics[k] = r[k]
        if group_by in ("player", "card"):
            season_id = r["top_sp_id"] // 1_000_000
            metrics["most_used_card"] = {
                "season": self._lookup("meta_season", "season_id", "class_name", season_id),
                "grade": r["top_grade"],
                "price": format_bp(r["price_bp"]) if r["price_bp"] is not None else None,
                "price_bp": r["price_bp"],
                "salary": r["salary"],
            }
        return {**label, **metrics}

    def get_team_color_info(self, team_color: str = "", player: str = "", effect: str = "") -> dict[str, Any]:
        if not self.team_color_info:
            return {"note": "관계·스페셜 팀컬러 정보를 아직 수집하지 않음"}
        if not (team_color or player or effect).strip():
            raise ToolError("team_color, player, effect 중 하나가 필요합니다")
        def key(text: str) -> str:
            return "".join(text.split()).casefold()

        entries = self.team_color_info
        if team_color:
            want = key(team_color)
            exact = [e for e in entries if key(e["name"]) == want]
            entries = exact or [e for e in entries if want in key(e["name"])]
        if player:
            want = key(player)
            entries = [e for e in entries if any(key(p["name"]) == want for p in e.get("players") or [])]
        if effect:
            want = key(effect)
            entries = [e for e in entries if any(want in key(x) for lv in e["levels"] for x in lv["effects"])]
        base = {"source": "FC온라인 데이터센터 팀컬러 페이지 (관계·스페셜)", "matches": len(entries)}
        if not entries:
            hint = None
            if team_color and self.catalog.resolve(TEAM_COLOR_ALIASES.get(key(team_color), team_color)):
                hint = "클럽·국가 팀컬러입니다 → get_team_color_overview"
            return {**base, "team_colors": [], "hint": hint}
        if len(entries) > MAX_TEAM_COLOR_INFO:  # 많으면 이름만
            return {**base, "names": [e["name"] for e in entries[:MAX_TEAM_COLOR_NAMES]],
                    "note": "많아서 이름만 보여 줌. 하나를 골라 team_color로 다시 조회"}  # fmt: skip
        return {**base, "team_colors": [
            {"name": e["name"], "type": teamcolor_info.TYPES[e["type"]], "description": e["description"], "levels": e["levels"],
             **({"players": [p["name"] for p in e["players"]], "players_complete": e["players_complete"]} if e["type"] == "relation"
                else {"players": "해당 시즌 클래스 카드 전부"})}
            for e in entries
        ]}  # fmt: skip

    # --- evidence ----------------------------------------------------------

    def evidence(self, name: str, result: dict[str, Any]) -> str | None:
        """One line naming the data a tool result came from (scope, sample, as-of), for the answer footer."""
        as_of = format_as_of(result.get("data_as_of")) if result.get("data_as_of") else None
        if name == "recommend_players" and result.get("sample_size"):
            fm = result.get("formation_used") or "전체"
            return f"{result['team_color']} {fm if fm != '전체' else '전체 포메이션'} {result['role']} — 랭커 {result['sample_size']}명 스쿼드 ({as_of})"
        if name in ("recommend_squad", "check_squad") and result.get("lineup"):
            return f"{result['team_color']} {result['formation']} 스쿼드 — 랭커 {result['sample_size']}명 스쿼드 ({as_of})"
        if name == "get_player_detail" and (scoped := [p for p in result.get("players") or [] if p.get("scope")]):
            s = scoped[0]["scope"]  # 랭커 기록이 없는 선수는 카드 정보만 와서 scope가 없다 (그런 선수만이면 출처 줄 없음)
            who = ", ".join(p["name"] for p in scoped)
            fm = s["formation"] if s["formation"] != "전체" else "전체 포메이션"
            return f"{who} — {s['team_color']} {fm} 랭커 {s['sample_size']}명 스쿼드 ({format_as_of(s['data_as_of'])})"
        if name == "get_meta_trends" and result.get("data_as_of"):
            vs = f", {format_as_of(result['compared_with'])}과 비교" if result.get("compared_with") else ""
            return f"{result['scope']} 메타 — 랭킹 상위 {result['ranking_scope']}명 ({as_of}{vs})"
        if name == "query_squads" and result.get("squads"):
            return f"{result['scope']['description']} — 스쿼드 {result['squads']}개 ({format_as_of(result['scope']['data_as_of'])})"
        if name == "query_rankers" and result.get("rankers"):
            return f"{result['scope']['description']} — 랭커 {result['rankers']}명, 랭킹 페이지 기준 ({format_as_of(result['scope']['data_as_of'])})"
        if name == "get_formation_overview" and result.get("ranking"):
            return f"{result['formation']} — 랭킹 상위 {result['ranking_scope']}명 + 수집 경기 {result['matchups']['games']}경기 ({format_as_of(result['data_as_of'])})"
        if name == "diagnose_team" and result.get("slots"):
            return f"사용자 팀 진단 — {result['team_color']} {result['formation']} 랭커 {result['sample_size']}명 스쿼드 ({as_of})"
        if name == "list_formations" and result.get("formations"):
            return f"{result['team_color']} 포메이션 분포 ({as_of})"
        if name == "search_rankers" and result.get("rankers"):
            return f"랭킹 상위 {result['ranking_scope']}명 중 {result['total']}명 검색 ({as_of})"
        if name == "get_ranker_profile" and result.get("found"):
            c = result.get("current") or {}
            scope_dt = format_as_of(c["data_as_of"]) if c.get("data_as_of") else None
            return f"구단주 {result['nickname']} 프로필" + (f" ({scope_dt})" if scope_dt else "")
        if name == "get_shop_efficiency" and result.get("status") == "ok":
            cat_label = {"fc": "FC 아이템", "mileage": "마일리지", "special": "스페셜 상점"}.get(result.get("category"), "상점")
            return f"웹상점 {cat_label} 효율 (공식 확률표·최신 시세 기준)"
        return None
