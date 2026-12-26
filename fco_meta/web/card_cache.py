"""Persistent SQLite sidecar cache for live Nexon Datacenter cards, prices, and 34-stat details."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections import OrderedDict
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..analytics.training import OVR_INCREASE_VALUE, POSITION_ALIASES, position_ovrs
from ..chatbot.tools import NEW_TRAITS
from ..market.models import Card, CardDetail

LINE_POSITIONS: dict[str, tuple[str, ...]] = {
    "FW": ("ST", "LS", "RS", "CF", "LF", "RF", "LW", "RW"),
    "MF": ("CAM", "LAM", "RAM", "CM", "LCM", "RCM", "LM", "RM", "CDM", "LDM", "RDM"),
    "DF": ("CB", "LCB", "RCB", "SW", "LB", "RB", "LWB", "RWB"),
    "GK": ("GK",),
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS card (
    spid          INTEGER PRIMARY KEY,
    pid           INTEGER NOT NULL,
    season_id     INTEGER NOT NULL,
    season_code   TEXT,
    name          TEXT NOT NULL,
    main_position TEXT,
    ovr           INTEGER,
    salary        INTEGER,
    rating        REAL,
    rating_count  INTEGER,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS card_price (
    spid       INTEGER NOT NULL,
    grade      INTEGER NOT NULL,
    price      INTEGER,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (spid, grade)
);

CREATE TABLE IF NOT EXISTS card_detail (
    spid        INTEGER PRIMARY KEY,
    grade       INTEGER NOT NULL,
    positions   TEXT NOT NULL,
    birth       TEXT,
    height      INTEGER,
    weight      INTEGER,
    body_type   TEXT,
    skill_moves INTEGER,
    left_foot   INTEGER,
    right_foot  INTEGER,
    reputation  TEXT,
    traits      TEXT NOT NULL,
    summary     TEXT NOT NULL,
    stats       TEXT NOT NULL,
    clubs       TEXT NOT NULL,
    fetched_at  TEXT NOT NULL,
    nation      TEXT
);

CREATE INDEX IF NOT EXISTS idx_cache_card_pid ON card(pid);
CREATE INDEX IF NOT EXISTS idx_cache_card_name ON card(LOWER(name));
"""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_club_history(raw: str | None) -> list[dict[str, str]]:
    """`clubs` JSON → [{club, years, loan}] in source order (newest first), for the 클럽 경력 tab."""
    try:
        items = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return []
    return [
        {"club": str(it.get("club") or "").strip(), "years": str(it.get("years") or "").strip(), "loan": str(it.get("loan") or "").strip()}
        for it in items if isinstance(it, dict) and str(it.get("club") or "").strip()
    ]


def parse_club_names(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        items = json.loads(raw)
    except (ValueError, TypeError):
        return []
    names: list[str] = []
    for item in items:
        if isinstance(item, dict):
            club = str(item.get("club") or "").strip()
        else:
            club = str(item or "").strip()
        if club and club not in names:
            names.append(club)
    return names


def parse_positions(raw: str | None) -> dict[str, int]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    out: dict[str, int] = {}
    for k, v in (parsed.items() if isinstance(parsed, dict) else ()):
        if isinstance(v, (int, float)):
            out[str(k).upper()] = int(v)
    return out


def slot_ovrs(positions: str | None, stats: str | None) -> dict[str, int]:
    """어느 자리에 놓아도 그 자리의 1강 OVR을 보여 주려고, 카드에 적힌 포지션 말고 나머지 자리까지 채운다."""
    return {**position_ovrs(json.loads(stats or "{}")), **parse_positions(positions)}


def parse_traits(raw: str | None) -> tuple[list[str], list[str]]:
    if not raw:
        return [], []
    try:
        items = [str(t) for t in json.loads(raw) if t]
    except (ValueError, TypeError):
        return [], []
    return items, [t for t in items if t in NEW_TRAITS]


def build_card_search_where(
    *,
    q_clean: str = "",
    pos_clean: str = "",
    season_clean: str = "",
    season_ids: Sequence[int] | None = None,
    has_meta_season: bool = True,
    team_color_sql: str = "",
    team_color_params: Sequence[Any] = (),
    min_salary: int | None = None,
    max_salary: int | None = None,
    min_ovr: int | None = None,
    max_ovr: int | None = None,
    weak_foot: int | None = None,
    skill_moves: int | None = None,
    body_clean: str = "",
    min_height: int | None = None,
    max_height: int | None = None,
    trait_clean: str = "",
    ovr_delta: int = 0,
) -> tuple[list[str], list[Any]]:
    """Shared SQL WHERE clause builder for local ranker DB and sidecar card cache."""
    where: list[str] = ["c.name IS NOT NULL"]
    params: list[Any] = []

    if q_clean:
        where.append("LOWER(c.name) LIKE ?")
        params.append(f"%{q_clean.lower()}%")

    if pos_clean and pos_clean != "ALL":
        if pos_clean in LINE_POSITIONS:
            pos_list = LINE_POSITIONS[pos_clean]
            marks = ",".join("?" * len(pos_list))
            where.append(f"UPPER(COALESCE(c.main_position, '')) IN ({marks})")
            params.extend(pos_list)
        else:
            norm = POSITION_ALIASES.get(pos_clean, pos_clean)
            alts = tuple(dict.fromkeys([pos_clean, norm]))
            if len(alts) == 1:
                where.append("(UPPER(COALESCE(c.main_position, '')) = ? OR d.positions LIKE ?)")
                params.extend([alts[0], f'%"{alts[0]}"%'])
            else:
                marks = ",".join("?" * len(alts))
                where.append(f"(UPPER(COALESCE(c.main_position, '')) IN ({marks}) OR d.positions LIKE ?)")
                params.extend([*alts, f'%"{norm}"%'])

    if season_clean:
        if season_clean.isdigit():
            where.append("c.season_id = ?")
            params.append(int(season_clean))
        elif has_meta_season:
            where.append("(LOWER(COALESCE(c.season_code, '')) = ? OR LOWER(COALESCE(s.class_name, '')) LIKE ?)")
            params.extend([season_clean.lower(), f"{season_clean.lower()}%"])
        elif season_ids:
            marks = ",".join("?" * len(season_ids))
            where.append(f"(LOWER(COALESCE(c.season_code, '')) = ? OR c.season_id IN ({marks}))")
            params.extend([season_clean.lower(), *[int(sid) for sid in season_ids]])
        else:
            where.append("LOWER(COALESCE(c.season_code, '')) = ?")
            params.append(season_clean.lower())

    if team_color_sql:
        where.append(team_color_sql)
        params.extend(team_color_params)

    if min_salary is not None:
        where.append("c.salary IS NOT NULL AND c.salary >= ?")
        params.append(int(min_salary))
    if max_salary is not None:
        where.append("c.salary IS NOT NULL AND c.salary <= ?")
        params.append(int(max_salary))

    if min_ovr is not None:
        where.append("c.ovr IS NOT NULL AND (c.ovr + ?) >= ?")
        params.extend([ovr_delta, int(min_ovr)])
    if max_ovr is not None:
        where.append("c.ovr IS NOT NULL AND (c.ovr + ?) <= ?")
        params.extend([ovr_delta, int(max_ovr)])

    if weak_foot is not None:
        where.append("d.left_foot IS NOT NULL AND d.right_foot IS NOT NULL AND MIN(d.left_foot, d.right_foot) >= ?")
        params.append(int(weak_foot))
    if skill_moves is not None:
        where.append("d.skill_moves IS NOT NULL AND d.skill_moves >= ?")
        params.append(int(skill_moves))
    if body_clean:
        if body_clean == "고유":
            where.append("d.body_type LIKE '%(고유)%'")
        else:
            where.append("d.body_type LIKE ?")
            params.append(f"%{body_clean}%")
    if min_height is not None:
        where.append("d.height IS NOT NULL AND d.height >= ?")
        params.append(int(min_height))
    if max_height is not None:
        where.append("d.height IS NOT NULL AND d.height <= ?")
        params.append(int(max_height))
    if trait_clean:
        where.append("COALESCE(d.traits, '') LIKE ?")
        params.append(f"%{trait_clean}%")

    return where, params


class LiveCardCache:
    """Thread-safe write-through sidecar SQLite cache so main DB stays untouched and read-only."""

    def __init__(
        self,
        path: Path | str,
        *,
        query_ttl: float = 600.0,
        max_queries: int = 200,
        fail_ttl: float = 600.0,
    ) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._query_ttl = float(query_ttl)
        self._max_queries = max(1, int(max_queries))
        self._fail_ttl = float(fail_ttl)
        self._lock = threading.Lock()
        self._version = 0
        self._query_cache: OrderedDict[tuple[Any, ...], tuple[float, list[int]]] = OrderedDict()
        self._detail_failed: dict[int, float] = {}
        self.conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self.conn.executescript(
            "PRAGMA journal_mode=WAL;\nPRAGMA synchronous=NORMAL;\nPRAGMA busy_timeout=5000;\n" + _SCHEMA
        )

    @property
    def version(self) -> int:
        with self._lock:
            return self._version

    def close(self) -> None:
        with self._lock:
            self.conn.close()

    def save_cards(self, cards: Sequence[Card]) -> int:
        if not cards:
            return 0
        now = _now_iso()
        card_rows = [
            (
                int(c.spid),
                int(c.pid),
                int(c.season_id),
                c.season_code,
                c.name,
                c.main_position,
                int(c.ovr) if c.ovr is not None else None,
                int(c.salary) if c.salary is not None else None,
                float(c.rating) if c.rating is not None else None,
                int(c.rating_count) if c.rating_count is not None else None,
                now,
            )
            for c in cards
        ]
        price_rows = [
            (int(c.spid), int(grade), int(price), now)
            for c in cards
            for grade, price in (c.prices or {}).items()
            if price is not None
        ]
        with self._lock:
            self.conn.executemany(
                "INSERT INTO card (spid, pid, season_id, season_code, name, main_position, ovr,"
                " salary, rating, rating_count, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(spid) DO UPDATE SET"
                " season_code = COALESCE(excluded.season_code, card.season_code),"
                " name = excluded.name,"
                " main_position = COALESCE(excluded.main_position, card.main_position),"
                " ovr = COALESCE(excluded.ovr, card.ovr),"
                " salary = COALESCE(excluded.salary, card.salary),"
                " rating = COALESCE(excluded.rating, card.rating),"
                " rating_count = COALESCE(excluded.rating_count, card.rating_count),"
                " updated_at = excluded.updated_at",
                card_rows,
            )
            if price_rows:
                self.conn.executemany(
                    "INSERT OR REPLACE INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, ?)",
                    price_rows,
                )
            self.conn.commit()
            self._version += 1
        return len(card_rows)

    def save_detail(self, detail: CardDetail, *, card_hint: dict[str, Any] | None = None) -> None:
        now = _now_iso()
        dump = lambda v: json.dumps(v, ensure_ascii=False)  # noqa: E731
        spid = int(detail.spid)
        with self._lock:
            self.conn.execute(
                "INSERT OR REPLACE INTO card_detail"
                " (spid, grade, positions, birth, height, weight, body_type, skill_moves,"
                " left_foot, right_foot, reputation, traits, summary, stats, clubs, fetched_at, nation)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    spid,
                    int(detail.grade),
                    dump(detail.positions),
                    detail.birth,
                    detail.height,
                    detail.weight,
                    detail.body_type,
                    detail.skill_moves,
                    detail.left_foot,
                    detail.right_foot,
                    detail.reputation,
                    dump(detail.traits),
                    dump(detail.summary),
                    dump(detail.stats),
                    dump(detail.clubs),
                    now,
                    detail.nation,
                ),
            )
            if card_hint and card_hint.get("name"):
                pos_items = list((detail.positions or {}).items())
                best_pos = max(pos_items, key=lambda kv: (kv[1], kv[0]))[0].upper() if pos_items else card_hint.get("main_position")
                best_ovr = max(detail.positions.values()) if detail.positions else card_hint.get("ovr")
                self.conn.execute(
                    "INSERT INTO card (spid, pid, season_id, season_code, name, main_position, ovr,"
                    " salary, rating, rating_count, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                    " ON CONFLICT(spid) DO UPDATE SET"
                    " main_position = COALESCE(card.main_position, excluded.main_position),"
                    " ovr = COALESCE(card.ovr, excluded.ovr),"
                    " season_code = COALESCE(card.season_code, excluded.season_code),"
                    " salary = COALESCE(card.salary, excluded.salary)",
                    (
                        spid,
                        spid % 1_000_000,
                        spid // 1_000_000,
                        card_hint.get("season_code"),
                        str(card_hint["name"]),
                        best_pos,
                        int(best_ovr) if best_ovr is not None else None,
                        int(card_hint["salary"]) if card_hint.get("salary") is not None else None,
                        None,
                        None,
                        now,
                    ),
                )
            self._detail_failed.pop(spid, None)
            self.conn.commit()
            self._version += 1

    def get_cards(self, spids: Sequence[int]) -> dict[int, dict[str, Any]]:
        uniq = sorted({int(sp) for sp in spids if sp is not None})
        if not uniq:
            return {}
        marks = ",".join("?" * len(uniq))
        out: dict[int, dict[str, Any]] = {}
        with self._lock:
            card_rows = self.conn.execute(
                f"SELECT spid, pid, season_id, season_code, name, main_position, ovr, salary"
                f" FROM card WHERE spid IN ({marks})",
                uniq,
            ).fetchall()
            price_rows = self.conn.execute(
                f"SELECT spid, grade, price FROM card_price WHERE spid IN ({marks}) AND price IS NOT NULL",
                uniq,
            ).fetchall()
            detail_rows = self.conn.execute(
                f"SELECT spid, positions, traits, clubs, nation, height, weight, body_type,"
                f" skill_moves, left_foot, right_foot, stats"
                f" FROM card_detail WHERE spid IN ({marks})",
                uniq,
            ).fetchall()

        def _blank(sp_val: int, has_card: bool) -> dict[str, Any]:
            return {
                "sp_id": sp_val,
                "pid": sp_val % 1_000_000,
                "season_id": sp_val // 1_000_000,
                "season": None,
                "season_full": None,
                "season_img": None,
                "name": None,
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
                "_has_card": has_card,
                "_has_detail": False,
            }

        for r in card_rows:
            sp = int(r[0])
            season_clean = (r[3] or "").split(" (")[0].strip() or None
            out[sp] = {
                **_blank(sp, True),
                "pid": int(r[1]),
                "season_id": int(r[2]),
                "season": season_clean,
                "season_full": season_clean,
                "name": r[4],
                "main_position": r[5],
                "base_ovr": int(r[6]) if r[6] is not None else None,
                "salary": int(r[7]) if r[7] is not None else None,
            }

        for sp_raw, gr_raw, pr_raw in price_rows:
            sp = int(sp_raw)
            entry = out.setdefault(sp, _blank(sp, False))
            entry["prices"][str(int(gr_raw))] = int(pr_raw)

        for (
            sp_raw,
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
        ) in detail_rows:
            sp = int(sp_raw)
            entry = out.setdefault(sp, _blank(sp, False))
            all_traits, new_traits = parse_traits(traits_raw)
            entry["positions"] = slot_ovrs(pos_raw, stats_raw)
            entry["traits"] = all_traits
            entry["new_traits"] = new_traits
            entry["clubs"] = parse_club_names(clubs_raw)
            entry["nation"] = nation.strip() if nation else None
            entry["height"] = int(height) if height is not None else None
            entry["weight"] = int(weight) if weight is not None else None
            entry["body_type"] = body_type.strip() if body_type else None
            entry["skill_moves"] = int(skill_moves) if skill_moves is not None else None
            entry["left_foot"] = int(left_foot) if left_foot is not None else None
            entry["right_foot"] = int(right_foot) if right_foot is not None else None
            entry["_has_detail"] = True

        return out

    def get_detail_extra(self, spid: int) -> dict[str, Any] | None:
        with self._lock:
            row = self.conn.execute(
                "SELECT birth, reputation, summary, stats, clubs FROM card_detail WHERE spid = ?",
                (int(spid),),
            ).fetchone()
        if not row:
            return None
        try:
            return {
                "birth": row[0],
                "reputation": row[1],
                "summary": json.loads(row[2] or "{}"),
                "stats": json.loads(row[3] or "{}"),
                "club_history": parse_club_history(row[4]),
            }
        except ValueError:
            return None

    def has_detail(self, spids: Sequence[int]) -> set[int]:
        uniq = sorted({int(sp) for sp in spids if sp is not None})
        if not uniq:
            return set()
        marks = ",".join("?" * len(uniq))
        with self._lock:
            rows = self.conn.execute(
                f"SELECT spid FROM card_detail WHERE spid IN ({marks})",
                uniq,
            ).fetchall()
        return {int(r[0]) for r in rows}

    def has_card(self, spids: Sequence[int]) -> set[int]:
        uniq = sorted({int(sp) for sp in spids if sp is not None})
        if not uniq:
            return set()
        marks = ",".join("?" * len(uniq))
        with self._lock:
            rows = self.conn.execute(
                f"SELECT spid FROM card WHERE spid IN ({marks})",
                uniq,
            ).fetchall()
        return {int(r[0]) for r in rows}

    def get_spids_by_pid(self, pid: int, limit: int = 25) -> list[int]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT spid FROM card WHERE pid = ? ORDER BY COALESCE(ovr, 0) DESC, season_id DESC LIMIT ?",
                (int(pid), int(limit)),
            ).fetchall()
        return [int(r[0]) for r in rows]

    def search_spids(
        self,
        *,
        q: str = "",
        position: str = "",
        season: str = "",
        season_ids: Sequence[int] | None = None,
        team_color_sql: str = "",
        team_color_params: Sequence[Any] = (),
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
    ) -> list[int]:
        lim = max(1, min(int(limit or 30), 60))
        g = max(1, min(13, int(grade or 8)))
        q_clean = q.strip()
        ovr_delta = OVR_INCREASE_VALUE.get(g, 0)
        where, params = build_card_search_where(
            q_clean=q_clean,
            pos_clean=position.strip().upper(),
            season_clean=season.strip(),
            season_ids=season_ids,
            has_meta_season=False,
            team_color_sql=team_color_sql,
            team_color_params=team_color_params,
            min_salary=min_salary,
            max_salary=max_salary,
            min_ovr=min_ovr,
            max_ovr=max_ovr,
            weak_foot=weak_foot,
            skill_moves=skill_moves,
            body_clean=body_type.strip(),
            min_height=min_height,
            max_height=max_height,
            trait_clean=trait.strip(),
            ovr_delta=ovr_delta,
        )

        joins = ["LEFT JOIN card_detail d ON d.spid = c.spid"]
        has_price_join = sort in ("price_desc", "price_asc")
        if has_price_join:
            joins.append("LEFT JOIN card_price pl ON pl.spid = c.spid AND pl.grade = ?")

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
        else:
            order_parts.append("COALESCE(c.ovr, 0) DESC, COALESCE(c.rating_count, 0) DESC, c.spid DESC")

        all_params: list[Any] = []
        if has_price_join:
            all_params.append(g)
        all_params.extend(params)
        all_params.extend(order_params)
        all_params.append(lim)

        sql = (
            f"SELECT c.spid FROM card c {' '.join(joins)} WHERE {' AND '.join(where)}"
            f" ORDER BY {', '.join(order_parts)} LIMIT ?"
        )
        with self._lock:
            rows = self.conn.execute(sql, all_params).fetchall()
        return [int(r[0]) for r in rows]

    def find_best_spid(
        self,
        name_q: str,
        season_q: str = "",
        *,
        season_ids: Sequence[int] | None = None,
    ) -> int | None:
        name_clean = name_q.strip()
        if not name_clean:
            return None
        where = ["LOWER(name) LIKE ?"]
        params: list[Any] = [f"%{name_clean.lower()}%"]
        season_clean = season_q.strip()
        if season_clean:
            if season_clean.isdigit():
                where.append("season_id = ?")
                params.append(int(season_clean))
            elif season_ids:
                marks = ",".join("?" * len(season_ids))
                where.append(f"(LOWER(COALESCE(season_code, '')) = ? OR season_id IN ({marks}))")
                params.extend([season_clean.lower(), *[int(sid) for sid in season_ids]])
            else:
                where.append("LOWER(COALESCE(season_code, '')) = ?")
                params.append(season_clean.lower())
        sql = (
            f"SELECT spid FROM card WHERE {' AND '.join(where)}"
            " ORDER BY CASE WHEN LOWER(name) = ? THEN 0 WHEN LOWER(name) LIKE ? THEN 1 ELSE 2 END,"
            " COALESCE(ovr, 0) DESC, COALESCE(rating_count, 0) DESC, spid DESC LIMIT 1"
        )
        with self._lock:
            row = self.conn.execute(sql, [*params, name_clean.lower(), f"{name_clean.lower()}%"]).fetchone()
        return int(row[0]) if row else None

    def get_query_cache(self, key: tuple[Any, ...]) -> list[int] | None:
        now = time.monotonic()
        with self._lock:
            hit = self._query_cache.get(key)
            if hit is None:
                return None
            expires_at, spids = hit
            if now >= expires_at:
                self._query_cache.pop(key, None)
                return None
            self._query_cache.move_to_end(key)
            return list(spids)

    def put_query_cache(self, key: tuple[Any, ...], spids: Sequence[int]) -> None:
        expires_at = time.monotonic() + self._query_ttl
        with self._lock:
            self._query_cache[key] = (expires_at, [int(sp) for sp in spids])
            self._query_cache.move_to_end(key)
            while len(self._query_cache) > self._max_queries:
                self._query_cache.popitem(last=False)

    def is_detail_failed(self, spid: int) -> bool:
        now = time.monotonic()
        with self._lock:
            expires_at = self._detail_failed.get(int(spid))
            if expires_at is None:
                return False
            if now >= expires_at:
                self._detail_failed.pop(int(spid), None)
                return False
            return True

    def mark_detail_failed(self, spid: int, ttl: float | None = None) -> None:
        duration = self._fail_ttl if ttl is None else float(ttl)
        with self._lock:
            self._detail_failed[int(spid)] = time.monotonic() + max(1.0, duration)
