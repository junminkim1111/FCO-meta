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
    try:
        rows = conn.execute(
            "SELECT c.ovr, p.grade, p.price"
            " FROM card c JOIN card_price_latest p ON p.spid = c.spid"
            " WHERE c.ovr IS NOT NULL AND p.price IS NOT NULL AND p.price > 0"
        ).fetchall()
    except sqlite3.OperationalError:
        return {}

    for ovr, grade, price in rows:
        g = int(grade)
        inc = OVR_INCREASE_VALUE.get(g)
        if inc is None:
            continue
        eff = int(ovr) + inc
        p_int = int(price)
        fallback.setdefault(eff, []).append(p_int)
        if g <= 8:
            tradable.setdefault(eff, []).append(p_int)

    out: dict[int, int] = {}
    all_ovrs = sorted(fallback)
    for eff in all_ovrs:
        bucket = tradable.get(eff) or fallback[eff]
        bucket.sort()
        out[eff] = bucket[min(2, len(bucket) - 1)]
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
    cards: dict[int, dict[str, Any]] = {}
    try:
        updated_at = conn.execute("SELECT MAX(fetched_at) FROM card_price").fetchone()[0]
        rows = conn.execute(
            f"SELECT c.spid, c.pid, c.season_code, s.season_img, c.name, c.main_position, c.ovr, c.salary, p.grade, p.price"
            f" FROM card c"
            f" JOIN card_price_latest p ON p.spid = c.spid"
            f" LEFT JOIN meta_season s ON s.season_id = c.season_id"
            f" WHERE p.grade IN ({marks}) AND p.price IS NOT NULL AND p.price > 0",
            needed_grades,
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []

    for spid, pid, sc, simg, name, pos, ovr, salary, p_grade, price in rows:
        sp = int(spid)
        entry = cards.get(sp)
        if entry is None:
            entry = cards[sp] = {
                "spid": sp,
                "pid": int(pid),
                "season_code": sc,
                "season_img": simg,
                "name": name,
                "main_position": pos,
                "base_ovr": ovr,
                "salary": salary,
                "prices": {},
            }
        entry["prices"][int(p_grade)] = int(price)

    results: list[dict[str, Any]] = []
    min_p = max(0, int(min_price))
    for card in cards.values():
        prices = card["prices"]
        curr_p = prices.get(g)
        succ_p = prices.get(g + 1)
        if not curr_p or not succ_p or curr_p < min_p or card["base_ovr"] is None:
            continue
        if any(k not in prices for k in break_dist):
            continue
        eff_ovr = int(card["base_ovr"]) + OVR_INCREASE_VALUE[g]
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
            "spid": card["spid"],
            "pid": card["pid"],
            "season_code": card["season_code"],
            "season_img": card["season_img"],
            "name": card["name"],
            "main_position": card["main_position"],
            "ovr": eff_ovr,
            "salary": card["salary"],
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
            "current_price": format_bp(curr_p),
            "success_price": format_bp(succ_p),
            "material_cost": format_bp(mat_cost),
            "expected_profit": ("+" if expected_profit >= 0 else "-") + format_bp(abs(expected_profit)),
        })

    if sort == "profit":
        results.sort(key=lambda r: (-r["expected_profit_bp"], -r["return_rate"]))
    else:
        results.sort(key=lambda r: (-r["return_rate"], -r["expected_profit_bp"]))

    lim = max(1, min(int(limit), 100))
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
        "items": results[:lim],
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
