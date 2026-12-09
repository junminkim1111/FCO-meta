"""What the web page shows for one formation or one team color: a top ranker's squad, the rankers'
best XI and (formations) the results against each opponent formation."""

from __future__ import annotations

import json
import sqlite3
from collections import Counter, defaultdict
from typing import Any

from ..market.roles import ROLES
from ..openapi import OFFICIAL_MATCH
from ..pipeline.formation import SUB, FormationTable
from ..market.money import format_bp
from .query import _card_values, squad_snapshot
from .usage import _POSITION_ROLE, UsageStore

_PLAYERS = """
SELECT p.sp_id, p.pid, p.sp_position, p.sp_grade, p.sp_rating, sp.name, ss.class_name, ss.season_img
FROM match_player p
LEFT JOIN meta_spid sp ON sp.sp_id = p.sp_id
LEFT JOIN meta_season ss ON ss.season_id = p.season_id
WHERE p.match_id = ? AND p.ouid = ? AND p.starter = 1
ORDER BY p.sp_position
"""


def _player(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "sp_id": row["sp_id"], "pid": row["pid"], "position": row["sp_position"], "name": row["name"],
        "season": row["class_name"], "season_img": row["season_img"] or None, "grade": row["sp_grade"],
        "rating": row["sp_rating"],
    }  # fmt: skip


def _with_new_traits(conn: sqlite3.Connection, players: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each card's own new traits (카드 상세의 금특·신특) for the pitch tooltip; cards without collected details get none."""
    from ..chatbot.tools import NEW_TRAITS  # 순환 import를 피해 쓸 때 가져온다 (chatbot.tools가 analytics를 import한다)

    ids = [p["sp_id"] for p in players]
    try:
        rows = conn.execute(f"SELECT spid, traits FROM card_detail WHERE spid IN ({','.join('?' * len(ids))})", ids).fetchall()
    except sqlite3.OperationalError:  # 카드 상세를 수집하지 않은 DB
        return players
    traits = {sp: [t for t in json.loads(raw or "[]") if t in NEW_TRAITS] for sp, raw in rows}
    return [{**p, "new_traits": traits[p["sp_id"]]} if traits.get(p["sp_id"]) else p for p in players]


def _score(conn: sqlite3.Connection, match_id: str, ouid: str) -> str | None:
    """"2:1" (this side first) from the stored team details, if both sides have them."""
    goals = {}
    for side, detail in conn.execute("SELECT ouid, detail FROM match_team WHERE match_id = ?", (match_id,)):
        shoot = (json.loads(detail) if detail else {}).get("shoot") or {}
        goals[side] = shoot.get("goalTotal")
    mine = goals.pop(ouid, None)
    theirs = next(iter(goals.values()), None)
    return f"{mine}:{theirs}" if mine is not None and theirs is not None else None


# 스쿼드 스냅샷의 랭커를 포메이션(표시) 또는 팀컬러로 거르는 조건 (q = ranker_squad, s = ranker_snapshot)
_BY_TEAM_COLOR = (
    "EXISTS (SELECT 1 FROM ranker_team_color c WHERE c.data_as_of = q.data_as_of AND c.mode = q.mode"
    " AND c.rank = q.rank AND c.team_color_id = ?)"
)


def _scope(formation: str | None, team_color_id: int | None) -> tuple[str, tuple]:
    if team_color_id is not None:
        return _BY_TEAM_COLOR, (team_color_id,)
    return "q.formation_match = 1 AND s.formation = ?", (formation,)


def top_ranker_squad(
    conn: sqlite3.Connection,
    formation: str | None = None,
    mode: str = "1vs1",
    *,
    team_color_id: int | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[str, Any] | None:
    """Highest-ranked ranker of the latest squad snapshot who plays `formation` (actual line-up first),
    or who has `team_color_id`."""
    as_of = squad_snapshot(conn, mode=mode)
    if as_of is None:
        return None
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    r = cur.execute(
        "SELECT q.rank, q.ouid, q.match_id, q.inferred_formation, q.formation_match, s.elo, s.wins, s.draws, s.losses,"
        " s.team_color_name, t.match_result, m.match_date"
        " FROM ranker_squad q JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
        " LEFT JOIN match_team t ON t.match_id = q.match_id AND t.ouid = q.ouid"
        " LEFT JOIN match m ON m.match_id = q.match_id"
        " WHERE q.data_as_of = ? AND q.mode = ? AND q.match_order = 0 AND q.accepted = 1 AND "
        + (_BY_TEAM_COLOR if team_color_id is not None else "s.formation = ?")
        + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= ?))"
        + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < ?))"
        # 포메이션: 실제 배치가 맞는 랭커 먼저 / 팀컬러: 순위만
        + (" ORDER BY q.rank LIMIT 1" if team_color_id is not None else " ORDER BY q.formation_match DESC, q.rank LIMIT 1"),
        (as_of, mode, team_color_id if team_color_id is not None else formation,
         squad_value_min, squad_value_min, squad_value_max, squad_value_max),
    ).fetchone()
    if r is None:
        return None
    players = _with_new_traits(conn, [_player(p) for p in cur.execute(_PLAYERS, (r["match_id"], r["ouid"]))])
    prices, salaries = _card_values(conn, {p["sp_id"] for p in players})
    priced = [prices[(p["sp_id"], p["grade"])] for p in players if (p["sp_id"], p["grade"]) in prices]
    players = [
        {
            **p,
            "salary": salaries.get(p["sp_id"]),
            **({"price": format_bp(prices[(p["sp_id"], p["grade"])])} if (p["sp_id"], p["grade"]) in prices else {}),
        }
        for p in players
    ]  # 툴팁의 시세·급여
    return {
        "rank": r["rank"], "elo": r["elo"], "wins": r["wins"], "draws": r["draws"], "losses": r["losses"],
        "team_color": r["team_color_name"], "played_formation": r["inferred_formation"],
        "formation_match": bool(r["formation_match"]), "result": r["match_result"], "score": _score(conn, r["match_id"], r["ouid"]),
        "match_date": r["match_date"], "data_as_of": as_of,
        # 선발 11명의 최신 시세 합 (시세를 모르는 선수는 빼고, 그 수는 unpriced)
        "squad_value": format_bp(sum(priced)) if priced else None, "unpriced": len(players) - len(priced),
        "players": players,
    }  # fmt: skip


def ranker_squad(conn: sqlite3.Connection, rank: int, mode: str = "1vs1") -> dict[str, Any]:
    """The base-match starters of the ranker at exactly `rank` in the latest squad snapshot.
    No squad collected for that rank -> no "lineup" (never a neighbouring rank)."""
    as_of = squad_snapshot(conn, mode=mode)
    rows = conn.execute(
        "SELECT s.formation, s.team_color_name, p.sp_id, mp.name, ms.name, se.class_name, p.sp_grade, p.sp_position, q.inferred_formation"
        " FROM ranker_squad q JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
        " JOIN match_player p ON p.match_id = q.match_id AND p.ouid = q.ouid AND p.starter = 1"
        " LEFT JOIN meta_position mp ON mp.sp_position = p.sp_position"
        " LEFT JOIN meta_spid ms ON ms.sp_id = p.sp_id LEFT JOIN meta_season se ON se.season_id = p.season_id"
        " WHERE q.data_as_of = ? AND q.mode = ? AND q.rank = ? AND q.match_order = 0 AND q.accepted = 1"
        " ORDER BY p.sp_position",
        (as_of, mode, rank),
    ).fetchall()
    if not rows:
        return {"rank": rank, "data_as_of": as_of, "lineup": None, "note": f"{rank}위 랭커의 스쿼드는 수집하지 않았다 (다른 순위로 대신하지 않는다)"}
    return {
        "rank": rank, "data_as_of": as_of, "formation": rows[0][0], "team_color": rows[0][1], "played_formation": rows[0][8],
        "lineup": [{"sp_id": r[2], "position": r[3], "code": r[7], "player": r[4], "season": r[5], "grade": r[6]} for r in rows],
    }  # fmt: skip


def best_eleven(
    conn: sqlite3.Connection,
    formation: str | None = None,
    mode: str = "1vs1",
    *,
    team_color_id: int | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[str, Any] | None:
    """Most used season card at each position of the most common layout (one card per player), over the latest
    snapshot's squads that actually played `formation` (or of rankers with `team_color_id`, any formation).
    Counted per card regardless of grade (no grade shown)."""
    as_of = squad_snapshot(conn, mode=mode)
    if as_of is None:
        return None
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    where, args = _scope(formation, team_color_id)
    rows = cur.execute(
        "SELECT q.rank, p.sp_position, p.pid, p.sp_id FROM ranker_squad q"
        " JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
        " JOIN match_player p ON p.match_id = q.match_id AND p.ouid = q.ouid AND p.starter = 1"
        " WHERE q.data_as_of = ? AND q.mode = ? AND q.match_order = 0 AND q.accepted = 1 AND " + where
        + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= ?))"
        + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < ?))",
        (as_of, mode, *args, squad_value_min, squad_value_min, squad_value_max, squad_value_max),
    ).fetchall()
    squads: dict[int, list[int]] = defaultdict(list)
    at: dict[int, Counter[int]] = defaultdict(Counter)  # 포지션 → 시즌 카드(sp_id)별 사용 수
    for r in rows:
        squads[r["rank"]].append(r["sp_position"])
        at[r["sp_position"]][r["sp_id"]] += 1  # 시즌 카드 단위 (같은 선수라도 시즌이 다르면 다른 카드)
    layouts = Counter(tuple(sorted(p)) for p in squads.values() if len(p) == 11)
    if not layouts:
        return None
    layout = layouts.most_common(1)[0][0]
    used: set[int] = set()
    players = []
    for pos in layout:
        sp_id = next((sp for sp, _ in at[pos].most_common() if sp % 1_000_000 not in used), None)  # 같은 선수는 한 자리만
        if sp_id is None:
            continue
        pid = sp_id % 1_000_000
        used.add(pid)
        p = cur.execute(
            "SELECT sp.name, ss.class_name, ss.season_img FROM meta_spid sp"
            " LEFT JOIN meta_season ss ON ss.season_id = ? WHERE sp.sp_id = ?",
            (sp_id // 1_000_000, sp_id),
        ).fetchone()
        players.append({
            "sp_id": sp_id, "pid": pid, "position": pos, "name": p["name"] if p else None,
            "season": p["class_name"] if p else None, "season_img": (p["season_img"] or None) if p else None,
            "rankers": at[pos][sp_id],
        })  # fmt: skip
    _, salaries = _card_values(conn, {p["sp_id"] for p in players})
    players = [{**p, "salary": salaries.get(p["sp_id"])} for p in players]
    return {"squads": len(squads), "layout": list(layout), "layout_squads": layouts[layout], "data_as_of": as_of,
            "players": _with_new_traits(conn, players)}


def role_slots(conn: sqlite3.Connection, formation: str, mode: str = "1vs1") -> tuple[dict[str, int], int]:
    """Role → number of starters in `formation` ({"GK": 1, "CB": 2, "DM": 2, …}, squads with that layout),
    from the best XI's layout. ({}, 0) if no squad played the formation."""
    best = best_eleven(conn, formation, mode)
    if best is None:
        return {}, 0
    counts = Counter(_POSITION_ROLE[p] for p in best["layout"])
    order = list(ROLES)
    return dict(sorted(counts.items(), key=lambda kv: order.index(kv[0]))), best["layout_squads"]


def formation_matchups(
    conn: sqlite3.Connection, formation: str, table: FormationTable | None = None, match_type: int = OFFICIAL_MATCH
) -> dict[str, Any]:
    """Results of `formation` against each opponent formation, over every stored match where both
    starting line-ups are known (formations inferred from positions, both sides counted)."""
    UsageStore(conn)
    matchups = all_formation_matchups(conn, table or FormationTable.load(), match_type)
    return matchups.get(formation, {"games": 0, "opponents": []})


def all_formation_matchups(
    conn: sqlite3.Connection, table: FormationTable, match_type: int = OFFICIAL_MATCH
) -> dict[str, dict[str, Any]]:
    """Aggregate results for both sides in one pass over the match history of one match type (50 공식경기, 52 감독모드)."""
    positions: dict[tuple[str, str], list[int]] = defaultdict(list)
    for match_id, ouid, pos in conn.execute(
        "SELECT p.match_id, p.ouid, p.sp_position FROM match_player p JOIN match m ON m.match_id = p.match_id"
        " WHERE m.match_type = ? AND p.sp_position != ?",
        (match_type, SUB),
    ):
        positions[(match_id, ouid)].append(pos)
    sides: dict[str, list[tuple[str, str | None]]] = defaultdict(list)
    results = {(m, o): res for m, o, res in conn.execute("SELECT match_id, ouid, match_result FROM match_team")}
    for (match_id, ouid), pos in positions.items():
        if len(pos) == 11:
            sides[match_id].append((ouid, table.infer(pos)))
    tallies: dict[str, dict[str, Counter[str]]] = defaultdict(lambda: defaultdict(Counter))
    for match_id, pair in sides.items():
        if len(pair) != 2:
            continue
        for (me, mine), (_, theirs) in (pair, pair[::-1]):
            result = results.get((match_id, me))
            if mine and theirs and result in ("승", "무", "패"):
                tallies[mine][theirs][result] += 1
    matchups = {}
    for formation, tally in tallies.items():
        rows = [
            {"opponent": opp, "games": sum(c.values()), "wins": c["승"], "draws": c["무"], "losses": c["패"],
             "win_rate": round(c["승"] / sum(c.values()), 4)}
            for opp, c in tally.items()
        ]  # fmt: skip
        rows.sort(key=lambda r: (-r["games"], r["opponent"]))
        matchups[formation] = {"games": sum(r["games"] for r in rows), "opponents": rows}
    return matchups
