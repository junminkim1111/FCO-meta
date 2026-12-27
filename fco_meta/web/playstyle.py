"""@구단주명으로 불러온 유저의 최근 경기(최대 20)로 플레이스타일·득실점을 집계한다 (넥슨 Open API, 경기 수 + 1~3회 호출).

경기 원본은 모델에 넘기지 않고 여기서 요약한다: 승무패·득실점, 득점·실점 경로, 슈팅·패스 종류 비중과 성공률, 점유율, 수비, 많이 넣은 선수.
"""

from __future__ import annotations

import math
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from typing import Any

from ..analytics.rankers import (
    _DEFAULT_POS_RATING_STD_MANAGER,
    _DEFAULT_POS_RATING_STD_OFFICIAL,
    _DEFAULT_POS_RATINGS_MANAGER,
    _DEFAULT_POS_RATINGS_OFFICIAL,
    _DEFAULT_ROLE_STATS_MANAGER,
    _DEFAULT_ROLE_STATS_OFFICIAL,
    role_of_position,
)
from ..pipeline.formation import POSITION_NAMES, SUB
from .team import MANAGER_MATCH_TYPE, MATCH_TYPES, card_name, learn_new_cards, match_id_time

MAX_MATCHES = 20
MIN_OFFICIAL = 5  # 공식경기가 이보다 적으면 친선경기도 더한다
_GOAL_TIME_STEP = 1 << 24

GOAL_ROUTES = {"헤더": "goalHeading", "프리킥": "goalFreekick", "페널티킥": "goalPenaltyKick",
               "박스 안": "goalInPenalty", "박스 밖": "goalOutPenalty"}  # fmt: skip
SHOT_ROUTES = {"헤더": "shootHeading", "프리킥": "shootFreekick", "페널티킥": "shootPenaltyKick",
               "박스 안": "shootInPenalty", "박스 밖": "shootOutPenalty"}  # fmt: skip
PASSES = {"짧은 패스": "shortPass", "긴 패스": "longPass", "로빙 패스": "bouncingLobPass", "땅볼 패스": "drivenGroundPass",
          "스루 패스": "throughPass", "로빙 스루 패스": "lobbedThroughPass"}  # fmt: skip

_FALLBACK_POS_RATINGS_OFFICIAL: dict[int, float] = {
    0: 6.135, 1: 6.197, 2: 6.315, 3: 6.277, 4: 6.092, 5: 6.301, 6: 6.088, 7: 6.280, 8: 6.317,
    9: 6.848, 10: 6.832, 11: 6.879, 12: 6.916, 13: 6.868, 14: 7.009, 15: 6.896, 16: 6.923,
    17: 6.788, 18: 7.675, 19: 6.798,
    20: 7.904, 21: 7.933, 22: 7.661, 23: 6.756, 24: 7.787, 25: 7.911, 26: 7.836, 27: 6.738,
}
_FALLBACK_POS_RATINGS_MANAGER: dict[int, float] = {
    0: 6.199, 1: 6.430, 2: 6.424, 3: 6.451, 4: 6.438, 5: 6.407, 6: 6.427, 7: 6.434, 8: 6.440,
    9: 6.484, 10: 6.448, 11: 6.437, 12: 6.491, 13: 6.565, 14: 6.503, 15: 6.541, 16: 6.461,
    17: 6.514, 18: 6.681, 19: 6.510,
    20: 6.935, 21: 6.990, 22: 6.945, 23: 6.575, 24: 6.980, 25: 6.974, 26: 6.982, 27: 6.398,
}


_ROLE_WEIGHTS: dict[str, dict[str, float]] = {
    "fw": {"rating": 0.35, "ga": 0.30, "conv": 0.20, "drib_r": 0.10, "pass_r": 0.05},
    "am_w": {"rating": 0.35, "ga": 0.25, "pass_r": 0.15, "drib_r": 0.15, "conv": 0.10},
    "dm_cm": {"rating": 0.35, "pass_r": 0.20, "def_act": 0.20, "poss_r": 0.15, "ga": 0.10},
    "fb": {"rating": 0.35, "def_act": 0.20, "tack_r": 0.15, "poss_r": 0.15, "pass_r": 0.15},
    "cb": {"rating": 0.35, "def_act": 0.25, "tack_r": 0.15, "poss_r": 0.15, "pass_r": 0.10},
    "gk": {"rating": 0.50, "defending": 0.35, "pass_r": 0.15},
}


def _clamp(val: float, lo: float = -2.5, hi: float = 2.5) -> float:
    return lo if val < lo else (hi if val > hi else val)


def _format_award_reason(metric: str, val: float, z: float, is_best: bool) -> str:
    pct = round(val * 100)
    if is_best:
        if metric == "ga":
            return f"공격 포인트 폭발 · {val:.1f}/경기" if z >= 1.0 else f"공격 포인트 우수 · {val:.1f}/경기"
        if metric == "conv":
            return f"결정력 우수 · {pct}%"
        if metric == "pass_r":
            return f"패스 안정감 · {pct}%"
        if metric == "drib_r":
            return f"드리블 돌파 우수 · {pct}%"
        if metric == "poss_r":
            return f"경합 우위 · {pct}%"
        if metric == "tack_r":
            return f"태클 정확도 우수 · {pct}%"
        if metric == "def_act":
            return f"수비 관여 최상 · {val:.1f}회/경기" if z >= 1.0 else f"수비 관여 우수 · {val:.1f}회/경기"
        return f"선방 기여 우수 · {val:.1f}회/경기"
    if metric == "ga":
        return f"공격 포인트 부진 · {val:.1f}/경기"
    if metric == "conv":
        return f"결정력 저조 · {pct}%"
    if metric == "pass_r":
        return f"패스 미스 잦음 · {pct}%"
    if metric == "drib_r":
        return f"드리블 손실 잦음 · {pct}%"
    if metric == "poss_r":
        return f"경합 열세 · {pct}%"
    if metric == "tack_r":
        return f"태클 성공률 저조 · {pct}%"
    if metric == "def_act":
        return f"수비 관여 낮음 · {val:.1f}회/경기"
    return f"선방 기여 낮음 · {val:.1f}회/경기"


def _build_award_reasons(
    metric_z: dict[str, float],
    metric_vals: dict[str, float],
    *,
    is_best: bool,
    games: int,
    delta: float,
    mom: int,
    yellow: int,
    red: int,
    consistency_adj: float,
) -> list[str]:
    reasons: list[str] = []
    if is_best:
        picks = sorted(
            ((k, z) for k, z in metric_z.items() if k != "rating" and z >= 0.4),
            key=lambda kv: -kv[1],
        )
        for k, z in picks[:2]:
            reasons.append(_format_award_reason(k, metric_vals[k], z, True))
        if len(reasons) < 2 and (mom >= 2 or (games >= 2 and mom / games >= 0.5)):
            reasons.append(f"MOM {mom}회")
        if len(reasons) < 2 and consistency_adj > 0:
            reasons.append("기복 적음")
        if not reasons:
            reasons.append("포지션 대비 평점 우위" if delta >= 0.25 else "팀 내 상대적 기여도 최상")
        return reasons[:2]

    if red > 0:
        reasons.append(f"퇴장 {red}회")
    picks = sorted(
        ((k, z) for k, z in metric_z.items() if k != "rating" and z <= -0.4),
        key=lambda kv: kv[1],
    )
    for k, z in picks:
        if len(reasons) >= 2:
            break
        reasons.append(_format_award_reason(k, metric_vals[k], z, False))
    if len(reasons) < 2 and yellow >= 2:
        reasons.append(f"경고 {yellow}회")
    if len(reasons) < 2 and consistency_adj < 0:
        reasons.append("기복 큼")
    if not reasons:
        reasons.append("포지션 대비 평점 낮음" if delta <= -0.25 else "팀 내 상대적 기여도 낮음")
    return reasons[:2]


def _pos_line(pos_code: int) -> str:
    if pos_code == 0:
        return "gk"
    if 1 <= pos_code <= 8:
        return "df"
    if 9 <= pos_code <= 19:
        return "mf"
    return "fw"


def recent_matches(api: Any, ouid: str, mode: str = "official") -> list[tuple[str, str]]:
    """[(match_id, 경기 종류)] newest first: manager (52) when mode='manager', else official 1vs1 + friendlies."""
    if mode == "manager":
        return [(m, "감독모드") for m in api.user_matches(ouid, MANAGER_MATCH_TYPE, limit=MAX_MATCHES)]
    found = [(m, MATCH_TYPES[50]) for m in api.user_matches(ouid, 50, limit=MAX_MATCHES)]
    if len(found) < MIN_OFFICIAL:
        for match_type, name in MATCH_TYPES.items():
            if match_type != 50:
                found += [(m, name) for m in api.user_matches(ouid, match_type, limit=MAX_MATCHES)]
        found.sort(key=lambda m: match_id_time(m[0]) or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    return found[:MAX_MATCHES]


def _decode_goal_minute(raw_time: int | None) -> str | None:
    if raw_time is None or not isinstance(raw_time, (int, float)):
        return None
    val = int(raw_time)
    if val < 0:
        return None
    if val < _GOAL_TIME_STEP:
        sec = val
    elif val < 2 * _GOAL_TIME_STEP:
        sec = (val - _GOAL_TIME_STEP) + 45 * 60
    elif val < 3 * _GOAL_TIME_STEP:
        sec = (val - 2 * _GOAL_TIME_STEP) + 90 * 60
    elif val < 4 * _GOAL_TIME_STEP:
        sec = (val - 3 * _GOAL_TIME_STEP) + 105 * 60
    else:
        return "PK"
    return f"{max(1, sec // 60)}'"


def _rate_pct(succ: float | None, tries: float | None) -> float | None:
    if tries is None or tries <= 0 or succ is None:
        return None
    return round(float(succ) / float(tries) * 100.0, 1)


def _side_boxscore(side: dict[str, Any] | None) -> dict[str, Any] | None:
    if not side:
        return None
    md = side.get("matchDetail") or {}
    sh = side.get("shoot") or {}
    pa = side.get("pass") or {}
    df = side.get("defence") or {}
    offside = md.get("offsideCount")
    if offside is None:
        offside = md.get("OffsideCount")
    avg_rating = md.get("averageRating")
    return {
        "possession": md.get("possession"),
        "avg_rating": round(float(avg_rating), 2) if avg_rating is not None else None,
        "shoot": sh.get("shootTotal"),
        "effective_shoot": sh.get("effectiveShootTotal"),
        "goals": sh.get("goalTotal"),
        "pass_try": pa.get("passTry"),
        "pass_success": pa.get("passSuccess"),
        "pass_rate": _rate_pct(pa.get("passSuccess"), pa.get("passTry")),
        "tackle_try": df.get("tackleTry"),
        "tackle_success": df.get("tackleSuccess"),
        "tackle_rate": _rate_pct(df.get("tackleSuccess"), df.get("tackleTry")),
        "dribble": md.get("dribble"),
        "corner": md.get("cornerKick"),
        "foul": md.get("foul"),
        "yellow": md.get("yellowCards"),
        "red": md.get("redCards"),
        "offside": offside,
        "controller": md.get("controller"),
    }


def _match_players(side: dict[str, Any], names: dict[int, str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for p in side.get("player") or []:
        st = p.get("status") or {}
        pos = int(p.get("spPosition", SUB))
        rating_raw = st.get("spRating")
        goal = int(st.get("goal") or 0)
        assist = int(st.get("assist") or 0)
        if pos == SUB and (rating_raw is None or float(rating_raw) <= 0) and goal == 0 and assist == 0:
            continue
        sp_id = int(p["spId"])
        rows.append({
            "sp_id": sp_id,
            "name": names.get(sp_id, str(sp_id)),
            "pos": "SUB" if pos == SUB else POSITION_NAMES.get(pos, str(pos)),
            "grade": int(p["spGrade"]) if p.get("spGrade") is not None else None,
            "rating": round(float(rating_raw), 1) if rating_raw is not None else None,
            "goal": goal,
            "assist": assist,
            "shoot": int(st.get("shoot") or 0),
            "effective_shoot": int(st.get("effectiveShoot") or 0),
            "pass_try": int(st.get("passTry") or 0),
            "pass_success": int(st.get("passSuccess") or 0),
            "tackle": int(st.get("tackle") or 0),
            "intercept": int(st.get("intercept") or 0),
            "starter": pos != SUB,
        })
    rows.sort(key=lambda r: (not r["starter"], -(r["rating"] or 0.0)))
    return rows[:18]


def _match_goals(me: dict[str, Any], them: dict[str, Any] | None, names: dict[int, str]) -> list[dict[str, Any]]:
    events: list[tuple[int, dict[str, Any]]] = []
    for label, side in (("me", me), ("opp", them)):
        if not side:
            continue
        for s in side.get("shootDetail") or []:
            if s.get("result") != 3:
                continue
            raw_time = s.get("goalTime")
            minute = _decode_goal_minute(raw_time)
            sp_raw = s.get("spId")
            sp_id = int(sp_raw) if sp_raw is not None and int(sp_raw) > 0 else None
            ast_raw = s.get("assistSpId")
            if ast_raw is None:
                ast_raw = s.get("assistSpI")
            ast_id = int(ast_raw) if ast_raw is not None and int(ast_raw) > 0 else None
            events.append((
                int(raw_time) if isinstance(raw_time, (int, float)) else 0,
                {
                    "side": label,
                    "minute": minute or "",
                    "scorer": names.get(sp_id, "") if sp_id is not None else "",
                    "assist": names.get(ast_id, "") if ast_id is not None and s.get("assist") is not False else "",
                },
            ))
    events.sort(key=lambda x: x[0])
    return [ev for _, ev in events]


def summarize(
    ouid: str,
    details: list[tuple[str, dict[str, Any]]],
    names: dict[int, str],
    *,
    mode: str = "official",
    recent_limit: int = 10,
    pos_baselines: dict[int, float] | None = None,
    stat_baselines: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """details: [(경기 종류, match-detail)]. names: sp_id → 선수 이름 (많이 넣은 선수 표시용)."""
    def_r = _DEFAULT_POS_RATINGS_MANAGER if mode == "manager" else _DEFAULT_POS_RATINGS_OFFICIAL
    def_sd = _DEFAULT_POS_RATING_STD_MANAGER if mode == "manager" else _DEFAULT_POS_RATING_STD_OFFICIAL
    def_role_stats = _DEFAULT_ROLE_STATS_MANAGER if mode == "manager" else _DEFAULT_ROLE_STATS_OFFICIAL
    pos_rating_map: dict[int, tuple[float, float]] = {p: (def_r[p], def_sd[p]) for p in range(28)}
    if pos_baselines:
        for p, mu in pos_baselines.items():
            pi = int(p)
            pos_rating_map[pi] = (float(mu), def_sd.get(pi, 0.95))
    sb_pos = (stat_baselines or {}).get("pos_rating") or {}
    for p, pair in sb_pos.items():
        if pair and len(pair) == 2:
            pos_rating_map[int(p)] = (float(pair[0]), max(0.05, float(pair[1])))
    sb_role = (stat_baselines or {}).get("role_stats") or {}
    role_stats_map: dict[str, dict[str, tuple[float, float]]] = {
        role: {**metrics, **(sb_role.get(role) or {})} for role, metrics in def_role_stats.items()
    }
    mine_total: Counter[str] = Counter()
    theirs_total: Counter[str] = Counter()
    results: Counter[str] = Counter()
    kinds: Counter[str] = Counter()
    controllers: Counter[str] = Counter()
    scorers: Counter[int] = Counter()
    player_acc: dict[int, dict[str, Any]] = {}
    valid_rating_matches = 0
    possession, rating, dates = [], [], []
    errors = shootouts = shootout_wins = shootout_losses = 0
    recent_list: list[dict[str, Any]] = []
    for kind, d in details:
        infos = d.get("matchInfo") or []
        me = next((i for i in infos if i.get("ouid") == ouid), None)
        them = next((i for i in infos if i.get("ouid") != ouid), None)
        if not me:
            continue
        kinds[kind] += 1
        dates.append(d.get("matchDate", "")[:10])
        md = me.get("matchDetail") or {}
        res = md.get("matchResult")
        is_error = md.get("matchEndType") == 3 or res not in ("승", "무", "패")
        if is_error:
            errors += 1
        else:
            results[res] += 1
        me_so = (me.get("shoot") or {}).get("shootOutScore") or 0
        them_so = ((them.get("shoot") or {}).get("shootOutScore") or 0) if them else 0
        has_shootout = me_so > 0 or them_so > 0
        if has_shootout:
            shootouts += 1
            if res == "승" or me_so > them_so:
                shootout_wins += 1
            elif res == "패" or me_so < them_so:
                shootout_losses += 1
        controllers[md.get("controller") or "?"] += 1
        if md.get("possession") is not None:
            possession.append(md["possession"])
        if md.get("averageRating") is not None:
            rating.append(md["averageRating"])
        for side, total in ((me, mine_total), (them, theirs_total)):
            if not side:
                continue
            for group in ("shoot", "pass", "defence"):
                total.update({k: v for k, v in (side.get(group) or {}).items() if isinstance(v, (int, float))})
            total.update({
                k: (side.get("matchDetail") or {}).get(k) or 0
                for k in ("dribble", "foul", "yellowCards", "redCards", "cornerKick", "offsideCount")
            })
        for p in me.get("player") or []:
            if (goals := (p.get("status") or {}).get("goal")):
                scorers[int(p["spId"])] += goals
        if not is_error:
            starters_rated: list[tuple[int, int, float, dict[str, Any], int | None]] = []
            for p in me.get("player") or []:
                pos_code = int(p.get("spPosition", SUB))
                if pos_code == SUB:
                    continue
                st = p.get("status") or {}
                r_raw = st.get("spRating")
                if r_raw is None:
                    continue
                try:
                    rv = float(r_raw)
                except (TypeError, ValueError):
                    continue
                if rv <= 0:
                    continue
                gr_val = int(p["spGrade"]) if p.get("spGrade") is not None else None
                starters_rated.append((int(p["spId"]), pos_code, rv, st, gr_val))
            if starters_rated:
                valid_rating_matches += 1
                max_r = max(x[2] for x in starters_rated)
                for sp_id, pos_code, rv, st, gr_val in starters_rated:
                    acc = player_acc.setdefault(sp_id, {
                        "games": 0, "ratings": [], "rating_sum": 0.0, "base_sum": 0.0, "delta_sum": 0.0,
                        "rating_z_sum": 0.0, "pos_counts": Counter(), "grade": None,
                        "goals": 0, "assists": 0, "shoots": 0, "eff_shoots": 0,
                        "pass_try": 0, "pass_ok": 0, "drib_try": 0, "drib_ok": 0,
                        "poss_try": 0, "poss_ok": 0, "tackle_try": 0,
                        "tackle": 0, "intercept": 0, "block": 0, "defending": 0,
                        "yellow": 0, "red": 0, "mom": 0,
                    })
                    base_r, base_sd = pos_rating_map.get(pos_code, (6.7, 0.95))
                    acc["games"] += 1
                    acc["ratings"].append(rv)
                    acc["rating_sum"] += rv
                    acc["base_sum"] += base_r
                    acc["delta_sum"] += rv - base_r
                    acc["rating_z_sum"] += _clamp((rv - base_r) / max(0.05, base_sd))
                    acc["pos_counts"][pos_code] += 1
                    if acc["grade"] is None and gr_val is not None:
                        acc["grade"] = gr_val
                    acc["goals"] += int(st.get("goal") or 0)
                    acc["assists"] += int(st.get("assist") or 0)
                    acc["shoots"] += int(st.get("shoot") or 0)
                    acc["eff_shoots"] += int(st.get("effectiveShoot") or 0)
                    acc["pass_try"] += int(st.get("passTry") or 0)
                    acc["pass_ok"] += int(st.get("passSuccess") or 0)
                    acc["drib_try"] += int(st.get("dribbleTry") or 0)
                    acc["drib_ok"] += int(st.get("dribbleSuccess") or 0)
                    acc["poss_try"] += int(st.get("ballPossesionTry") or 0)
                    acc["poss_ok"] += int(st.get("ballPossesionSuccess") or 0)
                    acc["tackle_try"] += int(st.get("tackleTry") or 0)
                    acc["tackle"] += int(st.get("tackle") or 0)
                    acc["intercept"] += int(st.get("intercept") or 0)
                    acc["block"] += int(st.get("block") or 0)
                    acc["defending"] += int(st.get("defending") or 0)
                    acc["yellow"] += int(st.get("yellowCards") or 0)
                    acc["red"] += int(st.get("redCards") or 0)
                    if rv == max_r:
                        acc["mom"] += 1
        if len(recent_list) < recent_limit:
            my_g = (me.get("shoot") or {}).get("goalTotal")
            opp_g = (them.get("shoot") or {}).get("goalTotal") if them else None
            score_str = f"{my_g}:{opp_g}" if my_g is not None and opp_g is not None else None
            recent_list.append({
                "date": d.get("matchDate", "")[:10],
                "kind": kind,
                "result": "오류" if is_error else (res or "?"),
                **({"score": score_str} if score_str else {}),
                **({"shootout": f"{me_so}:{them_so}"} if has_shootout else {}),
                **({"opponent": them["nickname"]} if them and them.get("nickname") else {}),
                "boxscore": {
                    "me": _side_boxscore(me),
                    "opp": _side_boxscore(them),
                    "my_players": _match_players(me, names),
                    "goals": _match_goals(me, them, names),
                },
            })
    n = sum(kinds.values())
    if not n:
        note = "최근 감독모드 경기 기록이 없어 분석할 수 없음" if mode == "manager" else "최근 공식·친선경기 기록이 없어 분석할 수 없음"
        return {"matches": 0, "note": note}

    decided = n - errors

    def per(v: float) -> float:
        return round(v / n, 2)

    def share(part: float, whole: float) -> str | None:
        return f"{part / whole:.0%}" if whole else None

    def routes(total: Counter[str], keys: dict[str, str], whole: str) -> dict[str, str | None]:
        out = {name: share(total[k], total[whole]) for name, k in keys.items()}
        # 방식은 헤더·프리킥·PK 와 나머지(필드골)로 나뉜다. 박스 안/밖은 위치라 겹친다
        out["필드골"] = share(max(0, total[whole] - sum(total[keys[n]] for n in ("헤더", "프리킥", "페널티킥"))), total[whole])
        return out

    passes = {name: {"경기당": per(mine_total[k + "Try"]), "비중": share(mine_total[k + "Try"], mine_total["passTry"]),
                     "성공률": share(mine_total[k + "Success"], mine_total[k + "Try"])} for name, k in PASSES.items()}  # fmt: skip
    record: dict[str, Any] = {"승": results["승"], "무": results["무"], "패": results["패"], "승률": share(results["승"], decided)}
    if errors:
        record["오류"] = errors
        record["오류율"] = share(errors, n)
    if shootouts:
        record["승부차기"] = shootouts
        record["승부차기_전적"] = f"{shootout_wins}승 {shootout_losses}패"

    player_awards: dict[str, Any] | None = None
    if valid_rating_matches >= 3:
        min_games = max(2, min(4, (valid_rating_matches + 2) // 3))
        candidates: list[dict[str, Any]] = []
        for sp_id, acc in player_acc.items():
            games = acc["games"]
            if games < min_games:
                continue
            primary_pos = acc["pos_counts"].most_common(1)[0][0]
            role = role_of_position(primary_pos)
            weights = _ROLE_WEIGHTS[role]
            role_base = role_stats_map[role]
            def_total = acc["tackle"] + acc["intercept"] + acc["block"]
            avg_rating = acc["rating_sum"] / games
            delta = acc["delta_sum"] / games
            z_rating = _clamp(acc["rating_z_sum"] / games)

            metric_vals: dict[str, float] = {
                "ga": (acc["goals"] + acc["assists"]) / games,
                "def_act": def_total / games,
                "defending": acc["defending"] / games,
            }
            if acc["shoots"] >= 3:
                metric_vals["conv"] = acc["goals"] / acc["shoots"]
            if acc["pass_try"] >= 8:
                metric_vals["pass_r"] = acc["pass_ok"] / acc["pass_try"]
            if acc["drib_try"] >= 5:
                metric_vals["drib_r"] = acc["drib_ok"] / acc["drib_try"]
            if acc["poss_try"] >= 5:
                metric_vals["poss_r"] = acc["poss_ok"] / acc["poss_try"]
            if acc["tackle_try"] >= 3:
                metric_vals["tack_r"] = acc["tackle"] / acc["tackle_try"]

            metric_z: dict[str, float] = {"rating": z_rating}
            for k in weights:
                if k == "rating" or k not in metric_vals or k not in role_base:
                    continue
                mu_m, sd_m = role_base[k]
                metric_z[k] = _clamp((metric_vals[k] - mu_m) / max(0.05, sd_m))

            w_sum = sum(w for k, w in weights.items() if k in metric_z)
            composite = (sum(w * metric_z[k] for k, w in weights.items() if k in metric_z) / w_sum) if w_sum > 0 else z_rating
            if acc["red"] > 0:
                composite -= min(0.45, 0.35 * acc["red"] / games)
            if acc["yellow"] > 0:
                composite -= min(0.12, 0.08 * acc["yellow"] / games)
            consistency_adj = 0.0
            if games >= 4:
                r_var = sum((r - avg_rating) ** 2 for r in acc["ratings"]) / games
                r_std = math.sqrt(r_var)
                if r_std <= 0.55 and z_rating > 0:
                    consistency_adj = 0.08
                elif r_std >= 1.35:
                    consistency_adj = -0.10
                composite += consistency_adj

            score_z = round(composite, 3)
            impact_score = max(15, min(99, round(50 + composite * 20)))
            candidates.append({
                "sp_id": sp_id,
                "pid": sp_id % 1_000_000,
                "name": names.get(sp_id, str(sp_id)),
                "pos": POSITION_NAMES.get(primary_pos, str(primary_pos)),
                "line": _pos_line(primary_pos),
                "role": role,
                "grade": acc["grade"],
                "games": games,
                "avg_rating": round(avg_rating, 2),
                "pos_avg": round(acc["base_sum"] / games, 2),
                "delta": round(delta, 2),
                "score_z": score_z,
                "impact_score": impact_score,
                "goals": acc["goals"],
                "assists": acc["assists"],
                "pass_rate": _rate_pct(acc["pass_ok"], acc["pass_try"]),
                "def_actions": def_total,
                "def_per_game": round(def_total / games, 1),
                "mom": acc["mom"],
                "_meta": (metric_z, metric_vals, acc["yellow"], acc["red"], consistency_adj),
            })
        if len(candidates) >= 2:
            best_raw = max(
                candidates,
                key=lambda c: (c["score_z"], c["delta"], c["avg_rating"], c["goals"] + c["assists"], c["games"]),
            )
            worst_raw = min(
                (c for c in candidates if c["sp_id"] != best_raw["sp_id"]),
                key=lambda c: (c["score_z"], c["delta"], c["avg_rating"], c["goals"] + c["assists"], -c["games"]),
            )

            def finalize(raw: dict[str, Any], is_best: bool) -> dict[str, Any]:
                out = {k: v for k, v in raw.items() if k != "_meta"}
                mz, mv, yellow, red, cadj = raw["_meta"]
                out["reasons"] = _build_award_reasons(
                    mz, mv, is_best=is_best, games=out["games"], delta=out["delta"],
                    mom=out["mom"], yellow=yellow, red=red, consistency_adj=cadj,
                )
                return out

            player_awards = {
                "best": finalize(best_raw, True),
                "worst": finalize(worst_raw, False),
                "min_games": min_games,
                "eligible_count": len(candidates),
                "matches": valid_rating_matches,
            }

    return {
        **({"mode": "감독모드"} if mode == "manager" else {}),
        "matches": n,
        "match_types": dict(kinds),
        "period": f"{min(dates)} ~ {max(dates)}" if dates else None,
        "record": record,
        "goals": {"경기당 득점": per(mine_total["goalTotal"]), "경기당 실점": per(theirs_total["goalTotal"]),
                  "득점 경로": routes(mine_total, GOAL_ROUTES, "goalTotal"), "실점 경로": routes(theirs_total, GOAL_ROUTES, "goalTotal")},
        "shooting": {"경기당 슈팅": per(mine_total["shootTotal"]), "유효슈팅 비율": share(mine_total["effectiveShootTotal"], mine_total["shootTotal"]),
                     "골 결정률": share(mine_total["goalTotal"], mine_total["shootTotal"]), "슈팅 위치·종류": routes(mine_total, SHOT_ROUTES, "shootTotal"),
                     "경기당 허용 슈팅": per(theirs_total["shootTotal"])},
        "passing": {"경기당 패스": per(mine_total["passTry"]), "패스 성공률": share(mine_total["passSuccess"], mine_total["passTry"]), "종류별": passes},
        "possession_avg": round(sum(possession) / len(possession), 1) if possession else None,
        "defence": {"경기당 태클": per(mine_total["tackleTry"]), "태클 성공률": share(mine_total["tackleSuccess"], mine_total["tackleTry"]),
                    "경기당 블록": per(mine_total["blockTry"]), "블록 성공률": share(mine_total["blockSuccess"], mine_total["blockTry"])},
        "etc": {"경기당 드리블": per(mine_total["dribble"]), "경기당 코너킥": per(mine_total["cornerKick"]), "경기당 파울": per(mine_total["foul"]),
                "경기당 경고": per(mine_total["yellowCards"]), "경기당 퇴장": per(mine_total["redCards"]),
                "평균 평점": round(sum(rating) / len(rating), 2) if rating else None, "컨트롤러": dict(controllers)},
        "top_scorers": [{"player": names.get(sp, str(sp)), "goals": g} for sp, g in scorers.most_common(5)],
        "player_awards": player_awards,
        "recent_matches": recent_list,
        "how_to_read": "경로 비율: 박스 안 + 박스 밖 = 100%. 헤더·프리킥·페널티킥은 그와 겹치는 따로 센 비율 (헤더 골도 대부분 박스 안). "
                       "블록 성공률은 넥슨 기록 기준이라 낮게 나올 수 있으니 답에서 강조하지 않는다",
    }  # fmt: skip


def player_names(conn: sqlite3.Connection, sp_ids: list[int]) -> dict[int, str]:
    learn_new_cards(conn, sp_ids)
    return {sp: card_name(conn, sp) for sp in sp_ids}
