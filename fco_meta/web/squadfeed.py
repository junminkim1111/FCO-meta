"""스쿼드메이커로 내보내기: a squad answer as a squad maker link (https://fconline.nexon.com/squadmaker#fclm=…).
The visitor opens it logged in to NEXON and presses the FCLM bookmarklet (static/index.html), which saves the squad
to their own squad storage — this server never touches a NEXON account.
"""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from pathlib import Path
from typing import Any
from urllib.parse import quote

from ..chatbot.tools import PREFER_FAMILIES
from .team import POSITION_CODE, ROLE_OF, Team

MAKER_URL = "https://fconline.nexon.com/squadmaker"
# 포메이션 → 스쿼드메이커 11자리 (자리, x, y). scripts/feed_slots.py로 만든다
SLOTS: dict[str, list[dict[str, Any]]] = json.loads(Path(__file__).with_name("feed_slots.json").read_text(encoding="utf-8"))

_ROLE_CODES: dict[str, dict[int, tuple[int, ...]]] = {
    "GK": {1: (0,)},
    "CB": {1: (5,), 2: (4, 6), 3: (4, 5, 6), 4: (1, 4, 5, 6)},
    "RB": {1: (3,)},
    "LB": {1: (7,)},
    "RWB": {1: (2,)},
    "LWB": {1: (8,)},
    "DM": {1: (10,), 2: (9, 11), 3: (9, 10, 11)},
    "CM": {1: (14,), 2: (13, 15), 3: (13, 14, 15)},
    "RM": {1: (12,)},
    "LM": {1: (16,)},
    "RAM": {1: (17,)},
    "CAM": {1: (18,)},
    "LAM": {1: (19,)},
    "CF": {1: (21,), 2: (20, 22), 3: (20, 21, 22)},
    "RW": {1: (23,)},
    "LW": {1: (27,)},
    "ST": {1: (25,), 2: (24, 26), 3: (24, 25, 26)},
}
_CODE_NAME: dict[int, str] = {code: name for name, code in POSITION_CODE.items()}
_DEFAULT_XY: dict[str, tuple[int, int]] = {}
for _slots in SLOTS.values():
    for _slot in _slots:
        _DEFAULT_XY.setdefault(_slot["role"], (_slot["x"], _slot["y"]))


class FeedError(Exception):
    """The squad cannot go to the squad maker (the message is shown to the visitor)."""


def _placed_entry(position: str, code: int, x: int, y: int, p: dict[str, Any]) -> dict[str, Any]:
    return {
        "position": position,
        "code": code,
        "x": x,
        "y": y,
        **{k: p[k] for k in ("player", "season", "sp_id", "grade", "pid", "season_img", "ovr")},
        "salary": p.get("salary"),
        "rating": p.get("rating"),
        "new_traits": p.get("new_traits") or [],
        "price": p.get("price"),
        "owned": p.get("owned", False),
    }


def lineup_of(result: dict[str, Any]) -> list[dict[str, Any]]:
    """recommend_squad / check_squad result → [{role, player, season, sp_id, grade, pid, season_img}] (the grade its price is quoted at).
    The tool marks chemistry players '이름 ★' for the answer's table; the pitch and the squad maker get the bare name."""
    if result.get("ok") is False or not result.get("lineup") or any(p.get("player") is None for p in result["lineup"]):
        raise FeedError("규칙을 다 맞춘 스쿼드만 스쿼드메이커로 보낼 수 있어요.")
    return [
        {"role": p["role"], "player": p["player"].replace("★", "").strip(), "season": (p["card"].get("season") or "").split(" (")[0], "sp_id": p["card"]["sp_id"],
         "pid": p.get("pid"), "season_img": p["card"].get("season_img"), "ovr": p.get("ovr"), "new_traits": p["card"].get("new_traits") or [],
         "price": (p["card"].get("price_at_most_used_grade") or {}).get("price"), "owned": bool(p.get("owned")),
         "salary": (p.get("card") or {}).get("salary"), "rating": p.get("rating"),
         "grade": (p["card"].get("price_at_most_used_grade") or {}).get("grade") or p["card"].get("most_used_grade") or 1}
        for p in result["lineup"]
    ]  # fmt: skip


def place(lineup: list[dict[str, Any]], formation: str | None) -> list[dict[str, Any]]:
    """Each player on its squad maker formation slot: [{position, x, y, player, season, sp_id, grade}] in slot order."""
    slots = SLOTS.get(formation or "")
    if not slots:
        raise FeedError(f"{formation} 포메이션은 스쿼드메이커에 없어 보낼 수 없어요.")
    left = list(lineup)
    taken: list[dict[str, Any] | None] = [None] * len(slots)
    # 같은 자리를 먼저, 남은 자리는 같은 쪽 비슷한 자리로 (랭커 스쿼드의 4-2-2-2가 RAM·LAM이어도 스쿼드메이커의 RM·LM에)
    for same in (lambda a, b: a == b, lambda a, b: any(a in f and b in f for f in PREFER_FAMILIES)):
        for i, slot in enumerate(slots):
            role = ROLE_OF[POSITION_CODE[slot["role"]]]
            if taken[i] is None and (p := next((p for p in left if same(p["role"], role)), None)):
                taken[i] = p
                left.remove(p)
    if left or None in taken:  # 남는 선수가 있거나 빈 자리가 있으면 (slots로 두세 자리만 짠 스쿼드 등) 그리지도 보내지도 않는다
        raise FeedError("스쿼드의 자리가 스쿼드메이커 포메이션과 맞지 않아 보낼 수 없어요.")
    return [_placed_entry(slot["role"], POSITION_CODE[slot["role"]], slot["x"], slot["y"], p) for slot, p in zip(slots, taken)]


def place_by_role(lineup: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Place a complete 11-player lineup by role (`GK`, `CAM`, `RAM`, `LAM`, `CF`, ...) without official-only SLOTS."""
    if len(lineup) != 11:
        raise FeedError("11명이 모두 채워진 스쿼드만 배치할 수 있어요.")
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for p in lineup:
        groups[str(p.get("role") or "")].append(p)
    placed: list[dict[str, Any]] = []
    for role, members in groups.items():
        codes = _ROLE_CODES.get(role, {}).get(len(members))
        if not codes:
            raise FeedError(f"스쿼드의 {role}({len(members)}명) 자리를 배치할 수 없어요.")
        for code, p in zip(codes, members):
            pos = _CODE_NAME[code]
            x, y = _DEFAULT_XY.get(pos, (50, 50))
            placed.append(_placed_entry(pos, code, x, y, p))
    placed.sort(key=lambda item: item["code"])
    return placed


def squad_view(result: dict[str, Any]) -> dict[str, Any]:
    """A squad tool result as the chat shows it on its pitch: {title, formation, team_color, players (placed), salary, price}."""
    formation = result.get("formation")
    is_manager = result.get("mode") in ("감독모드", "manager")
    if is_manager:
        players = place_by_role(lineup_of(result))
        title = f"{result.get('team_color') or '랭커'} {formation or ''} (감독모드)".strip()
    else:
        players = place(lineup_of(result), formation)
        title = f"{result.get('team_color') or '랭커'} {formation or ''}".strip()
    return {
        "title": title,
        "formation": formation,
        "team_color": result.get("team_color"),
        "players": players,
        "salary": result.get("total_salary"),
        "price": result.get("total_value") or result.get("total_price"),
        **({"mode": "manager"} if is_manager else {}),
    }  # fmt: skip  (가진 카드 시세까지: 구단가치)


def panel_snapshot(view: dict[str, Any]) -> dict[str, Any]:
    """Identify the exact lineup even when two answers have the same team name."""
    ref = hashlib.sha256(json.dumps(view, sort_keys=True).encode()).hexdigest()[:12]
    return {**view, "ref": ref}


def recorded_view(title: str, lineup: list[dict[str, Any]], formation: str | None, team_color: str | None,
                  *, salary: int | None = None, price: str | None = None) -> dict[str, Any] | None:
    # 실제 경기·피드는 스쿼드메이커의 포메이션 슬롯으로 다시 배치할 필요가 없다.
    if not lineup or any(p.get("sp_id") is None or p.get("code") is None for p in lineup):
        return None
    players = [{**p, "pid": p["sp_id"] % 1_000_000} for p in lineup]
    return panel_snapshot({"title": title, "players": players, "formation": formation, "team_color": team_color,
                           "salary": salary, "price": price})


def attached_view(team: Team) -> dict[str, Any] | None:
    title = f"{team.mark}{team.nickname} (감독모드)" if team.mode == "manager" else team.mark + team.nickname
    return recorded_view(title, team.lineup, team.formation, " · ".join(team.colors),
                         salary=team.totals.get("salary") if all(p.get("salary") is not None for p in team.lineup) else None,
                         price=team.totals.get("price") if team.totals.get("unpriced") == 0 else None)


def squad_link(
    placed: list[dict[str, Any]],
    formation: str,
    title: str,
    *,
    adap: int | None = None,
    subs: list[dict[str, Any]] | None = None,
    team_st: dict[str, Any] | None = None,
) -> str:
    """The squad maker URL whose #fclm= part the bookmarklet reads: {t: title, f: formation, p: [[position, x, y, spid,
    grade] × 11]} (optional a=adap, s=[[spid, grade]...], ts=teamSt; NEXON works out salary, value and OVR when saved)."""
    players = [[p["position"], p["x"], p["y"], p["sp_id"], p["grade"]] for p in placed]
    payload: dict[str, Any] = {"t": title, "f": formation, "p": players}
    if adap is not None and adap != 5:
        payload["a"] = int(adap)
    if subs:
        payload["s"] = [[s["sp_id"], s["grade"]] for s in subs if s.get("sp_id")]
    if team_st:
        payload["ts"] = team_st
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return f"{MAKER_URL}#fclm={quote(data, safe='')}"
