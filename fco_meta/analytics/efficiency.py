"""Upgrade efficiency (강화 효율) analytics using FCLM grade market prices and Nexon official probabilities."""

from __future__ import annotations

import sqlite3
from typing import Any

from ..market.money import format_bp
from .training import MAX_GRADE, OVR_INCREASE_VALUE

# 풀게이지(5칸 = 100%) 기준 강화 단계별 성공 확률 (1→2 .. 12→13)
UPGRADE_SUCCESS_RATE: dict[int, float] = {
    1: 1.00,
    2: 0.81,
    3: 0.64,
    4: 0.50,
    5: 0.26,
    6: 0.15,
    7: 0.07,
    8: 0.05,
    9: 0.04,
    10: 0.03,
    11: 0.02,
    12: 0.01,
}

# 강화 실패 시 복구 등급 확률 분포 (각 단계 합계 = 1.0)
UPGRADE_BREAK_DIST: dict[int, dict[int, float]] = {
    1: {1: 1.00},
    2: {1: 1.00},
    3: {1: 0.65, 2: 0.35},
    4: {1: 0.55, 2: 0.45},
    5: {1: 0.35, 2: 0.40, 3: 0.25},
    6: {1: 0.10, 2: 0.32, 3: 0.36, 4: 0.22},
    7: {1: 0.04, 2: 0.10, 3: 0.30, 4: 0.35, 5: 0.21},
    8: {1: 0.02, 2: 0.04, 3: 0.10, 4: 0.28, 5: 0.35, 6: 0.21},
    9: {1: 0.01, 2: 0.02, 3: 0.04, 4: 0.10, 5: 0.28, 6: 0.34, 7: 0.21},
    10: {1: 0.01, 2: 0.01, 3: 0.02, 4: 0.04, 5: 0.10, 6: 0.28, 7: 0.34, 8: 0.20},
    11: {1: 0.01, 2: 0.01, 3: 0.01, 4: 0.02, 5: 0.04, 6: 0.09, 7: 0.28, 8: 0.34, 9: 0.20},
    12: {1: 0.01, 2: 0.01, 3: 0.01, 4: 0.01, 5: 0.02, 6: 0.03, 7: 0.09, 8: 0.28, 9: 0.34, 10: 0.20},
}


def sell_multiplier(sale_type: str = "pc", top_class: bool = True, coupon: int = 40) -> tuple[float, float]:
    """Return `(net_multiplier, effective_fee_pct)` after FC Online market discounts."""
    if sale_type == "use":
        return (1.0, 0.0)
    base_disc = 30 if sale_type == "pc" else 0
    top_disc = 20 if top_class else 0
    cp_disc = max(0, min(100, int(coupon)))
    total_disc = min(100, base_disc + top_disc + cp_disc)
    fee_pct = round(40.0 * (100 - total_disc) / 100.0, 2)
    return (1.0 - fee_pct / 100.0, fee_pct)


def material_prices_by_ovr(conn: sqlite3.Connection) -> dict[int, int]:
    """Representative cheapest card price per effective OVR (using grade <= 8 first, 3rd cheapest to skip outliers)."""
    tradable: dict[int, list[int]] = {}
    fallback: dict[int, list[int]] = {}
    cur = conn.cursor()
    cur.row_factory = None
    try:
        for ovr, grade, price in cur.execute(
            "SELECT c.ovr, p.grade, p.price FROM card c JOIN card_price_latest p ON p.spid = c.spid"
            " WHERE c.ovr IS NOT NULL AND p.price > 0"
        ):
            grade = int(grade)
            inc = OVR_INCREASE_VALUE.get(grade)
            if inc is not None:
                bucket = tradable if grade <= 8 else fallback
                bucket.setdefault(int(ovr) + inc, []).append(int(price))
    except sqlite3.OperationalError:
        return {}

    out: dict[int, int] = {}
    for eff in sorted(tradable.keys() | fallback.keys()):
        prices = tradable[eff] if eff in tradable else fallback[eff]
        prices.sort()
        out[eff] = prices[min(2, len(prices) - 1)]
    return out


def _resolve_material_unit(mat_map: dict[int, int], eff_ovr: int) -> int | None:
    if not mat_map:
        return None
    if eff_ovr in mat_map:
        return mat_map[eff_ovr]
    higher = [o for o in mat_map if o >= eff_ovr]
    if higher:
        return mat_map[min(higher)]
    lower = [o for o in mat_map if o < eff_ovr]
    return mat_map[max(lower)] if lower else None


def upgrade_top(
    conn: sqlite3.Connection,
    *,
    grade: int = 7,
    sale_type: str = "pc",
    top_class: bool = True,
    coupon: int = 40,
    sort: str = "return_rate",
    min_price: int = 1_000_000,
    limit: int = 30,
) -> dict[str, Any]:
    """Compute top upgrade targets at `grade` -> `grade + 1` sorted by return rate or expected profit."""
    g = int(grade)
    if not 1 <= g < MAX_GRADE:
        raise ValueError(f"grade must be between 1 and {MAX_GRADE - 1}")

    net_mult, fee_pct = sell_multiplier(sale_type, top_class, coupon)
    mat_map = material_prices_by_ovr(conn)
    break_dist = UPGRADE_BREAK_DIST[g]
    succ_prob = UPGRADE_SUCCESS_RATE[g]
    needed_grades = sorted({g, g + 1, *break_dist.keys()})
    marks = ",".join("?" * len(needed_grades))

    updated_at: str | None = None
    prices_by_card: dict[int, dict[int, int]] = {}
    cur = conn.cursor()
    cur.row_factory = None
    try:
        updated_at = conn.execute("SELECT MAX(fetched_at) FROM card_price").fetchone()[0]
        for spid, price_grade, price in cur.execute(
            f"SELECT spid, grade, price FROM card_price_latest WHERE grade IN ({marks}) AND price > 0",
            needed_grades,
        ):
            prices_by_card.setdefault(spid, {})[price_grade] = int(price)
        card_rows = cur.execute(
            "SELECT c.spid, c.pid, c.season_code, s.season_img, c.name, c.main_position, c.ovr, c.salary"
            " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id WHERE c.ovr IS NOT NULL"
        )
        metadata = {row[0]: row for row in card_rows}
    except sqlite3.OperationalError:
        metadata = {}

    results: list[dict[str, Any]] = []
    min_p = max(0, int(min_price))
    for spid, prices in prices_by_card.items():
        card = metadata.get(spid)
        if card is None:
            continue
        _, pid, season_code, season_img, name, position, base_ovr, salary = card
        curr_p = prices.get(g)
        succ_p = prices.get(g + 1)
        if not curr_p or not succ_p or curr_p < min_p:
            continue
        if any(k not in prices for k in break_dist):
            continue
        eff_ovr = int(base_ovr) + OVR_INCREASE_VALUE[g]
        mat_unit = _resolve_material_unit(mat_map, eff_ovr)
        if not mat_unit or mat_unit <= 0:
            continue

        mat_cost = 5 * mat_unit
        succ_net = succ_p * net_mult
        fail_ev = sum(prices[k] * prob for k, prob in break_dist.items())
        expected_recovery = succ_prob * succ_net + (1.0 - succ_prob) * fail_ev
        total_cost = curr_p + mat_cost
        expected_profit = round(expected_recovery - total_cost)
        return_rate = round(expected_recovery / total_cost, 4)

        results.append({
            "spid": spid,
            "pid": pid,
            "season_code": season_code,
            "season_img": season_img,
            "name": name,
            "main_position": position,
            "ovr": eff_ovr,
            "salary": salary,
            "from_grade": g,
            "to_grade": g + 1,
            "current_price_bp": curr_p,
            "success_price_bp": succ_p,
            "success_net_bp": round(succ_net),
            "material_unit_bp": mat_unit,
            "material_cost_bp": mat_cost,
            "fail_expected_bp": round(fail_ev),
            "expected_profit_bp": expected_profit,
            "return_rate": return_rate,
        })

    if sort == "profit":
        results.sort(key=lambda r: (-r["expected_profit_bp"], -r["return_rate"]))
    else:
        results.sort(key=lambda r: (-r["return_rate"], -r["expected_profit_bp"]))

    lim = max(1, min(int(limit), 100))
    items = results[:lim]
    for item in items:
        profit = item["expected_profit_bp"]
        item.update(
            current_price=format_bp(item["current_price_bp"]),
            success_price=format_bp(item["success_price_bp"]),
            material_cost=format_bp(item["material_cost_bp"]),
            expected_profit=("+" if profit >= 0 else "-") + format_bp(abs(profit)),
        )
    return {
        "grade": g,
        "to_grade": g + 1,
        "success_rate": succ_prob,
        "fee_pct": fee_pct,
        "sale_type": sale_type,
        "top_class": bool(top_class),
        "coupon": int(coupon),
        "updated_at": updated_at,
        "total": len(results),
        "items": items,
    }


def upgrade_card_detail(conn: sqlite3.Connection, spid: int) -> dict[str, Any] | None:
    """Return 1..13 prices, material prices by grade, and probability tables for interactive simulation."""
    try:
        row = conn.execute(
            "SELECT c.spid, c.pid, c.season_id, c.season_code, s.season_img, c.name, c.main_position, c.ovr, c.salary"
            " FROM card c LEFT JOIN meta_season s ON s.season_id = c.season_id WHERE c.spid = ?",
            (int(spid),),
        ).fetchone()
    except sqlite3.OperationalError:
        return None
    if row is None or row[7] is None:
        return None

    prices: dict[int, int] = {}
    try:
        for gr, pr in conn.execute(
            "SELECT grade, price FROM card_price_latest WHERE spid = ? AND price IS NOT NULL AND price > 0",
            (int(spid),),
        ):
            prices[int(gr)] = int(pr)
    except sqlite3.OperationalError:
        prices = {}

    mat_map = material_prices_by_ovr(conn)
    base_ovr = int(row[7])
    materials: dict[str, dict[str, int | None]] = {}
    for g in range(1, MAX_GRADE):
        eff_ovr = base_ovr + OVR_INCREASE_VALUE[g]
        unit = _resolve_material_unit(mat_map, eff_ovr)
        materials[str(g)] = {
            "eff_ovr": eff_ovr,
            "unit_price_bp": unit,
            "cost_5_bp": unit * 5 if unit is not None else None,
        }

    return {
        "spid": int(row[0]),
        "pid": int(row[1]),
        "season_id": int(row[2]),
        "season_code": row[3],
        "season_img": row[4],
        "name": row[5],
        "main_position": row[6],
        "base_ovr": base_ovr,
        "salary": row[8],
        "prices": {str(g): prices.get(g) for g in range(1, MAX_GRADE + 1)},
        "materials": materials,
        "success_rates": {str(k): v for k, v in UPGRADE_SUCCESS_RATE.items()},
        "break_dist": {str(k): {str(rk): rv for rk, rv in dist.items()} for k, dist in UPGRADE_BREAK_DIST.items()},
    }


def market_price_movers(conn: sqlite3.Connection, *, limit: int = 5) -> dict[str, Any]:
    """Top rising and falling cards over the latest snapshot vs the prior price within 7 days."""
    lim = max(1, min(int(limit or 5), 20))
    cur = conn.cursor()
    cur.row_factory = None
    try:
        max_row = cur.execute("SELECT MAX(fetched_at) FROM card_price_latest WHERE price > 0").fetchone()
        max_ts = max_row[0] if max_row else None
        if not max_ts:
            return {"data_as_of": None, "rising": [], "falling": []}
        max_d = str(max_ts)[:10]

        has_ranker_pool = False
        try:
            u_row = cur.execute("SELECT MAX(data_as_of) FROM usage_stats WHERE mode = '1vs1'").fetchone()
            u_as_of = u_row[0] if u_row else None
            if u_as_of:
                pool_cnt = cur.execute(
                    "SELECT COUNT(*) FROM ("
                    " SELECT sp_id FROM usage_stats"
                    " WHERE data_as_of = ? AND mode = '1vs1' AND team_color_id = 0 AND formation = '*' AND strict = 0"
                    " GROUP BY sp_id HAVING SUM(ranker_count) >= 5"
                    ")",
                    (u_as_of,),
                ).fetchone()[0]
                has_ranker_pool = pool_cnt >= 10
        except sqlite3.OperationalError:
            u_as_of = None

        if has_ranker_pool:
            rows = cur.execute(
                """
                WITH ranker_pool AS (
                    SELECT sp_id
                    FROM usage_stats
                    WHERE data_as_of = ? AND mode = '1vs1' AND team_color_id = 0 AND formation = '*' AND strict = 0
                    GROUP BY sp_id
                    HAVING SUM(ranker_count) >= 5
                ),
                latest_p AS (
                    SELECT lp.spid, lp.grade, lp.price, substr(lp.fetched_at, 1, 10) AS d
                    FROM card_price_latest lp
                    JOIN ranker_pool rp ON rp.sp_id = lp.spid
                    WHERE lp.price >= 100000000
                      AND lp.grade IN (8, 9, 10, 11)
                      AND substr(lp.fetched_at, 1, 10) >= date(?, '-1 day')
                ),
                prev_p AS (
                    SELECT cp.spid, cp.grade, cp.price, substr(cp.fetched_at, 1, 10) AS d,
                           ROW_NUMBER() OVER (PARTITION BY cp.spid, cp.grade ORDER BY cp.fetched_at DESC) AS rn
                    FROM card_price cp
                    JOIN latest_p lp ON lp.spid = cp.spid AND lp.grade = cp.grade
                    WHERE cp.price >= 100000000
                      AND cp.fetched_at < lp.d
                      AND cp.fetched_at >= date(lp.d, '-7 days')
                )
                SELECT lp.spid, c.pid, c.name, COALESCE(c.season_code, s.class_name), s.season_img,
                       c.main_position, lp.grade, pp.price, lp.price, pp.d, lp.d
                FROM latest_p lp
                JOIN prev_p pp ON pp.spid = lp.spid AND pp.grade = lp.grade AND pp.rn = 1
                JOIN card c ON c.spid = lp.spid
                LEFT JOIN meta_season s ON s.season_id = c.season_id
                WHERE lp.price != pp.price
                """,
                (u_as_of, max_d),
            ).fetchall()
        else:
            rows = cur.execute(
                """
                WITH latest_p AS (
                    SELECT lp.spid, lp.grade, lp.price, substr(lp.fetched_at, 1, 10) AS d
                    FROM card_price_latest lp
                    WHERE lp.price >= 100000000
                      AND lp.grade IN (5, 8, 9, 10, 11)
                      AND substr(lp.fetched_at, 1, 10) >= date(?, '-1 day')
                ),
                prev_p AS (
                    SELECT cp.spid, cp.grade, cp.price, substr(cp.fetched_at, 1, 10) AS d,
                           ROW_NUMBER() OVER (PARTITION BY cp.spid, cp.grade ORDER BY cp.fetched_at DESC) AS rn
                    FROM card_price cp
                    JOIN latest_p lp ON lp.spid = cp.spid AND lp.grade = cp.grade
                    WHERE cp.price >= 100000000
                      AND cp.fetched_at < lp.d
                      AND cp.fetched_at >= date(lp.d, '-7 days')
                )
                SELECT lp.spid, c.pid, c.name, COALESCE(c.season_code, s.class_name), s.season_img,
                       c.main_position, lp.grade, pp.price, lp.price, pp.d, lp.d
                FROM latest_p lp
                JOIN prev_p pp ON pp.spid = lp.spid AND pp.grade = lp.grade AND pp.rn = 1
                JOIN card c ON c.spid = lp.spid
                LEFT JOIN meta_season s ON s.season_id = c.season_id
                WHERE lp.price != pp.price
                """,
                (max_d,),
            ).fetchall()
    except sqlite3.OperationalError:
        return {"data_as_of": None, "rising": [], "falling": []}

    rising_by_sp: dict[int, dict[str, Any]] = {}
    falling_by_sp: dict[int, dict[str, Any]] = {}
    for spid, pid, name, season_raw, season_img, main_pos, grade, prev_bp, now_bp, prev_d, now_d in rows:
        prev_i = int(prev_bp)
        now_i = int(now_bp)
        if prev_i <= 0 or now_i <= 0:
            continue
        change_pct = round((now_i - prev_i) * 100.0 / prev_i, 1)
        if not (-80.0 <= change_pct <= 300.0) or change_pct == 0.0:
            continue
        item = {
            "sp_id": int(spid),
            "pid": int(pid),
            "name": name,
            "season": (season_raw or "").split(" (")[0].strip() or None,
            "season_img": season_img,
            "main_position": main_pos,
            "grade": int(grade),
            "prev_price_bp": prev_i,
            "price_bp": now_i,
            "prev_price": format_bp(prev_i),
            "price": format_bp(now_i),
            "change_bp": now_i - prev_i,
            "change_pct": change_pct,
            "prev_date": prev_d,
            "date": now_d,
        }
        sp_i = int(spid)
        if change_pct > 0:
            prev_best = rising_by_sp.get(sp_i)
            if prev_best is None or change_pct > prev_best["change_pct"]:
                rising_by_sp[sp_i] = item
        else:
            prev_best = falling_by_sp.get(sp_i)
            if prev_best is None or change_pct < prev_best["change_pct"]:
                falling_by_sp[sp_i] = item

    rising = sorted(rising_by_sp.values(), key=lambda x: (-x["change_pct"], -x["change_bp"]))[:lim]
    falling = sorted(falling_by_sp.values(), key=lambda x: (x["change_pct"], x["change_bp"]))[:lim]
    return {"data_as_of": max_d, "rising": rising, "falling": falling}
