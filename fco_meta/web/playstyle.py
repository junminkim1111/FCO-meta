"""@구단주명으로 불러온 유저의 최근 경기(최대 20)로 플레이스타일·득실점을 집계한다 (넥슨 Open API, 경기 수 + 1~3회 호출).

경기 원본은 모델에 넘기지 않고 여기서 요약한다: 승무패·득실점, 득점·실점 경로, 슈팅·패스 종류 비중과 성공률, 점유율, 수비, 많이 넣은 선수.
"""

from __future__ import annotations

import sqlite3
from collections import Counter
from datetime import datetime, timezone
from typing import Any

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


def summarize(ouid: str, details: list[tuple[str, dict[str, Any]]], names: dict[int, str], *, mode: str = "official", recent_limit: int = 10) -> dict[str, Any]:
    """details: [(경기 종류, match-detail)]. names: sp_id → 선수 이름 (많이 넣은 선수 표시용)."""
    mine_total: Counter[str] = Counter()
    theirs_total: Counter[str] = Counter()
    results: Counter[str] = Counter()
    kinds: Counter[str] = Counter()
    controllers: Counter[str] = Counter()
    scorers: Counter[int] = Counter()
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
        "recent_matches": recent_list,
        "how_to_read": "경로 비율: 박스 안 + 박스 밖 = 100%. 헤더·프리킥·페널티킥은 그와 겹치는 따로 센 비율 (헤더 골도 대부분 박스 안). "
                       "블록 성공률은 넥슨 기록 기준이라 낮게 나올 수 있으니 답에서 강조하지 않는다",
    }  # fmt: skip


def player_names(conn: sqlite3.Connection, sp_ids: list[int]) -> dict[int, str]:
    learn_new_cards(conn, sp_ids)
    return {sp: card_name(conn, sp) for sp in sp_ids}
