"""Two card profiles and their ranker records in a shared scope."""

import json
from itertools import product

from ..analytics.usage import ALL_FORMATIONS
from ..chatbot.tools import (
    GRADE_OVR, MODE_LABELS, MODES, NEW_TRAITS, ToolError, _name_exact, _season_hits, normalize_formation, squad_bonuses,
)
from ..market.money import format_bp, parse_bp
from ..market.roles import resolve_roles


def _choices(toolbox, pick, team_color, formation, scope_id, as_of, db_mode="1vs1"):
    name = pick["player"].strip()
    season = "".join((pick.get("season") or "").split()).casefold()
    grade = pick.get("grade")
    if grade is not None and (type(grade) is not int or not 1 <= grade <= 13):
        raise ToolError("강화 단계는 1~13을 지정하세요.")
    detail = toolbox._player_detail(name, team_color, formation, False)
    players = detail.get("players", [])
    exact = [p for p in players if "".join(p["name"].split()) == "".join(name.split())]
    matched = exact or [p for p in players if _name_exact(name, p["name"])] or players
    if len(matched) != 1:
        names = ", ".join(p["name"] for p in matched)
        raise ToolError(f"'{name}'의 선수 이름을 확인해 주세요." + (f" 후보: {names}" if names else ""))
    player = matched[0]
    cards = [dict(row) for row in toolbox.conn.execute(
        "SELECT m.sp_id, COALESCE(s.class_name, c.season_code) AS season, c.season_code, s.season_img, c.main_position, c.salary"
        " FROM meta_spid m LEFT JOIN card c ON c.spid = m.sp_id"
        " LEFT JOIN meta_season s ON s.season_id = m.sp_id / 1000000"
        " WHERE m.sp_id % 1000000 = ? ORDER BY c.ovr DESC, m.sp_id DESC", (player["pid"],)
    )]
    if season:
        exact = toolbox._season_is_exact(season)
        for strict in ((True,) if exact else (True, False)):
            ids = {c["sp_id"] for key in ("season", "season_code")
                   for c in _season_hits(season, cards, lambda c: c[key], exact=strict)}
            if ids:
                break
        cards = [c for c in cards if c["sp_id"] in ids]
        seasons = list(dict.fromkeys(c["season"] for c in cards if c["season"]))
        if len(seasons) > 1:
            raise ToolError(f"'{player['name']}'의 시즌을 지정해 주세요: {', '.join(seasons)}")
    if not cards:
        raise ToolError(f"'{player['name']}'의 {pick.get('season') or '시즌'} 카드를 찾을 수 없어요.")
    ids = {c["sp_id"] for c in cards}
    records = [dict(row) for row in toolbox.conn.execute(
        "SELECT sp_id, role, ranker_count, usage_rate, avg_rating, grade_dist FROM usage_stats"
        " WHERE data_as_of = ? AND team_color_id = ? AND formation = ? AND mode = ? AND strict = 0 AND pid = ?"
        " ORDER BY ranker_count DESC, role, sp_id",
        (as_of, scope_id, formation or ALL_FORMATIONS, db_mode, player["pid"]),
    ) if row["sp_id"] in ids]
    return player, cards, records, grade


def _closest_prices(toolbox, cards):
    prices = [
        [quote for grade in range(8, 12)
         if (quote := toolbox._price(card["sp_id"], grade)) and quote["price_bp"] > 0]
        for card in cards
    ]
    return min(
        product(*prices),
        key=lambda pair: (
            abs(pair[0]["price_bp"] - pair[1]["price_bp"]),
            abs(pair[0]["grade"] - pair[1]["grade"]),
            -(pair[0]["grade"] + pair[1]["grade"]),
        ),
        default=None,
    )


def compare_players(toolbox, left, right, team_color=None, formation=None, role=None, max_price_bp=None, mode="official"):
    db_mode = MODES.get(mode or "official")
    if db_mode is None:
        raise ToolError(f"mode는 official(공식경기) 또는 manager(감독모드): {mode}")
    if isinstance(max_price_bp, str):
        max_price_bp = parse_bp(max_price_bp)
    if max_price_bp is not None and (type(max_price_bp) is not int or max_price_bp <= 0):
        raise ToolError("카드 한 장당 예산을 양수로 지정하세요.")
    formation = normalize_formation(formation)
    roles = resolve_roles(role) if role else None
    if role and not roles:
        raise ToolError(f"알 수 없는 포지션: {role}")
    scope_id, scope_name = toolbox._scope(team_color)
    sample = toolbox.conn.execute(
        "SELECT data_as_of, squads FROM usage_sample"
        " WHERE team_color_id = ? AND formation = ? AND strict = 0 AND mode = ?"
        " ORDER BY data_as_of DESC LIMIT 1", (scope_id, formation or ALL_FORMATIONS, db_mode),
    ).fetchone()
    as_of, squads = sample if sample else (None, None)
    prev_mode = getattr(toolbox._local, "mode", "1vs1")
    toolbox._local.mode = db_mode
    try:
        pairs = [_choices(toolbox, pick, team_color, formation, scope_id, as_of, db_mode) for pick in (left, right)]
    finally:
        toolbox._local.mode = prev_mode
    left_records, right_records = (pair[2] for pair in pairs)
    right_counts = {r["role"]: r["ranker_count"] for r in reversed(right_records)}
    common = [r for r in left_records if r["role"] in right_counts and (not roles or r["role"] in roles)]
    shared_role = max(common, key=lambda r: r["ranker_count"] + right_counts[r["role"]])["role"] if common else None
    selected = []
    for player, cards, records, grade in pairs:
        target = shared_role or (roles[0] if roles and len(roles) == 1 else None)
        eligible = [r for r in records if (r["role"] == target if target else not roles or r["role"] in roles)]
        record = next(iter(eligible), None)
        fallback = record or next(iter(records), None)
        card = next(c for c in cards if c["sp_id"] == fallback["sp_id"]) if fallback else cards[0]
        selected.append((player, card, record, target, grade))

    match_prices = max_price_bp is None and left.get("grade") is None and right.get("grade") is None
    matched = _closest_prices(toolbox, [item[1] for item in selected]) if match_prices else None
    players = []
    for (player, card, record, target, grade), price in zip(selected, matched or (None, None)):
        sp_id = card["sp_id"]
        profile = toolbox._card_profile(sp_id) or {}
        if price is not None:
            grade = price["grade"]
        elif grade is not None:
            price = toolbox._price(sp_id, grade)
        elif max_price_bp is not None:
            for candidate in range(len(GRADE_OVR) - 1, 0, -1):
                quote = toolbox._price(sp_id, candidate)
                if quote and 0 < quote["price_bp"] <= max_price_bp:
                    grade, price = candidate, quote
                    break
        else:
            grades = json.loads(record["grade_dist"]) if record else {}
            grade = int(max(grades, key=grades.get)) if grades else 1
            if match_prices:
                grade = min(11, max(8, grade))
            price = toolbox._price(sp_id, grade)

        stats = {}
        if grade is not None:
            # 양쪽 모두 선발 11명, 클럽·국가 팀컬러 최대치와 카드 강화 등급의 팀케미를 가정한다.
            chemistry = squad_bonuses([grade] * 11, [(False, [True] * 11)])[0]
            base_grade = profile.get("stats_grade") or 1
            boost = GRADE_OVR[grade] - GRADE_OVR[base_grade] + chemistry
            stats = {stat: value + boost for stat, value in profile.get("stats", {}).items()}
        position = target or (record["role"] if record else card["main_position"] or next(iter(profile.get("positions", {})), None))
        players.append({
            "name": player["name"], "pid": player["pid"], "sp_id": sp_id,
            "season": card["season"], "season_img": card["season_img"], "role": position,
            "salary": card["salary"], "height": profile.get("height"), "weight": profile.get("weight"),
            "foot": profile.get("foot"), "grade": grade,
            "usage_rate": record["usage_rate"] if record else (0.0 if squads and target else None),
            "rating": record["avg_rating"] if record else None,
            "new_traits": [t for t in profile["traits"] if t in NEW_TRAITS] if profile else None,
            "price": price["price"] if price else None, "price_bp": price["price_bp"] if price else None, "stats": stats,
        })
    return {**({"mode": MODE_LABELS[db_mode]} if db_mode == "manager" else {}),
            "players": players, "team_color": scope_name, "formation": formation, "sample_size": squads, "data_as_of": as_of,
            "price_matched": matched is not None, "max_price": format_bp(max_price_bp) if max_price_bp is not None else None}
