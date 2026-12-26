"""Backend engine for the interactive Squad Maker (스쿼드메이커): search, 18-player state, team colors, AI edits, and export."""

from __future__ import annotations

import json
import logging
import math
import re
import sqlite3
import statistics
from collections import Counter
from collections.abc import Callable, Collection, Sequence
from contextlib import nullcontext
from copy import deepcopy
from functools import lru_cache
import time
from typing import Any

from ..analytics.query import card_name as _card_name
from ..analytics.training import OFF_POSITION_DROP, OVR_INCREASE_VALUE, POSITION_ALIASES
from ..chatbot import player_search
from ..chatbot.tools import NEW_TRAITS, PREFER_FAMILIES, SALARY_CAP, _name_exact, _name_hit, _typo_close, normalize_formation, swap_range
from ..crawler import teamcolor_info
from ..crawler.teamcolors import season_matches
from ..market.money import format_bp, parse_bp
from ..market.parser import ParseError, parse_player_list
from ..market.roles import resolve_roles
from .card_cache import (
    LINE_POSITIONS,
    LiveCardCache,
    build_card_search_where,
    parse_club_history as _parse_club_history,
    parse_club_names as _parse_club_names,
    parse_positions as _parse_positions,
    parse_traits as _parse_traits,
    slot_ovrs,
)
from .squadfeed import SLOTS
from .team import POSITION_CODE, ROLE_OF

log = logging.getLogger(__name__)

DEFAULT_FORMATION = "4-2-3-1"
BENCH_COUNT = 7
DEFAULT_ADAP = 5
DEFAULT_TEAM_TACTICS: dict[str, int] = {
    "defensivestyle": 1,
    "defwidth": 6,
    "defdepth": 6,
    "offensive_style_buildup": 1,
    "offensive_style_chancecreation": 1,
    "offwidth": 6,
    "offplayerinbox": 6,
    "offcornerkick": 3,
    "offfreekick": 3,
    "teammentality": 3,
}
_EFFECT_NUM_RE = re.compile(r"^(.+?)\s*\+(\d+)\s*$")

_SIMILAR_POSITIONS: dict[str, tuple[str, ...]] = {
    "ST": ("ST", "LS", "RS", "CF"),
    "LS": ("LS", "ST", "LF", "LW"),
    "RS": ("RS", "ST", "RF", "RW"),
    "CF": ("CF", "LF", "RF", "ST", "CAM"),
    "CAM": ("CAM", "RAM", "LAM", "CF", "CM"),
    "RAM": ("RAM", "CAM", "RM", "RW"),
    "LAM": ("LAM", "CAM", "LM", "LW"),
    "CM": ("CM", "RCM", "LCM", "CAM", "CDM"),
    "RCM": ("RCM", "CM", "RDM", "RM"),
    "LCM": ("LCM", "CM", "LDM", "LM"),
    "CDM": ("CDM", "RDM", "LDM", "CM"),
    "DM": ("CDM", "RDM", "LDM", "CM"),
    "RDM": ("RDM", "CDM", "LDM", "RCM"),
    "LDM": ("LDM", "CDM", "RDM", "LCM"),
    "RM": ("RM", "RW", "RAM"),
    "LM": ("LM", "LW", "LAM"),
    "RW": ("RW", "RM", "RAM", "RF"),
    "LW": ("LW", "LM", "LAM", "LF"),
    "CB": ("CB", "RCB", "LCB", "SW"),
    "RCB": ("RCB", "CB", "LCB", "SW"),
    "LCB": ("LCB", "CB", "RCB", "SW"),
    "RB": ("RB", "RWB", "RCB"),
    "LB": ("LB", "LWB", "LCB"),
    "RWB": ("RWB", "RB", "RM"),
    "LWB": ("LWB", "LB", "LM"),
}


@lru_cache(maxsize=1)
def _load_teamcolor_catalog() -> dict[str, list[dict[str, Any]]]:
    entries = teamcolor_info.load()
    special: list[dict[str, Any]] = []
    relation: list[dict[str, Any]] = []
    for entry in entries:
        levels = sorted(entry.get("levels") or [], key=lambda lv: int(lv.get("players") or 0))
        if not levels:
            continue
        t = entry.get("type")
        if t == "special":
            special.append({**entry, "levels": levels})
        elif t == "relation":
            pids = frozenset(int(p["pid"]) for p in (entry.get("players") or ()) if p.get("pid") is not None)
            if pids:
                relation.append({**entry, "levels": levels, "_pids": pids})
    return {"special": special, "relation": relation, "levels": teamcolor_info.load_levels()}


def _parse_effects(effects: Sequence[str]) -> tuple[int, dict[str, int]]:
    all_bonus = 0
    stat_bonuses: dict[str, int] = {}
    for eff in effects:
        m = _EFFECT_NUM_RE.match(str(eff or "").strip())
        if not m:
            continue
        stat, val = m.group(1).strip(), int(m.group(2))
        if stat == "전체 능력치":
            all_bonus += val
        else:
            stat_bonuses[stat] = stat_bonuses.get(stat, 0) + val
    return all_bonus, stat_bonuses


# 클럽·국가 팀컬러 단계 (데이터센터 기준). 개별 능력치는 팀마다 달라 teamcolor_levels.json에서 읽고, 없으면 전체 능력치만
_DEFAULT_AFF_LEVELS = [{"players": n, "effects": [f"전체 능력치 +{b}"]} for n, b in ((3, 1), (6, 3), (8, 3), (11, 4))]


def _resolve_formation(formation: str | None, *, strict: bool = False) -> str:
    raw = (formation or "").strip()
    if not raw:
        if strict:
            raise ValueError("포메이션 이름을 입력해 주세요.")
        return DEFAULT_FORMATION
    candidates = [raw, normalize_formation(raw)]
    digits = "".join(ch for ch in raw if ch.isdigit())
    if len(digits) >= 3:
        candidates.append("-".join(digits))
    for cand in candidates:
        if cand and cand in SLOTS:
            return cand
    if strict:
        raise ValueError(f"스쿼드메이커에서 지원하지 않는 포메이션이에요: {formation}")
    return DEFAULT_FORMATION


def formation_slots(formation: str | None, *, strict: bool = False) -> tuple[str, list[dict[str, Any]]]:
    """Return `(canonical_formation, 11_slot_templates)`."""
    fm = _resolve_formation(formation, strict=strict)
    slots = [
        {
            "index": i,
            "slot": s["role"].upper(),
            "code": POSITION_CODE[s["role"]],
            "x": s["x"],
            "y": s["y"],
        }
        for i, s in enumerate(SLOTS[fm])
    ]
    return fm, slots


def squad_maker_meta(conn: sqlite3.Connection) -> dict[str, Any]:
    """Formations, seasons, OVR delta table, and salary cap for the Squad Maker UI."""
    formations = {fm: formation_slots(fm)[1] for fm in sorted(SLOTS)}
    seasons: list[dict[str, Any]] = []
    rows: list[Any] = []
    try:
        rows = conn.execute(
            "SELECT s.season_id, COALESCE(c.season_code, s.class_name), s.season_img"
            " FROM meta_season s"
            " LEFT JOIN (SELECT season_id, MAX(season_code) AS season_code FROM card GROUP BY season_id) c"
            "   ON c.season_id = s.season_id"
            " WHERE s.season_id IS NOT NULL ORDER BY s.season_id DESC"
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []
    if not rows:
        try:
            rows = conn.execute(
                "SELECT DISTINCT c.season_id, COALESCE(c.season_code, s.class_name), s.season_img"
                " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
                " WHERE c.season_id IS NOT NULL ORDER BY c.season_id DESC"
            ).fetchall()
        except sqlite3.OperationalError:
            rows = []
    seasons = [
        {
            "season_id": int(r[0]),
            "code": (r[1] or str(r[0])).split(" (")[0].strip(),
            "season_img": r[2],
        }
        for r in rows
        if r[1]
    ]
    return {
        "salary_cap": SALARY_CAP,
        "default_formation": DEFAULT_FORMATION,
        "default_adap": DEFAULT_ADAP,
        "default_team_tactics": DEFAULT_TEAM_TACTICS,
        "ovr_increase": {str(k): v for k, v in OVR_INCREASE_VALUE.items()},
        "new_traits": sorted(NEW_TRAITS),
        "formations": formations,
        "seasons": seasons,
    }


def enrich_cards(
    conn: sqlite3.Connection,
    spids: Sequence[int],
    *,
    live_cache: LiveCardCache | None = None,
) -> dict[int, dict[str, Any]]:
    """Batch-load card metadata, grade prices (1..13), positions, physicals, traits, clubs, and nation."""
    uniq = sorted({int(sp) for sp in spids if sp is not None})
    if not uniq:
        return {}
    marks = ",".join("?" * len(uniq))
    out: dict[int, dict[str, Any]] = {}
    try:
        rows = conn.execute(
            f"SELECT c.spid, c.pid, c.season_id, COALESCE(c.season_code, s.class_name), s.class_name, s.season_img,"
            f" c.name, c.main_position, c.ovr, c.salary"
            f" FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
            f" WHERE c.spid IN ({marks})",
            uniq,
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []
    for r in rows:
        sp = int(r[0])
        out[sp] = {
            "sp_id": sp,
            "pid": int(r[1]),
            "season_id": int(r[2]),
            "season": (r[3] or "").split(" (")[0].strip() or None,
            "season_full": (r[4] or r[3] or "").split(" (")[0].strip() or None,
            "season_img": r[5],
            "name": r[6],
            "main_position": r[7],
            "base_ovr": int(r[8]) if r[8] is not None else None,
            "salary": int(r[9]) if r[9] is not None else None,
            "prices": {},
            "positions": {},
            "traits": [],
            "new_traits": [],
            "clubs": [],
            "nation": None,
            "height": None,
            "weight": None,
            "body_type": None,
            "skill_moves": None,
            "left_foot": None,
            "right_foot": None,
        }

    missing = [sp for sp in uniq if sp not in out]
    if missing:
        m_marks = ",".join("?" * len(missing))
        try:
            for sp, name, sid, cname, simg in conn.execute(
                f"SELECT sp.sp_id, sp.name, sp.sp_id / 1000000, ss.class_name, ss.season_img"
                f" FROM meta_spid sp LEFT JOIN meta_season ss ON ss.season_id = sp.sp_id / 1000000"
                f" WHERE sp.sp_id IN ({m_marks})",
                missing,
            ):
                sp_i = int(sp)
                out[sp_i] = {
                    "sp_id": sp_i,
                    "pid": sp_i % 1_000_000,
                    "season_id": int(sid),
                    "season": (cname or "").split(" (")[0].strip() or None,
                    "season_full": (cname or "").split(" (")[0].strip() or None,
                    "season_img": simg,
                    "name": name,
                    "main_position": None,
                    "base_ovr": None,
                    "salary": None,
                    "prices": {},
                    "positions": {},
                    "traits": [],
                    "new_traits": [],
                    "clubs": [],
                    "nation": None,
                    "height": None,
                    "weight": None,
                    "body_type": None,
                    "skill_moves": None,
                    "left_foot": None,
                    "right_foot": None,
                }
        except sqlite3.OperationalError:
            pass

    try:
        for sp, gr, pr in conn.execute(
            f"SELECT spid, grade, price FROM card_price_latest WHERE spid IN ({marks}) AND price IS NOT NULL",
            uniq,
        ):
            if int(sp) in out:
                out[int(sp)]["prices"][str(int(gr))] = int(pr)
    except sqlite3.OperationalError:
        pass

    try:
        for (
            sp,
            pos_raw,
            traits_raw,
            clubs_raw,
            nation,
            height,
            weight,
            body_type,
            skill_moves,
            left_foot,
            right_foot,
            stats_raw,
        ) in conn.execute(
            f"SELECT spid, positions, traits, clubs, nation, height, weight, body_type, skill_moves, left_foot, right_foot, stats"
            f" FROM card_detail WHERE spid IN ({marks})",
            uniq,
        ):
            sp_i = int(sp)
            if sp_i in out:
                all_traits, new_traits = _parse_traits(traits_raw)
                out[sp_i]["positions"] = slot_ovrs(pos_raw, stats_raw)
                out[sp_i]["traits"] = all_traits
                out[sp_i]["new_traits"] = new_traits
                out[sp_i]["clubs"] = _parse_club_names(clubs_raw)
                out[sp_i]["nation"] = nation.strip() if nation else None
                out[sp_i]["height"] = int(height) if height is not None else None
                out[sp_i]["weight"] = int(weight) if weight is not None else None
                out[sp_i]["body_type"] = body_type.strip() if body_type else None
                out[sp_i]["skill_moves"] = int(skill_moves) if skill_moves is not None else None
                out[sp_i]["left_foot"] = int(left_foot) if left_foot is not None else None
                out[sp_i]["right_foot"] = int(right_foot) if right_foot is not None else None
    except sqlite3.OperationalError:
        pass

    if live_cache is not None:
        cached_map = live_cache.get_cards(uniq)
        if cached_map:
            cache_sids = sorted({int(c["season_id"]) for c in cached_map.values() if c.get("season_id") is not None})
            season_meta: dict[int, tuple[str | None, str | None]] = {}
            if cache_sids:
                s_marks = ",".join("?" * len(cache_sids))
                try:
                    for sid_raw, cname, simg in conn.execute(
                        f"SELECT season_id, class_name, season_img FROM meta_season WHERE season_id IN ({s_marks})",
                        cache_sids,
                    ):
                        season_meta[int(sid_raw)] = (
                            (cname or "").split(" (")[0].strip() or None,
                            simg,
                        )
                except sqlite3.OperationalError:
                    pass
            detail_keys = (
                "positions",
                "traits",
                "new_traits",
                "clubs",
                "nation",
                "height",
                "weight",
                "body_type",
                "skill_moves",
                "left_foot",
                "right_foot",
            )
            for sp_i, c_info in cached_map.items():
                meta_full, meta_img = season_meta.get(int(c_info["season_id"]), (None, None))
                has_detail = bool(c_info.get("_has_detail"))
                has_card = bool(c_info.get("_has_card"))
                if sp_i in out:
                    cur = out[sp_i]
                    if cur.get("main_position") is None and c_info.get("main_position") is not None:
                        cur["main_position"] = c_info["main_position"]
                    if cur.get("base_ovr") is None and c_info.get("base_ovr") is not None:
                        cur["base_ovr"] = c_info["base_ovr"]
                    if cur.get("salary") is None and c_info.get("salary") is not None:
                        cur["salary"] = c_info["salary"]
                    if cur.get("season") is None:
                        cur["season"] = c_info.get("season") or meta_full
                    if cur.get("season_full") is None:
                        cur["season_full"] = meta_full or c_info.get("season_full") or cur.get("season")
                    if cur.get("season_img") is None and meta_img:
                        cur["season_img"] = meta_img
                    for gr_k, pr_v in (c_info.get("prices") or {}).items():
                        cur["prices"].setdefault(gr_k, pr_v)
                    cur_has_detail = bool(cur.get("positions") or cur.get("clubs") or cur.get("height") is not None)
                    if has_detail and not cur_has_detail:
                        for dk in detail_keys:
                            cur[dk] = c_info[dk]
                elif has_card and c_info.get("name"):
                    clean = {k: v for k, v in c_info.items() if not k.startswith("_")}
                    if not clean.get("season"):
                        clean["season"] = meta_full
                    clean["season_full"] = meta_full or clean.get("season_full") or clean.get("season")
                    if meta_img:
                        clean["season_img"] = meta_img
                    out[sp_i] = clean

    return out


def _grade_ovr(card_info: dict[str, Any], grade: int, slot_pos: str | None = None) -> int | None:
    positions = card_info.get("positions") or {}
    base = None
    if slot_pos and positions:
        key = slot_pos.upper()
        key = POSITION_ALIASES.get(key, key)
        if key in positions:
            base = positions[key]
    if base is None:
        base = card_info.get("base_ovr")
    if base is None and positions:
        base = max(positions.values())
    if base is None:
        return None
    return int(base) + OVR_INCREASE_VALUE.get(grade, 0)


def _pick_default_grade(card_info: dict[str, Any]) -> int:
    prices = card_info.get("prices") or {}
    for candidate in (8, 5, 1):
        if str(candidate) in prices:
            return candidate
    if prices:
        return int(next(iter(prices)))
    return 8


def materialize_card(
    card_info: dict[str, Any],
    *,
    grade: int | None = None,
    slot_pos: str | None = None,
    code: int | None = None,
) -> dict[str, Any]:
    """Produce a normalized player dict ready for both pitch rendering and price/OVR updates."""
    g = int(grade) if grade is not None else _pick_default_grade(card_info)
    g = max(1, min(13, g))
    prices = card_info.get("prices") or {}
    price_bp = prices.get(str(g))
    ovr = _grade_ovr(card_info, g, slot_pos=slot_pos)
    pos = (slot_pos or card_info.get("main_position") or "ST").upper()
    resolved_code = code if code is not None else POSITION_CODE.get(pos.lower(), 25)
    return {
        "sp_id": int(card_info["sp_id"]),
        "pid": int(card_info["pid"]),
        "season_id": int(card_info["season_id"]),
        "name": card_info["name"],
        "player": card_info["name"],
        "season": card_info.get("season"),
        "season_full": card_info.get("season_full") or card_info.get("season"),
        "season_img": card_info.get("season_img"),
        "main_position": card_info.get("main_position"),
        "position": resolved_code,
        "code": resolved_code,
        "slot": pos,
        "grade": g,
        "base_ovr": card_info.get("base_ovr"),
        "positions": card_info.get("positions") or {},
        "ovr": ovr,
        "salary": card_info.get("salary"),
        "price_bp": int(price_bp) if price_bp is not None else None,
        "price": format_bp(int(price_bp)) if price_bp is not None else None,
        "prices": prices,
        "traits": list(card_info.get("traits") or []),
        "new_traits": list(card_info.get("new_traits") or []),
        "clubs": list(card_info.get("clubs") or []),
        "nation": card_info.get("nation"),
        "height": card_info.get("height"),
        "weight": card_info.get("weight"),
        "body_type": card_info.get("body_type"),
        "skill_moves": card_info.get("skill_moves"),
        "left_foot": card_info.get("left_foot"),
        "right_foot": card_info.get("right_foot"),
    }


def _team_color_filter_clause(tc_clean: str) -> tuple[str, list[Any]]:
    tc_low = tc_clean.lower()
    clauses = ["LOWER(COALESCE(d.clubs, '')) LIKE ?", "LOWER(COALESCE(d.nation, '')) LIKE ?"]
    params: list[Any] = [f"%{tc_low}%", f"%{tc_low}%"]

    catalog = _load_teamcolor_catalog()
    matched_pids: set[int] = set()
    for rel in catalog["relation"]:
        if tc_low in rel["name"].lower():
            matched_pids |= rel["_pids"]
    if matched_pids and len(matched_pids) <= 900:
        marks = ",".join("?" * len(matched_pids))
        clauses.append(f"c.pid IN ({marks})")
        params.extend(sorted(matched_pids))

    return f"({' OR '.join(clauses)})", params


def _norm_season(value: str | None) -> str:
    return re.sub(r"[\s\-_]+", "", (value or "").strip()).lower()


def _expand_season_keys(season_q: str) -> set[str]:
    raw = _norm_season(season_q)
    if not raw:
        return set()
    keys = {raw}
    if m := re.fullmatch(r"(\d{2})ts", raw):
        keys.add(f"{m[1]}tots")
    elif m := re.fullmatch(r"(\d{2})ty", raw):
        keys.add(f"{m[1]}toty")
    elif m := re.fullmatch(r"(\d{2})(?:tyn|totyn|totn|tn)", raw):
        keys.update({f"{m[1]}totyn", f"{m[1]}totn"})
    elif m := re.fullmatch(r"(\d{2})pla?", raw):
        keys.update({f"{m[1]}pl", f"{m[1]}pla"})
    elif raw in ("ecu", "evocu"):
        keys.update({"ecu", "evocu"})
    elif raw in ("eep", "evoep"):
        keys.update({"eep", "evoep"})
    elif raw in ("e25fsl", "efsl", "evo25fsl"):
        keys.add("evo25fsl")
    elif raw in ("e25hr", "ehr", "evo25hr"):
        keys.add("evo25hr")
    elif "제한" in raw:  # ICON TM(제한)은 ICON TM과 다른 카드
        keys.update({"icontm(제한)", "icontmb"})
    elif raw in ("tm", "icontm", "모먼트", "더모먼트"):
        keys.update({"icontm", "tm"})
    elif raw in ("아이콘", "icon"):
        keys.add("icon")
    return keys


def _canonical_season_for_live(season_q: str) -> str:
    raw = _norm_season(season_q)
    if m := re.fullmatch(r"(\d{2})ts", raw):
        return f"{m[1]}TOTS"
    if m := re.fullmatch(r"(\d{2})ty", raw):
        return f"{m[1]}TOTY"
    if m := re.fullmatch(r"(\d{2})(?:tyn|totyn|totn|tn)", raw):
        return f"{m[1]}TOTY-N"
    return season_q.strip()


def _resolve_season_ids(conn: sqlite3.Connection | None, season_clean: str) -> list[int]:
    if conn is None or not season_clean:
        return []
    if season_clean.isdigit():
        return [int(season_clean)]
    want_keys = _expand_season_keys(season_clean)
    sids: set[int] = set()
    try:
        for sid, cls in conn.execute("SELECT season_id, class_name FROM meta_season"):
            short = _norm_season((cls or "").partition(" (")[0])
            if short in want_keys or any(short.startswith(k) for k in want_keys):
                sids.add(int(sid))
    except sqlite3.OperationalError:
        pass
    low_terms = sorted(want_keys | {season_clean.lower()})
    if low_terms:
        marks = ",".join("?" * len(low_terms))
        try:
            for (sid,) in conn.execute(
                f"SELECT DISTINCT season_id FROM card WHERE LOWER(COALESCE(season_code, '')) IN ({marks})",
                low_terms,
            ):
                if sid is not None:
                    sids.add(int(sid))
        except sqlite3.OperationalError:
            pass
    return sorted(sids)


def _sort_materialized_cards(
    items: list[dict[str, Any]],
    *,
    q_clean: str = "",
    sort: str = "ovr",
    popular_rank: dict[int, int] | None = None,
) -> list[dict[str, Any]]:
    q_low = q_clean.lower()
    rank_map = popular_rank or {}

    def _key(item: dict[str, Any]) -> tuple[Any, ...]:
        name_low = str(item.get("name") or "").lower()
        q_rank = 0
        if q_low:
            q_rank = 0 if name_low == q_low else (1 if name_low.startswith(q_low) else 2)
        base_ovr = int(item["base_ovr"]) if item.get("base_ovr") is not None else 0
        spid = int(item["sp_id"])
        if sort == "salary_asc":
            sal = item.get("salary")
            return (q_rank, sal is None, int(sal) if sal is not None else 0, -base_ovr, -spid)
        if sort == "price_asc":
            bp = item.get("price_bp")
            return (q_rank, bp is None, int(bp) if bp is not None else 0, -base_ovr, -spid)
        if sort == "price_desc":
            bp = item.get("price_bp")
            return (q_rank, bp is None, -(int(bp) if bp is not None else 0), -base_ovr, -spid)
        if sort == "popular" and rank_map:
            idx = rank_map.get(spid)
            return (q_rank, idx is None, idx if idx is not None else 0, -base_ovr, -spid)
        return (q_rank, -base_ovr, -spid)

    return sorted(items, key=_key)


def search_squad_maker_cards(
    conn: sqlite3.Connection,
    *,
    q: str = "",
    position: str = "",
    season: str = "",
    team_color: str = "",
    min_salary: int | None = None,
    max_salary: int | None = None,
    min_ovr: int | None = None,
    max_ovr: int | None = None,
    weak_foot: int | None = None,
    skill_moves: int | None = None,
    body_type: str = "",
    min_height: int | None = None,
    max_height: int | None = None,
    trait: str = "",
    sort: str = "ovr",
    grade: int = 8,
    limit: int = 30,
    live_cache: LiveCardCache | None = None,
) -> list[dict[str, Any]]:
    """Search FCLM's local card DB (and optional sidecar LiveCardCache) with Nexon-grade detailed filters."""
    lim = max(1, min(int(limit or 30), 60))
    g = max(1, min(13, int(grade or 8)))
    q_clean = q.strip()
    pos_clean = position.strip().upper()
    season_clean = season.strip()
    tc_clean = team_color.strip()
    body_clean = body_type.strip()
    trait_clean = trait.strip()
    ovr_delta = OVR_INCREASE_VALUE.get(g, 0)

    tc_sql, tc_params = _team_color_filter_clause(tc_clean) if tc_clean else ("", [])
    where, params = build_card_search_where(
        q_clean=q_clean,
        pos_clean=pos_clean,
        season_clean=season_clean,
        has_meta_season=True,
        team_color_sql=tc_sql,
        team_color_params=tc_params,
        min_salary=min_salary,
        max_salary=max_salary,
        min_ovr=min_ovr,
        max_ovr=max_ovr,
        weak_foot=weak_foot,
        skill_moves=skill_moves,
        body_clean=body_clean,
        min_height=min_height,
        max_height=max_height,
        trait_clean=trait_clean,
        ovr_delta=ovr_delta,
    )
    joins = ["LEFT JOIN meta_season s ON s.season_id = c.season_id", "LEFT JOIN card_detail d ON d.spid = c.spid"]

    has_price_join = sort in ("price_desc", "price_asc")
    if has_price_join:
        joins.append("LEFT JOIN card_price_latest pl ON pl.spid = c.spid AND pl.grade = ?")

    has_pop_join = sort == "popular"
    if has_pop_join:
        try:
            conn.execute("SELECT 1 FROM usage_stats LIMIT 1").fetchone()
            joins.append(
                "LEFT JOIN (SELECT sp_id, SUM(ranker_count) AS uses FROM usage_stats"
                " WHERE team_color_id = 0 AND formation = '*' AND strict = 0 GROUP BY sp_id) u ON u.sp_id = c.spid"
            )
        except sqlite3.OperationalError:
            has_pop_join = False

    order_parts: list[str] = []
    order_params: list[Any] = []
    if q_clean:
        order_parts.append("CASE WHEN LOWER(c.name) = ? THEN 0 WHEN LOWER(c.name) LIKE ? THEN 1 ELSE 2 END")
        order_params.extend([q_clean.lower(), f"{q_clean.lower()}%"])

    if sort == "salary_asc":
        order_parts.append("CASE WHEN c.salary IS NULL THEN 1 ELSE 0 END, c.salary ASC, COALESCE(c.ovr, 0) DESC")
    elif sort == "price_asc" and has_price_join:
        order_parts.append("CASE WHEN pl.price IS NULL THEN 1 ELSE 0 END, pl.price ASC, COALESCE(c.ovr, 0) DESC")
    elif sort == "price_desc" and has_price_join:
        order_parts.append("CASE WHEN pl.price IS NULL THEN 1 ELSE 0 END, pl.price DESC, COALESCE(c.ovr, 0) DESC")
    elif sort == "popular" and has_pop_join:
        order_parts.append("COALESCE(u.uses, 0) DESC, COALESCE(c.ovr, 0) DESC, c.spid DESC")
    else:
        order_parts.append("COALESCE(c.ovr, 0) DESC, COALESCE(c.rating_count, 0) DESC, c.spid DESC")

    all_params: list[Any] = []
    if has_price_join:
        all_params.append(g)
    all_params.extend(params)
    all_params.extend(order_params)
    all_params.append(lim)

    sql = (
        f"SELECT c.spid FROM card c {' '.join(joins)} WHERE {' AND '.join(where)} ORDER BY {', '.join(order_parts)} LIMIT ?"
    )
    try:
        main_spids = [int(r[0]) for r in conn.execute(sql, all_params).fetchall()]
    except sqlite3.OperationalError:
        main_spids = []

    main_set = set(main_spids)
    cache_spids: list[int] = []
    if live_cache is not None:
        season_ids = _resolve_season_ids(conn, season_clean) if (season_clean and not season_clean.isdigit()) else None
        cache_spids = live_cache.search_spids(
            q=q_clean,
            position=pos_clean,
            season=season_clean,
            season_ids=season_ids,
            team_color_sql=tc_sql,
            team_color_params=tc_params,
            min_salary=min_salary,
            max_salary=max_salary,
            min_ovr=min_ovr,
            max_ovr=max_ovr,
            weak_foot=weak_foot,
            skill_moves=skill_moves,
            body_type=body_clean,
            min_height=min_height,
            max_height=max_height,
            trait=trait_clean,
            sort=sort,
            grade=g,
            limit=lim,
        )

    cache_only = [sp for sp in cache_spids if sp not in main_set]
    if cache_only:
        combined = list(dict.fromkeys([*main_spids, *cache_spids]))
        enriched = enrich_cards(conn, combined, live_cache=live_cache)
        materialized = [
            {**materialize_card(enriched[sp], grade=g), "source": "db" if sp in main_set else "cache"}
            for sp in combined
            if sp in enriched
        ]
        popular_rank = {sp: i for i, sp in enumerate(main_spids)} if has_pop_join else None
        return _sort_materialized_cards(materialized, q_clean=q_clean, sort=sort, popular_rank=popular_rank)[:lim]

    enriched = enrich_cards(conn, main_spids, live_cache=live_cache)
    return [
        {**materialize_card(enriched[sp], grade=g), "source": "db"}
        for sp in main_spids
        if sp in enriched
    ]


def _resolve_datacenter_team_color(
    tc_clean: str,
    choices: dict[str, dict[str, str]],
    labels: dict[str, dict[str, str]],
    *,
    conn: sqlite3.Connection | None = None,
    db_lock: Any = None,
) -> str | None:
    tc_key = player_search._key(tc_clean)
    if not tc_key:
        return None
    if tc_key in (choices.get("teamcolorid") or {}):
        return tc_clean
    raw_matches = [lbl for lbl in (labels.get("teamcolorid") or {}).values() if tc_key in player_search._key(lbl)]
    if not raw_matches:
        return None
    pop_map: dict[str, int] = {}
    if conn is not None and len(raw_matches) > 1:
        with (db_lock or nullcontext()):
            try:
                for name, users in conn.execute("SELECT name, SUM(users) FROM daily_team_color GROUP BY name"):
                    if name and users:
                        k_pop = player_search._key(str(name))
                        pop_map[k_pop] = max(pop_map.get(k_pop, 0), int(users))
            except sqlite3.OperationalError:
                pass
    candidates: list[tuple[int, int, int, int, str]] = []
    for lbl in raw_matches:
        k = player_search._key(lbl)
        pop = pop_map.get(k, 0)
        candidates.append((0 if pop > 0 else 1, -pop, 0 if k.startswith(tc_key) else 1, len(k), lbl))
    candidates.sort()
    return candidates[0][4]


def _resolve_datacenter_season(
    conn: sqlite3.Connection | None,
    season_clean: str,
    choices: dict[str, dict[str, str]],
    *,
    db_lock: Any = None,
) -> str | None:
    s_clean = season_clean.strip()
    if not s_clean:
        return None
    season_choices = choices.get("strSeason") or {}
    if player_search._key(s_clean, "strSeason") in season_choices:
        return s_clean
    if conn is not None:
        with (db_lock or nullcontext()):
            sids = _resolve_season_ids(conn, s_clean)
            extra_codes: list[str] = []
            if s_clean.isdigit():
                try:
                    for code_raw, cname_raw in conn.execute(
                        "SELECT COALESCE(c.season_code, s.class_name), s.class_name"
                        " FROM meta_season s LEFT JOIN card c ON c.season_id = s.season_id"
                        " WHERE s.season_id = ? LIMIT 1",
                        (int(s_clean),),
                    ):
                        if code_raw:
                            extra_codes.append(str(code_raw).split(" (")[0].strip())
                        if cname_raw:
                            extra_codes.append(str(cname_raw).split(" (")[0].strip())
                except sqlite3.OperationalError:
                    pass
        for sid in sids:
            if str(sid) in season_choices:
                return str(sid)
        for code in extra_codes:
            if player_search._key(code, "strSeason") in season_choices:
                return code
    return None


def _datacenter_cards_fetch(
    q: str = "",
    *,
    season: str = "",
    position: str = "",
    team_color: str = "",
    min_salary: int | None = None,
    max_salary: int | None = None,
    min_ovr: int | None = None,
    max_ovr: int | None = None,
    weak_foot: int | None = None,
    skill_moves: int | None = None,
    body_type: str = "",
    min_height: int | None = None,
    max_height: int | None = None,
    trait: str = "",
    sort: str = "ovr",
    grade: int = 8,
    limit: int = 30,
    conn: sqlite3.Connection | None = None,
    db_lock: Any = None,
):
    _, choices, labels = player_search._form(int(time.time() // 86400))
    args: dict[str, Any] = {}
    if q.strip():
        args["name"] = q.strip()

    pos_clean = position.strip().upper()
    if pos_clean and pos_clean != "ALL":
        mapped = {"SW": "CB", **POSITION_ALIASES}.get(pos_clean, pos_clean)
        if player_search._key(mapped) in (choices.get("strPosition") or {}):
            args["roles"] = [mapped]

    if season.strip():
        resolved_season = _resolve_datacenter_season(conn, season.strip(), choices, db_lock=db_lock)
        if not resolved_season:
            return []
        args["seasons"] = [resolved_season]

    if team_color.strip():
        resolved_tc = _resolve_datacenter_team_color(
            team_color.strip(), choices, labels, conn=conn, db_lock=db_lock
        )
        if not resolved_tc:
            return []
        args["team_color"] = resolved_tc

    if min_salary is not None or max_salary is not None:
        lo_sal = max(4, min(99, int(min_salary))) if min_salary is not None else 4
        hi_sal = max(4, min(99, int(max_salary))) if max_salary is not None else 99
        if lo_sal > hi_sal:
            return []
        if min_salary is not None:
            args["min_salary"] = lo_sal
        if max_salary is not None:
            args["max_salary"] = hi_sal

    g = max(1, min(13, int(grade or 8)))
    ovr_delta = OVR_INCREASE_VALUE.get(g, 0)
    if min_ovr is not None or max_ovr is not None:
        base_min = max(0, int(min_ovr) - ovr_delta) if min_ovr is not None else None
        base_max = (int(max_ovr) - ovr_delta) if max_ovr is not None else None
        if base_max is not None and base_max < 0:
            return []
        if base_min is not None and base_max is not None and base_min > base_max:
            return []
        # Never pass `grade` to _search_html: omitting `grade` guarantees Datacenter returns 1-grade base OVR + all grade prices.
        if base_min is not None:
            args["min_ovr"] = min(200, base_min)
        if base_max is not None:
            args["max_ovr"] = min(200, base_max)

    if weak_foot is not None and 1 <= int(weak_foot) <= 5:
        args["weak_foot"] = int(weak_foot)
    if skill_moves is not None and 1 <= int(skill_moves) <= 5:
        args["skill_moves"] = int(skill_moves)

    body_clean = body_type.strip()
    if body_clean in ("마름", "보통", "건장"):
        args["body_types"] = [body_clean]

    if min_height is not None or max_height is not None:
        lo_h = max(140, min(250, int(min_height))) if min_height is not None else 140
        hi_h = max(140, min(250, int(max_height))) if max_height is not None else 250
        if lo_h > hi_h:
            return []
        if min_height is not None:
            args["min_height"] = lo_h
        if max_height is not None:
            args["max_height"] = hi_h

    trait_clean = trait.strip()
    if trait_clean and player_search._key(trait_clean) in (choices.get("strTrait1") or {}):
        args["traits"] = [trait_clean]

    if sort == "salary_asc":
        args["sort"] = "급여"
        args["ascending"] = True
    elif sort == "price_asc":
        args["sort"] = "가격"
        args["ascending"] = True
    elif sort == "price_desc":
        args["sort"] = "가격"
        args["ascending"] = False
    else:
        args["sort"] = "OVR"
        args["ascending"] = False

    html = player_search._search_html(args)
    return parse_player_list(html)[:limit]


def _materialize_datacenter_cards(
    conn: sqlite3.Connection | None,
    cards: Sequence[Any],
    *,
    grade: int,
    db_lock: Any = None,
    live_cache: LiveCardCache | None = None,
    source: str = "datacenter",
) -> list[dict[str, Any]]:
    spids = [int(c.spid) for c in cards]
    if not spids:
        return []
    enriched: dict[int, dict[str, Any]] = {}
    season_imgs: dict[int, str] = {}
    if conn is not None:
        with (db_lock or nullcontext()):
            enriched = enrich_cards(conn, spids, live_cache=live_cache)
            sids = sorted({sp // 1_000_000 for sp in spids})
            if sids:
                marks = ",".join("?" * len(sids))
                try:
                    season_imgs = {
                        int(sid): str(img)
                        for sid, img in conn.execute(
                            f"SELECT season_id, season_img FROM meta_season WHERE season_id IN ({marks}) AND season_img IS NOT NULL",
                            sids,
                        )
                    }
                except sqlite3.OperationalError:
                    pass
    elif live_cache is not None:
        enriched = live_cache.get_cards(spids)

    results: list[dict[str, Any]] = []
    for c in cards:
        base_info = enriched.get(int(c.spid))
        if base_info:
            merged_prices = dict(base_info.get("prices") or {})
            for gr_num, bp in (c.prices or {}).items():
                if bp is not None and str(gr_num) not in merged_prices:
                    merged_prices[str(gr_num)] = int(bp)
            info = {**base_info, "prices": merged_prices}
            if c.salary is not None and info.get("salary") is None:
                info["salary"] = int(c.salary)
            if c.ovr is not None and info.get("base_ovr") is None:
                info["base_ovr"] = int(c.ovr)
            if not info.get("season_img") and int(c.spid) // 1_000_000 in season_imgs:
                info["season_img"] = season_imgs[int(c.spid) // 1_000_000]
        else:
            sid = int(c.spid) // 1_000_000
            info = {
                "sp_id": int(c.spid),
                "pid": int(c.spid) % 1_000_000,
                "season_id": sid,
                "season": c.season_code,
                "season_full": c.season_code,
                "season_img": season_imgs.get(sid),
                "name": c.name,
                "main_position": c.main_position,
                "base_ovr": int(c.ovr) if c.ovr is not None else None,
                "salary": int(c.salary) if c.salary is not None else None,
                "prices": {str(gr_num): int(bp) for gr_num, bp in (c.prices or {}).items() if bp is not None},
                "positions": {},
                "traits": [],
                "new_traits": [],
                "clubs": [],
                "nation": None,
                "height": None,
                "weight": None,
                "body_type": None,
                "skill_moves": None,
                "left_foot": None,
                "right_foot": None,
            }
        item = materialize_card(info, grade=grade)
        item["source"] = source
        results.append(item)
    return results


def search_datacenter_live(
    conn: sqlite3.Connection | None,
    *,
    q: str = "",
    season: str = "",
    position: str = "",
    team_color: str = "",
    min_salary: int | None = None,
    max_salary: int | None = None,
    min_ovr: int | None = None,
    max_ovr: int | None = None,
    weak_foot: int | None = None,
    skill_moves: int | None = None,
    body_type: str = "",
    min_height: int | None = None,
    max_height: int | None = None,
    trait: str = "",
    sort: str = "ovr",
    grade: int = 8,
    limit: int = 20,
    db_lock: Any = None,
    live_cache: LiveCardCache | None = None,
    force_refresh: bool = False,
    before_network: Callable[[], None] | None = None,
    meta_out: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Live fallback search against Nexon Datacenter (HTTP outside DB lock, write-through sidecar cache)."""
    lim = max(1, min(int(limit or 20), 50))
    g = max(1, min(13, int(grade or 8)))
    ovr_delta = OVR_INCREASE_VALUE.get(g, 0)
    base_min_ovr = max(0, int(min_ovr) - ovr_delta) if min_ovr is not None else None
    base_max_ovr = (int(max_ovr) - ovr_delta) if max_ovr is not None else None
    if base_max_ovr is not None and base_max_ovr < 0:
        if meta_out is not None:
            meta_out["cache_hit"] = False
        return []
    if base_min_ovr is not None and base_max_ovr is not None and base_min_ovr > base_max_ovr:
        if meta_out is not None:
            meta_out["cache_hit"] = False
        return []

    qkey = (
        q.strip().lower(),
        position.strip().upper(),
        season.strip().lower(),
        team_color.strip().lower(),
        min_salary,
        max_salary,
        base_min_ovr,
        base_max_ovr,
        weak_foot,
        skill_moves,
        body_type.strip(),
        min_height,
        max_height,
        trait.strip(),
        "ovr" if sort == "popular" else sort,
        lim,
    )

    if live_cache is not None and not force_refresh:
        cached_spids = live_cache.get_query_cache(qkey)
        if cached_spids is not None:
            if meta_out is not None:
                meta_out["cache_hit"] = True
            if not cached_spids:
                return []
            if conn is not None:
                with (db_lock or nullcontext()):
                    enriched = enrich_cards(conn, cached_spids, live_cache=live_cache)
            else:
                enriched = live_cache.get_cards(cached_spids)
            results = [
                {**materialize_card(enriched[sp], grade=g), "source": "cache"}
                for sp in cached_spids
                if sp in enriched
            ]
            if sort in ("price_asc", "price_desc"):
                results = _sort_materialized_cards(results, sort=sort)
            return results

    if meta_out is not None:
        meta_out["cache_hit"] = False
    if before_network is not None:
        before_network()

    cards = _datacenter_cards_fetch(
        q,
        season=season,
        position=position,
        team_color=team_color,
        min_salary=min_salary,
        max_salary=max_salary,
        min_ovr=min_ovr,
        max_ovr=max_ovr,
        weak_foot=weak_foot,
        skill_moves=skill_moves,
        body_type=body_type,
        min_height=min_height,
        max_height=max_height,
        trait=trait,
        sort=sort,
        grade=g,
        limit=lim,
        conn=conn,
        db_lock=db_lock,
    )
    if live_cache is not None:
        if cards:
            live_cache.save_cards(cards)
        live_cache.put_query_cache(qkey, [int(c.spid) for c in cards])
    if not cards:
        return []

    results = _materialize_datacenter_cards(
        conn, cards, grade=g, db_lock=db_lock, live_cache=live_cache, source="datacenter"
    )
    if sort in ("price_asc", "price_desc"):
        results = _sort_materialized_cards(results, sort=sort)
    return results


def hydrate_card_details(
    conn: sqlite3.Connection,
    spids: Sequence[int],
    *,
    live_cache: LiveCardCache | None,
    db_lock: Any = None,
    max_fetch: int = 3,
    fill_missing_card: bool = False,
) -> set[int]:
    """Hydrate missing `card_detail` (and optionally missing `card` prices/OVR) into `live_cache` outside `db_lock`."""
    if live_cache is None:
        return set()
    uniq = sorted({int(sp) for sp in spids if sp is not None})
    if not uniq:
        return set()

    marks = ",".join("?" * len(uniq))
    in_main_card: dict[int, dict[str, Any]] = {}
    in_meta_spid: dict[int, dict[str, Any]] = {}
    main_detail_spids: set[int] = set()

    with (db_lock or nullcontext()):
        try:
            for sp, name, sid, scode, sal in conn.execute(
                f"SELECT spid, name, season_id, season_code, salary FROM card WHERE spid IN ({marks})",
                uniq,
            ):
                in_main_card[int(sp)] = {
                    "name": name,
                    "season_id": int(sid) if sid is not None else int(sp) // 1_000_000,
                    "season_code": (scode or "").split(" (")[0].strip() or None,
                    "salary": int(sal) if sal is not None else None,
                }
        except sqlite3.OperationalError:
            pass
        try:
            for sp, name, sid, cname in conn.execute(
                f"SELECT sp.sp_id, sp.name, sp.sp_id / 1000000, ss.class_name"
                f" FROM meta_spid sp LEFT JOIN meta_season ss ON ss.season_id = sp.sp_id / 1000000"
                f" WHERE sp.sp_id IN ({marks})",
                uniq,
            ):
                in_meta_spid[int(sp)] = {
                    "name": name,
                    "season_id": int(sid),
                    "season_code": (cname or "").split(" (")[0].strip() or None,
                    "salary": None,
                }
        except sqlite3.OperationalError:
            pass
        try:
            main_detail_spids = {
                int(r[0])
                for r in conn.execute(f"SELECT spid FROM card_detail WHERE spid IN ({marks})", uniq)
            }
        except sqlite3.OperationalError:
            pass

    cache_card_spids = live_cache.has_card(uniq)
    known = [sp for sp in uniq if sp in in_main_card or sp in in_meta_spid or sp in cache_card_spids]
    if not known:
        return set()

    have_detail = main_detail_spids | live_cache.has_detail(known)
    cap = max(1, int(max_fetch))
    need_detail = [sp for sp in known if sp not in have_detail and not live_cache.is_detail_failed(sp)][:cap]
    need_card_fill = (
        [
            sp
            for sp in known
            if sp not in in_main_card
            and sp not in cache_card_spids
            and sp in in_meta_spid
            and not live_cache.is_detail_failed(sp)
        ][:cap]
        if fill_missing_card
        else []
    )
    if not need_detail and not need_card_fill:
        return set()

    hints: dict[int, dict[str, Any]] = {}
    for sp in (*need_detail, *need_card_fill):
        if sp in in_main_card:
            hints[sp] = dict(in_main_card[sp])
        elif sp in in_meta_spid:
            hints[sp] = dict(in_meta_spid[sp])
    missing_hint_spids = [sp for sp in need_detail if sp not in hints]
    if missing_hint_spids:
        cached_hints = live_cache.get_cards(missing_hint_spids)
        for sp, info in cached_hints.items():
            if info.get("name"):
                hints[sp] = {
                    "name": info["name"],
                    "season_id": info["season_id"],
                    "season_code": info.get("season"),
                    "salary": info.get("salary"),
                }

    hydrated: set[int] = set()

    seen_card_queries: set[tuple[str, int]] = set()
    for sp in need_card_fill:
        hint = hints.get(sp)
        if not hint or not hint.get("name"):
            continue
        q_key = (str(hint["name"]), int(hint["season_id"]))
        if q_key in seen_card_queries:
            continue
        seen_card_queries.add(q_key)
        try:
            fetched = _datacenter_cards_fetch(
                q=str(hint["name"]),
                season=str(hint["season_id"]),
                limit=10,
                conn=conn,
                db_lock=db_lock,
            )
            if fetched:
                live_cache.save_cards(fetched)
                hydrated.update(int(c.spid) for c in fetched)
        except Exception as exc:
            log.warning("card fill fetch failed for %s (%s): %s", hint["name"], hint["season_id"], exc)

    for sp in need_detail:
        try:
            detail = player_search.card_preview(sp)
            live_cache.save_detail(detail, card_hint=hints.get(sp))
            hydrated.add(sp)
        except ParseError as exc:
            log.warning("card_preview parse error for %d: %s", sp, exc)
            live_cache.mark_detail_failed(sp, ttl=600.0)
        except Exception as exc:
            log.warning("card_preview fetch failed for %d: %s", sp, exc)
            live_cache.mark_detail_failed(sp, ttl=60.0)

    return hydrated


def card_other_seasons(conn: sqlite3.Connection, pid: int, *, live_cache: LiveCardCache | None = None) -> list[dict[str, Any]]:
    """같은 선수(pid)의 다른 시즌 카드 (최대 25장, OVR 높은 순). DB만 읽어서 빠르다."""
    alt_ids: list[int] = []
    seen_alt: set[int] = set()

    def _add_alts(seq: Sequence[int]) -> None:
        for sp in seq:
            sp_v = int(sp)
            if sp_v not in seen_alt:
                seen_alt.add(sp_v)
                alt_ids.append(sp_v)

    try:
        _add_alts([
            int(r[0])
            for r in conn.execute(
                "SELECT spid FROM card WHERE pid = ? ORDER BY COALESCE(ovr, 0) DESC, season_id DESC LIMIT 25",
                (pid,),
            ).fetchall()
        ])
    except sqlite3.OperationalError:
        pass
    if live_cache is not None:
        _add_alts(live_cache.get_spids_by_pid(pid, limit=25))
    try:
        _add_alts([
            int(r[0])
            for r in conn.execute(
                "SELECT sp_id FROM meta_spid WHERE sp_id % 1000000 = ? ORDER BY sp_id DESC LIMIT 25",
                (pid,),
            ).fetchall()
        ])
    except sqlite3.OperationalError:
        pass

    other_seasons: list[dict[str, Any]] = []
    if alt_ids:
        alt_map = enrich_cards(conn, alt_ids, live_cache=live_cache)
        other_seasons = [materialize_card(alt_map[sp], grade=8) for sp in alt_ids if sp in alt_map]
        other_seasons.sort(
            key=lambda x: (
                x.get("base_ovr") is None,
                -(int(x["base_ovr"]) if x.get("base_ovr") is not None else 0),
                -int(x["season_id"]),
            )
        )
        other_seasons = other_seasons[:25]
    return other_seasons

def squad_maker_card_detail(
    conn: sqlite3.Connection,
    spid: int,
    *,
    live_cache: LiveCardCache | None = None,
) -> dict[str, Any] | None:
    """Full stats, profile, 1..13 grade prices, and same-player other seasons for Squad Maker inspector."""
    sp_int = int(spid)
    enriched = enrich_cards(conn, [sp_int], live_cache=live_cache)
    info = enriched.get(sp_int)
    if not info:
        return None
    card_data = materialize_card(info, grade=_pick_default_grade(info))
    detail_extra: dict[str, Any] = {
        "birth": None,
        "reputation": None,
        "summary": {},
        "stats": {},
        "club_history": [],
    }
    try:
        row = conn.execute(
            "SELECT birth, reputation, summary, stats, clubs FROM card_detail WHERE spid = ?",
            (sp_int,),
        ).fetchone()
        if row:
            detail_extra = {
                "birth": row[0],
                "reputation": row[1],
                "summary": json.loads(row[2] or "{}"),
                "stats": json.loads(row[3] or "{}"),
                "club_history": _parse_club_history(row[4]),
            }
    except (sqlite3.OperationalError, ValueError):
        pass

    if live_cache is not None and not detail_extra.get("stats"):
        cached_extra = live_cache.get_detail_extra(sp_int)
        if cached_extra:
            detail_extra = cached_extra

    other_seasons = card_other_seasons(conn, int(info["pid"]), live_cache=live_cache)

    return {
        **card_data,
        **detail_extra,
        "other_seasons": other_seasons,
    }


_POS_LINE_MAP: dict[str, str] = {
    "GK": "gk",
    "SW": "df", "RWB": "df", "RB": "df", "RCB": "df", "CB": "df", "LCB": "df", "LB": "df", "LWB": "df",
    "RDM": "mf", "CDM": "mf", "LDM": "mf", "DM": "mf",
    "RM": "mf", "RCM": "mf", "CM": "mf", "LCM": "mf", "LM": "mf",
    "RAM": "mf", "CAM": "mf", "LAM": "mf",
    "RF": "fw", "CF": "fw", "LF": "fw", "RW": "fw", "RS": "fw", "ST": "fw", "LS": "fw", "LW": "fw",
}


def card_ranker_stats(
    conn: sqlite3.Connection,
    spid: int,
    main_position: str | None = None,
) -> dict[str, Any] | None:
    """Compact TOP 10,000 per-match ranker_stats summary for one card."""
    sp_int = int(spid)
    try:
        rows = conn.execute(
            "SELECT match_type, sp_position, match_count, stats FROM ranker_stats"
            " WHERE sp_id = ? AND match_type = 50 AND match_count > 0 AND stats IS NOT NULL"
            " ORDER BY match_count DESC",
            (sp_int,),
        ).fetchall()
        if not rows:
            rows = conn.execute(
                "SELECT match_type, sp_position, match_count, stats FROM ranker_stats"
                " WHERE sp_id = ? AND match_count > 0 AND stats IS NOT NULL"
                " ORDER BY match_count DESC",
                (sp_int,),
            ).fetchall()
    except sqlite3.OperationalError:
        return None
    if not rows:
        return None

    code_to_name = {v: k.upper() for k, v in POSITION_CODE.items()}
    want_pos = (main_position or "").upper().strip()
    want_code = POSITION_CODE.get(want_pos.lower())
    sim_set = set(_SIMILAR_POSITIONS.get(want_pos, (want_pos,))) if want_pos else set()
    want_line = _POS_LINE_MAP.get(want_pos)

    def _pick_key(row: Any) -> tuple[int, int]:
        pos_code = int(row[1])
        matches = int(row[2] or 0)
        pos_name = code_to_name.get(pos_code, "")
        if want_code is not None and pos_code == want_code:
            return (0, -matches)
        if sim_set and pos_name in sim_set:
            return (1, -matches)
        if want_line and _POS_LINE_MAP.get(pos_name) == want_line:
            return (2, -matches)
        return (3, -matches)

    best = min(rows, key=_pick_key)
    try:
        raw = json.loads(best[3] or "{}")
    except (TypeError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None

    pos_label = code_to_name.get(int(best[1]), want_pos or "-")
    line = _POS_LINE_MAP.get(pos_label, want_line or "mf")
    match_count = int(best[2] or 0)

    def _num(v: Any) -> str:
        val = float(v or 0.0)
        return f"{val:.1f}" if abs(val) >= 10 else f"{val:.2f}"

    def _rate(part_key: str, whole_key: str) -> str:
        whole = float(raw.get(whole_key) or 0.0)
        if whole <= 0:
            return "-"
        part = float(raw.get(part_key) or 0.0)
        return f"{round(part * 100.0 / whole)}%"

    if line == "fw":
        metrics = [
            {"label": "득점", "value": _num(raw.get("goal"))},
            {"label": "도움", "value": _num(raw.get("assist"))},
            {"label": "슈팅", "value": _num(raw.get("shoot"))},
            {"label": "유효슈팅", "value": _rate("effectiveShoot", "shoot")},
            {"label": "패스", "value": _rate("passSuccess", "passTry")},
            {"label": "드리블", "value": _rate("dribbleSuccess", "dribbleTry")},
        ]
    elif line == "df":
        metrics = [
            {"label": "태클", "value": _num(raw.get("tackle"))},
            {"label": "차단", "value": _num(raw.get("block"))},
            {"label": "패스", "value": _rate("passSuccess", "passTry")},
            {"label": "드리블", "value": _rate("dribbleSuccess", "dribbleTry")},
            {"label": "도움", "value": _num(raw.get("assist"))},
            {"label": "득점", "value": _num(raw.get("goal"))},
        ]
    elif line == "gk":
        metrics = [
            {"label": "패스", "value": _rate("passSuccess", "passTry")},
            {"label": "패스 시도", "value": _num(raw.get("passTry"))},
            {"label": "드리블 거리", "value": _num(raw.get("dribble"))},
            {"label": "드리블", "value": _rate("dribbleSuccess", "dribbleTry")},
        ]
    else:
        metrics = [
            {"label": "도움", "value": _num(raw.get("assist"))},
            {"label": "득점", "value": _num(raw.get("goal"))},
            {"label": "패스", "value": _rate("passSuccess", "passTry")},
            {"label": "드리블", "value": _rate("dribbleSuccess", "dribbleTry")},
            {"label": "태클", "value": _num(raw.get("tackle"))},
            {"label": "차단", "value": _num(raw.get("block"))},
        ]

    return {
        "position": pos_label,
        "match_count": match_count,
        "line": line,
        "metrics": metrics,
        "raw": raw,
    }


def _normalize_existing_player(
    conn: sqlite3.Connection,
    raw_p: dict[str, Any],
    enriched_map: dict[int, dict[str, Any]],
    slot_pos: str,
    code: int,
) -> dict[str, Any] | None:
    sp = raw_p.get("sp_id")
    if sp is None:
        return None
    sp_i = int(sp)
    info = enriched_map.get(sp_i)
    gr = int(raw_p.get("grade") or (8 if not info else _pick_default_grade(info)))
    gr = max(1, min(13, gr))

    custom_fields = {
        k: raw_p[k]
        for k in ("acquired_traits", "coaches", "tactics")
        if raw_p.get(k) is not None
    }

    if info:
        if raw_p.get("prices") and not info.get("prices"):
            info = {**info, "prices": dict(raw_p["prices"])}
        if raw_p.get("salary") is not None and info.get("salary") is None:
            info = {**info, "salary": int(raw_p["salary"])}
        if raw_p.get("base_ovr") is not None and info.get("base_ovr") is None:
            info = {**info, "base_ovr": int(raw_p["base_ovr"])}
        if not info.get("name") and (raw_p.get("name") or raw_p.get("player")):
            info = {**info, "name": raw_p.get("name") or raw_p.get("player")}
        mat = materialize_card(info, grade=gr, slot_pos=slot_pos, code=code)
        if mat["price_bp"] is None and raw_p.get("price_bp") is not None:
            mat["price_bp"] = int(raw_p["price_bp"])
            mat["price"] = format_bp(mat["price_bp"])
        if mat["ovr"] is None and raw_p.get("ovr") is not None:
            mat["ovr"] = int(raw_p["ovr"])
        mat.update(custom_fields)
        return mat

    name = (raw_p.get("name") or raw_p.get("player") or _card_name(conn, sp_i)).strip()
    bp = raw_p.get("price_bp")
    return {
        "sp_id": sp_i,
        "pid": int(raw_p.get("pid") or sp_i % 1_000_000),
        "season_id": sp_i // 1_000_000,
        "name": name,
        "player": name,
        "season": raw_p.get("season"),
        "season_full": raw_p.get("season_full") or raw_p.get("season"),
        "season_img": raw_p.get("season_img"),
        "main_position": raw_p.get("main_position"),
        "position": code,
        "code": code,
        "slot": slot_pos,
        "grade": gr,
        "base_ovr": raw_p.get("base_ovr"),
        "positions": raw_p.get("positions") or {},
        "ovr": int(raw_p["ovr"]) if raw_p.get("ovr") is not None else None,
        "salary": int(raw_p["salary"]) if raw_p.get("salary") is not None else None,
        "price_bp": int(bp) if bp is not None else None,
        "price": format_bp(int(bp)) if bp is not None else raw_p.get("price"),
        "prices": raw_p.get("prices") or {},
        "traits": list(raw_p.get("traits") or []),
        "new_traits": list(raw_p.get("new_traits") or []),
        "clubs": list(raw_p.get("clubs") or []),
        "nation": raw_p.get("nation"),
        "height": raw_p.get("height"),
        "weight": raw_p.get("weight"),
        "body_type": raw_p.get("body_type"),
        "skill_moves": raw_p.get("skill_moves"),
        "left_foot": raw_p.get("left_foot"),
        "right_foot": raw_p.get("right_foot"),
        **custom_fields,
    }


def evaluate_team_colors(
    slots: list[dict[str, Any]],
    *,
    adap: int = DEFAULT_ADAP,
    selected_aff: str | None = None,
    selected_rel: str | None = None,
    season_names: dict[int, str] | None = None,
) -> dict[str, Any]:
    """Compute affiliation, enhancement, relation team colors + adapt/bonus OVR for each starter.
    `season_names`: season id → "WG (Warriors of Glory)". 선수 칸에는 약칭만 있어 시즌 팀컬러 이름과 맞추려면 필요하다."""
    catalog = _load_teamcolor_catalog()
    seasons = [
        (season_names or {}).get(p.get("season_id"), p.get("season") or "").partition(" (") if (p := s.get("player")) else None for s in slots
    ]
    adap_lv = max(1, min(5, int(adap or DEFAULT_ADAP)))
    adapt_bonus = adap_lv - 1

    # 1. Affiliation (clubs, nations, special season team colors)
    club_members: dict[str, list[int]] = {}
    nation_members: dict[str, list[int]] = {}
    for i, s in enumerate(slots):
        p = s.get("player")
        if not p:
            continue
        for c in p.get("clubs") or ():
            club_members.setdefault(c, []).append(i)
        if p.get("nation"):
            nation_members.setdefault(p["nation"], []).append(i)

    aff_active: list[dict[str, Any]] = []
    aff_near: list[dict[str, Any]] = []

    for kind, mapping in (("club", club_members), ("nation", nation_members)):
        for name, members in mapping.items():
            cnt = len(members)
            levels = catalog["levels"].get("club" if kind == "club" else "nationality", {}).get(name) or _DEFAULT_AFF_LEVELS
            top_lv = next((lv for lv in reversed(levels) if int(lv["players"]) <= cnt), None)
            next_lv = next((lv for lv in levels if int(lv["players"]) > cnt), None)
            effects = list(top_lv["effects"]) if top_lv else []
            bonus, stat_b = _parse_effects(effects)
            item = {
                "name": name,
                "kind": kind,
                "count": cnt,
                "bonus": bonus,
                "effects": effects,
                "stat_bonuses": stat_b,
                "member_indices": members,
                "next_players": int(next_lv["players"]) if next_lv else None,
                "next_bonus": _parse_effects(next_lv["effects"])[0] if next_lv else None,
            }
            if bonus > 0:
                aff_active.append(item)
            elif cnt == 2:
                aff_near.append({**item, "need_more": 1})

    for spec in catalog["special"]:
        members = [i for i, s in enumerate(seasons) if s and s[0] and season_matches(spec["name"], s[0], s[2].rstrip(")") or s[0])]
        if not members:
            continue
        cnt = len(members)
        reached = [lv for lv in spec["levels"] if int(lv["players"]) <= cnt]
        next_lv = next((lv for lv in spec["levels"] if int(lv["players"]) > cnt), None)
        if reached:
            top_lv = reached[-1]
            all_b, _ = _parse_effects(top_lv.get("effects") or ())
            aff_active.append({
                "id": spec["id"],
                "name": spec["name"],
                "kind": "special",
                "count": cnt,
                "bonus": all_b,
                "effects": list(top_lv.get("effects") or ()),
                "member_indices": members,
                "next_players": int(next_lv["players"]) if next_lv else None,
            })
        else:
            min_need = int(spec["levels"][0]["players"])
            if cnt >= max(2, min_need - 1):
                aff_near.append({
                    "id": spec["id"],
                    "name": spec["name"],
                    "kind": "special",
                    "count": cnt,
                    "bonus": 0,
                    "member_indices": members,
                    "next_players": min_need,
                    "need_more": min_need - cnt,
                })

    aff_active.sort(key=lambda x: (-x["bonus"], -x["count"], x["name"]))
    aff_near.sort(key=lambda x: (-x["count"], x["name"]))
    # 대표로 보여 줄 소속 팀컬러: 화면에 고르는 칸이 없으므로 늘 가장 높은 것 (같으면 지금 보여 주던 것)
    chosen_aff = max(aff_active, key=lambda a: (a["bonus"], a["count"], a["name"] == selected_aff), default=None)

    # 2. Enhancement team color
    tier_defs = (
        ("백금 (11강+)", 11, ((8, 5), (5, 3))),
        ("금카 (8강+)", 8, ((8, 4), (5, 2))),
        ("은카 (5강+)", 5, ((8, 3), (5, 1))),
    )
    enh_active: list[dict[str, Any]] = []
    for label, min_g, stages in tier_defs:
        members = [i for i, s in enumerate(slots) if (p := s.get("player")) and int(p.get("grade") or 1) >= min_g]
        cnt = len(members)
        bonus = 0
        next_need = 5
        next_bonus = None
        for req_cnt, b_val in stages:
            if cnt >= req_cnt:
                bonus = b_val
                next_need = None if req_cnt == 8 else 8
                next_bonus = None if req_cnt == 8 else stages[0][1]
                break
        if bonus > 0:
            enh_active.append({
                "name": label,
                "min_grade": min_g,
                "count": cnt,
                "bonus": bonus,
                "effects": [f"전체 능력치 +{bonus}"],
                "member_indices": members,
                "next_players": next_need,
                "next_bonus": next_bonus,
            })
    # 낮은 등급 칸(은카)에도 같은 인원이 들어가므로 적용 폭이 가장 큰 단계(보너스 큰 것, 같으면 높은 등급)를 현재로 본다
    enh_active.sort(key=lambda t: (-t["bonus"], -t["min_grade"]))

    # 3. Relation (특성) team colors
    pid_to_slots: dict[int, list[int]] = {}
    for i, s in enumerate(slots):
        if p := s.get("player"):
            pid_to_slots.setdefault(int(p["pid"]), []).append(i)
    starter_pids = set(pid_to_slots)

    rel_active: list[dict[str, Any]] = []
    rel_near: list[dict[str, Any]] = []
    if starter_pids:
        for rel in catalog["relation"]:
            common = starter_pids & rel["_pids"]
            if not common:
                continue
            members = sorted(idx for pid in common for idx in pid_to_slots[pid])
            cnt = len(members)
            min_need = int(rel["levels"][0]["players"])
            if cnt >= min_need:
                reached = [lv for lv in rel["levels"] if int(lv["players"]) <= cnt]
                top_lv = reached[-1]
                next_lv = next((lv for lv in rel["levels"] if int(lv["players"]) > cnt), None)
                effects = list(top_lv.get("effects") or ())
                all_b, stat_b = _parse_effects(effects)
                rel_active.append({
                    "id": rel["id"],
                    "name": rel["name"],
                    "description": rel.get("description") or "",
                    "level": int(top_lv.get("level") or 1),
                    "count": cnt,
                    "min_players": min_need,
                    "next_players": int(next_lv["players"]) if next_lv else None,
                    "effects": effects,
                    "all_stat_bonus": all_b,
                    "stat_bonuses": stat_b,
                    "member_indices": members,
                })
            else:  # 한 명이라도 겹치면 후보 (need_more 순으로 잘라 씀)
                rel_near.append({
                    "id": rel["id"],
                    "name": rel["name"],
                    "count": cnt,
                    "min_players": min_need,
                    "need_more": min_need - cnt,
                    "effects": list(rel["levels"][0].get("effects") or ()),
                    "member_indices": members,
                })

    rel_active.sort(key=lambda x: (-x["all_stat_bonus"], -len(x["stat_bonuses"]), -x["count"], x["name"]))
    rel_near.sort(key=lambda x: (x["need_more"], -x["count"], x["name"]))
    chosen_rel = next((r for r in rel_active if selected_rel and r["name"] == selected_rel), None)
    if chosen_rel is None and rel_active:
        chosen_rel = rel_active[0]

    # 4. Apply bonuses onto each starter: 게임처럼 선수마다 소속·특성 팀컬러를 하나씩 받는다.
    # 소속은 그 선수가 받을 수 있는 가장 높은 것(같으면 대표), 특성은 고른 것에 들면 그것, 아니면 그 선수의 가장 좋은 것
    aff_applied: dict[tuple[str, str], dict[str, Any]] = {}
    rel_applied: dict[str, dict[str, Any]] = {}
    for i, s in enumerate(slots):
        p = s.get("player")
        if not p:
            continue
        aff = max((a for a in aff_active if i in a["member_indices"]), key=lambda a: (a["bonus"], a is chosen_aff), default=None)
        rel = next((r for r in sorted(rel_active, key=lambda r: r is not chosen_rel) if i in r["member_indices"]), None)
        if aff:
            aff_applied.setdefault((aff["kind"], aff["name"]), {"name": aff["name"], "bonus": aff["bonus"], "effects": aff["effects"], "players": 0})["players"] += 1
        if rel:
            rel_applied.setdefault(rel["name"], {"name": rel["name"], "effects": rel["effects"], "players": 0})["players"] += 1
        aff_b = aff["bonus"] if aff else 0
        g = int(p.get("grade") or 1)
        enh_b = max((t["bonus"] for t in enh_active if g >= t["min_grade"]), default=0)
        rel_all_b = rel["all_stat_bonus"] if rel else 0
        rel_stats = dict(rel["stat_bonuses"]) if rel else {}
        total_b = adapt_bonus + aff_b + enh_b + rel_all_b
        p["bonus_detail"] = {
            "adapt": adapt_bonus,
            "affiliation": aff_b,
            "enhance": enh_b,
            "relation_all": rel_all_b,
            "total": total_b,
        }
        p["relation_stats"] = rel_stats
        p["final_ovr"] = (int(p["ovr"]) + total_b) if p.get("ovr") is not None else None

    return {
        "adap": adap_lv,
        "adapt_bonus": adapt_bonus,
        "affiliation": {
            "selected": chosen_aff["name"] if chosen_aff else None,
            "current": chosen_aff,
            "applied": sorted(aff_applied.values(), key=lambda a: -a["bonus"]),  # 선수들이 실제로 받는 팀컬러와 받는 선수 수
            "active": aff_active,
            "near": aff_near[:5],
        },
        "enhance": {
            "current": enh_active[0] if enh_active else None,
            "active": enh_active,
        },
        "relation": {
            "selected": chosen_rel["name"] if chosen_rel else None,
            "current": chosen_rel,
            "applied": list(rel_applied.values()),
            "active": rel_active,
            "near": rel_near[:6],
        },
    }


def _compute_totals(
    slots: list[dict[str, Any]],
    subs: list[dict[str, Any]],
    tc_detail: dict[str, Any],
) -> dict[str, Any]:
    players = [s["player"] for s in slots if s.get("player")]
    sub_players = [s["player"] for s in subs if s.get("player")]
    sals = [int(p["salary"]) for p in players if p.get("salary") is not None]
    total_salary = sum(sals)

    starter_prices = [int(p["price_bp"]) for p in players if p.get("price_bp") is not None]
    sub_prices = [int(p["price_bp"]) for p in sub_players if p.get("price_bp") is not None]
    starter_price_bp = sum(starter_prices)
    subs_price_bp = sum(sub_prices)
    total_price_bp = starter_price_bp + subs_price_bp

    ovrs = [int(p.get("final_ovr") if p.get("final_ovr") is not None else p["ovr"]) for p in players if (p.get("final_ovr") or p.get("ovr")) is not None]
    avg_ovr = round(sum(ovrs) / len(ovrs), 1) if ovrs else None
    line_ovr: dict[str, int] = {}
    for label, cond in (
        ("FW", lambda c: c >= 20),
        ("MF", lambda c: 9 <= c < 20),
        ("DF", lambda c: 1 <= c < 9),
        ("GK", lambda c: c == 0),
    ):
        vals = [
            int(s["player"].get("final_ovr") if s["player"].get("final_ovr") is not None else s["player"]["ovr"])
            for s in slots
            if s.get("player") and cond(s["code"]) and (s["player"].get("final_ovr") or s["player"].get("ovr")) is not None
        ]
        if vals:
            line_ovr[label] = round(sum(vals) / len(vals))

    club_counts: Counter[str] = Counter()
    nation_counts: Counter[str] = Counter()
    for p in players:
        for club in p.get("clubs") or ():
            club_counts[club] += 1
        if p.get("nation"):
            nation_counts[p["nation"]] += 1

    team_colors: list[dict[str, Any]] = []
    for name, cnt in club_counts.most_common(3):
        if cnt >= 2:
            team_colors.append({"name": name, "count": cnt, "kind": "club"})
    for name, cnt in nation_counts.most_common(2):
        if cnt >= 2:
            team_colors.append({"name": name, "count": cnt, "kind": "nation"})
    team_colors.sort(key=lambda x: (-x["count"], x["name"]))

    aff_cur = tc_detail["affiliation"]["current"]
    enh_cur = tc_detail["enhance"]["current"]
    rel_cur = tc_detail["relation"]["current"]
    max_bonus = tc_detail["adapt_bonus"] + (aff_cur["bonus"] if aff_cur else 0) + (enh_cur["bonus"] if enh_cur else 0) + (rel_cur["all_stat_bonus"] if rel_cur else 0)

    return {
        "filled": len(players),
        "subs_filled": len(sub_players),
        "total_salary": total_salary,
        "salary_cap": SALARY_CAP,
        "over_salary": total_salary > SALARY_CAP,
        "starter_price_bp": starter_price_bp,
        "subs_price_bp": subs_price_bp,
        "total_price_bp": total_price_bp,
        "total_price": format_bp(total_price_bp) if (starter_prices or sub_prices) else "0 BP",
        "unpriced": (len(players) - len(starter_prices)) + (len(sub_players) - len(sub_prices)),
        "avg_ovr": avg_ovr,
        "line_ovr": line_ovr,
        "max_bonus": max_bonus,
        "team_colors": team_colors[:4],
    }


def _collect_spids(raw_slots: list[Any], raw_subs: list[Any]) -> list[int]:
    out: list[int] = []
    for group in (raw_slots, raw_subs):
        for s in group:
            if isinstance(s, dict) and isinstance(s.get("player"), dict) and s["player"].get("sp_id") is not None:
                out.append(int(s["player"]["sp_id"]))
    return out


def _build_subs(
    conn: sqlite3.Connection,
    raw_subs: list[Any],
    enriched: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    by_idx: dict[int, dict[str, Any]] = {}
    for pos_i, s in enumerate(raw_subs):
        if not isinstance(s, dict):
            continue
        idx = int(s["index"]) if s.get("index") is not None else pos_i
        if 0 <= idx < BENCH_COUNT and isinstance(s.get("player"), dict):
            by_idx[idx] = s["player"]
    subs: list[dict[str, Any]] = []
    for i in range(BENCH_COUNT):
        raw_p = by_idx.get(i)
        if raw_p is None:
            subs.append({"index": i, "player": None})
        else:
            slot_pos = str(raw_p.get("main_position") or raw_p.get("slot") or "ST").upper()
            code = POSITION_CODE.get(slot_pos.lower(), 25)
            subs.append({"index": i, "player": _normalize_existing_player(conn, raw_p, enriched, slot_pos, code)})
    return subs


def _finalize_state(
    conn: sqlite3.Connection,
    *,
    title: str,
    formation: str,
    mode: str,
    adap: int,
    selected_aff: str | None,
    selected_rel: str | None,
    team_tactics: dict[str, int],
    slots: list[dict[str, Any]],
    subs: list[dict[str, Any]],
) -> dict[str, Any]:
    tc_detail = evaluate_team_colors(
        slots,
        adap=adap,
        selected_aff=selected_aff,
        selected_rel=selected_rel,
        season_names=dict(conn.execute("SELECT season_id, class_name FROM meta_season").fetchall()),
    )
    return {
        "title": title or "FCLM 스쿼드",
        "formation": formation,
        "mode": "manager" if mode == "manager" else "official",
        "adap": tc_detail["adap"],
        "selected_aff": tc_detail["affiliation"]["selected"],
        "selected_rel": tc_detail["relation"]["selected"],
        "team_tactics": team_tactics,
        "slots": slots,
        "subs": subs,
        "team_colors_detail": tc_detail,
        "totals": _compute_totals(slots, subs, tc_detail),
    }


def _clean_team_tactics(raw: Any) -> dict[str, int]:
    out = dict(DEFAULT_TEAM_TACTICS)
    if isinstance(raw, dict):
        for k in DEFAULT_TEAM_TACTICS:
            if k in raw and raw[k] is not None:
                try:
                    out[k] = int(raw[k])
                except (TypeError, ValueError):
                    pass
    return out


_FW_SLOTS = frozenset({"LW", "LS", "ST", "RS", "LF", "CF", "RF", "RW"})
_CAM_SLOTS = frozenset({"LAM", "CAM", "RAM"})
_CM_SLOTS = frozenset({"LM", "LCM", "CM", "RCM", "RM"})
_DM_SLOTS = frozenset({"LDM", "CDM", "RDM"})
_DF_SLOTS = frozenset({"LWB", "LB", "LCB", "CB", "RCB", "RWB", "RB", "SW"})


def compute_formation_from_slots(slots: Sequence[dict[str, Any]], fallback: str = DEFAULT_FORMATION) -> str:
    """Compute canonical formation string (e.g. '4-2-3-1', '4-2-1-3') from 11 pitch slot roles (Nexon LC rule)."""
    roles = [str(s.get("slot") or s.get("role") or "").strip().upper() for s in list(slots)[:11]]
    if not roles:
        return fallback
    fw = sum(1 for r in roles if r in _FW_SLOTS)
    cam = sum(1 for r in roles if r in _CAM_SLOTS)
    cm = sum(1 for r in roles if r in _CM_SLOTS)
    dm = sum(1 for r in roles if r in _DM_SLOTS)
    df = sum(1 for r in roles if r in _DF_SLOTS)
    mid = [n for n in (dm, cm, cam) if n != 0] or [0]
    res = "-".join([str(df), *(str(n) for n in mid), str(fw)])
    return fallback if res == "0-0-0" else res


def _has_custom_slots(raw_slots: list[Any]) -> bool:
    if len(raw_slots) != 11:
        return False
    for s in raw_slots:
        if not isinstance(s, dict):
            return False
        pos_key = str(s.get("slot") or "").strip().lower()
        if pos_key not in POSITION_CODE or s.get("x") is None or s.get("y") is None:
            return False
        try:
            float(s["x"])
            float(s["y"])
        except (TypeError, ValueError):
            return False
    return True


def normalize_squad_state(
    conn: sqlite3.Connection,
    raw: dict[str, Any] | None,
    *,
    live_cache: LiveCardCache | None = None,
) -> dict[str, Any]:
    """Guarantee a valid 18-slot SquadMakerState (11 starters + 7 subs) with full team colors and totals."""
    raw = raw or {}
    fm, templates = formation_slots(raw.get("formation"), strict=False)
    mode = "manager" if raw.get("mode") == "manager" else "official"
    raw_slots = raw.get("slots") if isinstance(raw.get("slots"), list) else []
    raw_subs = raw.get("subs") if isinstance(raw.get("subs"), list) else []
    enriched = enrich_cards(conn, _collect_spids(raw_slots, raw_subs), live_cache=live_cache)

    slots: list[dict[str, Any]] = []
    if _has_custom_slots(raw_slots):
        ordered = sorted(
            enumerate(raw_slots),
            key=lambda pair: int(pair[1]["index"]) if pair[1].get("index") is not None else pair[0],
        )
        for pos_i, (_, raw_s) in enumerate(ordered):
            pos_lower = str(raw_s["slot"]).strip().lower()
            pos_upper = pos_lower.upper()
            raw_p = raw_s.get("player") if isinstance(raw_s.get("player"), dict) else None
            code = POSITION_CODE[pos_lower]
            player = _normalize_existing_player(conn, raw_p, enriched, pos_upper, code) if raw_p is not None else None
            slots.append({
                "index": pos_i,
                "slot": pos_upper,
                "code": code,
                "x": round(float(raw_s["x"]), 2),
                "y": round(float(raw_s["y"]), 2),
                "player": player,
            })
        fm = compute_formation_from_slots(slots, fm)
    else:
        by_idx: dict[int, dict[str, Any]] = {}
        for pos_i, s in enumerate(raw_slots):
            if not isinstance(s, dict):
                continue
            idx = int(s["index"]) if s.get("index") is not None else pos_i
            if isinstance(s.get("player"), dict):
                by_idx[idx] = s["player"]

        for tpl in templates:
            raw_p = by_idx.get(tpl["index"])
            player = (
                _normalize_existing_player(conn, raw_p, enriched, tpl["slot"], tpl["code"])
                if raw_p is not None
                else None
            )
            slots.append({**tpl, "player": player})

    subs = _build_subs(conn, raw_subs, enriched)
    return _finalize_state(
        conn,
        title=str(raw.get("title") or "FCLM 스쿼드").strip()[:60] or "FCLM 스쿼드",
        formation=fm,
        mode=mode,
        adap=int(raw.get("adap") or DEFAULT_ADAP),
        selected_aff=raw.get("selected_aff"),
        selected_rel=raw.get("selected_rel"),
        team_tactics=_clean_team_tactics(raw.get("team_tactics")),
        slots=slots,
        subs=subs,
    )


def _remap_players_to_formation(
    conn: sqlite3.Connection,
    formation: str,
    players: list[dict[str, Any]],
    *,
    mode: str = "official",
    title: str = "FCLM 스쿼드",
    adap: int = DEFAULT_ADAP,
    selected_aff: str | None = None,
    selected_rel: str | None = None,
    team_tactics: dict[str, int] | None = None,
    raw_subs: list[dict[str, Any]] | None = None,
    live_cache: LiveCardCache | None = None,
) -> dict[str, Any]:
    """Place up to 11 players into a canonical `formation`, preserving positions best-effort."""
    fm, templates = formation_slots(formation, strict=False)
    sub_players = [s["player"] for s in (raw_subs or []) if isinstance(s, dict) and s.get("player")]
    spids = [int(p["sp_id"]) for p in (*players, *sub_players) if p.get("sp_id") is not None]
    enriched = enrich_cards(conn, spids, live_cache=live_cache)
    taken: list[dict[str, Any] | None] = [None] * len(templates)
    left = list(players)

    def _p_code(p: dict[str, Any]) -> int | None:
        c = p.get("code")
        if c is None and isinstance(p.get("position"), int):
            c = p["position"]
        if c is None and isinstance(p.get("position"), str):
            c = POSITION_CODE.get(p["position"].lower())
        if c is None and isinstance(p.get("slot"), str):
            c = POSITION_CODE.get(p["slot"].lower())
        return int(c) if c is not None else None

    for i, tpl in enumerate(templates):
        match = next((p for p in left if _p_code(p) == tpl["code"] or (p.get("slot") or "").upper() == tpl["slot"]), None)
        if match is not None:
            taken[i] = match
            left.remove(match)

    for i, tpl in enumerate(templates):
        if taken[i] is not None:
            continue
        t_role = ROLE_OF.get(tpl["code"])
        match = next((p for p in left if (c := _p_code(p)) is not None and ROLE_OF.get(c) == t_role), None)
        if match is not None:
            taken[i] = match
            left.remove(match)

    for i, tpl in enumerate(templates):
        if taken[i] is not None:
            continue
        t_role = ROLE_OF.get(tpl["code"])
        match = next(
            (
                p
                for p in left
                if (c := _p_code(p)) is not None
                and any(t_role in fam and ROLE_OF.get(c) in fam for fam in PREFER_FAMILIES)
            ),
            None,
        )
        if match is not None:
            taken[i] = match
            left.remove(match)

    for i in range(len(templates)):
        if taken[i] is None and left:
            taken[i] = left.pop(0)

    slots: list[dict[str, Any]] = []
    for tpl, raw_p in zip(templates, taken):
        player = (
            _normalize_existing_player(conn, raw_p, enriched, tpl["slot"], tpl["code"])
            if raw_p is not None
            else None
        )
        slots.append({**tpl, "player": player})

    subs = _build_subs(conn, raw_subs or [], enriched)
    return _finalize_state(
        conn,
        title=title,
        formation=fm,
        mode=mode,
        adap=adap,
        selected_aff=selected_aff,
        selected_rel=selected_rel,
        team_tactics=_clean_team_tactics(team_tactics),
        slots=slots,
        subs=subs,
    )


def _extract_pid(p: dict[str, Any]) -> int | None:
    if p.get("pid") is not None:
        return int(p["pid"])
    if p.get("sp_id") is not None:
        return int(p["sp_id"]) % 1_000_000
    return None


def squad_state_from_view(
    conn: sqlite3.Connection,
    view: dict[str, Any],
    *,
    formation: str | None = None,
    mode: str | None = None,
    preserve_from: dict[str, Any] | None = None,
    live_cache: LiveCardCache | None = None,
) -> dict[str, Any]:
    """Convert any chat/ranker squad view (`formation` + `players`) into a SquadMakerState."""
    fm = formation or view.get("formation") or DEFAULT_FORMATION
    resolved_mode = mode or ("manager" if view.get("mode") == "manager" else "official")
    players = list(view.get("players") or view.get("lineup") or [])
    view_title = str(view.get("title") or "FCLM 스쿼드").strip() or "FCLM 스쿼드"

    adap = DEFAULT_ADAP
    team_tactics = None
    raw_subs: list[dict[str, Any]] | None = None
    title = view_title

    if preserve_from:
        adap = max(1, min(5, int(preserve_from.get("adap") or DEFAULT_ADAP)))
        team_tactics = preserve_from.get("team_tactics")
        starter_pids = {pid for p in players if (pid := _extract_pid(p)) is not None}
        raw_subs = []
        for s in preserve_from.get("subs") or ():
            if not isinstance(s, dict):
                continue
            sp = s.get("player")
            if isinstance(sp, dict) and (sub_pid := _extract_pid(sp)) is not None and sub_pid in starter_pids:
                raw_subs.append({"index": s.get("index"), "player": None})
            else:
                raw_subs.append(dict(s))
        custom_title = str(preserve_from.get("title") or "").strip()
        if custom_title and custom_title != "FCLM 스쿼드":
            title = custom_title

    return _remap_players_to_formation(
        conn,
        fm,
        players,
        mode=resolved_mode,
        title=title,
        adap=adap,
        selected_aff=None,
        selected_rel=None,
        team_tactics=team_tactics,
        raw_subs=raw_subs,
        live_cache=live_cache,
    )


def _pick_partial_slot(slots: list[dict[str, Any]], role: str, used_indices: set[int]) -> int | None:
    def _best(cands: list[int]) -> int | None:
        unused = [i for i in cands if i not in used_indices]
        if not unused:
            return None
        empty = next((i for i in unused if not slots[i].get("player")), None)
        return empty if empty is not None else unused[0]

    upper = role.strip().upper()
    if upper:
        if (hit := _best([i for i, s in enumerate(slots) if s["slot"] == upper])) is not None:
            return hit
        if similar := _SIMILAR_POSITIONS.get(upper):
            if (hit := _best([i for pos in similar for i, s in enumerate(slots) if s["slot"] == pos])) is not None:
                return hit
        alias = POSITION_ALIASES.get(upper, upper)
        if (hit := _best([i for i, s in enumerate(slots) if POSITION_ALIASES.get(s["slot"], s["slot"]) == alias])) is not None:
            return hit
    if upper != "GK":
        outfield_empty = next(
            (i for i, s in enumerate(slots) if i not in used_indices and s["slot"] != "GK" and not s.get("player")),
            None,
        )
        if outfield_empty is not None:
            return outfield_empty
        outfield_any = next(
            (i for i, s in enumerate(slots) if i not in used_indices and s["slot"] != "GK"),
            None,
        )
        if outfield_any is not None:
            return outfield_any
    return next((i for i, s in enumerate(slots) if i not in used_indices and not s.get("player")), None)


def apply_partial_lineup(
    conn: sqlite3.Connection,
    state: dict[str, Any],
    lineup_items: Sequence[dict[str, Any]],
    *,
    live_cache: LiveCardCache | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Place a partial recommend_squad(slots=...) lineup onto distinct matching pitch slots without wiping the canvas."""
    work = normalize_squad_state(conn, deepcopy(state), live_cache=live_cache)
    spids: list[int] = []
    for item in lineup_items:
        card = item.get("card") or {}
        sp = card.get("sp_id") if card.get("sp_id") is not None else item.get("sp_id")
        if sp is not None:
            spids.append(int(sp))
    if not spids:
        return work, []

    enriched = enrich_cards(conn, spids, live_cache=live_cache)
    used_indices: set[int] = set()
    chips: list[str] = []

    for item in lineup_items:
        card = item.get("card") or {}
        sp = card.get("sp_id") if card.get("sp_id") is not None else item.get("sp_id")
        if sp is None or int(sp) not in enriched:
            continue
        card_info = enriched[int(sp)]
        role = str(item.get("role") or item.get("position") or card_info.get("main_position") or "").upper()
        target_idx = _pick_partial_slot(work["slots"], role, used_indices)
        if target_idx is None:
            continue

        grade = (
            (card.get("price_at_most_used_grade") or {}).get("grade")
            or card.get("most_used_grade")
            or item.get("grade")
            or _pick_default_grade(card_info)
        )
        tpl = work["slots"][target_idx]
        removed = _clear_duplicate_pid(work["slots"], work["subs"], int(card_info["pid"]), keep_starter_idx=target_idx)
        prev = tpl.get("player")
        mat = materialize_card(card_info, grade=int(grade), slot_pos=tpl["slot"], code=tpl["code"])
        tpl["player"] = mat
        used_indices.add(target_idx)
        ss = f"{mat['season']} " if mat.get("season") else ""
        chips.append(
            f"{tpl['slot']} {prev['name']} → {ss}{mat['name']} +{mat['grade']}"
            if prev
            else f"{tpl['slot']} ← {ss}{mat['name']} +{mat['grade']}"
        )
        chips += removed

    if not chips:
        return work, []
    return _recompute_work(conn, work), chips


def _resolve_slot_index(slots: Sequence[dict[str, Any]], slot_ref: Any, *, prefer_empty: bool = False) -> int | None:
    if slot_ref is None:
        return None
    if isinstance(slot_ref, int):
        return slot_ref if 0 <= slot_ref < len(slots) else None
    text = str(slot_ref).strip()
    if text.isdigit():
        idx = int(text)
        return idx if 0 <= idx < len(slots) else None
    upper = text.upper()
    exact = [i for i, s in enumerate(slots) if s["slot"] == upper]
    if exact:
        if prefer_empty:
            empty = next((i for i in exact if not s_has_player(slots[i])), None)
            if empty is not None:
                return empty
        return exact[0]
    similar = _SIMILAR_POSITIONS.get(upper)
    if similar:
        candidates = [i for pos in similar for i, s in enumerate(slots) if s["slot"] == pos]
        if candidates:
            if prefer_empty:
                empty = next((i for i in candidates if not s_has_player(slots[i])), None)
                if empty is not None:
                    return empty
            return candidates[0]
    alias = POSITION_ALIASES.get(upper, upper)
    role_matches = [i for i, s in enumerate(slots) if POSITION_ALIASES.get(s["slot"], s["slot"]) == alias]
    if role_matches:
        if prefer_empty:
            empty = next((i for i in role_matches if not s_has_player(slots[i])), None)
            if empty is not None:
                return empty
        return role_matches[0]
    return None


def _slot_name(slots: Sequence[dict[str, Any]], slot_ref: Any) -> str | None:
    idx = _resolve_slot_index(slots, slot_ref)
    return None if idx is None else slots[idx]["slot"]


def s_has_player(slot_obj: dict[str, Any]) -> bool:
    return bool(slot_obj.get("player"))


def keep_other_starters(state: dict[str, Any], tool_input: dict[str, Any]) -> dict[str, Any]:
    """recommend_squad(slots=…) arguments that also exclude the canvas starters of other roles: taking one of them
    for these slots would leave a hole where he plays. Players the user asked to include stay allowed."""
    slots = tool_input.get("slots")
    roles = resolve_roles(slots if isinstance(slots, str) else ",".join(map(str, slots or ())))
    if not roles:
        return tool_input
    asked = "".join(json.dumps(tool_input.get("include") or "", ensure_ascii=False).split())
    names = [s["player"]["name"] for s in state.get("slots") or [] if s.get("player") and ROLE_OF.get(s["code"]) not in roles]
    exclude = tool_input.get("exclude") or []
    exclude = exclude.split(",") if isinstance(exclude, str) else list(exclude)
    return {**tool_input, "exclude": exclude + [n for n in names if "".join(n.split()) not in asked]}


def swap_context(state: dict[str, Any], slot_ref: Any, change: str | None) -> dict[str, Any] | None:
    """The canvas card that `recommend_players` should replace, for its price range. None for an empty slot or a squad without prices."""
    slots = state.get("slots") or []
    idx = _resolve_slot_index(slots, slot_ref)
    out = slots[idx].get("player") if idx is not None else None
    total = (state.get("totals") or {}).get("starter_price_bp")
    if not out or not total:
        return None
    change = change if change in ("upgrade", "cheaper") else "similar"
    return {
        "role": ROLE_OF[slots[idx]["code"]], "player": out["name"], "sp_id": int(out["sp_id"]), "price": out.get("price_bp") or 0,
        "total": total, "change": change,
        # 업그레이드는 같은 선수의 다른 시즌 카드도 답이 된다
        "exclude": {int(s["player"]["pid"]) for i, s in enumerate(slots) if s.get("player") and not (change == "upgrade" and i == idx)},
    }


def price_note(before: dict[str, Any], after: dict[str, Any]) -> str | None:
    """What the model must tell the user when a new starter costs far from the one it replaced (outside `swap_range`)."""
    total = (before.get("totals") or {}).get("starter_price_bp")
    if not total or before["formation"] != after["formation"]:
        return None
    had = {s["player"]["sp_id"] for s in (*before["slots"], *(before.get("subs") or [])) if s.get("player")}
    moved = []
    for old_slot, slot in zip(before["slots"], after["slots"]):
        old, new = old_slot.get("player"), slot.get("player")
        if not old or not new or new["sp_id"] in had or not (was := old.get("price_bp")) or not (now := new.get("price_bp")):
            continue
        low, high = swap_range(ROLE_OF[slot["code"]], was, total)
        if not low <= now <= high and abs(now - was) >= total / 100:  # 총액의 1%도 안 되는 차이는 넘긴다
            moved.append(f"{slot['slot']} {format_bp(was)} → {format_bp(now)}")
    if not moved:
        return None
    return (f"카드 값이 크게 달라짐: {', '.join(moved)}. 답에 이 자리의 값이 얼마에서 얼마로 바뀌었는지 꼭 쓰고, "
            "비슷한 값의 카드가 없거나 쓰는 랭커가 적어서 고른 것이면 그 이유도 쓸 것")


def _find_card_for_edit(
    conn: sqlite3.Connection,
    *,
    sp_id: int | None = None,
    player_name: str | None = None,
    season: str | None = None,
    slot: str | None = None,
    offered: Collection[int] = (),
    live_cache: LiveCardCache | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """The card meant by a name and season. When several players match ("마르티네스"): one of the cards just `offered`
    to the user first, then the closest name, then the best in `slot` (a goalkeeper must not land at LCB)."""
    if sp_id is not None:
        cards = enrich_cards(conn, [int(sp_id)], live_cache=live_cache)
        if int(sp_id) in cards:
            return cards[int(sp_id)], None
        return None, f"카드 ID {sp_id}를 DB에서 찾지 못했어요."

    name_q = (player_name or "").strip()
    if not name_q:
        return None, "선수 이름 또는 sp_id가 필요해요."
    season_q = (season or "").strip()

    def _query_candidates(pattern: str) -> list[tuple[int, str, int | None, str | None, str | None, int | None, int | None]]:
        try:
            raw = conn.execute(
                "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.ovr, c.rating_count"
                " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
                " WHERE REPLACE(LOWER(c.name), ' ', '') LIKE ?",
                (f"%{pattern}%",),
            ).fetchall()
        except sqlite3.OperationalError:
            return []
        return [(int(r[0]), str(r[1]), r[2], r[3], r[4], r[5], r[6]) for r in raw]

    compact_name = re.sub(r"\s+", "", name_q).lower()
    rows = _query_candidates(compact_name)
    hit_rows = [r for r in rows if _name_hit(name_q, r[1])]
    if hit_rows:
        rows = hit_rows

    if not rows and len(compact_name) >= 3:
        try:
            name_scores = conn.execute(
                "SELECT name, MAX(COALESCE(ovr, 0)), MAX(COALESCE(rating_count, 0))"
                " FROM card WHERE name IS NOT NULL GROUP BY name"
            ).fetchall()
        except sqlite3.OperationalError:
            name_scores = []
        typo_hits = sorted(
            (
                (int(r[1] or 0), int(r[2] or 0), str(r[0]))
                for r in name_scores
                if r[0] and any(_typo_close(compact_name, w) for w in (str(r[0]), *str(r[0]).split()))
            ),
            reverse=True,
        )
        if typo_hits and (len(typo_hits) == 1 or typo_hits[0][1] >= 3 * max(1, typo_hits[1][1])):
            fixed = typo_hits[0][2]
            fixed_compact = re.sub(r"\s+", "", fixed).lower()
            rows = _query_candidates(fixed_compact)
            fixed_hits = [r for r in rows if _name_hit(fixed, r[1])]
            if fixed_hits:
                rows = fixed_hits
            name_q = fixed

    def _row_tags(r: tuple[int, str, int | None, str | None, str | None, int | None, int | None]) -> tuple[str, str, str]:
        sc = _norm_season(r[3])
        cn = _norm_season((r[4] or "").partition(" (")[0])
        sid = str(r[2]) if r[2] is not None else ""
        return sc, cn, sid

    def _season_label(r: tuple[int, str, int | None, str | None, str | None, int | None, int | None]) -> str:
        cn_short = (r[4] or "").partition(" (")[0].strip()
        return cn_short or str(r[3] or r[2] or "").strip()

    if rows and season_q:
        want_keys = _expand_season_keys(season_q)
        exact_rows = [r for r in rows if want_keys & {t for t in _row_tags(r) if t}]
        if exact_rows:
            rows = exact_rows
        else:
            prefix_rows = [
                r for r in rows
                if any(tag.startswith(k) for tag in _row_tags(r)[:2] if tag for k in want_keys)
            ]
            if prefix_rows:
                distinct_seasons = list(dict.fromkeys((r[2], _season_label(r)) for r in prefix_rows))
                if len(distinct_seasons) == 1:
                    rows = prefix_rows
                else:
                    labels = [lbl for _, lbl in distinct_seasons if lbl]
                    return None, f"'{name_q}'의 '{season_q}' 시즌이 여러 개 있어요: {', '.join(labels)}. 정확한 시즌을 지정해 주세요."
            else:
                rows = []

    if rows:
        low_name = name_q.lower()
        rank_compact = re.sub(r"\s+", "", low_name)
        pos = POSITION_ALIASES.get(slot or "", slot or "")
        several = pos and len({r[0] % 1_000_000 for r in rows}) > 1
        cards = enrich_cards(conn, [r[0] for r in rows], live_cache=live_cache) if several else {}

        def _slot_ovr(sp: int, ovr: int) -> int:
            positions = (cards.get(sp) or {}).get("positions")
            return positions.get(pos, 0) if positions else ovr  # 상세 미수집 카드는 자리를 몰라 대표 OVR로

        def _rank(r: tuple[int, str, int | None, str | None, str | None, int | None, int | None]) -> tuple[bool, int, int, int, int, int]:
            nm = r[1].lower()
            nm_compact = re.sub(r"\s+", "", nm)
            tier = (
                0 if (nm == low_name or nm_compact == rank_compact)
                else 1 if _name_exact(low_name, nm)  # "콜" = 애슐리 콜이지 폴 스콜스가 아니다
                else (2 if (nm.startswith(low_name) or nm_compact.startswith(rank_compact)) else 3)
            )
            return (r[0] not in offered, tier, -_slot_ovr(r[0], r[5] or 0), -(r[5] or 0), -(r[6] or 0), -r[0])

        best_sp = min(rows, key=_rank)[0]
        return enrich_cards(conn, [best_sp], live_cache=live_cache).get(best_sp), None

    if live_cache is not None:
        season_ids = _resolve_season_ids(conn, season_q) if (season_q and not season_q.isdigit()) else None
        cached_sp = None
        for cand_season in ([_canonical_season_for_live(season_q), season_q] if season_q else [""]):
            cached_sp = live_cache.find_best_spid(name_q, cand_season, season_ids=season_ids)
            if cached_sp is not None:
                break
        if cached_sp is not None:
            card = enrich_cards(conn, [cached_sp], live_cache=live_cache).get(cached_sp)
            if card:
                return card, None

    label = f"{season_q} {name_q}".strip()
    return None, f"'{label}' 선수를 DB에서 찾지 못했어요."


def ensure_edit_cards_cached(
    conn: sqlite3.Connection,
    tool_input: dict[str, Any],
    *,
    live_cache: LiveCardCache | None,
    db_lock: Any = None,
    slots: Sequence[dict[str, Any]] = (),
    offered: Collection[int] = (),
) -> None:
    """Resolve and hydrate any non-ranker cards referenced by an AI `edit_squad_maker` call outside `db_lock`."""
    if live_cache is None or not isinstance(tool_input, dict):
        return
    action = str(tool_input.get("action") or "").strip().lower()
    if action in ("set_player", "set_sub"):
        items = [tool_input]
    elif action == "batch":
        items = [
            ch
            for ch in (tool_input.get("changes") or [])
            if isinstance(ch, dict)
            and not ch.get("remove")
            and (ch.get("sp_id") is not None or ch.get("player_name") or ch.get("player"))
        ][:5]
    else:
        return

    for item in items:
        sp_raw = item.get("sp_id")
        player_name = item.get("player_name") or item.get("player")
        season = item.get("season")
        with (db_lock or nullcontext()):
            card_info, find_err = _find_card_for_edit(
                conn,
                sp_id=sp_raw,
                player_name=player_name,
                season=season,
                slot=_slot_name(slots, item.get("slot")),
                offered=offered,
                live_cache=live_cache,
            )
        if card_info is None and find_err and "여러 개" in find_err:
            continue
        target_sp = (
            int(card_info["sp_id"])
            if card_info is not None
            else (int(sp_raw) if sp_raw is not None else None)
        )
        # Cards found only in `meta_spid` lack OVR/salary/prices (`base_ovr is None`); fetch live card list first if name given.
        if (card_info is None or (card_info.get("base_ovr") is None and not card_info.get("prices"))) and player_name:
            try:
                fetched = search_datacenter_live(
                    conn,
                    q=str(player_name),
                    season=_canonical_season_for_live(str(season or "")),
                    limit=5,
                    db_lock=db_lock,
                    live_cache=live_cache,
                )
                if fetched:
                    target_sp = int(fetched[0]["sp_id"])
            except Exception as exc:
                log.warning("edit live search fallback failed for %r: %s", player_name, exc)
        if target_sp is not None:
            hydrate_card_details(
                conn,
                [target_sp],
                live_cache=live_cache,
                db_lock=db_lock,
                max_fetch=1,
                fill_missing_card=True,
            )


def _clear_duplicate_pid(slots: list[dict[str, Any]], subs: list[dict[str, Any]], pid: int, *, keep_starter_idx: int | None = None, keep_sub_idx: int | None = None) -> list[str]:
    """같은 선수가 두 자리에 있을 수 없어 다른 자리의 그 선수를 비운다. 비운 자리를 변경 내역용 문구로 돌려준다."""
    removed = []
    for i, s in enumerate(slots):
        if i != keep_starter_idx and s.get("player") and int(s["player"].get("pid") or -1) == pid:
            removed.append(f"{s['slot']} {s['player']['name']} 빠짐(같은 선수)")
            s["player"] = None
    for i, s in enumerate(subs):
        if i != keep_sub_idx and s.get("player") and int(s["player"].get("pid") or -1) == pid:
            removed.append(f"후보{i + 1} {s['player']['name']} 빠짐(같은 선수)")
            s["player"] = None
    return removed


def _bench_only_error(card: dict[str, Any] | None) -> str | None:
    """선발로 못 쓰는 카드(ICON TM(제한))면 모델에게 돌려줄 안내문."""
    if card is None or str(int(card["sp_id"]) // 1_000_000) not in player_search.BENCH_ONLY_SEASONS:
        return None
    return f"{card['name']} ICON TM(제한) 카드는 선발로 쓸 수 없고 후보로만 쓸 수 있어요. 선발에는 다른 시즌 카드를 지정하거나, 후보 자리에 넣어 주세요."


def _place_card_on_slots(
    slots: list[dict[str, Any]],
    subs: list[dict[str, Any]],
    card_info: dict[str, Any],
    *,
    slot_ref: Any = None,
    grade: int | None = None,
) -> tuple[int, dict[str, Any], str]:
    target_idx = _resolve_slot_index(slots, slot_ref, prefer_empty=True)
    if target_idx is None:
        main_pos = (card_info.get("main_position") or "").upper()
        if main_pos:
            target_idx = _resolve_slot_index(slots, main_pos, prefer_empty=True)
        if target_idx is None:
            target_idx = next((i for i, s in enumerate(slots) if not s.get("player")), 0)

    tpl = slots[target_idx]
    removed = _clear_duplicate_pid(slots, subs, int(card_info["pid"]), keep_starter_idx=target_idx)

    mat = materialize_card(card_info, grade=grade, slot_pos=tpl["slot"], code=tpl["code"])
    prev = slots[target_idx].get("player")
    slots[target_idx]["player"] = mat
    ss = f"{mat['season']} " if mat.get("season") else ""
    if prev:
        desc = f"{tpl['slot']} {prev['name']} → {ss}{mat['name']} +{mat['grade']}"
    else:
        desc = f"{tpl['slot']} ← {ss}{mat['name']} +{mat['grade']}"
    return target_idx, mat, " · ".join([desc, *removed])


def _recompute_work(conn: sqlite3.Connection, work: dict[str, Any]) -> dict[str, Any]:
    return _finalize_state(
        conn,
        title=work.get("title") or "FCLM 스쿼드",
        formation=work["formation"],
        mode=work["mode"],
        adap=work.get("adap") or DEFAULT_ADAP,
        selected_aff=work.get("selected_aff"),
        selected_rel=work.get("selected_rel"),
        team_tactics=_clean_team_tactics(work.get("team_tactics")),
        slots=work["slots"],
        subs=work["subs"],
    )


def apply_squad_edit(
    conn: sqlite3.Connection,
    state: dict[str, Any],
    tool_input: dict[str, Any],
    *,
    live_cache: LiveCardCache | None = None,
    offered: Collection[int] = (),
) -> tuple[dict[str, Any], list[str], str | None]:
    """Apply an explicit Squad Maker edit action and return `(new_state, summary_chips, error)`."""
    work = normalize_squad_state(conn, deepcopy(state), live_cache=live_cache)
    action = str(tool_input.get("action") or "").strip().lower()
    chips: list[str] = []

    if action == "clear":
        work["mode"] = "official"
        work["selected_aff"] = None
        work["selected_rel"] = None
        for s in work["slots"]:
            s["player"] = None
        for s in work["subs"]:
            s["player"] = None
        return _recompute_work(conn, work), ["스쿼드 초기화"], None

    if action == "set_adap":
        adap_val = tool_input.get("adap")
        if adap_val is None:
            return work, [], "적응도(1~5)를 지정해 주세요."
        work["adap"] = max(1, min(5, int(adap_val)))
        return _recompute_work(conn, work), [f"적응도 Lv.{work['adap']} (+{work['adap'] - 1})"], None

    if action == "set_tactics":
        tactics_in = tool_input.get("team_tactics")
        if not isinstance(tactics_in, dict):
            return work, [], "팀 전술 값(team_tactics)을 지정해 주세요."
        merged = dict(work.get("team_tactics") or DEFAULT_TEAM_TACTICS)
        for k in DEFAULT_TEAM_TACTICS:
            if k in tactics_in and tactics_in[k] is not None:
                merged[k] = int(tactics_in[k])
        work["team_tactics"] = merged
        return _recompute_work(conn, work), ["팀 전술 변경"], None

    if action == "set_formation":
        try:
            fm, _ = formation_slots(tool_input.get("formation"), strict=True)
        except ValueError as exc:
            return work, [], str(exc)
        players = [s["player"] for s in work["slots"] if s.get("player")]
        new_state = _remap_players_to_formation(
            conn,
            fm,
            players,
            mode=work["mode"],
            title=work["title"],
            adap=work["adap"],
            selected_aff=work.get("selected_aff"),
            selected_rel=work.get("selected_rel"),
            team_tactics=work.get("team_tactics"),
            raw_subs=work["subs"],
            live_cache=live_cache,
        )
        return new_state, [f"포메이션 → {fm}"], None

    if action == "set_player":
        card_info, err = _find_card_for_edit(
            conn,
            sp_id=tool_input.get("sp_id"),
            player_name=tool_input.get("player_name") or tool_input.get("player"),
            season=tool_input.get("season"),
            slot=_slot_name(work["slots"], tool_input.get("slot")),
            offered=offered,
            live_cache=live_cache,
        )
        err = err or _bench_only_error(card_info)
        if err or not card_info:
            return work, [], err or "선수를 찾지 못했어요."
        grade = tool_input.get("grade")
        _, _, desc = _place_card_on_slots(
            work["slots"],
            work["subs"],
            card_info,
            slot_ref=tool_input.get("slot"),
            grade=int(grade) if grade is not None else None,
        )
        return _recompute_work(conn, work), [desc], None

    if action == "set_sub":
        card_info, err = _find_card_for_edit(
            conn,
            sp_id=tool_input.get("sp_id"),
            player_name=tool_input.get("player_name") or tool_input.get("player"),
            season=tool_input.get("season"),
            offered=offered,
            live_cache=live_cache,
        )
        if err or not card_info:
            return work, [], err or "선수를 찾지 못했어요."
        sub_idx = tool_input.get("sub_index")
        if sub_idx is None:
            sub_idx = next((i for i, s in enumerate(work["subs"]) if not s.get("player")), 0)
        sub_idx = max(0, min(BENCH_COUNT - 1, int(sub_idx)))
        removed = _clear_duplicate_pid(work["slots"], work["subs"], int(card_info["pid"]), keep_sub_idx=sub_idx)
        grade = tool_input.get("grade")
        pos = (card_info.get("main_position") or "ST").upper()
        mat = materialize_card(card_info, grade=int(grade) if grade is not None else None, slot_pos=pos, code=POSITION_CODE.get(pos.lower(), 25))
        work["subs"][sub_idx]["player"] = mat
        ss = f"{mat['season']} " if mat.get("season") else ""
        return _recompute_work(conn, work), [f"후보{sub_idx + 1} ← {ss}{mat['name']} +{mat['grade']}", *removed], None

    if action == "remove_sub":
        sub_idx = tool_input.get("sub_index")
        if sub_idx is None:
            return work, [], "비울 후보 번호(0~6)를 지정해 주세요."
        sub_idx = int(sub_idx)
        if not 0 <= sub_idx < BENCH_COUNT:
            return work, [], "후보 자리는 0~6 사이여야 해요."
        prev = work["subs"][sub_idx].get("player")
        work["subs"][sub_idx]["player"] = None
        label = f"후보{sub_idx + 1} {prev['name']} 제거" if prev else f"후보{sub_idx + 1} 이미 비어 있음"
        return _recompute_work(conn, work), [label], None

    if action == "swap_sub":
        idx_a = _resolve_slot_index(work["slots"], tool_input.get("slot"))
        sub_idx = tool_input.get("sub_index")
        if idx_a is None or sub_idx is None or not 0 <= int(sub_idx) < BENCH_COUNT:
            return work, [], "교체할 선발 자리와 후보 번호(0~6)를 지정해 주세요."
        sub_i = int(sub_idx)
        pa = work["slots"][idx_a].get("player")
        pb = work["subs"][sub_i].get("player")
        if err := _bench_only_error(pb):
            return work, [], err
        spids = [int(p["sp_id"]) for p in (pa, pb) if p and p.get("sp_id") is not None]
        enriched = enrich_cards(conn, spids, live_cache=live_cache)
        work["slots"][idx_a]["player"] = (
            _normalize_existing_player(conn, pb, enriched, work["slots"][idx_a]["slot"], work["slots"][idx_a]["code"])
            if pb
            else None
        )
        if pa:
            s_pos = (pa.get("main_position") or work["slots"][idx_a]["slot"]).upper()
            work["subs"][sub_i]["player"] = _normalize_existing_player(
                conn, pa, enriched, s_pos, POSITION_CODE.get(s_pos.lower(), 25)
            )
        else:
            work["subs"][sub_i]["player"] = None
        return _recompute_work(conn, work), [f"{work['slots'][idx_a]['slot']} ↔ 후보{sub_i + 1} 교체"], None

    if action == "remove_player":
        idx = _resolve_slot_index(work["slots"], tool_input.get("slot"))
        if idx is None:
            return work, [], "비울 자리를 찾지 못했어요."
        prev = work["slots"][idx].get("player")
        work["slots"][idx]["player"] = None
        label = f"{work['slots'][idx]['slot']} {prev['name']} 제거" if prev else f"{work['slots'][idx]['slot']} 이미 비어 있음"
        return _recompute_work(conn, work), [label], None

    if action == "swap_slots":
        idx_a = _resolve_slot_index(work["slots"], tool_input.get("slot_a"))
        idx_b = _resolve_slot_index(work["slots"], tool_input.get("slot_b"))
        if idx_a is None or idx_b is None or idx_a == idx_b:
            return work, [], "서로 다른 두 자리를 지정해 주세요."
        pa = work["slots"][idx_a].get("player")
        pb = work["slots"][idx_b].get("player")
        spids = [int(p["sp_id"]) for p in (pa, pb) if p and p.get("sp_id") is not None]
        enriched = enrich_cards(conn, spids, live_cache=live_cache)
        work["slots"][idx_a]["player"] = (
            _normalize_existing_player(conn, pb, enriched, work["slots"][idx_a]["slot"], work["slots"][idx_a]["code"])
            if pb
            else None
        )
        work["slots"][idx_b]["player"] = (
            _normalize_existing_player(conn, pa, enriched, work["slots"][idx_b]["slot"], work["slots"][idx_b]["code"])
            if pa
            else None
        )
        return _recompute_work(conn, work), [f"{work['slots'][idx_a]['slot']} ↔ {work['slots'][idx_b]['slot']} 자리 교체"], None

    if action == "set_grade":
        grade = tool_input.get("grade")
        if grade is None:
            return work, [], "변경할 강화 단계(1~13)를 입력해 주세요."
        g = max(1, min(13, int(grade)))
        slot_ref = tool_input.get("slot")
        targets = (
            [i for i, s in enumerate(work["slots"]) if s.get("player")]
            if slot_ref is None or str(slot_ref).strip().lower() == "all"
            else ([idx] if (idx := _resolve_slot_index(work["slots"], slot_ref)) is not None else [])
        )
        if not targets:
            return work, [], "강화를 바꿀 선수 자리를 찾지 못했어요."
        spids = [int(work["slots"][i]["player"]["sp_id"]) for i in targets if work["slots"][i].get("player")]
        enriched = enrich_cards(conn, spids, live_cache=live_cache)
        for i in targets:
            p = work["slots"][i].get("player")
            if not p:
                continue
            work["slots"][i]["player"] = _normalize_existing_player(
                conn, {**p, "grade": g}, enriched, work["slots"][i]["slot"], work["slots"][i]["code"]
            )
        if len(targets) > 1 or str(slot_ref).strip().lower() == "all":
            if slot_ref is not None and str(slot_ref).strip().lower() == "all":
                # Also update filled subs when 전체 강화 is requested
                sub_spids = [int(s["player"]["sp_id"]) for s in work["subs"] if s.get("player")]
                if sub_spids:
                    sub_enr = enrich_cards(conn, sub_spids, live_cache=live_cache)
                    for s in work["subs"]:
                        if sp := s.get("player"):
                            pos = (sp.get("main_position") or sp.get("slot") or "ST").upper()
                            s["player"] = _normalize_existing_player(conn, {**sp, "grade": g}, sub_enr, pos, POSITION_CODE.get(pos.lower(), 25))
            chips.append(f"전체 {g}강으로 변경")
        else:
            p = work["slots"][targets[0]]["player"]
            chips.append(f"{work['slots'][targets[0]]['slot']} {p['name']} → +{g}강")
        return _recompute_work(conn, work), chips, None

    if action == "batch":
        if tool_input.get("adap") is not None:
            work["adap"] = max(1, min(5, int(tool_input["adap"])))
            chips.append(f"적응도 Lv.{work['adap']}")
        if tool_input.get("formation"):
            try:
                fm, _ = formation_slots(tool_input.get("formation"), strict=True)
            except ValueError as exc:
                return work, [], str(exc)
            players = [s["player"] for s in work["slots"] if s.get("player")]
            work = _remap_players_to_formation(
                conn,
                fm,
                players,
                mode=work["mode"],
                title=work["title"],
                adap=work["adap"],
                selected_aff=work.get("selected_aff"),
                selected_rel=work.get("selected_rel"),
                team_tactics=work.get("team_tactics"),
                raw_subs=work["subs"],
                live_cache=live_cache,
            )
            chips.append(f"포메이션 → {fm}")
        changes = tool_input.get("changes") or []
        if not isinstance(changes, list):
            return work, [], "changes는 배열이어야 해요."
        errors: list[str] = []
        for ch in changes:
            if not isinstance(ch, dict):
                continue
            if ch.get("remove"):
                idx = _resolve_slot_index(work["slots"], ch.get("slot"))
                if idx is not None:
                    prev = work["slots"][idx].get("player")
                    work["slots"][idx]["player"] = None
                    if prev:
                        chips.append(f"{work['slots'][idx]['slot']} 비움")
                continue
            if ch.get("sp_id") is not None or ch.get("player_name") or ch.get("player"):
                card_info, err = _find_card_for_edit(
                    conn,
                    sp_id=ch.get("sp_id"),
                    player_name=ch.get("player_name") or ch.get("player"),
                    season=ch.get("season"),
                    slot=_slot_name(work["slots"], ch.get("slot")),
                    offered=offered,
                    live_cache=live_cache,
                )
                err = err or _bench_only_error(card_info)
                if err or not card_info:
                    errors.append(err or "선수를 찾지 못했어요.")
                    continue
                _, _, desc = _place_card_on_slots(
                    work["slots"],
                    work["subs"],
                    card_info,
                    slot_ref=ch.get("slot"),
                    grade=int(ch["grade"]) if ch.get("grade") is not None else None,
                )
                chips.append(desc)
            elif ch.get("grade") is not None:
                idx = _resolve_slot_index(work["slots"], ch.get("slot"))
                if idx is not None and work["slots"][idx].get("player"):
                    g = max(1, min(13, int(ch["grade"])))
                    p = work["slots"][idx]["player"]
                    enriched = enrich_cards(conn, [int(p["sp_id"])], live_cache=live_cache)
                    work["slots"][idx]["player"] = _normalize_existing_player(
                        conn, {**p, "grade": g}, enriched, work["slots"][idx]["slot"], work["slots"][idx]["code"]
                    )
                    chips.append(f"{work['slots'][idx]['slot']} +{g}강")
        if not chips and errors:
            return work, [], errors[0]
        return _recompute_work(conn, work), chips + [f"반영 안 됨: {e}" for e in errors], None

    return work, [], f"지원하지 않는 스쿼드 편집 작업이에요: {action}"


def format_squad_state_for_model(state: dict[str, Any], mode: str = "official") -> str:
    """Compact prompt block describing the user's current Squad Maker canvas (starters, subs, adap, team colors)."""
    t = state.get("totals") or {}
    tc = state.get("team_colors_detail") or {}
    aff = (tc.get("affiliation") or {}).get("current")
    enh = (tc.get("enhance") or {}).get("current")
    rel = (tc.get("relation") or {}).get("current")
    tc_parts = []
    if aff:
        tc_parts.append(f"소속 {aff['name']} ({aff['count']}명 +{aff['bonus']})")
    if enh:
        tc_parts.append(f"강화 {enh['name']} ({enh['count']}명 +{enh['bonus']})")
    if rel:
        tc_parts.append(f"특성 {rel['name']} ({rel['count']}명)")
    for kind, cur in (("affiliation", aff), ("relation", rel)):  # 대표 팀컬러 말고 다른 선수들이 받는 것
        tc_parts += [f"{a['name']} ({a['players']}명 적용: {', '.join(a['effects'])})" for a in (tc.get(kind) or {}).get("applied") or () if a["name"] != cur["name"]]
    tc_str = " / ".join(tc_parts) or "적용된 팀컬러 없음"

    mode_label = "감독모드" if mode == "manager" else "공식경기"
    head = (
        f"[현재 스쿼드메이커 상태: {mode_label} · {state.get('formation', DEFAULT_FORMATION)} · "
        f"적응도 Lv.{state.get('adap', DEFAULT_ADAP)} (+{int(state.get('adap', DEFAULT_ADAP)) - 1}) · "
        f"배치 {t.get('filled', 0)}/11 (후보 {t.get('subs_filled', 0)}/{BENCH_COUNT}) · "
        f"총 급여 {t.get('total_salary', 0)}/{SALARY_CAP} · 총액 {t.get('total_price', '0 BP')} · {tc_str}]"
    )
    lines = [head]
    for s in state.get("slots") or ():
        p = s.get("player")
        if not p:
            lines.append(f"[{s['index']}] {s['slot']}: (빈 자리)")
        else:
            ss = p.get("season") or "?"
            sal = f"급여 {p['salary']}" if p.get("salary") is not None else "급여 -"
            ovr_val = p.get("final_ovr") if p.get("final_ovr") is not None else p.get("ovr")
            ovr = f"OVR {ovr_val}" if ovr_val is not None else "OVR -"
            here = (p.get("positions") or {}).get(POSITION_ALIASES.get(s["slot"], s["slot"]))
            if here is not None and p.get("base_ovr") is not None and p["base_ovr"] - here >= OFF_POSITION_DROP:
                ovr += f"(주 포지션 {p.get('main_position')}보다 {p['base_ovr'] - here} 낮음)"
            pr = p.get("price") or "시세 미수집"
            lines.append(f"[{s['index']}] {s['slot']}: {ss} {p['name']} +{p.get('grade', 8)} ({sal}, {ovr}, {pr}, sp_id={p['sp_id']})")
    subs_filled = [f"후보{s['index'] + 1} {s['player'].get('season') or ''} {s['player']['name']}+{s['player'].get('grade', 8)}".strip() for s in (state.get("subs") or ()) if s.get("player")]
    if subs_filled:
        lines.append("후보: " + ", ".join(subs_filled))
    lines.append("[/현재 스쿼드메이커 상태]")
    return "\n".join(lines)


def format_attached_for_squad_maker(items: Sequence[dict[str, Any]]) -> str:
    """Format player/slot items dragged into Squad Maker chat without repeating a context team block."""
    lines: list[str] = []
    for raw in list(items)[:15]:  # 칩 4개 + 범위로 고른 선발 11명까지
        if not isinstance(raw, dict):
            continue
        if raw.get("tc_near"):  # 화면에서 붙인 '근접한 팀케미'
            bits = [f"현재 {int(raw.get('count') or 0)}/{int(raw.get('need_total') or 0)}명"] if raw.get("need_total") else []
            if raw.get("need_more"):
                bits.append(f"{int(raw['need_more'])}명 더 필요")
            if raw.get("effects"):
                bits.append("효과: " + ", ".join(str(e) for e in list(raw["effects"])[:4]))
            if raw.get("members"):
                bits.append("지금 포함된 선수: " + ", ".join(str(m) for m in list(raw["members"])[:6]))
            lines.append(f"[첨부한 근접한 팀케미: {str(raw.get('name') or '')[:40]} ({' · '.join(bits)})]")
            continue
        is_sub = bool(raw.get("is_sub"))
        idx = raw.get("index")
        slot_name = str(raw.get("slot") or raw.get("position") or "").strip().upper()
        if raw.get("empty"):
            loc = f"후보{int(idx) + 1}" if (is_sub and idx is not None) else (
                f"[{int(idx)}] {slot_name}" if idx is not None and slot_name else (slot_name or "자리")
            )
            lines.append(f"[첨부한 빈 자리: {loc} (현재 비어 있음)]")
            continue

        name = str(raw.get("name") or "").strip()
        if not name:
            continue
        loc_tag = ""
        if is_sub and idx is not None:
            loc_tag = f"후보{int(idx) + 1} "
        elif slot_name:
            loc_tag = f"[{slot_name}] " if idx is None else f"[{int(idx)}:{slot_name}] "
        ss = str(raw.get("season") or "").strip()
        grade = raw.get("grade")
        card_label = " ".join(x for x in (ss, name, f"+{int(grade)}" if grade is not None else None) if x)
        meta: list[str] = []
        if raw.get("salary") is not None:
            meta.append(f"급여 {int(raw['salary'])}")
        if raw.get("ovr") is not None:
            meta.append(f"OVR {int(raw['ovr'])}")
        if raw.get("price"):
            meta.append(str(raw["price"]))
        if raw.get("sp_id") is not None:
            meta.append(f"sp_id={int(raw['sp_id'])}")
        meta_str = f" ({', '.join(meta)})" if meta else ""
        lines.append(f"[첨부한 선수: {loc_tag}{card_label}{meta_str}]")
    return "\n".join(lines)


_SCREENSHOT_SEASON_ALIASES: dict[str, tuple[str, ...]] = {
    "25": ("25ucl", "25dp", "25tots", "25toty", "25totn", "25hr", "25fsl"),
    "25u": ("25ucl", "25dp"),
    "24": ("24ucl", "24ep", "24tots", "24toty"),
    "24u": ("24ucl",),
    "26": ("26up", "26tots", "26toty", "26hr", "26fsl"),
    "26u": ("26up",),
    "ecu": ("evocu",),
    "eo": ("evocu", "evoep"),
    "cu": ("cu", "evocu"),
    "eep": ("evoep",),
    "eef": ("evoep",),
    "ep": ("evoep", "24ep"),
    "ebs": ("ebs", "evocu", "evoep", "25dp"),
    "fsl": ("26fsl", "25fsl", "evo25fsl"),
    "fcl": ("26fsl", "25fsl", "evo25fsl"),
    "ug": ("uc",),
    "nc": ("uc",),
    "vg": ("uc",),
    "25pl": ("25pl", "25pla"),
    "26pl": ("26pl", "26pla"),
    "26dp": ("26pl", "26pla", "25dp"),
    "dc": ("dc", "dcb"),
}

_CLUB_TO_TC_ALIASES: dict[str, str] = {
    "ac 밀란": "밀라노 fc",
    "ac밀란": "밀라노 fc",
    "인테르": "롬바르디아 fc",
    "인터 밀란": "롬바르디아 fc",
    "아스날": "아스널",
}

_INITIAL_PREFIX_RE = re.compile(r"^[a-z]\.?\s*", re.I)
_PRICE_SUFFIX_RE = re.compile(r"\(.*?\)|·.*$")
_PRICE_LEAD_RE = re.compile(r"^\s*((?:[\d,.]+\s*(?:조|억|만)\s*)+|[\d,.]+)")
_TOTAL_SAL_RE = re.compile(r"(\d{2,3})\s*(?:/|$)")

# Mirror of squad-maker-view.js PITCH_ZONES converted to Nexon (x_min, x_max, y_min, y_max).
_PITCH_ZONE_BOUNDS: dict[str, tuple[float, float, float, float]] = {
    "SW": (35.0, 65.0, 0.0, 20.0),
    "RWB": (75.0, 95.0, 0.0, 40.0),
    "RB": (75.0, 95.0, 0.0, 23.0),
    "RCB": (50.0, 75.0, 0.0, 20.0),
    "CB": (25.0, 75.0, 0.0, 20.0),
    "LCB": (25.0, 50.0, 0.0, 20.0),
    "LB": (5.0, 25.0, 0.0, 23.0),
    "LWB": (5.0, 25.0, 0.0, 40.0),
    "RDM": (50.0, 75.0, 25.0, 45.0),
    "CDM": (25.0, 75.0, 20.0, 45.0),
    "LDM": (25.0, 50.0, 25.0, 45.0),
    "RM": (75.0, 95.0, 40.0, 70.0),
    "RCM": (50.0, 75.0, 40.0, 60.0),
    "CM": (25.0, 75.0, 40.0, 60.0),
    "LCM": (25.0, 50.0, 40.0, 60.0),
    "LM": (5.0, 25.0, 40.0, 70.0),
    "RAM": (50.0, 85.0, 55.0, 75.0),
    "CAM": (25.0, 75.0, 55.0, 75.0),
    "LAM": (15.0, 50.0, 55.0, 75.0),
    "RF": (50.0, 75.0, 65.0, 85.0),
    "CF": (25.0, 75.0, 70.0, 90.0),
    "LF": (25.0, 50.0, 65.0, 85.0),
    "RW": (75.0, 95.0, 65.0, 100.0),
    "RS": (50.0, 75.0, 85.0, 100.0),
    "ST": (25.0, 75.0, 85.0, 100.0),
    "LS": (25.0, 50.0, 85.0, 100.0),
    "LW": (5.0, 25.0, 65.0, 100.0),
    "GK": (30.0, 70.0, -15.0, -15.0),
}
_DUPLICATE_ROLE_SPLIT: dict[str, tuple[str, str]] = {
    "CB": ("LCB", "RCB"),
    "LCB": ("LCB", "CB"),
    "RCB": ("CB", "RCB"),
    "ST": ("LS", "RS"),
    "LS": ("LS", "ST"),
    "RS": ("ST", "RS"),
    "CM": ("LCM", "RCM"),
    "LCM": ("LCM", "CM"),
    "RCM": ("CM", "RCM"),
    "CDM": ("LDM", "RDM"),
    "LDM": ("LDM", "CDM"),
    "RDM": ("CDM", "RDM"),
    "CAM": ("LAM", "RAM"),
    "LAM": ("LAM", "CAM"),
    "RAM": ("CAM", "RAM"),
    "CF": ("LF", "RF"),
}
_LEFT_WIDE_ROLES = frozenset({"LW", "LM", "LWB", "LB"})
_RIGHT_WIDE_ROLES = frozenset({"RW", "RM", "RWB", "RB"})


def _normalize_club_tag(name: str) -> str:
    clean = re.sub(r"\s+", " ", str(name or "").strip())
    if not clean:
        return ""
    return _CLUB_TO_TC_ALIASES.get(clean.lower(), clean)


def _club_tag_key(name: str) -> str:
    return _normalize_club_tag(name).lower()


def _parse_screenshot_price(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return int(raw) if raw > 0 else None
    text = _PRICE_SUFFIX_RE.sub(" ", str(raw))
    text = text.replace("BP", "").replace("bp", "").strip()
    m = _PRICE_LEAD_RE.match(text)
    if not m:
        return None
    cleaned = re.sub(r"\s+", "", m.group(1))
    if not cleaned:
        return None
    try:
        val = parse_bp(cleaned)
    except (ValueError, TypeError):
        return None
    return int(val) if val > 0 else None


def _parse_screenshot_total_salary(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    m = _TOTAL_SAL_RE.search(str(raw).strip())
    if not m:
        return None
    val = int(m.group(1))
    return val if 150 <= val <= SALARY_CAP + 10 else None


def _parse_screenshot_coord(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < -5.0 or val > 105.0:
        return None
    return max(0.0, min(100.0, val))


def _load_candidate_prices(conn: sqlite3.Connection, spids: Sequence[int], grade: int) -> dict[int, tuple[int, bool]]:
    uniq = sorted({int(sp) for sp in spids if sp is not None})
    if not uniq:
        return {}
    g = max(1, min(13, int(grade)))
    near = sorted({g, max(1, g - 1), min(13, g + 1)})
    marks = ",".join("?" * len(uniq))
    g_marks = ",".join("?" * len(near))
    exact: dict[int, int] = {}
    approx: dict[int, int] = {}
    try:
        for sp, gr, pr in conn.execute(
            f"SELECT spid, grade, price FROM card_price_latest"
            f" WHERE spid IN ({marks}) AND grade IN ({g_marks}) AND price IS NOT NULL AND price > 0",
            (*uniq, *near),
        ):
            sp_i, gr_i, pr_i = int(sp), int(gr), int(pr)
            if gr_i == g:
                exact[sp_i] = pr_i
            elif sp_i not in approx:
                approx[sp_i] = pr_i
    except sqlite3.OperationalError:
        return {}
    out: dict[int, tuple[int, bool]] = {sp: (pr, True) for sp, pr in exact.items()}
    for sp, pr in approx.items():
        if sp not in out:
            out[sp] = (pr, False)
    return out


def _price_match_score(ext_bp: int | None, cand_bp: int | None, *, exact_grade: bool = True) -> tuple[int, float]:
    """Wide-tolerance price match to absorb market fluctuation while catching wrong seasons."""
    if not ext_bp or not cand_bp or ext_bp <= 0 or cand_bp <= 0:
        return (0, 0.0)
    ratio = max(ext_bp, cand_bp) / min(ext_bp, cand_bp)
    if ratio <= 1.8:
        tier = 2
    elif ratio <= 3.5:
        tier = 1
    elif ratio <= 6.5:
        tier = 0
    else:
        tier = -1
    if not exact_grade:
        tier = max(0, min(1, tier))
    fine = -min(4.0, abs(math.log(cand_bp / ext_bp)))
    return (tier, fine)


def _load_usage_priors(
    conn: sqlite3.Connection,
    dominant_tags: Sequence[str],
    mode: str,
) -> tuple[dict[tuple[int, str], int], dict[int, int], str | None]:
    u_mode = "manager" if mode == "manager" else "1vs1"
    try:
        as_of_row = conn.execute("SELECT MAX(data_as_of) FROM usage_stats").fetchone()
        as_of = str(as_of_row[0]) if as_of_row and as_of_row[0] else None
    except sqlite3.OperationalError:
        return {}, {}, None
    if not as_of or not dominant_tags:
        return {}, {}, as_of

    want_keys = {_club_tag_key(t) for t in dominant_tags if str(t or "").strip()}
    tc_ids: list[int] = []
    try:
        for tid, name in conn.execute("SELECT DISTINCT team_color_id, name FROM daily_team_color"):
            if name and _club_tag_key(str(name)) in want_keys:
                tc_ids.append(int(tid))
    except sqlite3.OperationalError:
        return {}, {}, as_of
    if not tc_ids:
        return {}, {}, as_of

    tc_role_usage: dict[tuple[int, str], int] = {}
    tc_spid_usage: dict[int, int] = {}
    marks = ",".join("?" * len(tc_ids))
    try:
        for sp_id, role, cnt in conn.execute(
            f"SELECT sp_id, role, ranker_count FROM usage_stats"
            f" WHERE data_as_of = ? AND mode = ? AND formation = '*' AND strict = 0"
            f" AND team_color_id IN ({marks})",
            (as_of, u_mode, *tc_ids),
        ):
            sp_i, role_u, cnt_i = int(sp_id), str(role or "").upper(), int(cnt or 0)
            prev_r = tc_role_usage.get((sp_i, role_u), 0)
            if cnt_i > prev_r:
                tc_role_usage[(sp_i, role_u)] = cnt_i
            if cnt_i > tc_spid_usage.get(sp_i, 0):
                tc_spid_usage[sp_i] = cnt_i
    except sqlite3.OperationalError:
        return {}, {}, as_of
    return tc_role_usage, tc_spid_usage, as_of


def _load_global_usage(
    conn: sqlite3.Connection,
    spids: Sequence[int],
    as_of: str | None,
    mode: str,
) -> dict[int, int]:
    if not as_of or not spids:
        return {}
    uniq = sorted({int(sp) for sp in spids if sp is not None})
    u_mode = "manager" if mode == "manager" else "1vs1"
    marks = ",".join("?" * len(uniq))
    out: dict[int, int] = {}
    try:
        for sp_id, cnt in conn.execute(
            f"SELECT sp_id, ranker_count FROM usage_stats"
            f" WHERE team_color_id = 0 AND formation = '*' AND strict = 0"
            f" AND data_as_of = ? AND mode = ? AND sp_id IN ({marks})",
            (as_of, u_mode, *uniq),
        ):
            sp_i, cnt_i = int(sp_id), int(cnt or 0)
            if cnt_i > out.get(sp_i, 0):
                out[sp_i] = cnt_i
    except sqlite3.OperationalError:
        return {}
    return out


def _usage_bucket(spid: int, pos: str, tc_role_usage: dict[tuple[int, str], int], tc_spid_usage: dict[int, int], global_usage: dict[int, int]) -> tuple[int, int]:
    role_keys = {pos, POSITION_ALIASES.get(pos, pos)} if pos else set()
    tc_role_cnt = max((tc_role_usage.get((spid, rk), 0) for rk in role_keys), default=0)
    tc_cnt = tc_spid_usage.get(spid, 0)
    gl_cnt = global_usage.get(spid, 0)
    bucket = 2 if tc_role_cnt >= 5 else (1 if (tc_cnt >= 2 or gl_cnt >= 15) else 0)
    return bucket, tc_cnt


def _to_jamo(text: str | None) -> str:
    """Decompose Hangul syllables into Jamo while keeping lowercase alphanumerics."""
    out: list[str] = []
    for ch in str(text or ""):
        code = ord(ch)
        if 0xAC00 <= code <= 0xD7A3:
            offset = code - 0xAC00
            out.append(chr(0x1100 + offset // 588))
            out.append(chr(0x1161 + (offset % 588) // 28))
            jong = offset % 28
            if jong:
                out.append(chr(0x11A7 + jong))
        elif ch.isalnum():
            out.append(ch.lower())
    return "".join(out)


def _jamo_distance(a: str, b: str, *, max_dist: int = 4) -> int:
    """Bounded Levenshtein edit distance on decomposed Jamo strings."""
    if a == b:
        return 0
    la, lb = len(a), len(b)
    if abs(la - lb) > max_dist:
        return max_dist + 1
    if la > lb:
        a, b = b, a
        la, lb = lb, la
    prev = list(range(la + 1))
    for j in range(1, lb + 1):
        bj = b[j - 1]
        curr = [j]
        row_min = j
        for i in range(1, la + 1):
            cost = 0 if a[i - 1] == bj else 1
            val = min(prev[i] + 1, curr[i - 1] + 1, prev[i - 1] + cost)
            curr.append(val)
            if val < row_min:
                row_min = val
        if row_min > max_dist:
            return max_dist + 1
        prev = curr
    return prev[la]


def _jamo_match_score(query: str, candidate_name: str, *, loose: bool = False) -> int | None:
    """Return minimum Jamo distance if `query` fuzzy-matches `candidate_name`, else None."""
    q_raw = (query or "").strip()
    if not q_raw:
        return None
    q_variants = {_to_jamo(q_raw)}
    q_stripped = _INITIAL_PREFIX_RE.sub("", q_raw).strip()
    if q_stripped:
        q_variants.add(_to_jamo(q_stripped))
    if " " in q_raw:
        last_q = q_raw.split()[-1]
        if len(last_q) >= 2:
            q_variants.add(_to_jamo(last_q))
    q_variants.discard("")
    if not q_variants:
        return None

    c_tokens = [candidate_name, *(w for w in candidate_name.split() if len(re.sub(r"[^0-9a-zA-Z가-힣]", "", w)) >= 2)]
    c_jamos = [_to_jamo(t) for t in c_tokens if _to_jamo(t)]

    best: int | None = None
    for qa in q_variants:
        for ca in c_jamos:
            max_len = max(len(qa), len(ca))
            if loose:
                allowed = 2 if max_len < 6 else max(2, int(max_len * 0.38))
            else:
                allowed = 1 if max_len < 6 else (2 if max_len <= 14 else max(2, int(max_len * 0.28)))
            dist = _jamo_distance(qa, ca, max_dist=allowed)
            if dist <= allowed and (best is None or dist < best):
                best = dist
    return best


def _parse_screenshot_int(v: Any) -> int | None:
    if v is None or isinstance(v, bool):
        return None
    m = re.search(r"-?\d+", str(v))
    return int(m.group()) if m else None


def infer_formation_from_positions(positions: Sequence[str | None], declared: str | None = None) -> str:
    """Choose best matching `SLOTS` formation from extracted positions unless `declared` is already consistent."""
    clean = [str(p or "").strip().upper() for p in positions if str(p or "").strip()]
    declared_resolved: str | None = None
    if declared and str(declared).strip():
        try:
            declared_resolved = _resolve_formation(str(declared), strict=True)
        except ValueError:
            declared_resolved = None

    if not clean:
        return declared_resolved or DEFAULT_FORMATION

    pos_counts = Counter(clean)
    alias_counts = Counter(POSITION_ALIASES.get(p, p) for p in clean)
    scored: list[tuple[tuple[int, int, int, int], str]] = []
    for fm, slot_list in SLOTS.items():
        fm_roles = [str(s["role"]).upper() for s in slot_list]
        exact_overlap = sum((pos_counts & Counter(fm_roles)).values())
        alias_overlap = sum((alias_counts & Counter(POSITION_ALIASES.get(r, r) for r in fm_roles)).values())
        is_declared = 1 if fm == declared_resolved else 0
        is_common = 1 if fm in (DEFAULT_FORMATION, "4-2-2-2", "4-1-2-3", "4-1-4-1", "4-2-2-1-1") else 0
        scored.append(((exact_overlap, alias_overlap, is_declared, is_common), fm))

    scored.sort(key=lambda x: x[0], reverse=True)
    best_score, best_fm = scored[0]
    if declared_resolved is not None:
        dec_exact = next((sc[0] for sc, fm in scored if fm == declared_resolved), -1)
        if best_score[0] - dec_exact <= 1:
            return declared_resolved
    return best_fm


def _is_salary_suspect(players: Sequence[dict[str, Any]]) -> bool:
    """Detect hallucinated repeated salaries (e.g. all 33s) or impossible cap sums."""
    sals = [s for p in players if isinstance(p, dict) and (s := _parse_screenshot_int(p.get("salary"))) is not None]
    if len(sals) >= 6:
        top_count = Counter(sals).most_common(1)[0][1]
        if top_count >= max(6, int(len(sals) * 0.6)):
            return True
    if len(sals) >= 10 and sum(sals) > SALARY_CAP + 13:
        return True
    return False


def _load_candidate_team_tags(conn: sqlite3.Connection, spids: Sequence[int]) -> dict[int, tuple[set[str], str | None]]:
    uniq = sorted({int(sp) for sp in spids if sp is not None})
    if not uniq:
        return {}
    marks = ",".join("?" * len(uniq))
    out: dict[int, tuple[set[str], str | None]] = {}
    try:
        for sp, clubs_raw, nation in conn.execute(
            f"SELECT spid, clubs, nation FROM card_detail WHERE spid IN ({marks})",
            uniq,
        ):
            out[int(sp)] = (set(_parse_club_names(clubs_raw)), str(nation) if nation else None)
    except sqlite3.OperationalError:
        pass
    return out


def match_screenshot_player(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    *,
    live_cache: LiveCardCache | None = None,
    salary_suspect: bool = False,
    dominant_clubs: set[str] | None = None,
    dominant_nations: set[str] | None = None,
    allow_meta_spid: bool = True,
    ovr_offset: int = 4,
    tc_role_usage: dict[tuple[int, str], int] | None = None,
    tc_spid_usage: dict[int, int] | None = None,
    global_usage: dict[int, int] | None = None,
    usage_as_of: str | None = None,
    mode: str = "official",
) -> dict[str, Any]:
    """Resolve one screenshot-extracted player dict against local card DB (plus price, usage, Jamo fuzzy & meta_spid)."""
    raw_name = str(item.get("name") or "").strip()
    season_q = str(item.get("season") or "").strip()
    pos = str(item.get("pos") or "").strip().upper()
    ext_sal = _parse_screenshot_int(item.get("salary"))
    ext_grade = _parse_screenshot_int(item.get("grade"))
    ext_ovr = _parse_screenshot_int(item.get("ovr"))
    ext_bp = _parse_screenshot_price(item.get("price"))

    compact = re.sub(r"\s+", "", raw_name).lower()
    if not compact:
        return {"card": None, "ambiguous": False, "candidates": [], "confidence": "none"}

    def _query(pattern: str) -> list[tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None]]:
        try:
            raw = conn.execute(
                "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count"
                " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
                " WHERE REPLACE(LOWER(c.name), ' ', '') LIKE ?",
                (f"%{pattern}%",),
            ).fetchall()
        except sqlite3.OperationalError:
            return []
        return [(int(r[0]), str(r[1]), r[2], r[3], r[4], r[5], r[6], r[7]) for r in raw]

    jamo_dist_map: dict[str, int] = {}
    used_fuzzy = False
    rows = _query(compact)
    if not rows and " " in raw_name:
        last_tok = re.sub(r"\s+", "", raw_name.split()[-1]).lower()
        if len(last_tok) >= 2:
            rows = _query(last_tok)
    if not rows and len(compact) >= 2:
        try:
            names = [str(r[0]) for r in conn.execute("SELECT DISTINCT name FROM card WHERE name IS NOT NULL") if r[0]]
        except sqlite3.OperationalError:
            names = []
        matched_names: list[str] = []
        for nm in names:
            jdist = _jamo_match_score(raw_name, nm)
            if jdist is not None:
                matched_names.append(nm)
                jamo_dist_map[nm] = jdist
            elif any(_typo_close(compact, re.sub(r"\s+", "", w).lower()) for w in (nm, *nm.split())):
                matched_names.append(nm)
                jamo_dist_map[nm] = 2
        if matched_names:
            used_fuzzy = True
            marks = ",".join("?" * len(matched_names))
            try:
                raw = conn.execute(
                    "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count"
                    " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    f" WHERE c.name IN ({marks})",
                    matched_names,
                ).fetchall()
                rows = [(int(r[0]), str(r[1]), r[2], r[3], r[4], r[5], r[6], r[7]) for r in raw]
            except sqlite3.OperationalError:
                rows = []

    norm_q = _norm_season(season_q)
    want_exact = _expand_season_keys(season_q)
    want_alias = {_norm_season(x) for x in _SCREENSHOT_SEASON_ALIASES.get(norm_q, ())} | want_exact

    if allow_meta_spid:
        known_spids = {r[0] for r in rows}
        canonical_names = sorted({r[1] for r in rows})[:5]
        extra_meta: list[tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None]] = []
        try:
            if canonical_names:
                marks = ",".join("?" * len(canonical_names))
                mrows = conn.execute(
                    "SELECT sp.sp_id, sp.name, sp.sp_id / 1000000, ss.class_name"
                    " FROM meta_spid sp LEFT JOIN meta_season ss ON ss.season_id = sp.sp_id / 1000000"
                    f" WHERE sp.name IN ({marks})",
                    canonical_names,
                ).fetchall()
            else:
                search_pat = re.sub(r"\s+", "", _INITIAL_PREFIX_RE.sub("", raw_name)).lower() or compact
                mrows = conn.execute(
                    "SELECT sp.sp_id, sp.name, sp.sp_id / 1000000, ss.class_name"
                    " FROM meta_spid sp LEFT JOIN meta_season ss ON ss.season_id = sp.sp_id / 1000000"
                    " WHERE REPLACE(LOWER(sp.name), ' ', '') LIKE ? LIMIT 25",
                    (f"%{search_pat}%",),
                ).fetchall()
            for sp, nm, sid, cname in mrows:
                if int(sp) in known_spids:
                    continue
                short = (cname or "").partition(" (")[0].strip()
                extra_meta.append((int(sp), str(nm), int(sid) if sid is not None else None, short, cname, None, None, 0))
        except sqlite3.OperationalError:
            extra_meta = []
        rows.extend(extra_meta)

    if not rows:
        if live_cache is not None:
            for cand_season in ([_canonical_season_for_live(season_q), season_q] if season_q else [""]):
                sp = live_cache.find_best_spid(raw_name, cand_season)
                if sp is not None:
                    enr = enrich_cards(conn, [sp], live_cache=live_cache).get(sp)
                    if enr:
                        return {
                            "card": enr,
                            "ambiguous": False,
                            "candidates": [enr],
                            "confidence": "weak",
                            "name_tier": 1,
                            "season_tier": 0,
                            "sal_match": 0,
                            "tc_match": 0,
                            "price_tier": 0,
                            "base_ovr": enr.get("base_ovr"),
                        }
        return {"card": None, "ambiguous": False, "candidates": [], "confidence": "none"}

    all_spids = [r[0] for r in rows]
    team_tags = _load_candidate_team_tags(conn, all_spids)
    cand_prices = _load_candidate_prices(conn, all_spids, ext_grade or 8) if ext_bp else {}
    gl_map = global_usage if global_usage is not None else _load_global_usage(conn, all_spids, usage_as_of, mode)
    tc_r_map = tc_role_usage or {}
    tc_s_map = tc_spid_usage or {}
    est_boost = OVR_INCREASE_VALUE.get(max(1, min(13, ext_grade or 8)), 0) + ovr_offset
    dom_club_keys = {_club_tag_key(c) for c in (dominant_clubs or set()) if _club_tag_key(c)}
    dom_nations = dominant_nations or set()

    scored: list[tuple[tuple[Any, ...], dict[str, int], tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None]]] = []
    for r in rows:
        spid, nm, sid, scode, cname, sal, ovr, rcnt = r
        jdist = jamo_dist_map.get(nm) if used_fuzzy else (0 if _name_hit(raw_name, nm) else (_jamo_match_score(raw_name, nm) or 1))
        name_tier = 2 if (not used_fuzzy and _name_hit(raw_name, nm)) else (1 if not used_fuzzy else 0)
        jamo_pen = int(jdist) if jdist is not None else 3
        sal_match = 1 if (not salary_suspect and ext_sal is not None and sal == ext_sal) else 0
        sal_diff = abs((sal or 0) - ext_sal) if (ext_sal is not None and sal is not None) else 99
        sc_n = _norm_season(scode)
        cn_n = _norm_season((cname or "").partition(" (")[0])
        tags = {t for t in (sc_n, cn_n) if t}
        if want_exact and (want_exact & tags):
            season_tier = 2
        elif want_alias and ((want_alias & tags) or (norm_q and any(t.startswith(norm_q) or norm_q.startswith(t) for t in tags))):
            season_tier = 1
        else:
            season_tier = 0
        clubs, nation = team_tags.get(spid, (set(), None))
        club_keys = {_club_tag_key(c) for c in clubs if _club_tag_key(c)}
        tc_match = 1 if ((dom_club_keys and (club_keys & dom_club_keys)) or (dom_nations and nation in dom_nations)) else 0
        pr_info = cand_prices.get(spid)
        price_tier, price_fine = _price_match_score(ext_bp, pr_info[0], exact_grade=pr_info[1]) if (ext_bp and pr_info) else (0, 0.0)
        ovr_penalty = min(40, abs((ext_ovr - ovr) - est_boost)) if (ext_ovr is not None and ovr is not None) else 18
        ovr_bucket = 0 if ovr_penalty <= 4 else (1 if ovr_penalty <= 9 else 2)
        usage_bkt, tc_cnt = _usage_bucket(spid, pos, tc_r_map, tc_s_map, gl_map)

        if salary_suspect:
            score_key: tuple[Any, ...] = (
                tc_match,
                season_tier,
                price_tier,
                name_tier,
                -ovr_bucket,
                -jamo_pen,
                usage_bkt,
                round(price_fine, 2),
                -ovr_penalty,
                1 if (ext_sal is not None and sal == ext_sal) else 0,
                tc_cnt,
                int(rcnt or 0),
                int(ovr or 0),
                int(spid),
            )
        else:
            if sal_match == 1 and season_tier == 2:
                ev_tier = 6
            elif sal_match == 1 and season_tier == 1:
                ev_tier = 5
            elif sal is None and season_tier == 2:
                ev_tier = 4
            elif sal_match == 1 and season_tier == 0:
                ev_tier = 0 if price_tier == -1 else 3
            elif sal is not None and sal_match == 0 and season_tier == 2:
                ev_tier = 2
            elif season_tier == 1:
                ev_tier = 1
            else:
                ev_tier = 0
            score_key = (
                ev_tier,
                price_tier,
                tc_match,
                name_tier,
                -jamo_pen,
                -ovr_bucket,
                usage_bkt,
                round(price_fine, 2),
                -ovr_penalty,
                -sal_diff,
                tc_cnt,
                int(rcnt or 0),
                int(ovr or 0),
                int(spid),
            )
        meta = {
            "sal_match": sal_match,
            "season_tier": season_tier,
            "tc_match": tc_match,
            "price_tier": price_tier,
            "name_tier": name_tier,
        }
        scored.append((score_key, meta, r))

    scored.sort(key=lambda x: x[0], reverse=True)
    best_key, best_meta, best_row = scored[0]
    if salary_suspect:
        pool = scored[:6]
        ambiguous = len(scored) > 1 and (best_meta["season_tier"] < 2 or sum(1 for k, _, _ in scored if k[:3] == best_key[:3]) > 1)
    else:
        if best_meta["sal_match"] == 1:
            same_tier = [(k, m, r) for k, m, r in scored if m["sal_match"] == 1]
        elif best_meta["season_tier"] == 2 and best_row[5] is None:
            same_tier = [(k, m, r) for k, m, r in scored if m["season_tier"] == 2 and r[5] is None]
        else:
            same_tier = scored
        tied_top = [r for k, _, r in scored if k[:3] == best_key[:3]]
        ambiguous = len(same_tier) > 1 and (
            len(tied_top) > 1 or (best_meta["sal_match"] == 0 and best_meta["season_tier"] < 2 and best_meta["price_tier"] < 2)
        )
        pool = same_tier[:6]

    top_spids = [r[0] for _, _, r in pool]
    enriched = enrich_cards(conn, top_spids, live_cache=live_cache)
    best_card = enriched.get(best_row[0])
    candidates = [enriched[sp] for sp in top_spids if sp in enriched]

    strong = (
        best_meta["name_tier"] == 2
        and (
            best_meta["sal_match"] == 1
            or best_meta["season_tier"] >= 2
            or (best_meta["season_tier"] >= 1 and best_meta["price_tier"] >= 1)
        )
        and not ambiguous
    )
    return {
        "card": best_card,
        "ambiguous": ambiguous and len(candidates) > 1,
        "candidates": candidates,
        "confidence": "strong" if strong else "weak",
        "name_tier": best_meta["name_tier"],
        "season_tier": best_meta["season_tier"],
        "sal_match": best_meta["sal_match"],
        "tc_match": best_meta["tc_match"],
        "price_tier": best_meta["price_tier"],
        "base_ovr": best_row[6],
    }


def _rescue_with_club_pool(
    conn: sqlite3.Connection,
    club_rows: list[tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None, dict[str, int]]],
    item: dict[str, Any],
    *,
    salary_suspect: bool = False,
    live_cache: LiveCardCache | None = None,
    ovr_offset: int = 4,
    tc_role_usage: dict[tuple[int, str], int] | None = None,
    tc_spid_usage: dict[int, int] | None = None,
    global_usage: dict[int, int] | None = None,
) -> dict[str, Any] | None:
    """Rescue badly OCR'd, misread, or name-occluded cards using dominant club/nation + price/salary/season/OVR/usage."""
    if not club_rows:
        return None
    raw_name = str(item.get("name") or "").strip()
    season_q = str(item.get("season") or "").strip()
    pos = str(item.get("pos") or "").strip().upper()
    ext_sal = _parse_screenshot_int(item.get("salary"))
    ext_grade = _parse_screenshot_int(item.get("grade"))
    ext_ovr = _parse_screenshot_int(item.get("ovr"))
    ext_bp = _parse_screenshot_price(item.get("price"))
    est_boost = OVR_INCREASE_VALUE.get(max(1, min(13, ext_grade or 8)), 0) + ovr_offset

    cand_prices = _load_candidate_prices(conn, [r[0] for r in club_rows], ext_grade or 8) if ext_bp else {}
    tc_r_map = tc_role_usage or {}
    tc_s_map = tc_spid_usage or {}
    gl_map = global_usage or {}

    norm_q = _norm_season(season_q)
    want_exact = _expand_season_keys(season_q)
    want_alias = {_norm_season(x) for x in _SCREENSHOT_SEASON_ALIASES.get(norm_q, ())} | want_exact
    sim_pos = set(_SIMILAR_POSITIONS.get(pos, ())) | {pos, POSITION_ALIASES.get(pos, pos)}
    raw_first = raw_name[0] if raw_name else ""
    last_jamo = _to_jamo(raw_name.split()[-1])[:2] if raw_name else ""

    cands: list[tuple[tuple[Any, ...], dict[str, int], tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None]]] = []
    for spid, nm, sid, scode, cname, sal, ovr, rcnt, pos_map in club_rows:
        row_t = (spid, nm, sid, scode, cname, sal, ovr, rcnt)
        sal_match = 1 if (not salary_suspect and ext_sal is not None and sal == ext_sal) else 0
        sal_diff = abs((sal or 0) - ext_sal) if (ext_sal is not None and sal is not None) else 99
        sc_n = _norm_season(scode)
        cn_n = _norm_season((cname or "").partition(" (")[0])
        tags = {t for t in (sc_n, cn_n) if t}
        if want_exact and (want_exact & tags):
            season_tier = 2
        elif want_alias and ((want_alias & tags) or (norm_q and any(t.startswith(norm_q) or norm_q.startswith(t) for t in tags))):
            season_tier = 1
        else:
            season_tier = 0
        if pos == "GK":
            pos_hit = 1 if ("GK" in pos_map or pos_map == {}) else 0
        else:
            pos_hit = 1 if (pos and (set(pos_map.keys()) & sim_pos)) else 0
        pr_info = cand_prices.get(spid)
        price_tier, price_fine = _price_match_score(ext_bp, pr_info[0], exact_grade=pr_info[1]) if (ext_bp and pr_info) else (0, 0.0)
        ovr_pen = min(40, abs((ext_ovr - ovr) - est_boost)) if (ext_ovr is not None and ovr is not None) else 20
        usage_bkt, tc_cnt = _usage_bucket(spid, pos, tc_r_map, tc_s_map, gl_map)

        if raw_name:
            jdist = _jamo_match_score(raw_name, nm, loose=True)
            surname_hit = 1 if (last_jamo and last_jamo in _to_jamo(nm)) else 0
            strong_prefix_match = (
                bool(raw_first)
                and bool(nm)
                and raw_first == nm[0]
                and pos_hit == 1
                and (sal_match == 1 or season_tier >= 1 or price_tier >= 2)
                and (ext_ovr is None or ovr_pen <= 10)
            )
            if (
                jdist is None
                and not (surname_hit and (sal_match or season_tier >= 1 or price_tier >= 2) and pos_hit)
                and not strong_prefix_match
            ):
                continue
            j_pen = int(jdist) if jdist is not None else (3 if strong_prefix_match else 4)
            key: tuple[Any, ...] = (
                sal_match,
                season_tier,
                price_tier,
                1 if jdist is not None else 0,
                pos_hit,
                usage_bkt,
                -j_pen,
                round(price_fine, 2),
                -ovr_pen,
                -sal_diff,
                tc_cnt,
                int(rcnt or 0),
                int(ovr or 0),
                spid,
            )
        else:
            if not pos_hit or (ext_sal is None and ext_ovr is None and ext_bp is None):
                continue
            if not salary_suspect and ext_sal is not None and sal_diff > 2 and price_tier < 2:
                continue
            if ext_ovr is not None and ovr_pen > 10:
                continue
            key = (
                sal_match,
                season_tier,
                price_tier,
                pos_hit,
                usage_bkt,
                round(price_fine, 2),
                -ovr_pen,
                -sal_diff,
                tc_cnt,
                int(rcnt or 0),
                int(ovr or 0),
                spid,
            )
        meta = {"sal_match": sal_match, "season_tier": season_tier, "price_tier": price_tier}
        cands.append((key, meta, row_t))

    if not cands:
        return None
    cands.sort(key=lambda x: x[0], reverse=True)
    top_spids = [r[0] for _, _, r in cands[:6]]
    enriched = enrich_cards(conn, top_spids, live_cache=live_cache)
    cards = [enriched[sp] for sp in top_spids if sp in enriched]
    if not cards:
        return None
    best_meta = cands[0][1]
    return {
        "card": cards[0],
        "ambiguous": len(cards) > 1,
        "candidates": cards,
        "confidence": "rescued",
        "name_tier": 0,
        "season_tier": best_meta["season_tier"],
        "sal_match": best_meta["sal_match"],
        "tc_match": 1,
        "price_tier": best_meta["price_tier"],
        "base_ovr": cands[0][2][6],
    }


def _screenshot_card_from_live_hit(live_card: dict[str, Any], live_spids: dict[int, dict[str, Any]]) -> dict[str, Any] | None:
    sp = live_card.get("sp_id")
    return live_spids.get(int(sp)) if sp is not None else None


def _build_custom_screenshot_slots(
    conn: sqlite3.Connection,
    raw_players: Sequence[dict[str, Any]],
    pass1_results: Sequence[dict[str, Any]],
    inferred_fm: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str], int, str]:
    """Place extracted players onto custom pitch coordinates mirroring the screenshot layout."""
    _, templates = formation_slots(inferred_fm, strict=False)
    items: list[dict[str, Any]] = []
    unmatched: list[str] = []

    for item, match_res in zip(raw_players, pass1_results):
        name = str(item.get("name") or "").strip()
        pos = str(item.get("pos") or "").strip().upper()
        card_info = match_res.get("card")
        if not card_info:
            if name:
                unmatched.append(name)
            continue
        role = pos if pos in _PITCH_ZONE_BOUNDS else str(card_info.get("main_position") or "ST").upper()
        if role not in _PITCH_ZONE_BOUNDS:
            role = "ST"
        ix = _parse_screenshot_coord(item.get("x"))
        iy = _parse_screenshot_coord(item.get("y"))
        items.append({
            "item": item,
            "match_res": match_res,
            "card_info": card_info,
            "role": role,
            "raw_x": ix,
            "raw_y": (100.0 - iy) if iy is not None else None,
        })

    # Compute gentle outfield axis normalization when coordinates span the pitch.
    outfield_x = [it["raw_x"] for it in items if it["role"] != "GK" and it["raw_x"] is not None]
    outfield_y = [it["raw_y"] for it in items if it["role"] != "GK" and it["raw_y"] is not None]
    span_x = (max(outfield_x) - min(outfield_x)) if len(outfield_x) >= 2 else 0.0
    span_y = (max(outfield_y) - min(outfield_y)) if len(outfield_y) >= 2 else 0.0
    min_x = min(outfield_x) if outfield_x else 0.0
    min_y = min(outfield_y) if outfield_y else 0.0

    for it in items:
        role = it["role"]
        if role == "GK":
            it["nx"], it["ny"] = 50.0, -15.0
            continue
        x0, x1, y0, y1 = _PITCH_ZONE_BOUNDS.get(role, (25.0, 75.0, 40.0, 60.0))
        cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
        if it["raw_x"] is not None:
            if span_x >= 25.0:
                nx = 10.0 + ((it["raw_x"] - min_x) / span_x) * 80.0
            else:
                nx = it["raw_x"]
            nx = max(max(4.0, x0 - 10.0), min(min(96.0, x1 + 10.0), nx))
        else:
            nx = 10.0 if role in _LEFT_WIDE_ROLES else (90.0 if role in _RIGHT_WIDE_ROLES else cx)
        if it["raw_y"] is not None:
            if span_y >= 25.0:
                ny = 10.0 + ((it["raw_y"] - min_y) / span_y) * 85.0
            else:
                ny = it["raw_y"]
            ny = max(max(0.0, y0 - 10.0), min(min(100.0, y1 + 10.0), ny))
        else:
            ny = cy
        it["nx"], it["ny"] = nx, ny

    # Split duplicate generic center roles (e.g. two CB -> LCB / RCB) sorted left-to-right.
    role_groups: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        role_groups.setdefault(it["role"], []).append(it)
    for role, pair in _DUPLICATE_ROLE_SPLIT.items():
        group = role_groups.get(role) or []
        if len(group) == 2:
            group.sort(key=lambda e: e["nx"])
            existing_roles = {it["role"] for it in items}
            if pair[0] not in existing_roles:
                group[0]["role"] = pair[0]
            if pair[1] not in existing_roles:
                group[1]["role"] = pair[1]

    # Build slot records (limit 11; GK prioritized first).
    gk_items = [it for it in items if it["role"] == "GK"]
    out_items = [it for it in items if it["role"] != "GK"]
    if len(gk_items) > 1:
        gk_items.sort(key=lambda it: it["match_res"].get("sal_match", 0) + it["match_res"].get("season_tier", 0), reverse=True)
        out_items.extend(gk_items[1:])
        gk_items = gk_items[:1]
    selected = (gk_items + out_items)[:11]

    # De-overlap outfield positions gently while keeping relative ordering intact.
    out_sel = [it for it in selected if it["role"] != "GK"]
    for _ in range(4):
        for i in range(len(out_sel)):
            for j in range(i + 1, len(out_sel)):
                a, b = out_sel[i], out_sel[j]
                dx = b["nx"] - a["nx"]
                dy = b["ny"] - a["ny"]
                if abs(dx) < 12.0 and abs(dy) < 13.0:
                    if abs(dx) / 12.0 >= abs(dy) / 13.0:
                        push = (12.0 - abs(dx)) * 0.52
                        sign = 1.0 if dx >= 0 else -1.0
                        a["nx"] = max(4.0, min(96.0, a["nx"] - sign * push))
                        b["nx"] = max(4.0, min(96.0, b["nx"] + sign * push))
                    else:
                        push = (13.0 - abs(dy)) * 0.52
                        sign = 1.0 if dy >= 0 else -1.0
                        a["ny"] = max(0.0, min(100.0, a["ny"] - sign * push))
                        b["ny"] = max(0.0, min(100.0, b["ny"] + sign * push))

    # Fill missing empty slots up to 11 from unused template roles.
    used_roles = {it["role"] for it in selected}
    empty_entries: list[dict[str, Any]] = []
    if not gk_items:
        empty_entries.append({"role": "GK", "nx": 50.0, "ny": -15.0, "item": None})
        used_roles.add("GK")
    for tpl in templates:
        if len(selected) + len(empty_entries) >= 11:
            break
        r_name = str(tpl["slot"]).upper()
        if r_name not in used_roles:
            empty_entries.append({"role": r_name, "nx": float(tpl["x"]), "ny": float(tpl["y"]), "item": None})
            used_roles.add(r_name)
    for tpl in templates:
        if len(selected) + len(empty_entries) >= 11:
            break
        empty_entries.append({"role": str(tpl["slot"]).upper(), "nx": float(tpl["x"]), "ny": float(tpl["y"]), "item": None})

    combined = selected + empty_entries
    combined.sort(key=lambda e: (0 if e["role"] == "GK" else 1, round(e["ny"], 1), round(e["nx"], 1)))
    combined = combined[:11]

    slots: list[dict[str, Any]] = []
    ambiguous: list[dict[str, Any]] = []
    matched_count = 0
    for idx, entry in enumerate(combined):
        role_u = entry["role"]
        code = POSITION_CODE.get(role_u.lower(), 25)
        nx = round(float(entry["nx"]), 1)
        ny = round(float(entry["ny"]), 1)
        if entry["item"] is None:
            slots.append({"index": idx, "slot": role_u, "code": code, "x": nx, "y": ny, "player": None})
            continue
        item = entry["item"]
        match_res = entry["match_res"]
        card_info = entry["card_info"]
        ext_grade = _parse_screenshot_int(item.get("grade"))
        grade = max(1, min(13, ext_grade)) if ext_grade is not None else _pick_default_grade(card_info)
        mat = materialize_card(card_info, grade=grade, slot_pos=role_u, code=code)
        slots.append({"index": idx, "slot": role_u, "code": code, "x": nx, "y": ny, "player": mat})
        matched_count += 1
        if match_res.get("ambiguous"):
            cands = []
            for c in (match_res.get("candidates") or [])[:4]:
                c_mat = materialize_card(c, grade=grade, slot_pos=role_u, code=code)
                cands.append({
                    "sp_id": c_mat["sp_id"],
                    "name": c_mat["name"],
                    "season": c_mat.get("season") or "",
                    "season_img": c_mat.get("season_img"),
                    "salary": c_mat.get("salary"),
                    "ovr": c_mat.get("ovr"),
                    "grade": grade,
                    "price": c_mat.get("price"),
                    "price_text": c_mat.get("price"),
                    "player": c_mat,
                })
            if len(cands) > 1:
                ambiguous.append({
                    "slot_index": idx,
                    "slot": role_u,
                    "chosen_spid": mat["sp_id"],
                    "extracted": {
                        "name": str(item.get("name") or "").strip() or "(가려진 선수)",
                        "season": item.get("season"),
                        "salary": item.get("salary"),
                    },
                    "candidates": cands,
                })

    final_fm = compute_formation_from_slots(slots, inferred_fm)
    return slots, ambiguous, unmatched, matched_count, final_fm


def _score_live_screenshot_candidate(
    card_info: dict[str, Any],
    item: dict[str, Any],
    *,
    conn: sqlite3.Connection,
    dom_club_keys: set[str],
    dom_nations: set[str],
    ovr_offset: int,
    salary_suspect: bool,
) -> tuple[Any, ...]:
    ext_sal = _parse_screenshot_int(item.get("salary"))
    ext_grade = _parse_screenshot_int(item.get("grade")) or 8
    ext_ovr = _parse_screenshot_int(item.get("ovr"))
    ext_bp = _parse_screenshot_price(item.get("price"))
    season_q = str(item.get("season") or "").strip()
    norm_q = _norm_season(season_q)
    want_exact = _expand_season_keys(season_q)
    want_alias = {_norm_season(x) for x in _SCREENSHOT_SEASON_ALIASES.get(norm_q, ())} | want_exact

    sal = card_info.get("salary")
    sal_match = 1 if (not salary_suspect and ext_sal is not None and sal == ext_sal) else 0
    tags = {_norm_season(card_info.get("season")), _norm_season(card_info.get("season_full"))}
    tags.discard("")
    if want_exact and (want_exact & tags):
        season_tier = 2
    elif want_alias and (want_alias & tags):
        season_tier = 1
    else:
        season_tier = 0
    pr_map = card_info.get("prices") or {}
    cand_bp = pr_map.get(str(ext_grade))
    price_tier, price_fine = _price_match_score(ext_bp, cand_bp, exact_grade=True) if (ext_bp and cand_bp) else (0, 0.0)
    club_keys = {_club_tag_key(c) for c in (card_info.get("clubs") or ()) if _club_tag_key(c)}
    tc_match = 1 if ((dom_club_keys and (club_keys & dom_club_keys)) or (dom_nations and card_info.get("nation") in dom_nations)) else 0
    base_ovr = card_info.get("base_ovr")
    est_boost = OVR_INCREASE_VALUE.get(max(1, min(13, ext_grade)), 0) + ovr_offset
    ovr_pen = min(40, abs((ext_ovr - base_ovr) - est_boost)) if (ext_ovr is not None and base_ovr is not None) else 18
    return (sal_match, season_tier, price_tier, tc_match, round(price_fine, 2), -ovr_pen, int(card_info.get("sp_id") or 0))


def _resolve_duplicate_pids(pass1_results: list[dict[str, Any]]) -> None:
    """Resolve duplicate PID matches by bumping the lower-confidence slot to its next unused-PID candidate."""
    conf_rank = {"strong": 3, "live": 2, "weak": 1, "rescued": 0}
    order = sorted(
        range(len(pass1_results)),
        key=lambda i: (
            conf_rank.get(str(pass1_results[i].get("confidence") or ""), 0),
            int(pass1_results[i].get("sal_match") or 0)
            + int(pass1_results[i].get("season_tier") or 0)
            + max(0, int(pass1_results[i].get("price_tier") or 0))
            + int(pass1_results[i].get("tc_match") or 0),
            -i,
        ),
        reverse=True,
    )
    used_pids: set[int] = set()
    for i in order:
        res = pass1_results[i]
        card = res.get("card")
        if not card or card.get("pid") is None:
            continue
        pid = int(card["pid"])
        if pid not in used_pids:
            used_pids.add(pid)
            continue
        alt = next(
            (c for c in (res.get("candidates") or []) if c.get("pid") is not None and int(c["pid"]) not in used_pids),
            None,
        )
        if alt is not None:
            res["card"] = alt
            res["ambiguous"] = True
            used_pids.add(int(alt["pid"]))


def build_squad_from_screenshot(
    conn: sqlite3.Connection,
    parsed: dict[str, Any],
    *,
    mode: str = "official",
    live_cache: LiveCardCache | None = None,
    allow_live: bool = False,
    db_lock: Any = None,
    preserve_layout: bool = False,
) -> dict[str, Any]:
    """Assemble a full normalized SquadMakerState from vision JSON with price/usage/OVR/layout recovery."""
    clean_mode = "manager" if mode == "manager" else "official"
    raw_players = [p for p in (parsed.get("players") if isinstance(parsed.get("players"), list) else [])[:11] if isinstance(p, dict)]
    salary_suspect = _is_salary_suspect(raw_players)
    fm = infer_formation_from_positions([p.get("pos") for p in raw_players], parsed.get("formation"))
    _, templates = formation_slots(fm, strict=False)
    explicit_tc = _normalize_club_tag(str(parsed.get("team_color") or "").replace("팀컬러", "").strip())

    # Pass 1: initial DB lookup per slot under db_lock
    pass1_results: list[dict[str, Any]] = []
    dominant_clubs: set[str] = set()
    dominant_nations: set[str] = set()
    squad_ovr_offset = 4
    with (db_lock or nullcontext()):
        usage_as_of: str | None = None
        try:
            as_of_row = conn.execute("SELECT MAX(data_as_of) FROM usage_stats").fetchone()
            usage_as_of = str(as_of_row[0]) if as_of_row and as_of_row[0] else None
        except sqlite3.OperationalError:
            usage_as_of = None

        for item in raw_players:
            res = match_screenshot_player(
                conn,
                item,
                live_cache=live_cache,
                salary_suspect=salary_suspect,
                usage_as_of=usage_as_of,
                mode=clean_mode,
            )
            pass1_results.append(res)

        club_counts: Counter[str] = Counter()
        nation_counts: Counter[str] = Counter()
        offsets: list[int] = []
        for item, res in zip(raw_players, pass1_results):
            c = res.get("card")
            if c and str(item.get("name") or "").strip() and (res.get("name_tier", 0) >= 1 or not res.get("ambiguous")):
                for cl in c.get("clubs") or ():
                    club_counts[_normalize_club_tag(cl)] += 1
                if c.get("nation"):
                    nation_counts[c["nation"]] += 1
            ext_ovr = _parse_screenshot_int(item.get("ovr"))
            ext_grade = _parse_screenshot_int(item.get("grade"))
            base_ovr = res.get("base_ovr")
            if (
                ext_ovr is not None
                and ext_grade is not None
                and 1 <= ext_grade <= 13
                and base_ovr is not None
                and res.get("name_tier", 0) >= 1
                and (res.get("sal_match", 0) == 1 or res.get("season_tier", 0) == 2)
            ):
                offsets.append(ext_ovr - int(base_ovr) - OVR_INCREASE_VALUE[ext_grade])

        if len(offsets) >= 3:
            squad_ovr_offset = max(-2, min(16, int(round(statistics.median(offsets)))))

        if explicit_tc:
            club_counts[explicit_tc] += 2
            nation_counts[explicit_tc] += 2

        dominant_clubs = {c for c, cnt in club_counts.most_common(3) if cnt >= 3 and c}
        dominant_nations = {n for n, cnt in nation_counts.most_common(3) if cnt >= 4 and n}
        if explicit_tc and not dominant_clubs and not dominant_nations:
            dominant_clubs.add(explicit_tc)

        # Pass 2: team-color rescue using ALL dominant clubs/nations, wide-limit + GK pool, usage priors & dynamic OVR offset
        if dominant_clubs or dominant_nations:
            tc_role_usage, tc_spid_usage, usage_as_of = _load_usage_priors(
                conn, [*dominant_clubs, *dominant_nations], clean_mode
            )
            club_pool_map: dict[int, tuple[int, str, int | None, str | None, str | None, int | None, int | None, int | None, dict[str, int]]] = {}

            def _add_pool_rows(sql: str, params: tuple[Any, ...]) -> None:
                try:
                    for r in conn.execute(sql, params).fetchall():
                        sp_i = int(r[0])
                        if sp_i not in club_pool_map:
                            club_pool_map[sp_i] = (
                                sp_i, str(r[1]), r[2], r[3], r[4], r[5], r[6], r[7], _parse_positions(r[8])
                            )
                except sqlite3.OperationalError:
                    pass

            for club_nm in sorted(dominant_clubs, key=lambda c: club_counts[c], reverse=True):
                _add_pool_rows(
                    "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count, cd.positions"
                    " FROM card c JOIN card_detail cd ON cd.spid = c.spid LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE cd.clubs LIKE ? ORDER BY COALESCE(c.ovr, 0) DESC LIMIT 600",
                    (f"%{club_nm}%",),
                )
                _add_pool_rows(
                    "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count, cd.positions"
                    " FROM card c JOIN card_detail cd ON cd.spid = c.spid LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE cd.clubs LIKE ? AND c.main_position = 'GK' ORDER BY COALESCE(c.ovr, 0) DESC LIMIT 60",
                    (f"%{club_nm}%",),
                )
            for nat_nm in sorted(dominant_nations, key=lambda n: nation_counts[n], reverse=True):
                _add_pool_rows(
                    "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count, cd.positions"
                    " FROM card c JOIN card_detail cd ON cd.spid = c.spid LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE cd.nation = ? ORDER BY COALESCE(c.ovr, 0) DESC LIMIT 400",
                    (nat_nm,),
                )
                _add_pool_rows(
                    "SELECT c.spid, c.name, c.season_id, c.season_code, s.class_name, c.salary, c.ovr, c.rating_count, cd.positions"
                    " FROM card c JOIN card_detail cd ON cd.spid = c.spid LEFT JOIN meta_season s ON s.season_id = c.season_id"
                    " WHERE cd.nation = ? AND c.main_position = 'GK' ORDER BY COALESCE(c.ovr, 0) DESC LIMIT 50",
                    (nat_nm,),
                )
            club_pool = list(club_pool_map.values())
            pool_global_usage = _load_global_usage(conn, list(club_pool_map.keys()), usage_as_of, clean_mode)

            for idx, (item, prev_res) in enumerate(zip(raw_players, pass1_results)):
                zero_corrob = (
                    prev_res.get("tc_match", 0) == 0
                    and prev_res.get("season_tier", 0) == 0
                    and prev_res.get("sal_match", 0) == 0
                )
                bad_price_off_tc = prev_res.get("tc_match", 0) == 0 and prev_res.get("price_tier", 0) < 0
                if prev_res.get("confidence") == "strong" and squad_ovr_offset == 4 and not zero_corrob and not bad_price_off_tc:
                    continue
                has_name = bool(str(item.get("name") or "").strip())
                if has_name:
                    re_res = match_screenshot_player(
                        conn,
                        item,
                        live_cache=live_cache,
                        salary_suspect=salary_suspect,
                        dominant_clubs=dominant_clubs,
                        dominant_nations=dominant_nations,
                        ovr_offset=squad_ovr_offset,
                        tc_role_usage=tc_role_usage,
                        tc_spid_usage=tc_spid_usage,
                        usage_as_of=usage_as_of,
                        mode=clean_mode,
                    )
                    prev_card = prev_res.get("card")
                    if prev_card is None or salary_suspect or prev_res.get("ambiguous") or zero_corrob or bad_price_off_tc or squad_ovr_offset != 4:
                        if re_res.get("card") is not None:
                            pass1_results[idx] = re_res
                    cur = pass1_results[idx]
                    cur_zero_corrob = cur.get("tc_match", 0) == 0 and cur.get("season_tier", 0) == 0 and cur.get("sal_match", 0) == 0
                    cur_bad_price = cur.get("tc_match", 0) == 0 and cur.get("price_tier", 0) < 0
                    if cur.get("card") is None or (cur.get("name_tier", 0) == 0 and cur.get("season_tier", 0) == 0) or cur_zero_corrob or cur_bad_price:
                        rescued = _rescue_with_club_pool(
                            conn,
                            club_pool,
                            item,
                            salary_suspect=salary_suspect,
                            live_cache=live_cache,
                            ovr_offset=squad_ovr_offset,
                            tc_role_usage=tc_role_usage,
                            tc_spid_usage=tc_spid_usage,
                            global_usage=pool_global_usage,
                        )
                        if rescued and rescued.get("card"):
                            resc_strong = (
                                rescued.get("sal_match", 0) == 1
                                or rescued.get("season_tier", 0) >= 1
                                or rescued.get("price_tier", 0) >= 1
                            )
                            if cur.get("card") is None or resc_strong:
                                pass1_results[idx] = rescued
                elif club_pool:
                    rescued = _rescue_with_club_pool(
                        conn,
                        club_pool,
                        item,
                        salary_suspect=salary_suspect,
                        live_cache=live_cache,
                        ovr_offset=squad_ovr_offset,
                        tc_role_usage=tc_role_usage,
                        tc_spid_usage=tc_spid_usage,
                        global_usage=pool_global_usage,
                    )
                    if rescued and rescued.get("card"):
                        pass1_results[idx] = rescued

    # Pass 3 (optional): live datacenter lookup OUTSIDE db_lock for unmatched/missing-salary slots
    dom_club_keys = {_club_tag_key(c) for c in dominant_clubs if _club_tag_key(c)}
    if allow_live:
        live_left = 3
        for idx, (item, prev_res) in enumerate(zip(raw_players, pass1_results)):
            if live_left <= 0:
                break
            raw_name = str(item.get("name") or "").strip()
            season_q = str(item.get("season") or "").strip()
            needs_live = prev_res.get("card") is None or (
                prev_res.get("season_tier", 0) == 0 and bool(season_q) and not salary_suspect and prev_res.get("sal_match", 0) == 0
            )
            if not raw_name or not needs_live:
                continue
            live_left -= 1
            search_q = raw_name.split()[-1] if " " in raw_name else raw_name
            canon_sea = _canonical_season_for_live(season_q) if season_q else ""
            try:
                hits = search_datacenter_live(
                    conn, q=search_q, season=canon_sea, limit=6, db_lock=db_lock, live_cache=live_cache
                )
                if not hits and canon_sea:
                    hits = search_datacenter_live(conn, q=search_q, season="", limit=6, db_lock=db_lock, live_cache=live_cache)
            except Exception as exc:
                log.debug("screenshot live card fallback failed (%s): %s", raw_name, exc)
                hits = []
            if hits:
                spids = [int(h["sp_id"]) for h in hits if h.get("sp_id") is not None]
                with (db_lock or nullcontext()):
                    enr_map = enrich_cards(conn, spids, live_cache=live_cache)
                if enr_map:
                    ranked_spids = sorted(
                        enr_map.keys(),
                        key=lambda sp: _score_live_screenshot_candidate(
                            enr_map[sp],
                            item,
                            conn=conn,
                            dom_club_keys=dom_club_keys,
                            dom_nations=dominant_nations,
                            ovr_offset=squad_ovr_offset,
                            salary_suspect=salary_suspect,
                        ),
                        reverse=True,
                    )
                    best_hit = enr_map[ranked_spids[0]]
                    ext_sal = _parse_screenshot_int(item.get("salary"))
                    pass1_results[idx] = {
                        "card": best_hit,
                        "ambiguous": len(ranked_spids) > 1,
                        "candidates": [enr_map[sp] for sp in ranked_spids[:4]],
                        "confidence": "live",
                        "name_tier": 1,
                        "season_tier": 1,
                        "sal_match": 1 if (ext_sal is not None and best_hit.get("salary") == ext_sal) else 0,
                        "tc_match": 1 if (dom_club_keys and ({_club_tag_key(c) for c in best_hit.get("clubs") or ()} & dom_club_keys)) else 0,
                        "price_tier": 0,
                        "base_ovr": best_hit.get("base_ovr"),
                    }

        # Populate live details (salary/OVR/price) for up to 4 matched meta_spid-only cards missing salary.
        fill_left = 4
        for idx, res in enumerate(pass1_results):
            if fill_left <= 0:
                break
            c = res.get("card")
            if c and c.get("salary") is None and c.get("sp_id") is not None:
                fill_left -= 1
                try:
                    with (db_lock or nullcontext()):
                        enr = enrich_cards(conn, [int(c["sp_id"])], live_cache=live_cache).get(int(c["sp_id"]))
                    if enr:
                        res["card"] = enr
                except Exception:
                    pass

    # Global total_salary constraint: if 10 known salaries + 1 ambiguous slot exist, deduce exact salary.
    ext_total_sal = _parse_screenshot_total_salary(parsed.get("total_salary"))
    if ext_total_sal is not None and len(pass1_results) == 11:
        amb_idxs = [i for i, r in enumerate(pass1_results) if r.get("ambiguous") and len(r.get("candidates") or []) > 1]
        if len(amb_idxs) == 1:
            t_idx = amb_idxs[0]
            other_sals = [
                pass1_results[i]["card"].get("salary")
                for i in range(11)
                if i != t_idx and pass1_results[i].get("card")
            ]
            if len(other_sals) == 10 and all(s is not None for s in other_sals):
                needed = ext_total_sal - sum(int(s) for s in other_sals if s is not None)
                if 5 <= needed <= 40:
                    matching_cands = [c for c in pass1_results[t_idx]["candidates"] if c.get("salary") == needed]
                    if matching_cands:
                        pass1_results[t_idx]["card"] = matching_cands[0]
                        pass1_results[t_idx]["sal_match"] = 1
                        if len(matching_cands) == 1:
                            pass1_results[t_idx]["ambiguous"] = False
                            pass1_results[t_idx]["confidence"] = "strong"

    # Resolve duplicate PIDs without wiping slots.
    _resolve_duplicate_pids(pass1_results)

    # Decide custom layout (Squad Maker) vs canonical SLOTS template.
    outfield_with_coords = sum(
        1
        for p in raw_players
        if str(p.get("pos") or "").strip().upper() != "GK"
        and _parse_screenshot_coord(p.get("x")) is not None
        and _parse_screenshot_coord(p.get("y")) is not None
    )
    extracted_roles = [str(p.get("pos") or "").strip().upper() for p in raw_players if str(p.get("pos") or "").strip().upper() in _PITCH_ZONE_BOUNDS]
    template_roles = [str(t["slot"]).upper() for t in templates]
    use_custom_layout = preserve_layout and (
        outfield_with_coords >= 5
        or (len(extracted_roles) >= 8 and Counter(extracted_roles) != Counter(template_roles))
    )

    with (db_lock or nullcontext()):
        if use_custom_layout:
            slots, ambiguous, unmatched, matched_count, fm = _build_custom_screenshot_slots(
                conn, raw_players, pass1_results, fm
            )
        else:
            slots = [{**tpl, "player": None} for tpl in templates]
            used_indices: set[int] = set()
            matched_count = 0
            ambiguous = []
            unmatched = []

            # Place GK-roled items first so outfield players can never steal GK.
            ordered_pairs = sorted(
                enumerate(zip(raw_players, pass1_results)),
                key=lambda pair: (0 if str(pair[1][0].get("pos") or "").strip().upper() == "GK" else 1, pair[0]),
            )
            for _, (item, match_res) in ordered_pairs:
                name = str(item.get("name") or "").strip()
                pos = str(item.get("pos") or "").strip().upper()
                card_info = match_res.get("card")
                if not card_info:
                    if name:
                        unmatched.append(name)
                    continue

                role = pos or str(card_info.get("main_position") or "")
                target_idx = _pick_partial_slot(slots, role, used_indices)
                if target_idx is None:
                    continue

                ext_grade = _parse_screenshot_int(item.get("grade"))
                grade = max(1, min(13, ext_grade)) if ext_grade is not None else _pick_default_grade(card_info)
                tpl = slots[target_idx]
                mat = materialize_card(card_info, grade=grade, slot_pos=tpl["slot"], code=tpl["code"])
                slots[target_idx]["player"] = mat
                used_indices.add(target_idx)
                matched_count += 1

                if match_res.get("ambiguous"):
                    cands = []
                    for c in (match_res.get("candidates") or [])[:4]:
                        c_mat = materialize_card(c, grade=grade, slot_pos=tpl["slot"], code=tpl["code"])
                        cands.append({
                            "sp_id": c_mat["sp_id"],
                            "name": c_mat["name"],
                            "season": c_mat.get("season") or "",
                            "season_img": c_mat.get("season_img"),
                            "salary": c_mat.get("salary"),
                            "ovr": c_mat.get("ovr"),
                            "grade": grade,
                            "price": c_mat.get("price"),
                            "price_text": c_mat.get("price"),
                            "player": c_mat,
                        })
                    if len(cands) > 1:
                        ambiguous.append({
                            "slot_index": target_idx,
                            "slot": tpl["slot"],
                            "chosen_spid": mat["sp_id"],
                            "extracted": {"name": name or "(가려진 선수)", "season": item.get("season"), "salary": item.get("salary")},
                            "candidates": cands,
                        })

        subs = [{"index": i, "player": None} for i in range(BENCH_COUNT)]
        final_state = _finalize_state(
            conn,
            title="스크린샷 스쿼드",
            formation=fm,
            mode=clean_mode,
            adap=DEFAULT_ADAP,
            selected_aff=None,
            selected_rel=None,
            team_tactics=dict(DEFAULT_TEAM_TACTICS),
            slots=slots,
            subs=subs,
        )
    return {
        "squad_state": final_state,
        "formation": final_state["formation"],
        "matched_count": matched_count,
        "total_extracted": len([p for p in raw_players if str(p.get("name") or "").strip() or p.get("pos")]),
        "ambiguous": ambiguous,
        "unmatched": unmatched,
        "salary_suspect": salary_suspect,
        "inferred_formation": fm,
    }
