from __future__ import annotations

import json
import re
from dataclasses import asdict
from pathlib import Path

from .models import TeamColor

DEFAULT_CATALOG_PATH = Path(__file__).resolve().parents[2] / "data" / "teamcolors.json"

# 같은 이름이 여러 분류에 있을 때 우선순위 (예: "잉글랜드" 클럽 목록 항목 vs 국가 항목)
_CATEGORY_PRIORITY = {"club": 0, "nationality": 1, "special": 2}


# Nexon lists WG under clubs, but its official eligibility is the card class.
WG_TEAM_COLOR = TeamColor(id=40672, name="Warriors of Glory", category="special", group_id=40672)
# 공식 목록에는 없지만 게임에서 발동하는 시즌 팀컬러: 랭킹에는 이름 없이 "단일 팀 8명"으로 나온다 (26FSL 8명 이상 651팀 중 632팀, 2026-12-26 확인).
# EVO-25FSL·LIVE·PL(PLA·PLS)은 랭커 기록에 8명 이상 쓴 팀이 없어 사용자가 게임에서 켜진다고 확인해 준 것 (2026-12-26).
# id는 900000 + 시즌 id. 단계는 다른 시즌 팀컬러와 같다고 보고 teamcolor_info.json에 손으로 넣었다.
UNLISTED_TEAM_COLORS = tuple(TeamColor(id=900_000 + season, name=name, category="special", group_id=900_000 + season) for season, name in (
    (317, "17 LIVE"), (318, "18 LIVE"), (500, "18 PLA"), (501, "18 PLS"), (319, "19 LIVE"), (502, "19 PLA"), (503, "19 PLS"),
    (320, "20 LIVE"), (506, "20 PLA"), (321, "21 LIVE"), (508, "21 PL"), (322, "22 LIVE"), (511, "22 PL"), (323, "23 LIVE"),
    (513, "23 PL"), (324, "24 LIVE"), (515, "24 PL"), (325, "25 LIVE"), (517, "25 PL"), (850, "25FSL"), (300, "26 LIVE"),
    (519, "26 PL"), (868, "26FSL"), (894, "EVO-25FSL"),
))  # fmt: skip
_SEASON_CODES = {"ICON": "ICON", "Competitors Of Continents": "COC", "2012 KOREAN HEROES": "2012 KH"}  # 이름으로는 못 맞추는 팀컬러의 시즌 약칭


def season_matches(name: str, code: str, long_name: str) -> bool:
    # Official season labels vary: "2024 Energetic Player", "23 K-League Best", "26 Heroes".
    long_name = re.sub(r"^20(\d{2})(?=\s)", r"\1", long_name).replace("K-League", "K LEAGUE")
    if name == "HEROES":
        return bool(re.fullmatch(r"\d{2}HR", code, re.I))
    if name == "25 ICONS MATCH":
        return long_name.startswith("25 ICONS MATCH")
    if name == "ICON The Moment":  # "ICON TM(제한)"도
        return code.startswith("ICON TM") or code.startswith("ICONTM")
    if name in _SEASON_CODES:
        return code == _SEASON_CODES[name]
    return _normalize(name) in (_normalize(code), _normalize(long_name)) or name.upper() in code.upper().split()


def highest_stage_players(entry: dict) -> int:
    return max(level["players"] for level in entry["levels"])


def _normalize(name: str) -> str:
    return "".join(name.split()).casefold()


class TeamColorCatalog:
    def __init__(self, entries: list[TeamColor]):
        self.entries = list(entries)
        self._by_name: dict[str, list[TeamColor]] = {}
        for tc in self.entries:
            self._by_name.setdefault(_normalize(tc.name), []).append(tc)

    @classmethod
    def load(cls, path: Path = DEFAULT_CATALOG_PATH) -> TeamColorCatalog:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls([TeamColor(**item) for item in raw])

    def save(self, path: Path = DEFAULT_CATALOG_PATH) -> None:
        data = [asdict(tc) for tc in sorted(self.entries, key=lambda t: (t.category, t.id, t.name))]
        Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    def find(self, name: str) -> list[TeamColor]:
        return sorted(self._by_name.get(_normalize(name), []), key=lambda t: _CATEGORY_PRIORITY.get(t.category, 9))

    def resolve(self, name_or_id: str | int) -> TeamColor | None:
        """Name (spacing/case-insensitive) or numeric id → entry. Clubs win over same-named nations."""
        if isinstance(name_or_id, int) or str(name_or_id).isdigit():
            tc_id = int(name_or_id)
            matches = [tc for tc in self.entries if tc.id == tc_id]
            return min(matches, key=lambda t: _CATEGORY_PRIORITY.get(t.category, 9)) if matches else None
        found = self.find(str(name_or_id))
        return found[0] if found else None
