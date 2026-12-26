"""Ranking-page aggregates over the whole crawled ranking (TOP 10,000), no squads needed.

Each ranking row has the ranker's team color (displayed), formation, tier, ELO, season W/D/L and
squad value. Also provides tier cutlines, percentiles, ranker search, 30-day profile history, and
snapshot-over-snapshot rank/share changes.
"""

from __future__ import annotations

import json
import sqlite3
from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

from ..market.money import format_bp
from ..storage import latest_unfiltered_snapshot, unfiltered_coverage
from ..tiers import tier_icon_url, tier_name_from_icon
from .usage import ALL_RANKERS

RANKER_GROUP_BY = ("team_color", "formation", "rank_band", "controller", "squad_value_band", "tier")
CONTROLLERS = ("gamepad", "keyboard")  # 넥슨 match-detail controller 값 (랭커마다 기준 경기 1경기)
RANKER_SORT_BY = ("rankers", "season_win_rate", "avg_elo", "avg_squad_value")
SEARCH_SORT_BY = ("rank", "elo", "win_rate", "squad_value", "games")

SQUAD_VALUE_BANDS: tuple[tuple[str, str, int | None, int | None], ...] = (
    ("u10", "10억 미만", None, 1_000_000_000),
    ("10_30", "10~30억", 1_000_000_000, 3_000_000_000),
    ("30_60", "30~60억", 3_000_000_000, 6_000_000_000),
    ("60_100", "60~100억", 6_000_000_000, 10_000_000_000),
    ("100p", "100억 이상", 10_000_000_000, None),
)
SQUAD_VALUE_BAND_MAP: dict[str, tuple[str, int | None, int | None]] = {
    code: (label, lo, hi) for code, label, lo, hi in SQUAD_VALUE_BANDS
}
SQUAD_VALUE_BAND_ORDER: dict[str, int] = {label: i for i, (_, label, _, _) in enumerate(SQUAD_VALUE_BANDS)}


def squad_value_band_of(value: int | None) -> str | None:
    if value is None:
        return None
    for _, label, lo, hi in SQUAD_VALUE_BANDS:
        if (lo is None or value >= lo) and (hi is None or value < hi):
            return label
    return None


def _median_bp(values: list[int]) -> int | None:
    if not values:
        return None
    s = sorted(values)
    n = len(s)
    mid = s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2
    return int(round(mid, -6))


def _extreme_ranker(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "nickname": row[9],
        "rank": row[0],
        "elo": row[1],
        "squad_value_bp": row[5],
        "formation": row[6],
        "tier": tier_name_from_icon(row[8]),
    }


def _top_pct_desc(sorted_asc: list[float | int], value: float | int | None) -> float | None:
    """Share of population >= `value` (0..1, smaller = higher percentile)."""
    if value is None or not sorted_asc:
        return None
    idx = bisect_left(sorted_asc, value)
    geq = len(sorted_asc) - idx
    return round(geq / len(sorted_asc), 4)


def _snapshot_distributions(
    conn: sqlite3.Connection, as_of: str, covered: int, mode: str
) -> tuple[list[int], list[float]]:
    svs: list[int] = []
    wrs: list[float] = []
    for sv, w, d, lo in conn.execute(
        "SELECT squad_value, wins, draws, losses FROM ranker_snapshot"
        " WHERE data_as_of = ? AND mode = ? AND rank <= ?",
        (as_of, mode, covered),
    ):
        if sv is not None and sv > 0:
            svs.append(int(sv))
        games = (w or 0) + (d or 0) + (lo or 0)
        if games > 0:
            wrs.append((w or 0) / games)
    svs.sort()
    wrs.sort()
    return svs, wrs


def value_percentiles(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    squad_value_bp: int | None = None,
    win_rate: float | None = None,
) -> dict[str, Any]:
    latest = latest_unfiltered_snapshot(conn, mode)
    if latest is None:
        return {"data_as_of": None, "covered": 0, "squad_value_top_pct": None, "win_rate_top_pct": None}
    as_of, covered = latest
    svs, wrs = _snapshot_distributions(conn, as_of, covered, mode)
    return {
        "data_as_of": as_of,
        "covered": covered,
        "squad_value_top_pct": _top_pct_desc(svs, squad_value_bp),
        "win_rate_top_pct": _top_pct_desc(wrs, win_rate),
    }


def query_rankers(
    conn: sqlite3.Connection,
    group_by: str,
    *,
    team_color_id: int = ALL_RANKERS,
    formation: str | None = None,
    rank_min: int | None = None,
    rank_max: int | None = None,
    elo_min: float | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
    band: int = 1000,
    sort_by: str = "rankers",
    min_rankers: int = 1,
    limit: int = 10,
    mode: str = "1vs1",
    controller: str | None = None,
) -> dict[str, Any]:
    """Returns {"data_as_of", "covered", "rankers" (in scope), "controller_known", "total_groups", "rows"}."""
    if group_by not in RANKER_GROUP_BY:
        raise ValueError(f"group_by must be one of {RANKER_GROUP_BY}")
    if sort_by not in RANKER_SORT_BY:
        raise ValueError(f"sort_by must be one of {RANKER_SORT_BY}")
    latest = latest_unfiltered_snapshot(conn, mode)
    if latest is None:
        return {"data_as_of": None, "covered": 0, "rankers": 0, "total_groups": 0, "rows": []}
    as_of, covered = latest
    params = {
        "as_of": as_of, "mode": mode, "covered": covered, "tc": team_color_id, "formation": formation,
        "rank_min": rank_min, "rank_max": rank_max, "elo_min": elo_min,
        "sv_min": squad_value_min, "sv_max": squad_value_max,
    }  # fmt: skip
    rows = conn.execute(
        "SELECT s.rank, s.elo, s.wins, s.draws, s.losses, s.squad_value, s.formation, t.controller, s.tier_icon, s.nickname"
        " FROM ranker_snapshot s"
        " LEFT JOIN ranker_squad q ON q.data_as_of = s.data_as_of AND q.mode = s.mode AND q.rank = s.rank"
        "      AND q.match_order = 0 AND q.accepted = 1"
        " LEFT JOIN match_team t ON t.match_id = q.match_id AND t.ouid = q.ouid"
        " WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered"
        " AND (:tc = 0 OR EXISTS (SELECT 1 FROM ranker_team_color m WHERE m.data_as_of = s.data_as_of"
        "      AND m.mode = s.mode AND m.rank = s.rank AND m.team_color_id = :tc))"
        " AND (:formation IS NULL OR s.formation = :formation)"
        " AND (:rank_min IS NULL OR s.rank >= :rank_min) AND (:rank_max IS NULL OR s.rank <= :rank_max)"
        " AND (:elo_min IS NULL OR s.elo >= :elo_min)"
        " AND (:sv_min IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= :sv_min))"
        " AND (:sv_max IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < :sv_max))",
        params,
    ).fetchall()
    teams: dict[int, set[int]] = defaultdict(set)
    if group_by == "team_color":
        for rank, tc in conn.execute(
            "SELECT rank, team_color_id FROM ranker_team_color WHERE data_as_of = ? AND mode = ?", (as_of, mode)
        ):
            teams[rank].add(tc)

    groups: dict[Any, list] = defaultdict(list)
    known: dict[Any, int] = defaultdict(int)  # 묶음마다 컨트롤러를 아는 랭커 수 (controller_share의 분모)
    for r in rows:
        rank = r[0]
        if group_by == "team_color":
            keys = teams.get(rank, ())
        elif group_by == "formation":
            keys = [r[6]]
        elif group_by == "controller":
            keys = [r[7] or "unknown"]
        elif group_by == "squad_value_band":
            keys = [squad_value_band_of(r[5])]
        elif group_by == "tier":
            keys = [r[8]] if r[8] is not None else []
        else:
            keys = [(rank - 1) // band * band + 1]
        for key in keys:
            if key is None:
                continue
            known[key] += r[7] is not None
            if controller is None or r[7] == controller:
                groups[key].append(r)
    scope_known = sum(r[7] is not None for r in rows)
    if controller is not None:
        rows = [r for r in rows if r[7] == controller]

    out_rows = []
    for key, rs in groups.items():
        wins = sum(r[2] or 0 for r in rs)
        games = sum((r[2] or 0) + (r[3] or 0) + (r[4] or 0) for r in rs)
        elos = [r[1] for r in rs if r[1] is not None]
        values = [int(r[5]) for r in rs if r[5]]
        row: dict[str, Any] = {
            "key": key,
            "rankers": len(rs),
            "share": round(len(rs) / len(rows), 4),
            "season_win_rate": round(wins / games, 4) if games else None,
            "season_games": games,
            "avg_elo": round(sum(elos) / len(elos), 1) if elos else None,
            "avg_squad_value": round(sum(values) / len(values), -6) if values else None,  # 평균이라 백만 단위로
            **({"controller_share": round(len(rs) / known[key], 4) if known[key] else None} if controller else {}),
        }  # fmt: skip
        if group_by in ("team_color", "formation"):
            sc = sum(1 for r in rs if r[8] == 0)
            valued_rows = [r for r in rs if r[5] is not None and r[5] > 0]
            cheap = min(valued_rows, key=lambda r: (r[5], r[0])) if valued_rows else None
            exp = max(valued_rows, key=lambda r: (r[5], -r[0])) if valued_rows else None
            row.update({
                "median_squad_value": _median_bp(values),
                "super_champions_count": sc,
                "super_champions_rate": round(sc / len(rs), 4) if rs else 0.0,
                "cheapest_ranker": _extreme_ranker(cheap) if cheap else None,
                "expensive_ranker": _extreme_ranker(exp) if exp else None,
            })
        elif group_by == "tier":
            row.update({
                "tier_icon": key,
                "tier": tier_name_from_icon(key),
                "min_rank": min(r[0] for r in rs),
                "max_rank": max(r[0] for r in rs),
                "min_elo": round(min(elos), 1) if elos else None,
                "max_elo": round(max(elos), 1) if elos else None,
            })
        out_rows.append(row)
    total = len(out_rows)
    out_rows = [r for r in out_rows if r["rankers"] >= min_rankers]
    if group_by == "rank_band" and sort_by == "rankers":
        out_rows.sort(key=lambda r: r["key"])  # 순위 구간은 위에서부터
    elif group_by == "squad_value_band" and sort_by == "rankers":
        out_rows.sort(key=lambda r: SQUAD_VALUE_BAND_ORDER.get(r["key"], 99))
    elif group_by == "tier" and sort_by == "rankers":
        out_rows.sort(key=lambda r: r["key"])  # 슈퍼 챔피언스(0)부터 내려감
    else:
        out_rows.sort(key=lambda r: (r[sort_by] is None, -(r[sort_by] or 0), -r["rankers"]))
    return {"data_as_of": as_of, "covered": covered, "rankers": len(rows), "controller_known": scope_known,
            "total_groups": total, "rows": out_rows[:limit]}


def _unfiltered_snapshots(conn: sqlite3.Connection, mode: str) -> list[tuple[str, int]]:
    out = []
    for (as_of,) in conn.execute(
        "SELECT DISTINCT data_as_of FROM crawl_run WHERE mode = ? AND status = 'ok' AND data_as_of IS NOT NULL"
        " ORDER BY data_as_of DESC",
        (mode,),
    ):
        cov = unfiltered_coverage(conn, as_of, mode)
        if cov:
            out.append((as_of, cov))
    return out


def _group_shares_at(
    conn: sqlite3.Connection,
    as_of: str,
    covered: int,
    mode: str,
    group_by: str,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[Any, tuple[int, float, int]]:
    """Returns {key: (rank_1based, share, count)} at `as_of`."""
    params = {
        "as_of": as_of, "mode": mode, "covered": covered,
        "sv_min": squad_value_min, "sv_max": squad_value_max,
    }
    sv_sql = (
        " AND (:sv_min IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= :sv_min))"
        " AND (:sv_max IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < :sv_max))"
    )
    if group_by == "team_color":
        total = conn.execute(
            f"SELECT COUNT(*) FROM ranker_snapshot s WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered{sv_sql}",
            params,
        ).fetchone()[0]
        if not total:
            return {}
        counts = conn.execute(
            "SELECT m.team_color_id, COUNT(DISTINCT s.rank) AS n"
            " FROM ranker_snapshot s JOIN ranker_team_color m USING (data_as_of, mode, rank)"
            f" WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered{sv_sql}"
            " GROUP BY m.team_color_id ORDER BY n DESC, m.team_color_id ASC",
            params,
        ).fetchall()
    else:
        rows = conn.execute(
            f"SELECT s.formation, COUNT(*) AS n FROM ranker_snapshot s"
            f" WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered AND s.formation IS NOT NULL{sv_sql}"
            " GROUP BY s.formation ORDER BY n DESC, s.formation ASC",
            params,
        ).fetchall()
        total = sum(n for _, n in rows)
        counts = rows
    if not total:
        return {}
    return {key: (idx + 1, round(n / total, 4), n) for idx, (key, n) in enumerate(counts)}


def snapshot_trend_deltas(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    group_by: str = "formation",
    days: int = 7,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[Any, dict[str, Any]]:
    """Rank & share change vs snapshot `days` ago (or oldest available prior snapshot)."""
    if group_by not in ("formation", "team_color"):
        raise ValueError("group_by must be formation or team_color")
    snaps = _unfiltered_snapshots(conn, mode)
    if len(snaps) < 2:
        return {}
    now_as_of, now_cov = snaps[0]
    target = datetime.fromisoformat(now_as_of) - timedelta(days=max(days, 1))
    older = snaps[1:]
    prev_as_of, prev_cov = next((s for s in older if datetime.fromisoformat(s[0]) <= target), older[-1])
    cur = _group_shares_at(conn, now_as_of, now_cov, mode, group_by, squad_value_min, squad_value_max)
    prev = _group_shares_at(conn, prev_as_of, prev_cov, mode, group_by, squad_value_min, squad_value_max)
    out: dict[Any, dict[str, Any]] = {}
    for key, (cur_rank, cur_share, _) in cur.items():
        if key in prev:
            prev_rank, prev_share, _ = prev[key]
            out[key] = {
                "rank_change": prev_rank - cur_rank,
                "share_change": round(cur_share - prev_share, 4),
                "compared_with": prev_as_of,
            }
        else:
            out[key] = {"rank_change": None, "share_change": cur_share, "compared_with": prev_as_of}
    return out


def tier_cutlines(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    team_color_id: int = ALL_RANKERS,
    formation: str | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[str, Any]:
    """Tier breakdown + rank/ELO cutlines for the latest unfiltered snapshot."""
    res = query_rankers(
        conn,
        "tier",
        mode=mode,
        team_color_id=team_color_id,
        formation=formation,
        squad_value_min=squad_value_min,
        squad_value_max=squad_value_max,
        limit=30,
    )
    tiers = [
        {
            "tier_icon": r["tier_icon"],
            "tier_icon_url": tier_icon_url(r["tier_icon"], mode=("manager" if mode == "manager" else "official")),
            "tier": r["tier"],
            "rankers": r["rankers"],
            "share": r["share"],
            "min_rank": r["min_rank"],
            "max_rank": r["max_rank"],
            "min_elo": r["min_elo"],
            "max_elo": r["max_elo"],
            "avg_elo": r["avg_elo"],
            "avg_squad_value": format_bp(int(r["avg_squad_value"])) if r["avg_squad_value"] is not None else None,
        }
        for r in res["rows"]
    ]
    return {"data_as_of": res["data_as_of"], "covered": res["covered"], "rankers": res["rankers"], "tiers": tiers}


def search_rankers(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    nickname: str | None = None,
    team_color_id: int = ALL_RANKERS,
    formation: str | None = None,
    tier_icon: int | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
    rank_min: int | None = None,
    rank_max: int | None = None,
    sort_by: str = "rank",
    order: str | None = None,
    page: int = 1,
    size: int = 20,
) -> dict[str, Any]:
    """Search, filter, sort, and paginate TOP rankers with percentile metrics."""
    if sort_by not in SEARCH_SORT_BY:
        raise ValueError(f"sort_by must be one of {SEARCH_SORT_BY}")
    page = max(int(page), 1)
    size = max(1, min(int(size), 100))
    if order is None:
        desc = sort_by != "rank"
    else:
        desc = order.lower() == "desc"

    latest = latest_unfiltered_snapshot(conn, mode)
    if latest is None:
        return {"data_as_of": None, "covered": 0, "total": 0, "page": page, "size": size, "has_next": False, "rankers": []}
    as_of, covered = latest
    nick_q = nickname.strip().lower() if nickname and nickname.strip() else None
    params = {
        "as_of": as_of,
        "mode": mode,
        "covered": covered,
        "tc": team_color_id,
        "formation": formation,
        "tier": tier_icon,
        "sv_min": squad_value_min,
        "sv_max": squad_value_max,
        "rank_min": rank_min,
        "rank_max": rank_max,
    }
    rows = conn.execute(
        "SELECT s.rank, s.nickname, s.level, s.tier_icon, s.best_tier_icon, s.prev_tier_icon,"
        " s.elo, s.wins, s.draws, s.losses, s.win_rate, s.squad_value,"
        " s.formation, s.team_color_name, s.team_color_count"
        " FROM ranker_snapshot s"
        " WHERE s.data_as_of = :as_of AND s.mode = :mode AND s.rank <= :covered"
        " AND (:tc = 0 OR EXISTS (SELECT 1 FROM ranker_team_color m WHERE m.data_as_of = s.data_as_of"
        "      AND m.mode = s.mode AND m.rank = s.rank AND m.team_color_id = :tc))"
        " AND (:formation IS NULL OR s.formation = :formation)"
        " AND (:tier IS NULL OR s.tier_icon = :tier)"
        " AND (:sv_min IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= :sv_min))"
        " AND (:sv_max IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < :sv_max))"
        " AND (:rank_min IS NULL OR s.rank >= :rank_min)"
        " AND (:rank_max IS NULL OR s.rank <= :rank_max)",
        params,
    ).fetchall()

    if nick_q:
        rows = [r for r in rows if nick_q in r[1].lower()]

    def games(r):
        return (r[7] or 0) + (r[8] or 0) + (r[9] or 0)

    def win_rate(r):
        played = games(r)
        return round((r[7] or 0) / played, 4) if played > 0 else r[10]

    if sort_by == "rank":
        rows.sort(key=lambda r: r[0], reverse=desc)
    else:
        value = {"elo": lambda r: r[6], "squad_value": lambda r: r[11], "games": games, "win_rate": win_rate}[sort_by]

        def sort_key(r):
            val = value(r)
            if val is None or (sort_by == "squad_value" and val <= 0):
                return (1, 0, r[0])
            return (0, -val if desc else val, r[0])

        rows.sort(key=sort_key)

    total = len(rows)
    offset = (page - 1) * size
    page_rows = rows[offset : offset + size]
    page_items: list[dict[str, Any]] = []
    if page_rows:
        svs, wrs = _snapshot_distributions(conn, as_of, covered, mode)
    for r in page_rows:
        wr = win_rate(r)
        sv_bp = int(r[11]) if r[11] is not None else None
        icon_mode = "manager" if mode == "manager" else "official"
        page_items.append({
            "rank": r[0],
            "nickname": r[1],
            "level": r[2],
            "tier_icon": r[3],
            "tier_icon_url": tier_icon_url(r[3], mode=icon_mode),
            "tier": tier_name_from_icon(r[3]),
            "best_tier_icon": r[4],
            "best_tier_icon_url": tier_icon_url(r[4], mode=icon_mode),
            "best_tier": tier_name_from_icon(r[4]),
            "prev_tier": tier_name_from_icon(r[5]),
            "elo": r[6],
            "wins": r[7],
            "draws": r[8],
            "losses": r[9],
            "games": games(r),
            "win_rate": wr,
            "squad_value_bp": sv_bp,
            "squad_value": format_bp(sv_bp) if sv_bp else None,
            "formation": r[12],
            "team_color": r[13],
            "team_color_count": r[14],
            "squad_value_top_pct": _top_pct_desc(svs, sv_bp),
            "win_rate_top_pct": _top_pct_desc(wrs, wr),
            "elo_top_pct": round(r[0] / covered, 4) if covered else None,
        })

    collected_ranks: set[int] = set()
    if page_items:
        try:
            sq_as_of = conn.execute(
                "SELECT MAX(data_as_of) FROM ranker_squad WHERE match_order = 0 AND mode = ?",
                (mode,),
            ).fetchone()[0]
            if sq_as_of:
                ranks = [it["rank"] for it in page_items]
                marks = ",".join("?" * len(ranks))
                collected_ranks = {
                    row[0]
                    for row in conn.execute(
                        f"SELECT rank FROM ranker_squad WHERE data_as_of = ? AND mode = ? AND match_order = 0 AND accepted = 1 AND rank IN ({marks})",
                        [sq_as_of, mode, *ranks],
                    )
                }
        except sqlite3.OperationalError:
            collected_ranks = set()

    for it in page_items:
        it["has_squad"] = it["rank"] in collected_ranks

    return {
        "data_as_of": as_of,
        "covered": covered,
        "total": total,
        "page": page,
        "size": size,
        "has_next": offset + size < total,
        "rankers": page_items,
    }


def ranker_profile(
    conn: sqlite3.Connection,
    *,
    nickname: str | None = None,
    rank: int | None = None,
    mode: str = "1vs1",
) -> dict[str, Any] | None:
    """Comprehensive ranker profile: current snapshot + percentiles + 30d history + season archive + collected squad."""
    if rank is None and not (nickname and nickname.strip()):
        return None
    latest = latest_unfiltered_snapshot(conn, mode)
    target_row = None
    as_of: str | None = None
    covered = 0
    old_factory = conn.row_factory
    conn.row_factory = sqlite3.Row
    try:
        if latest is not None:
            as_of, covered = latest
            if rank is not None:
                target_row = conn.execute(
                    "SELECT * FROM ranker_snapshot WHERE data_as_of = ? AND mode = ? AND rank = ?",
                    (as_of, mode, int(rank)),
                ).fetchone()
            elif nickname:
                nick = nickname.strip()
                target_row = conn.execute(
                    "SELECT * FROM ranker_snapshot WHERE data_as_of = ? AND mode = ? AND rank <= ? AND nickname = ? COLLATE NOCASE ORDER BY rank LIMIT 1",
                    (as_of, mode, covered, nick),
                ).fetchone()
                if target_row is None:
                    target_row = conn.execute(
                        "SELECT * FROM ranker_snapshot WHERE data_as_of = ? AND mode = ? AND rank <= ? AND LOWER(nickname) LIKE ? ORDER BY rank LIMIT 1",
                        (as_of, mode, covered, f"%{nick.lower()}%"),
                    ).fetchone()

        resolved_nick = target_row["nickname"] if target_row else (nickname.strip() if nickname else None)

        hist_rows = []
        if resolved_nick:
            hist_rows = conn.execute(
                "SELECT data_as_of, rank, elo, tier_icon, wins, draws, losses, squad_value, formation, team_color_name"
                " FROM ranker_snapshot WHERE mode = ? AND nickname = ? COLLATE NOCASE ORDER BY data_as_of ASC",
                (mode, resolved_nick),
            ).fetchall()

        season_history: list[dict[str, Any]] = []
        if resolved_nick:
            try:
                for sr in conn.execute(
                    "SELECT season_label, rank, elo, tier_icon, wins, draws, losses, squad_value, formation, team_color_name, data_as_of"
                    " FROM season_archive WHERE mode = ? AND nickname = ? COLLATE NOCASE ORDER BY season_label DESC",
                    (mode, resolved_nick),
                ).fetchall():
                    w, d, lo = sr["wins"] or 0, sr["draws"] or 0, sr["losses"] or 0
                    games = w + d + lo
                    season_history.append({
                        "season": sr["season_label"],
                        "rank": sr["rank"],
                        "elo": sr["elo"],
                        "tier_icon": sr["tier_icon"],
                        "tier": tier_name_from_icon(sr["tier_icon"]),
                        "wins": sr["wins"],
                        "draws": sr["draws"],
                        "losses": sr["losses"],
                        "win_rate": round(w / games, 4) if games > 0 else None,
                        "squad_value": format_bp(sr["squad_value"]) if sr["squad_value"] else None,
                        "formation": sr["formation"],
                        "team_color": sr["team_color_name"],
                    })
            except sqlite3.OperationalError:
                season_history = []
    finally:
        conn.row_factory = old_factory

    if target_row is None and not hist_rows and not season_history:
        return None

    # KST 날짜별 마지막 스냅샷 1개씩 (최근 30일)
    by_day: dict[str, sqlite3.Row] = {}
    for hr in hist_rows:
        by_day[hr["data_as_of"][:10]] = hr
    day_items = sorted(by_day.items())[-30:]

    history_30d: list[dict[str, Any]] = []
    prev_h: sqlite3.Row | None = None
    for day, hr in day_items:
        w, d, lo = hr["wins"], hr["draws"], hr["losses"]
        entry: dict[str, Any] = {
            "date": day,
            "rank": hr["rank"],
            "elo": hr["elo"],
            "tier_icon": hr["tier_icon"],
            "tier": tier_name_from_icon(hr["tier_icon"]),
            "wins": w,
            "draws": d,
            "losses": lo,
            "squad_value_bp": hr["squad_value"],
            "formation": hr["formation"],
        }
        if prev_h is not None:
            entry["elo_change"] = round(hr["elo"] - prev_h["elo"], 1) if hr["elo"] is not None and prev_h["elo"] is not None else None
            entry["rank_change"] = (prev_h["rank"] - hr["rank"]) if hr["rank"] is not None and prev_h["rank"] is not None else None
            if None not in (w, d, lo, prev_h["wins"], prev_h["draws"], prev_h["losses"]):
                cur_g = w + d + lo
                prev_g = prev_h["wins"] + prev_h["draws"] + prev_h["losses"]
                if cur_g >= prev_g:
                    entry["daily_wins"] = w - prev_h["wins"]
                    entry["daily_draws"] = d - prev_h["draws"]
                    entry["daily_losses"] = lo - prev_h["losses"]
        history_30d.append(entry)
        prev_h = hr

    summary_30d: dict[str, Any] = {"days": len(history_30d)}
    if history_30d:
        first, last = history_30d[0], history_30d[-1]
        summary_30d["elo_change"] = round(last["elo"] - first["elo"], 1) if len(history_30d) >= 2 and last["elo"] is not None and first["elo"] is not None else None
        summary_30d["rank_change"] = (first["rank"] - last["rank"]) if len(history_30d) >= 2 and last["rank"] is not None and first["rank"] is not None else None
        summary_30d["best_rank"] = min((h["rank"] for h in history_30d if h["rank"] is not None), default=None)
        elos = [h["elo"] for h in history_30d if h["elo"] is not None]
        summary_30d["best_elo"] = round(max(elos), 1) if elos else None
        tiers = [h["tier_icon"] for h in history_30d if h["tier_icon"] is not None]
        summary_30d["best_tier"] = tier_name_from_icon(min(tiers)) if tiers else None
        if len(history_30d) >= 2 and "daily_wins" in last:
            summary_30d["latest_delta"] = {
                "date": last["date"],
                "wins": last["daily_wins"],
                "draws": last["daily_draws"],
                "losses": last["daily_losses"],
                "elo_change": last.get("elo_change"),
            }

    current: dict[str, Any] | None = None
    if target_row is not None and as_of is not None:
        svs, wrs = _snapshot_distributions(conn, as_of, covered, mode)
        w, d, lo = target_row["wins"] or 0, target_row["draws"] or 0, target_row["losses"] or 0
        games = w + d + lo
        wr = round(w / games, 4) if games > 0 else target_row["win_rate"]
        sv_bp = int(target_row["squad_value"]) if target_row["squad_value"] is not None else None
        icon_mode = "manager" if mode == "manager" else "official"
        current = {
            "data_as_of": as_of,
            "covered": covered,
            "rank": target_row["rank"],
            "nickname": target_row["nickname"],
            "level": target_row["level"],
            "tier_icon": target_row["tier_icon"],
            "tier_icon_url": tier_icon_url(target_row["tier_icon"], mode=icon_mode),
            "tier": tier_name_from_icon(target_row["tier_icon"]),
            "best_tier_icon": target_row["best_tier_icon"],
            "best_tier_icon_url": tier_icon_url(target_row["best_tier_icon"], mode=icon_mode),
            "best_tier": tier_name_from_icon(target_row["best_tier_icon"]),
            "prev_tier": tier_name_from_icon(target_row["prev_tier_icon"]),
            "elo": target_row["elo"],
            "wins": target_row["wins"],
            "draws": target_row["draws"],
            "losses": target_row["losses"],
            "games": games,
            "win_rate": wr,
            "squad_value_bp": sv_bp,
            "squad_value": format_bp(sv_bp) if sv_bp else None,
            "formation": target_row["formation"],
            "team_color": target_row["team_color_name"],
            "team_color_count": target_row["team_color_count"],
            "squad_value_top_pct": _top_pct_desc(svs, sv_bp),
            "win_rate_top_pct": _top_pct_desc(wrs, wr),
            "elo_top_pct": round(target_row["rank"] / covered, 4) if covered else None,
        }

    squad_info: dict[str, Any] | None = None
    if current is not None:
        from .formation_view import ranker_squad

        try:
            sq = ranker_squad(conn, current["rank"], mode=mode)
            if sq.get("lineup"):
                squad_info = sq
        except sqlite3.OperationalError:
            squad_info = None

    return {
        "nickname": resolved_nick,
        "ranked": current is not None,
        "current": current,
        "history_30d": history_30d,
        "summary_30d": summary_30d,
        "season_history": season_history,
        "squad": squad_info,
    }


def ranker_benchmarks(conn: sqlite3.Connection, mode: str = "1vs1") -> dict[str, Any]:
    """TOP 10,000 랭커 스냅샷 평균 + match_team 기반 경기 평균 지표."""
    latest = latest_unfiltered_snapshot(conn, mode)
    out: dict[str, Any] = {
        "mode": mode,
        "data_as_of": None,
        "covered": 0,
        "avg_elo": None,
        "avg_win_rate": None,
        "avg_squad_value": None,
        "median_squad_value": None,
        "match_sample": 0,
        "avg_goals_for": None,
        "avg_shots": None,
        "avg_shot_acc": None,
        "avg_pass_rate": None,
        "avg_possession": None,
        "avg_tackle_rate": None,
        "avg_rating": None,
    }
    if latest is not None:
        as_of, covered = latest
        out["data_as_of"] = as_of
        out["covered"] = covered
        row = conn.execute(
            "SELECT AVG(elo), SUM(wins), SUM(COALESCE(wins,0)+COALESCE(draws,0)+COALESCE(losses,0)),"
            " AVG(win_rate), AVG(squad_value)"
            " FROM ranker_snapshot WHERE data_as_of = ? AND mode = ? AND rank <= ?",
            (as_of, mode, covered),
        ).fetchone()
        if row:
            avg_elo, sum_w, sum_g, avg_wr, avg_sv = row
            out["avg_elo"] = round(float(avg_elo), 1) if avg_elo is not None else None
            if sum_g and sum_g > 0 and sum_w is not None:
                out["avg_win_rate"] = round(float(sum_w) / float(sum_g), 4)
            elif avg_wr is not None:
                out["avg_win_rate"] = round(float(avg_wr), 4)
            out["avg_squad_value"] = int(round(float(avg_sv), -6)) if avg_sv is not None else None
        sv_rows = [
            int(r[0])
            for r in conn.execute(
                "SELECT squad_value FROM ranker_snapshot"
                " WHERE data_as_of = ? AND mode = ? AND rank <= ? AND squad_value IS NOT NULL AND squad_value > 0"
                " ORDER BY squad_value",
                (as_of, mode, covered),
            ).fetchall()
        ]
        if sv_rows:
            out["median_squad_value"] = int(_median_bp(sv_rows))

    match_type = 52 if mode == "manager" else 50
    try:
        detail_rows = conn.execute(
            "SELECT mt.detail FROM match_team mt"
            " JOIN match m ON m.match_id = mt.match_id"
            " WHERE m.match_type = ? AND mt.detail IS NOT NULL AND mt.detail LIKE '%possession%'"
            " LIMIT 5000",
            (match_type,),
        ).fetchall()
    except sqlite3.OperationalError:
        detail_rows = []

    goals_sum = shots_sum = eff_shots_sum = 0.0
    pass_try_sum = pass_ok_sum = tackle_try_sum = tackle_ok_sum = 0.0
    poss_sum = rating_sum = 0.0
    n_sample = n_goals = n_shots = n_poss = n_rating = 0
    for (raw,) in detail_rows:
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        n_sample += 1
        sh = obj.get("shoot") or {}
        pa = obj.get("pass") or {}
        df = obj.get("defence") or {}
        md = obj.get("matchDetail") or {}
        if sh.get("goalTotal") is not None:
            goals_sum += float(sh["goalTotal"])
            n_goals += 1
        if sh.get("shootTotal") is not None:
            shots_sum += float(sh["shootTotal"])
            eff_shots_sum += float(sh.get("effectiveShootTotal") or 0)
            n_shots += 1
        if pa.get("passTry"):
            pass_try_sum += float(pa["passTry"])
            pass_ok_sum += float(pa.get("passSuccess") or 0)
        if df.get("tackleTry"):
            tackle_try_sum += float(df["tackleTry"])
            tackle_ok_sum += float(df.get("tackleSuccess") or 0)
        if md.get("possession") is not None:
            poss_sum += float(md["possession"])
            n_poss += 1
        if md.get("averageRating") is not None:
            rating_sum += float(md["averageRating"])
            n_rating += 1

    out["match_sample"] = n_sample
    if n_goals:
        out["avg_goals_for"] = round(goals_sum / n_goals, 2)
    if n_shots:
        out["avg_shots"] = round(shots_sum / n_shots, 2)
    if shots_sum > 0:
        out["avg_shot_acc"] = round(eff_shots_sum / shots_sum * 100.0, 1)
    if pass_try_sum > 0:
        out["avg_pass_rate"] = round(pass_ok_sum / pass_try_sum * 100.0, 1)
    if n_poss:
        out["avg_possession"] = round(poss_sum / n_poss, 1)
    if tackle_try_sum > 0:
        out["avg_tackle_rate"] = round(tackle_ok_sum / tackle_try_sum * 100.0, 1)
    if n_rating:
        out["avg_rating"] = round(rating_sum / n_rating, 2)
    return out
