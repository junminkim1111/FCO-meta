"""Transfer fee calculator and concentrated-training (집중훈련) OVR analytics."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from ..market.money import format_bp

MAX_GRADE = 13

# 1강 대비 강화 단계별 OVR 증가량 (1강=+0 .. 13강=+27)
OVR_INCREASE_VALUE: dict[int, int] = {
    1: 0, 2: 1, 3: 2, 4: 4, 5: 6, 6: 8, 7: 11,
    8: 15, 9: 17, 10: 19, 11: 21, 12: 24, 13: 27,
}

# 16개 대표 포지션별 세부 능력치 OVR 가중치 (각 포지션 합계 = 100)
POSITION_OVR_WEIGHTS: dict[str, dict[str, int]] = {
    "GK": {"GK 다이빙": 21, "GK 핸들링": 21, "GK 위치 선정": 21, "GK 반응속도": 21, "반응 속도": 11, "GK 킥": 5},
    "SW": {"슬라이딩 태클": 15, "대인 수비": 15, "태클": 15, "헤더": 10, "몸싸움": 10, "가로채기": 8, "적극성": 8, "반응 속도": 5, "짧은 패스": 5, "볼 컨트롤": 5, "점프": 4},
    "RWB": {"가로채기": 12, "크로스": 12, "슬라이딩 태클": 11, "짧은 패스": 10, "스태미너": 10, "태클": 8, "볼 컨트롤": 8, "반응 속도": 8, "대인 수비": 7, "속력": 6, "드리블": 4, "가속력": 4},
    "LWB": {"가로채기": 12, "크로스": 12, "슬라이딩 태클": 11, "짧은 패스": 10, "스태미너": 10, "태클": 8, "볼 컨트롤": 8, "반응 속도": 8, "대인 수비": 7, "속력": 6, "드리블": 4, "가속력": 4},
    "RB": {"슬라이딩 태클": 14, "가로채기": 12, "태클": 11, "크로스": 9, "스태미너": 8, "반응 속도": 8, "대인 수비": 8, "짧은 패스": 7, "볼 컨트롤": 7, "속력": 7, "가속력": 5, "헤더": 4},
    "LB": {"슬라이딩 태클": 14, "가로채기": 12, "태클": 11, "크로스": 9, "스태미너": 8, "반응 속도": 8, "대인 수비": 8, "짧은 패스": 7, "볼 컨트롤": 7, "속력": 7, "가속력": 5, "헤더": 4},
    "CB": {"태클": 17, "대인 수비": 14, "가로채기": 13, "슬라이딩 태클": 10, "헤더": 10, "몸싸움": 10, "적극성": 7, "반응 속도": 5, "짧은 패스": 5, "볼 컨트롤": 4, "점프": 3, "속력": 2},
    "CDM": {"짧은 패스": 14, "가로채기": 14, "태클": 12, "볼 컨트롤": 10, "긴 패스": 10, "대인 수비": 9, "반응 속도": 7, "스태미너": 6, "슬라이딩 태클": 5, "적극성": 5, "시야": 4, "몸싸움": 4},
    "RM": {"드리블": 15, "볼 컨트롤": 13, "짧은 패스": 11, "크로스": 10, "위치 선정": 8, "반응 속도": 7, "가속력": 7, "시야": 7, "골 결정력": 6, "속력": 6, "스태미너": 5, "긴 패스": 5},
    "LM": {"드리블": 15, "볼 컨트롤": 13, "짧은 패스": 11, "크로스": 10, "위치 선정": 8, "반응 속도": 7, "가속력": 7, "시야": 7, "골 결정력": 6, "속력": 6, "스태미너": 5, "긴 패스": 5},
    "CM": {"짧은 패스": 17, "볼 컨트롤": 14, "시야": 13, "긴 패스": 13, "반응 속도": 8, "드리블": 7, "위치 선정": 6, "스태미너": 6, "태클": 5, "가로채기": 5, "중거리 슛": 4, "골 결정력": 2},
    "CAM": {"짧은 패스": 16, "볼 컨트롤": 15, "시야": 14, "드리블": 13, "위치 선정": 9, "반응 속도": 7, "골 결정력": 7, "중거리 슛": 5, "가속력": 4, "긴 패스": 4, "속력": 3, "민첩성": 3},
    "CF": {"볼 컨트롤": 15, "드리블": 14, "위치 선정": 13, "골 결정력": 11, "반응 속도": 9, "짧은 패스": 9, "시야": 8, "슛 파워": 5, "속력": 5, "가속력": 5, "중거리 슛": 4, "헤더": 2},
    "RW": {"드리블": 16, "볼 컨트롤": 14, "골 결정력": 10, "위치 선정": 9, "짧은 패스": 9, "크로스": 9, "반응 속도": 7, "가속력": 7, "시야": 6, "속력": 6, "중거리 슛": 4, "민첩성": 3},
    "LW": {"드리블": 16, "볼 컨트롤": 14, "골 결정력": 10, "위치 선정": 9, "짧은 패스": 9, "크로스": 9, "반응 속도": 7, "가속력": 7, "시야": 6, "속력": 6, "중거리 슛": 4, "민첩성": 3},
    "ST": {"골 결정력": 18, "위치 선정": 13, "볼 컨트롤": 10, "슛 파워": 10, "헤더": 10, "반응 속도": 8, "드리블": 7, "몸싸움": 5, "속력": 5, "짧은 패스": 5, "가속력": 4, "중거리 슛": 3, "발리슛": 2},
}  # fmt: skip

OFF_POSITION_DROP = 5  # 주 포지션보다 OVR이 이만큼 이상 낮은 자리면 챗봇에게 알린다 (랭커 기용의 1.4%뿐)

POSITION_ALIASES: dict[str, str] = {
    "LS": "ST", "RS": "ST",
    "LF": "CF", "RF": "CF",
    "LAM": "CAM", "RAM": "CAM",
    "LCM": "CM", "RCM": "CM",
    "LDM": "CDM", "RDM": "CDM", "DM": "CDM",
    "LCB": "CB", "RCB": "CB",
}

ALL_STAT_NAMES: tuple[str, ...] = (
    "속력", "가속력", "골 결정력", "슛 파워", "중거리 슛", "위치 선정", "발리슛", "페널티 킥",
    "짧은 패스", "시야", "크로스", "긴 패스", "프리킥", "커브",
    "드리블", "볼 컨트롤", "민첩성", "밸런스", "반응 속도", "침착성",
    "대인 수비", "태클", "가로채기", "헤더", "슬라이딩 태클",
    "몸싸움", "스태미너", "적극성", "점프",
    "GK 다이빙", "GK 핸들링", "GK 킥", "GK 반응속도", "GK 위치 선정",
)  # fmt: skip


def normalize_position(pos: str | None) -> str:
    """Resolve sub-position labels (LS/RCM/DM) into one of the 16 canonical OVR weight keys."""
    key = (pos or "ST").strip().upper()
    key = POSITION_ALIASES.get(key, key)
    return key if key in POSITION_OVR_WEIGHTS else "ST"


def position_ovrs(stats: dict[str, int]) -> dict[str, int]:
    """1강 세부 능력치 → 자리마다의 1강 OVR. 넥슨 선수 상세의 포지션별 수치와 같다 (아자르 26FSL: LW 120, LB 92).
    강화는 모든 자리를 똑같이 올린다."""
    return {
        pos: sum(stats[name] * w for name, w in weights.items()) // 100
        for pos, weights in POSITION_OVR_WEIGHTS.items() if weights.keys() <= stats.keys()
    }  # fmt: skip


def calc_training_ovr(
    stats: dict[str, int],
    position: str,
    *,
    grade: int = 1,
    adapt: int = 1,
    team_color_bonus: int = 0,
    training: dict[str, int] | None = None,
) -> dict[str, int]:
    """Compute position OVR and remaining points to next OVR threshold."""
    pos = normalize_position(position)
    weights = POSITION_OVR_WEIGHTS[pos]
    g = max(1, min(MAX_GRADE, int(grade)))
    adapt_bonus = max(0, int(adapt) - 1)
    tr = training or {}

    weighted_sum = 0
    used_points = 0
    for stat_name, val in tr.items():
        if val > 0:
            used_points += int(val)
    for stat_name, w in weights.items():
        base_val = int(stats.get(stat_name, 0)) + max(0, min(2, int(tr.get(stat_name, 0))))
        weighted_sum += base_val * w

    base_ovr = weighted_sum // 100
    uniform_bonus = OVR_INCREASE_VALUE[g] + adapt_bonus + int(team_color_bonus)
    points_to_next = 100 - (weighted_sum % 100)
    return {
        "position": pos,
        "ovr": base_ovr + uniform_bonus,
        "base_ovr": base_ovr,
        "weighted_sum": weighted_sum,
        "points_to_next": points_to_next,
        "used_points": used_points,
        "max_points": 12 if g >= 11 else 10,
    }


def search_cards_for_tools(
    conn: sqlite3.Connection,
    query: str = "",
    *,
    limit: int = 15,
    require_detail: bool = False,
) -> list[dict[str, Any]]:
    """Search player cards in FCLM's local DB for training / upgrade tools."""
    lim = max(1, min(int(limit), 40))
    q = query.strip()
    detail_join = "JOIN card_detail d ON d.spid = c.spid" if require_detail else "LEFT JOIN card_detail d ON d.spid = c.spid"
    where = ["LOWER(c.name) LIKE ?"] if q else ["c.ovr IS NOT NULL"]
    params: list[Any] = [f"%{q.lower()}%"] if q else []
    order = (
        "CASE WHEN LOWER(c.name) = ? THEN 0 WHEN LOWER(c.name) LIKE ? THEN 1 ELSE 2 END, c.ovr DESC, c.salary DESC"
        if q
        else "c.ovr DESC, COALESCE(c.rating_count, 0) DESC, c.spid DESC"
    )
    if q:
        params.extend([q.lower(), f"{q.lower()}%"])
    sql = (
        f"SELECT c.spid, c.pid, c.season_id, c.season_code, s.season_img,"
        f" c.name, c.main_position, c.ovr, c.salary, CASE WHEN d.spid IS NOT NULL THEN 1 ELSE 0 END AS has_detail"
        f" FROM card c"
        f" {detail_join}"
        f" LEFT JOIN meta_season s ON s.season_id = c.season_id"
        f" WHERE {' AND '.join(where)}"
        f" ORDER BY {order} LIMIT ?"
    )
    params.append(lim)
    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError:
        return []
    return [
        {
            "spid": int(r[0]),
            "pid": int(r[1]),
            "season_id": int(r[2]),
            "season_code": r[3],
            "season_img": r[4],
            "name": r[5],
            "main_position": r[6],
            "ovr": r[7],
            "salary": r[8],
            "has_detail": bool(r[9]),
        }
        for r in rows
    ]


def card_training_info(conn: sqlite3.Connection, spid: int) -> dict[str, Any] | None:
    """Return full base stats, positions, metadata, prices, and OVR weights for concentrated training."""
    try:
        row = conn.execute(
            "SELECT c.spid, c.pid, c.season_id, c.season_code, s.class_name, s.season_img,"
            " c.name, c.main_position, c.ovr, c.salary,"
            " d.positions, d.height, d.weight, d.body_type, d.skill_moves, d.left_foot, d.right_foot,"
            " d.reputation, d.traits, d.stats, d.nation"
            " FROM card c"
            " LEFT JOIN meta_season s ON s.season_id = c.season_id"
            " LEFT JOIN card_detail d ON d.spid = c.spid"
            " WHERE c.spid = ?",
            (int(spid),),
        ).fetchone()
    except sqlite3.OperationalError:
        return None
    if row is None or not row[19]:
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

    return {
        "spid": int(row[0]),
        "pid": int(row[1]),
        "season_id": int(row[2]),
        "season_code": row[3],
        "season_name": row[4],
        "season_img": row[5],
        "name": row[6],
        "main_position": normalize_position(row[7]),
        "ovr": row[8],
        "salary": row[9],
        "positions": json.loads(row[10]) if row[10] else {},
        "height": row[11],
        "weight": row[12],
        "body_type": row[13],
        "skill_moves": row[14],
        "left_foot": row[15],
        "right_foot": row[16],
        "reputation": row[17],
        "traits": json.loads(row[18]) if row[18] else [],
        "stats": json.loads(row[19]),
        "nation": row[20],
        "prices": {str(g): prices.get(g) for g in range(1, MAX_GRADE + 1) if prices.get(g)},
        "weights": POSITION_OVR_WEIGHTS,
        "stat_order": list(ALL_STAT_NAMES),
        "ovr_increase": {str(k): v for k, v in OVR_INCREASE_VALUE.items()},
    }


def calc_transfer_fee(
    rows: list[dict[str, int]],
    *,
    pc_room: bool = False,
    top_class: bool = False,
) -> dict[str, Any]:
    """Exact mirror of Nexon FC Online transfer market fee formula (integer BP arithmetic)."""
    discount_pct = (30 if pc_room else 0) + (20 if top_class else 0)
    gross = 0
    base_fee = 0
    common_discount = 0
    coupon_discount = 0

    for item in rows:
        price = max(0, int(item.get("price") or 0))
        qty = max(1, min(100, int(item.get("qty") or 1)))
        coupon = max(0, min(100, int(item.get("coupon") or 0)))
        max_cap = max(0, int(item.get("max_discount") or 0)) * qty

        row_total = price * qty
        row_base_fee = (row_total * 40) // 100
        row_common = (row_base_fee * discount_pct) // 100
        eff_coupon = max(0, min(coupon, 100 - discount_pct)) if coupon >= 1 else 0
        row_coupon = (row_base_fee * eff_coupon) // 100
        if max_cap > 0 and row_coupon > max_cap:
            row_coupon = max_cap

        gross += row_total
        base_fee += row_base_fee
        common_discount += row_common
        coupon_discount += row_coupon

    final_fee = base_fee - common_discount - coupon_discount
    net_bp = gross - final_fee
    return {
        "gross_bp": gross,
        "base_fee_bp": base_fee,
        "common_discount_bp": common_discount,
        "coupon_discount_bp": coupon_discount,
        "discount_pct": discount_pct,
        "final_fee_bp": final_fee,
        "net_bp": net_bp,
        "gross": format_bp(gross),
        "final_fee": format_bp(final_fee),
        "net": format_bp(net_bp),
    }
