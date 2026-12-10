"""Nexon FC Online division & tier-icon mappings shared across analytics, web, and team profile."""

from __future__ import annotations

TIER_ICON_BASE = "https://ssl.nexon.com/s2/game/fo4/obt/rank/large/update_2026"

# Verified against Nexon `/static/fconline/meta/division.json` and `/datacenter/rank_inner` (`ico_rankN[_m].png`)
TIER_ICONS: dict[int, tuple[int, str]] = {
    0: (800, "슈퍼 챔피언스"),
    1: (900, "챔피언스"),
    2: (1000, "슈퍼 챌린지"),
    3: (1100, "챌린저1"),
    4: (1200, "챌린저2"),
    5: (1300, "챌린저3"),
    6: (1700, "마스터1"),
    7: (1800, "마스터2"),
    8: (1900, "마스터3"),
    9: (2000, "월드클래스1"),
    10: (2100, "월드클래스2"),
    11: (2200, "월드클래스3"),
    12: (2300, "프로1"),
    13: (2400, "프로2"),
    14: (2500, "프로3"),
    15: (2600, "세미프로1"),
    16: (2700, "세미프로2"),
    17: (2800, "세미프로3"),
    18: (2900, "유망주1"),
    19: (3000, "유망주2"),
    20: (3100, "유망주3"),
}

DIVISION_NAMES: dict[int, str] = {div_id: name for div_id, name in TIER_ICONS.values()}

_ALIASES: dict[str, int] = {
    "슈챔": 0,
    "챔스": 1,
    "챔피언": 1,
    "슈챌": 2,
    "슈퍼챔피언스": 0,
    "슈퍼챌린지": 2,
    "챌린지1": 3,
    "챌린지2": 4,
    "챌린지3": 5,
    "챌1": 3,
    "챌2": 4,
    "챌3": 5,
    "마1": 6,
    "마2": 7,
    "마3": 8,
    "월클1": 9,
    "월클2": 10,
    "월클3": 11,
}

TIER_ICON_BY_NAME: dict[str, int] = {
    **{"".join(name.split()).casefold(): icon for icon, (_, name) in TIER_ICONS.items()},
    **{k.casefold(): v for k, v in _ALIASES.items()},
}


def tier_name_from_icon(icon: int | None) -> str | None:
    """Return Korean division name for a `tier_icon` index (e.g. 0 -> '슈퍼 챔피언스')."""
    if icon is None:
        return None
    entry = TIER_ICONS.get(int(icon))
    return entry[1] if entry else None


def division_name(division_id: int | None) -> str | None:
    """Return Korean division name for an Open API `division` id (e.g. 800 -> '슈퍼 챔피언스')."""
    if division_id is None:
        return None
    return DIVISION_NAMES.get(int(division_id))


def tier_icon_url(icon: int | None, *, mode: str = "official") -> str | None:
    """Return verified Nexon tier emblem URL for a `tier_icon` index (0..20)."""
    if icon is None or isinstance(icon, bool):
        return None
    idx = int(icon)
    if idx not in TIER_ICONS:
        return None
    suffix = "_m" if mode == "manager" else ""
    return f"{TIER_ICON_BASE}/ico_rank{idx}{suffix}.png"


def resolve_tier_icon(value: int | str | None) -> int | None:
    """Resolve a tier name, alias, divisionId, or icon index string/int into `tier_icon` (0..20)."""
    if value is None or value == "":
        return None
    if isinstance(value, int) and not isinstance(value, bool):
        if value in TIER_ICONS:
            return value
        for icon, (div_id, _) in TIER_ICONS.items():
            if div_id == value:
                return icon
        return None
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        return resolve_tier_icon(int(text))
    key = "".join(text.split()).casefold()
    if key in TIER_ICON_BY_NAME:
        return TIER_ICON_BY_NAME[key]
    for name_key, icon in TIER_ICON_BY_NAME.items():
        if key in name_key:
            return icon
    return None
