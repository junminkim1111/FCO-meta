"""@닉네임 in the chat: a user's team — the starting XI of their latest official or friendly 1vs1 match (NEXON Open
API), or of the latest squad we collected if they are a ranker and that is newer. #피드ID: the starting XI of a squad
shared on the squad maker's feed (스쿼드 피드). Names, seasons, roles, salaries and prices come from our DB. The team is
sent to the model ahead of each question until the visitor removes it.
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
import time
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from ..analytics.query import card_name as _card_name
from ..analytics.rankers import ranker_profile
from ..config import KST
from ..crawler.teamcolors import highest_stage_players, season_matches
from ..market.money import format_bp
from ..market.roles import ROLES
from ..openapi.errors import NotFoundError
from ..pipeline.formation import POSITION_NAMES, SUB, FormationTable
from ..pipeline.squads import match_id_time
from ..pipeline.store import parse_match_date
from ..tiers import division_name

log = logging.getLogger(__name__)

MATCH_TYPES = {50: "공식경기", 60: "공식 친선", 30: "리그 친선"}  # 1vs1에서 자기 스쿼드로 하는 경기 (클래식 1on1은 고정 스쿼드라 뺌)
MANAGER_MATCH_TYPE = 52
TEAM_MODES = ("official", "manager")
OLD_AFTER = timedelta(days=30)  # 이보다 오래된 경기면 모델에게 그렇다고 알린다
TEAM_COLOR_MIN = 5  # 클럽·국적 팀컬러: 이 인원 이상 겹쳐야 그 팀의 팀컬러로 본다 (발동 인원은 데이터에 없음)
ROLE_OF = {code: role for role, codes in ROLES.items() for code in codes}
POSITION_CODE = {name.lower(): code for code, name in POSITION_NAMES.items()}  # 피드의 "rcb" → 4
FEED_URL = "https://fconline.nexon.com/squadmakerapi/SquadMakerFeedProc"
FEED_ID = re.compile(r"[0-9A-Z]{15}")  # 스쿼드메이커 피드 ID (예: KQ221UD8K7R53LN)
ROLE_ORDER = {role: i for i, role in enumerate(("GK", "RB", "RWB", "CB", "LB", "LWB", "DM", "RM", "CM", "LM", "RAM",
                                                 "CAM", "LAM", "RW", "CF", "ST", "LW"))}  # fmt: skip


class TeamNotFound(Exception):
    """No team for this nickname (the message is shown to the visitor)."""


@dataclass
class Team:
    nickname: str
    source: str  # "공식경기"·"공식 친선"·"리그 친선"·"랭커 수집" 또는 "스쿼드 피드 …"
    played_at: datetime | None  # 피드는 날짜가 없다
    formation: str | None
    lineup: list[dict[str, Any]]
    old: bool = False
    totals: dict[str, Any] = field(default_factory=dict)
    colors: list[str] = field(default_factory=list)  # 이 팀의 팀컬러 하나 + 발동한 케미 ("FC 바르셀로나 11명", "… 케미 5명")
    mark: str = "@"  # "@" 구단주명 · "#" 피드 ID
    ouid: str | None = None  # @구단주명: 넥슨 계정 식별자 (플레이스타일 분석이 최근 경기를 찾는다). 피드는 없음
    mode: str = "official"  # official | manager
    profile: dict[str, Any] = field(default_factory=dict)  # 레벨·역대 최고 등급·현재 랭커 백분위·30일 추이

    def label(self) -> str:
        """For the chip tooltip: '10-09 공식경기 · 4-2-3-1 · 선발 11명'."""
        when = self.played_at.astimezone(KST).strftime("%m-%d ") if self.played_at else ""
        return " · ".join(filter(None, [f"{when}{self.source}", self.formation, f"선발 {len(self.lineup)}명"]))

    def _profile_line(self) -> str | None:
        if not self.profile:
            return None
        parts: list[str] = []
        if (lv := self.profile.get("level")) is not None:
            parts.append(f"Lv.{lv}")
        if cur := self.profile.get("ranker"):
            mode_label = "감독모드" if self.mode == "manager" else "공식경기"
            bits = [f"{mode_label} {cur['rank']}위"]
            if cur.get("tier"):
                bits.append(cur["tier"])
            if cur.get("elo") is not None:
                bits.append(f"ELO {round(cur['elo'])}")
            if cur.get("win_rate") is not None:
                wr = f"승률 {cur['win_rate'] * 100:.1f}%"
                if cur.get("win_rate_top_pct") is not None:
                    wr += f"(상위 {cur['win_rate_top_pct'] * 100:.1f}%)"
                bits.append(wr)
            if cur.get("squad_value"):
                sv = f"구단가치 {cur['squad_value']}"
                if cur.get("squad_value_top_pct") is not None:
                    sv += f"(상위 {cur['squad_value_top_pct'] * 100:.1f}%)"
                bits.append(sv)
            parts.append(" · ".join(bits))
        if (s30 := self.profile.get("summary_30d")) and s30.get("elo_change") is not None:
            parts.append(f"최근 {s30['days']}일 ELO {s30['elo_change']:+g}")
        if max_div := self.profile.get("max_division"):
            div_bits = []
            for key, label in (("official", "공식경기"), ("manager", "감독모드")):
                if (item := max_div.get(key)) and item.get("division"):
                    div_bits.append(f"{label} {item['division']}")
            if div_bits:
                parts.append("역대 최고: " + ", ".join(div_bits))
        return ("프로필: " + " | ".join(parts)) if parts else None

    def for_model(self) -> str:
        """The block sent ahead of the question (no match type or date: the model needs the team, not the match)."""
        head = [self.mark + self.nickname, "감독모드" if self.mode == "manager" else None, self.formation,
                f"총 급여 {self.totals['salary']}", f"총액 {self.totals['price']}",
                "30일 넘은 경기" if self.old else None]  # fmt: skip
        colors = "팀컬러: " + (", ".join(self.colors) if self.colors else "알 수 없음")
        rows = [
            f"{p['role']} {p['player']} ({p['season']}, {p['grade']}강, 급여 {p['salary'] if p['salary'] is not None else '미수집'}, "
            f"{p['price'] or '시세 미수집'})"
            for p in self.lineup
        ]
        profile_line = self._profile_line()
        extra = f"\n{profile_line}" if profile_line else ""
        return "[사용자 팀: " + " · ".join(filter(None, head)) + "]\n" + colors + extra + "\n" + "\n".join(rows) + "\n[/사용자 팀]"

    def to_json(self) -> dict[str, Any]:
        return {"nickname": self.nickname, "mention": self.mark + self.nickname, "mode": self.mode, "label": self.label(), "source": self.source,
                "formation": self.formation, "old": self.old,
                "played_at": self.played_at.astimezone(KST).isoformat(timespec="minutes") if self.played_at else None,
                "lineup": self.lineup, "colors": self.colors,
                **({"profile": self.profile} if self.profile else {}),
                **self.totals}  # fmt: skip


def _has_other_mode(api: Any, conn: sqlite3.Connection, ouid: str, mode: str) -> bool:
    if mode == "official":
        return bool(_ranker_squad(conn, ouid, "manager") or api.user_matches(ouid, MANAGER_MATCH_TYPE, limit=1))
    return bool(_ranker_squad(conn, ouid, "1vs1") or any(api.user_matches(ouid, mt, limit=1) for mt in MATCH_TYPES))


def fetch_team(
    api: Any, conn: sqlite3.Connection, nickname: str, now: datetime | None = None, catalog: Any = None,
    team_color_info: Iterable[dict[str, Any]] = (), mode: str = "official",
) -> Team:
    """Latest starting XI of `nickname`: their newest official/friendly match (or manager match when mode='manager'),
    or our ranker squad if newer. `catalog` and `team_color_info` give the team colors it gets."""
    if mode not in TEAM_MODES:
        raise TeamNotFound("지원하지 않는 모드예요.")
    now = now or datetime.now(timezone.utc)
    try:
        ouid = api.get_ouid(nickname)
    except NotFoundError:
        raise TeamNotFound("이 구단주명의 유저를 찾지 못했어요.") from None
    found: list[tuple[datetime, str, str, list[tuple[int, int, int]]]] = []  # (경기 시각, 출처, 경기 id, 선발)
    match_map = {MANAGER_MATCH_TYPE: "감독모드"} if mode == "manager" else MATCH_TYPES
    db_mode = "manager" if mode == "manager" else "1vs1"
    latest = None
    for match_type in match_map:
        for match_id in api.user_matches(ouid, match_type, limit=1):
            started = match_id_time(match_id)
            if started and (latest is None or started > latest[0]):
                latest = (started, match_type, match_id)
    if latest:
        detail = api.match_detail(latest[2])
        info = next((i for i in detail.get("matchInfo") or [] if i.get("ouid") == ouid), None)
        players = [(int(p["spId"]), int(p["spPosition"]), int(p.get("spGrade") or 1)) for p in (info or {}).get("player") or []]
        if players:
            found.append((parse_match_date(detail["matchDate"]), match_map[latest[1]], latest[2], players))
    if ranker := _ranker_squad(conn, ouid, db_mode):
        found.append(ranker)
    if not found:
        if mode == "manager":
            if _has_other_mode(api, conn, ouid, mode):
                raise TeamNotFound("최근 감독모드 경기 기록이 없어요. 공식경기 기록은 있으니 '공식경기'로 바꿔 불러와 보세요.")
            raise TeamNotFound("최근 감독모드 경기 기록이 없어 팀을 가져올 수 없어요.")
        if _has_other_mode(api, conn, ouid, mode):
            raise TeamNotFound("최근 공식·친선경기 기록이 없어요. 감독모드 기록은 있으니 '감독모드'로 바꿔 불러와 보세요.")
        raise TeamNotFound("최근 공식·친선경기 기록이 없어 팀을 가져올 수 없어요.")
    played_at, source, _, players = max(found, key=lambda f: f[0])
    starters = [(sp_id, pos, grade) for sp_id, pos, grade in players if pos != SUB]
    lineup = _lineup(conn, starters)
    profile = _build_profile(api, conn, ouid, nickname, db_mode)
    return Team(
        nickname=nickname, source=source, played_at=played_at, formation=FormationTable.load().infer(pos for _, pos, _ in starters),
        lineup=lineup, old=now - played_at > OLD_AFTER, totals=_totals(lineup), colors=_team_colors(conn, catalog, team_color_info, lineup),
        ouid=ouid, mode=mode, profile=profile,
    )  # fmt: skip


def _build_profile(api: Any, conn: sqlite3.Connection, ouid: str, nickname: str, db_mode: str) -> dict[str, Any]:
    """Best-effort enrichment with Nexon account basic/maxdivision + local ranker profile."""
    profile: dict[str, Any] = {}
    if hasattr(api, "user_basic"):
        try:
            basic = api.user_basic(ouid) or {}
            if basic.get("level") is not None:
                profile["level"] = basic["level"]
        except Exception:
            pass
    if hasattr(api, "user_maxdivision"):
        try:
            divs = api.user_maxdivision(ouid) or []
            max_div: dict[str, dict[str, Any]] = {}
            for item in divs:
                mt = item.get("matchType")
                key = "manager" if mt == MANAGER_MATCH_TYPE else "official" if mt == 50 else None
                if key:
                    max_div[key] = {
                        "division": division_name(item.get("division")) or item.get("division"),
                        "date": (item.get("achievementDate") or "")[:10] or None,
                    }
            if max_div:
                profile["max_division"] = max_div
        except Exception:
            pass
    try:
        rp = ranker_profile(conn, nickname=nickname, mode=db_mode)
    except sqlite3.OperationalError:
        rp = None
    if rp:
        if rp.get("current"):
            c = rp["current"]
            profile["ranker"] = {
                "rank": c["rank"],
                "tier": c["tier"],
                "elo": c["elo"],
                "win_rate": c["win_rate"],
                "wins": c["wins"],
                "draws": c["draws"],
                "losses": c["losses"],
                "squad_value": c["squad_value"],
                "squad_value_top_pct": c["squad_value_top_pct"],
                "win_rate_top_pct": c["win_rate_top_pct"],
            }
        if rp.get("summary_30d") and rp["summary_30d"].get("days"):
            profile["summary_30d"] = rp["summary_30d"]
        if rp.get("season_history"):
            profile["season_history"] = rp["season_history"]
    return profile


def feed_info(feed_id: str) -> dict[str, Any] | None:
    """The squad maker's own call behind a feed card (public, no login). None when there is no such feed."""
    r = httpx.post(FEED_URL, json={"strMethod": "feedinfo", "strFeedId": feed_id}, timeout=10)
    r.raise_for_status()
    body = r.json()
    return (body.get("ResultData") or {}).get("SquadInfo") if body.get("ResultCode") == 1 else None


def fetch_feed(
    conn: sqlite3.Connection, feed_id: str, catalog: Any = None, team_color_info: Iterable[dict[str, Any]] = (), get: Any = feed_info,
) -> Team:
    """Starting XI of a squad maker feed (players 0–10 are the XI, the rest the bench). Cards come from our DB."""
    feed_id = feed_id.strip().upper()
    if not FEED_ID.fullmatch(feed_id):
        raise TeamNotFound("스쿼드 피드 ID는 영문·숫자 15자예요.")
    squad = get(feed_id)
    starters = [(int(p["spid"]), POSITION_CODE[p["role"].lower()], max(1, int(p.get("buildUp") or 1)))
                for p in (squad or {}).get("players", [])[:11] if p.get("spid") and (p.get("role") or "").lower() in POSITION_CODE]  # fmt: skip
    if not starters:
        raise TeamNotFound("이 ID의 스쿼드 피드를 찾지 못했어요.")
    lineup = _lineup(conn, starters)
    name = (squad.get("squadName") or "").strip()
    return Team(
        nickname=feed_id, mark="#", source=f"스쿼드 피드 「{name}」" if name else "스쿼드 피드", played_at=None,
        formation=squad.get("formation") or FormationTable.load().infer(pos for _, pos, _ in starters),
        lineup=lineup, totals=_totals(lineup), colors=_team_colors(conn, catalog, team_color_info, lineup),
    )  # fmt: skip


def _lineup(conn: sqlite3.Connection, starters: list[tuple[int, int, int]]) -> list[dict[str, Any]]:
    learn_new_cards(conn, (sp_id for sp_id, _, _ in starters))
    return sorted((_card(conn, sp_id, pos, grade) for sp_id, pos, grade in starters), key=lambda p: ROLE_ORDER.get(p["role"], 99))


def _totals(lineup: list[dict[str, Any]]) -> dict[str, Any]:
    salaries = [p["salary"] for p in lineup if p["salary"] is not None]
    prices = [p["price_bp"] for p in lineup if p["price_bp"] is not None]
    return {"salary": sum(salaries), "price": format_bp(sum(prices)), "price_bp": sum(prices), "unpriced": len(lineup) - len(prices)}


def _key(text: str | None) -> str:
    return "".join((text or "").split()).casefold()


def _team_colors(conn: sqlite3.Connection, catalog: Any, info: Iterable[dict[str, Any]], lineup: list[dict[str, Any]]) -> list[str]:
    """Show top-stage season colors, the leading shared affiliation, and active relation colors."""
    names = {_key(t.name): t.name for t in (catalog.entries if catalog else []) if t.category != "special"}
    shared: Counter[str] = Counter()
    for p in lineup:
        row = conn.execute("SELECT clubs, nation FROM card_detail WHERE spid = ?", (p["sp_id"],)).fetchone()
        if row:  # 카드 상세가 없는 카드(랭커가 안 쓴 카드)는 셀 수 없다
            shared.update({_key(c["club"]) for c in json.loads(row[0] or "[]")} | {_key(row[1])})
    main = [(n, f"{names[k]} {n}명") for k, n in shared.items() if n >= TEAM_COLOR_MIN and k in names]
    seasons = Counter((p["season"], p["season_key"]) for p in lineup)
    season_colors = []
    pids = {p["sp_id"] % 1_000_000 for p in lineup}
    chems = []
    for e in info:
        need = min((lv["players"] for lv in e.get("levels") or []), default=99)
        if e["type"] == "special" and e.get("levels"):
            n = sum(count for (code, long_name), count in seasons.items() if season_matches(e["name"], code, long_name))
            if n >= highest_stage_players(e):
                season_colors.append(f"{e['name']} 단일팀 {n}명")
            elif n >= need:
                main.append((n, f"{e['name']} {n}명"))
        elif e["type"] == "relation" and (n := len(pids & {m["pid"] for m in e.get("players") or []})) >= need:
            chems.append((n, f"{e['name']} 케미 {n}명"))
    top = [max(main, key=lambda m: m[0])[1]] if main else []  # 인원이 같으면 먼저 센 클럽·국적
    return season_colors + top + [text for _, text in sorted(chems, key=lambda c: -c[0])]


def _ranker_squad(conn: sqlite3.Connection, ouid: str, db_mode: str = "1vs1") -> tuple[datetime, str, str, list[tuple[int, int, int]]] | None:
    """The newest squad we collected for this ouid as a ranker (daily collection) in `db_mode`, if any."""
    row = conn.execute(
        "SELECT q.match_id, m.match_date FROM ranker_squad q JOIN match m ON m.match_id = q.match_id"
        " WHERE q.ouid = ? AND q.mode = ? AND q.match_order = 0 ORDER BY m.match_date DESC LIMIT 1",
        (ouid, db_mode),
    ).fetchone()
    if row is None:
        return None
    players = conn.execute("SELECT sp_id, sp_position, sp_grade FROM match_player WHERE match_id = ? AND ouid = ?", (row[0], ouid)).fetchall()
    source = "감독모드 랭커 수집" if db_mode == "manager" else "랭커 수집"
    return (datetime.fromisoformat(row[1]), source, row[0], [(a, b, c or 1) for a, b, c in players]) if players else None


# 새 카드: 웹은 DB를 읽기만 하므로, 이름표에 없는 카드가 경기 기록에 나오면 넥슨 메타데이터(키 없이 받는 공개 파일)를
# 다시 받아 메모리에 둔다. 7MB라 6시간에 한 번까지. DB 이름표는 매일 수집이 갱신한다
META_URL = "https://open.api.nexon.com/static/fconline/meta/{}.json"
META_RETRY_SECONDS = 6 * 3600
_live_meta: dict[str, dict[int, str]] = {"spid": {}, "seasonid": {}}
_live_meta_at = float("-inf")
_live_meta_lock = threading.Lock()


def _download_meta(name: str) -> list[dict[str, Any]]:
    return httpx.get(META_URL.format(name), timeout=30).json()


def learn_new_cards(conn: sqlite3.Connection, sp_ids: Iterable[int]) -> None:
    global _live_meta_at
    unknown = [sp for sp in sp_ids if sp not in _live_meta["spid"]
               and not conn.execute("SELECT 1 FROM meta_spid WHERE sp_id = ?", (sp,)).fetchone()]  # fmt: skip
    if not unknown or time.monotonic() - _live_meta_at < META_RETRY_SECONDS:
        return
    with _live_meta_lock:
        if time.monotonic() - _live_meta_at < META_RETRY_SECONDS:
            return  # 기다리는 동안 다른 요청이 받았다
        _live_meta_at = time.monotonic()
        try:
            spid = {int(i["id"]): i["name"] for i in _download_meta("spid")}
            seasons = {int(i["seasonId"]): i["className"] for i in _download_meta("seasonid")}
            _live_meta.update(spid=spid, seasonid=seasons)
        except Exception as exc:  # 못 받으면 다음 기회에 (이름은 다른 시즌 이름 또는 "이름 미확인")
            log.warning("live metadata refresh failed: %s", exc)


def card_name(conn: sqlite3.Connection, sp_id: int) -> str:
    return _card_name(conn, sp_id, _live_meta["spid"])


def _card(conn: sqlite3.Connection, sp_id: int, position: int, grade: int) -> dict[str, Any]:
    season = conn.execute("SELECT class_name FROM meta_season WHERE season_id = ?", (sp_id // 1_000_000,)).fetchone()
    if not season and sp_id // 1_000_000 in _live_meta["seasonid"]:
        season = (_live_meta["seasonid"][sp_id // 1_000_000],)
    long_name = (season[0] or "").partition(" (")[2].rstrip(")") if season else ""  # "WS (Winning Streak)" → 시즌 단일 팀컬러 이름
    salary = conn.execute("SELECT salary FROM card WHERE spid = ?", (sp_id,)).fetchone()
    price = conn.execute("SELECT price FROM card_price_latest WHERE spid = ? AND grade = ?", (sp_id, grade)).fetchone()
    price_bp = price[0] if price and price[0] is not None else None
    return {
        "sp_id": sp_id, "season_key": long_name, "code": position,
        "role": ROLE_OF.get(position, "?"), "player": card_name(conn, sp_id),
        "season": (season[0] or "").split(" (")[0] if season else "?", "grade": grade,
        "salary": salary[0] if salary else None, "price_bp": price_bp, "price": format_bp(price_bp) if price_bp else None,
    }  # fmt: skip
