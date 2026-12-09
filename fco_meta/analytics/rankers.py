"""Ranking-page aggregates over the whole crawled ranking (TOP 10,000), no squads needed.

Each ranking row has the ranker's team color (displayed), formation, ELO, season W/D/L and squad
value. This groups the rows of the latest unfiltered snapshot by team color / formation / rank band.
"""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from typing import Any

from ..storage import latest_unfiltered_snapshot, unfiltered_coverage
from .usage import ALL_RANKERS

RANKER_GROUP_BY = ("team_color", "formation", "rank_band", "controller", "squad_value_band")
CONTROLLERS = ("gamepad", "keyboard")  # 넥슨 match-detail controller 값 (랭커마다 기준 경기 1경기)
RANKER_SORT_BY = ("rankers", "season_win_rate", "avg_elo", "avg_squad_value")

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
    """Returns {"data_as_of", "covered", "rankers" (in scope), "controller_known", "total_groups", "rows"}; each row:
    key, rankers, share, season_win_rate (pooled W/D/L), season_games, avg_elo, avg_squad_value,
    and with `controller` also controller_share (that controller among the group's rankers whose controller is known).
    A ranker's controller is the one of their collected base match (None when unknown)."""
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
        "SELECT s.rank, s.elo, s.wins, s.draws, s.losses, s.squad_value, s.formation, t.controller"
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
        values = [r[5] for r in rs if r[5]]
        out_rows.append({
            "key": key,
            "rankers": len(rs),
            "share": round(len(rs) / len(rows), 4),
            "season_win_rate": round(wins / games, 4) if games else None,
            "season_games": games,
            "avg_elo": round(sum(elos) / len(elos), 1) if elos else None,
            "avg_squad_value": round(sum(values) / len(values), -6) if values else None,  # 평균이라 백만 단위로
            **({"controller_share": round(len(rs) / known[key], 4) if known[key] else None} if controller else {}),
        })  # fmt: skip
    total = len(out_rows)
    out_rows = [r for r in out_rows if r["rankers"] >= min_rankers]
    if group_by == "rank_band" and sort_by == "rankers":
        out_rows.sort(key=lambda r: r["key"])  # 순위 구간은 위에서부터
    elif group_by == "squad_value_band" and sort_by == "rankers":
        out_rows.sort(key=lambda r: SQUAD_VALUE_BAND_ORDER.get(r["key"], 99))
    else:
        out_rows.sort(key=lambda r: (r[sort_by] is None, -(r[sort_by] or 0), -r["rankers"]))
    return {"data_as_of": as_of, "covered": covered, "rankers": len(rows), "controller_known": scope_known,
            "total_groups": total, "rows": out_rows[:limit]}
