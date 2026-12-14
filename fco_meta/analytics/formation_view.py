"""What the web page shows for one formation or one team color: a top ranker's squad, the rankers'
best XI and (formations) the results against each opponent formation."""

from __future__ import annotations

import json
import sqlite3
from collections import Counter, defaultdict
from typing import Any

from ..market.roles import ROLES
from ..openapi import MATCH_TYPES, OFFICIAL_MATCH
from ..pipeline.formation import SUB, FormationTable
from ..market.money import format_bp
from ..tiers import tier_name_from_icon
from .query import _card_values, card_name, query_squads, ranker_stats_summary, squad_snapshot, SquadQuery
from .usage import _POSITION_ROLE, ALL_RANKERS, UsageStore

_PLAYERS = """
SELECT p.sp_id, p.pid, p.sp_position, p.sp_grade, p.sp_rating, sp.name, ss.class_name, ss.season_img
FROM match_player p
LEFT JOIN meta_spid sp ON sp.sp_id = p.sp_id
LEFT JOIN meta_season ss ON ss.season_id = p.season_id
WHERE p.match_id = ? AND p.ouid = ? AND p.starter = 1
ORDER BY p.sp_position
"""


def _player(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    return {
        "sp_id": row["sp_id"], "pid": row["pid"], "position": row["sp_position"], "name": row["name"] or card_name(conn, row["sp_id"]),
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
        "SELECT q.rank, q.ouid, q.match_id, q.inferred_formation, q.formation_match, s.nickname, s.tier_icon, s.elo, s.wins, s.draws, s.losses,"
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
    players = _with_new_traits(conn, [_player(conn, p) for p in cur.execute(_PLAYERS, (r["match_id"], r["ouid"]))])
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
        "rank": r["rank"], "nickname": r["nickname"], "tier": tier_name_from_icon(r["tier_icon"]),
        "elo": r["elo"], "wins": r["wins"], "draws": r["draws"], "losses": r["losses"],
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
        "SELECT s.formation, s.team_color_name, p.sp_id, mp.name, ms.name, se.class_name, p.sp_grade, p.sp_position,"
        " q.inferred_formation, s.nickname, s.elo, s.tier_icon, s.wins, s.draws, s.losses, s.squad_value, se.season_img"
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
    first = rows[0]
    prices, salaries = _card_values(conn, {r[2] for r in rows})
    lineup = _with_new_traits(conn, [
        {
            "sp_id": r[2],
            "position": r[3],
            "code": r[7],
            "player": r[4] or card_name(conn, r[2]),
            "season": r[5],
            "season_img": r[16] or None,
            "grade": r[6],
            "salary": salaries.get(r[2]),
            **({"price": format_bp(prices[(r[2], r[6])])} if (r[2], r[6]) in prices else {}),
        }
        for r in rows
    ])
    sals = [p["salary"] for p in lineup if p.get("salary") is not None]
    return {
        "rank": rank, "data_as_of": as_of, "nickname": first[9], "elo": first[10],
        "tier": tier_name_from_icon(first[11]), "wins": first[12], "draws": first[13], "losses": first[14],
        "squad_value": format_bp(first[15]) if first[15] else None,
        "total_salary": sum(sals) if len(sals) == len(lineup) else None,
        "formation": first[0], "team_color": first[1], "played_formation": first[8],
        "lineup": lineup,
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

    def _load(where_sql: str, where_args: tuple) -> tuple[dict[int, list[int]], dict[int, Counter[int]]]:
        rows = cur.execute(
            "SELECT q.rank, p.sp_position, p.pid, p.sp_id FROM ranker_squad q"
            " JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
            " JOIN match_player p ON p.match_id = q.match_id AND p.ouid = q.ouid AND p.starter = 1"
            " WHERE q.data_as_of = ? AND q.mode = ? AND q.match_order = 0 AND q.accepted = 1 AND " + where_sql
            + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= ?))"
            + " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < ?))",
            (as_of, mode, *where_args, squad_value_min, squad_value_min, squad_value_max, squad_value_max),
        ).fetchall()
        loaded_squads: dict[int, list[int]] = defaultdict(list)
        loaded_at: dict[int, Counter[int]] = defaultdict(Counter)
        for r in rows:
            loaded_squads[r["rank"]].append(r["sp_position"])
            loaded_at[r["sp_position"]][r["sp_id"]] += 1
        return loaded_squads, loaded_at

    where, args = _scope(formation, team_color_id)
    squads, at = _load(where, args)
    layouts = Counter(tuple(sorted(p)) for p in squads.values() if len(p) == 11)
    if formation is not None and team_color_id is None:
        matched = sum(layouts.values())
        if matched < 20:
            total = cur.execute(
                "SELECT COUNT(*) FROM ranker_squad q JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
                " WHERE q.data_as_of = ? AND q.mode = ? AND q.match_order = 0 AND q.accepted = 1 AND s.formation = ?"
                " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value >= ?))"
                " AND (? IS NULL OR (s.squad_value IS NOT NULL AND s.squad_value < ?))",
                (as_of, mode, formation, squad_value_min, squad_value_min, squad_value_max, squad_value_max),
            ).fetchone()[0]
            if total >= 10 and matched < total * 0.1:
                squads, at = _load("s.formation = ?", (formation,))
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
            "sp_id": sp_id, "pid": pid, "position": pos, "name": p["name"] if p else card_name(conn, sp_id),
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
    lineups = conn.execute(
        "SELECT lineups.match_id, t.match_result, lineups.positions FROM ("
        " SELECT m.match_id, p.ouid, GROUP_CONCAT(p.sp_position) AS positions"
        " FROM match m JOIN match_player p ON p.match_id = m.match_id"
        " WHERE m.match_type = ? AND p.sp_position != ?"
        " GROUP BY m.match_id, p.ouid HAVING COUNT(*) = 11"
        ") lineups LEFT JOIN match_team t USING (match_id, ouid)",
        (match_type, SUB),
    )
    sides: dict[str, list[tuple[str | None, str | None]]] = defaultdict(list)
    formations: dict[str, str | None] = {}
    for match_id, result, positions in lineups:
        if positions not in formations:
            formations[positions] = table.infer(map(int, positions.split(",")))
        sides[match_id].append((result, formations[positions]))
    tallies: dict[str, dict[str, Counter[str]]] = defaultdict(lambda: defaultdict(Counter))
    for pair in sides.values():
        if len(pair) != 2:
            continue
        for (result, mine), (_, theirs) in (pair, pair[::-1]):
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


PICK_ROLE_GROUPS: dict[str, tuple[str, ...] | None] = {
    "전체": None,
    "ST": ("ST", "CF"),
    "RW·LW": ("RW", "LW"),
    "CAM": ("CAM", "RAM", "LAM"),
    "RM·LM": ("RM", "LM"),
    "CM": ("CM",),
    "DM": ("DM",),
    "RB": ("RB", "RWB"),
    "CB": ("CB",),
    "LB": ("LB", "LWB"),
    "GK": ("GK",),
}


def scope_match_metrics(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    formation: str | None = None,
    team_color_id: int | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
) -> dict[str, Any] | None:
    """Aggregate team-level match statistics from stored base matches for a formation / team color."""
    as_of = squad_snapshot(conn, mode=mode)
    if as_of is None:
        return None
    clauses = ["q.data_as_of = ?", "q.mode = ?", "q.match_order = 0", "q.accepted = 1"]
    args: list[Any] = [as_of, mode]
    if formation is not None:
        clauses.append("s.formation = ?")
        args.append(formation)
    if team_color_id is not None:
        clauses.append(_BY_TEAM_COLOR)
        args.append(team_color_id)
    if squad_value_min is not None:
        clauses.append("s.squad_value IS NOT NULL AND s.squad_value >= ?")
        args.append(squad_value_min)
    if squad_value_max is not None:
        clauses.append("s.squad_value IS NOT NULL AND s.squad_value < ?")
        args.append(squad_value_max)

    rows = conn.execute(
        "SELECT q.rank, q.match_id, q.ouid, t.match_result, t.match_end_type, t.detail"
        " FROM ranker_squad q JOIN ranker_snapshot s USING (data_as_of, mode, rank)"
        " LEFT JOIN match_team t ON t.match_id = q.match_id AND t.ouid = q.ouid"
        " WHERE " + " AND ".join(clauses),
        args,
    ).fetchall()
    if not rows:
        return None

    match_ids = sorted({r[1] for r in rows if r[1]})
    opp_goals: dict[tuple[str, str], int | None] = {}
    opp_shootout: dict[tuple[str, str], int | None] = {}
    if match_ids:
        marks = ",".join("?" * len(match_ids))
        by_match: dict[str, list[tuple[str, str | None]]] = defaultdict(list)
        for mid, ouid, detail_raw in conn.execute(
            f"SELECT match_id, ouid, detail FROM match_team WHERE match_id IN ({marks})",
            match_ids,
        ):
            by_match[mid].append((ouid, detail_raw))
        for _, match_id, my_ouid, _, _, _ in rows:
            for other_ouid, raw in by_match.get(match_id, ()):
                if other_ouid != my_ouid:
                    d = json.loads(raw) if raw else {}
                    sh = d.get("shoot") or {}
                    opp_goals[(match_id, my_ouid)] = sh.get("goalTotal")
                    opp_shootout[(match_id, my_ouid)] = sh.get("shootOutScore")
                    break

    matches = len(rows)
    errors = shootouts = shootout_wins = shoot_known = 0
    gf: list[int] = []
    ga: list[int] = []
    shots: list[int] = []
    eff_shots = shot_totals_for_eff = goals_for_conv = 0
    possessions: list[float] = []
    pass_try = pass_success = 0
    route_goals = 0
    routes: Counter[str] = Counter()

    for _, match_id, ouid, res, end_type, detail_raw in rows:
        is_error = end_type == 3
        if is_error:
            errors += 1
        d = json.loads(detail_raw) if detail_raw else {}
        sh = d.get("shoot") or {}
        ps = d.get("pass") or {}
        md = d.get("matchDetail") or {}

        g_mine = sh.get("goalTotal")
        g_theirs = opp_goals.get((match_id, ouid))
        if not is_error and g_mine is not None:
            gf.append(int(g_mine))
        if not is_error and g_theirs is not None:
            ga.append(int(g_theirs))

        if "shootTotal" in sh or "shootOutScore" in sh:
            shoot_known += 1
        if (sh.get("shootOutScore") or 0) > 0 or (opp_shootout.get((match_id, ouid)) or 0) > 0:
            shootouts += 1
            if res == "승":
                shootout_wins += 1

        if (st := sh.get("shootTotal")) is not None:
            shots.append(int(st))
            shot_totals_for_eff += int(st)
            if sh.get("effectiveShootTotal") is not None:
                eff_shots += int(sh["effectiveShootTotal"])
            if g_mine is not None:
                goals_for_conv += int(g_mine)

        if any(k in sh for k in ("goalInPenalty", "goalOutPenalty", "goalHeading", "goalFreekick", "goalPenaltyKick")) and (g_mine or 0) > 0:
            route_goals += int(g_mine or 0)
            for rk, fk in (
                ("in_penalty", "goalInPenalty"),
                ("out_penalty", "goalOutPenalty"),
                ("heading", "goalHeading"),
                ("freekick", "goalFreekick"),
                ("penalty", "goalPenaltyKick"),
            ):
                routes[rk] += int(sh.get(fk) or 0)

        if (pos := md.get("possession")) is not None:
            possessions.append(float(pos))
        if (pt := ps.get("passTry")) is not None:
            pass_try += int(pt)
            pass_success += int(ps.get("passSuccess") or 0)

    out: dict[str, Any] = {
        "matches": matches,
        "errors": errors,
        "error_match_rate": round(errors / matches, 4),
        "avg_goals_for": round(sum(gf) / len(gf), 2) if gf else None,
        "avg_goals_against": round(sum(ga) / len(ga), 2) if ga else None,
        "avg_shots": round(sum(shots) / len(shots), 2) if shots else None,
        "shot_accuracy": round(eff_shots / shot_totals_for_eff, 4) if shot_totals_for_eff else None,
        "goal_conversion": round(goals_for_conv / shot_totals_for_eff, 4) if shot_totals_for_eff else None,
        "avg_possession": round(sum(possessions) / len(possessions), 1) if possessions else None,
        "pass_success_rate": round(pass_success / pass_try, 4) if pass_try else None,
        "shootouts": shootouts,
        "shootout_rate": round(shootouts / shoot_known, 4) if shoot_known else None,
        "shootout_win_rate": round(shootout_wins / shootouts, 4) if shootouts else None,
    }
    if route_goals > 0:
        out["goal_routes"] = {k: round(routes[k] / route_goals, 4) for k in ("in_penalty", "out_penalty", "heading", "freekick", "penalty")}
    return out


def position_picks(
    conn: sqlite3.Connection,
    *,
    mode: str = "1vs1",
    team_color_id: int = ALL_RANKERS,
    formation: str | None = None,
    role: str | None = None,
    squad_value_min: int | None = None,
    squad_value_max: int | None = None,
    limit: int = 15,
) -> dict[str, Any]:
    """Ranker card pick-rate table by role group (similar to fc-info ranker-pick)."""
    role_key = role if role in PICK_ROLE_GROUPS else "전체"
    roles = PICK_ROLE_GROUPS[role_key]
    q = SquadQuery(
        team_color_id=team_color_id,
        formation=formation,
        squad_value_min=squad_value_min,
        squad_value_max=squad_value_max,
        roles=roles,
        mode=mode,
    )
    res = query_squads(conn, q, "card", sort_by="rankers", min_rankers=1, limit=limit)
    rows = res["rows"]
    sp_ids = [int(r["key"]) for r in rows]
    meta: dict[int, dict[str, Any]] = {}
    if sp_ids:
        marks = ",".join("?" * len(sp_ids))
        for sp_id, name, cls_name, s_img in conn.execute(
            "SELECT sp.sp_id, sp.name, ss.class_name, ss.season_img"
            " FROM meta_spid sp LEFT JOIN meta_season ss ON ss.season_id = sp.sp_id / 1000000"
            f" WHERE sp.sp_id IN ({marks})",
            sp_ids,
        ):
            meta[int(sp_id)] = {"player": name.strip(), "season": cls_name, "season_img": s_img or None}
        try:
            for sp_id, ovr in conn.execute(f"SELECT spid, ovr FROM card WHERE spid IN ({marks})", sp_ids):
                meta.setdefault(int(sp_id), {})["ovr"] = ovr
        except sqlite3.OperationalError:
            pass
        try:
            for sp_id, lf, rf in conn.execute(f"SELECT spid, left_foot, right_foot FROM card_detail WHERE spid IN ({marks})", sp_ids):
                entry = meta.setdefault(int(sp_id), {})
                entry["left_foot"] = lf
                entry["right_foot"] = rf
        except sqlite3.OperationalError:
            pass

    role_positions = {code for r in (roles or ROLES.keys()) for code in ROLES.get(r, ())}
    match_type = MATCH_TYPES.get(mode, OFFICIAL_MATCH)
    out_rows = []
    for r in rows:
        sp_id = int(r["key"])
        info = meta.get(sp_id, {})
        price_bp = r.get("price_bp")
        stats = ranker_stats_summary(conn, {sp_id}, role_positions, match_type=match_type)
        out_rows.append({
            "sp_id": sp_id,
            "pid": sp_id % 1_000_000,
            "player": info.get("player") or card_name(conn, sp_id),
            "season": info.get("season"),
            "season_img": info.get("season_img"),
            "grade": r.get("top_grade"),
            "rankers": r["rankers"],
            "usage_rate": r["usage_rate"],
            "win_rate": r["win_rate"],
            "season_win_rate": r["season_win_rate"],
            "price_bp": price_bp,
            "price": format_bp(price_bp) if price_bp is not None else None,
            "salary": r.get("salary"),
            "ovr": info.get("ovr"),
            "left_foot": info.get("left_foot"),
            "right_foot": info.get("right_foot"),
            "low_sample": r["rankers"] <= 2,
            **({"top10000_stats": stats} if stats else {}),
        })
    return {
        "data_as_of": res["data_as_of"],
        "squads": res["squads"],
        "role": role_key,
        "roles": list(PICK_ROLE_GROUPS),
        "rows": out_rows,
    }
