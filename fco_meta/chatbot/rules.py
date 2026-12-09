"""Rule-based mode: parse a Korean question, call one tool, format the answer. No LLM, no API key."""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass, field
from typing import Any

from ..market.money import format_bp, parse_bp
from ..market.roles import ROLE_ALIASES, ROLE_GROUP_ALIASES, ROLES, resolve_role
from .tools import MODE_TOOLS, TEAM_COLOR_ALIASES, Toolbox, question_mode
from .tools import format_as_of as _as_of

ROLE_LABELS = {
    "DM": "볼란치(DM)", "CAM": "공미(CAM)", "CM": "중앙 미드필더(CM)", "ST": "스트라이커(ST)", "CF": "CF",
    "CB": "센터백(CB)", "RB": "RB", "LB": "LB", "RWB": "RWB", "LWB": "LWB", "RM": "RM", "LM": "LM",
    "RW": "RW", "LW": "LW", "GK": "골키퍼(GK)",
}  # fmt: skip

_FORMATION_RE = re.compile(r"(?<![\d-])([345](?:-\d){2,4}(?:\(2\))?)(?![\d-])")
_COUNT_RE = re.compile(r"(\d{1,2})\s*(?:명|개|장|인)")
_MONEY_RE = re.compile(r"(?:\d[\d,.]*(?:조|억|만))+(?:\d[\d,.]*)?")
_ROLE_CODE_RE = re.compile(r"(?<![A-Z])(" + "|".join(sorted({*ROLES, "CDM", "RDM", "LDM"}, key=len, reverse=True)) + r")(?![A-Z])")
_STRICT_WORDS = ("엄격", "strict", "실제배치", "배치일치")
_DATA_WORDS = ("데이터", "가능한", "어떤조합", "목록", "뭐있", "무엇이있")


def _norm(text: str) -> str:
    return "".join(text.split()).casefold()


@dataclass
class Query:
    team_color: str | None = None
    formation: str | None = None
    role: str | None = None
    top_n: int | None = None
    max_price_bp: int | None = None
    strict: bool = False
    player: str | None = None


@dataclass
class Answer:
    text: str
    tool: str | None = None
    tool_input: dict[str, Any] = field(default_factory=dict)


class RuleBot:
    def __init__(self, toolbox: Toolbox):
        self.toolbox = toolbox
        catalog = toolbox.catalog
        # 긴 이름부터 찾아야 "레알 마드리드"가 "레알"보다 먼저 잡힌다
        names = {_norm(t.name): t.name for t in catalog.entries if len(_norm(t.name)) >= 2}
        names.update({_norm(k): v for k, v in TEAM_COLOR_ALIASES.items()})
        self._team_colors = sorted(names.items(), key=lambda kv: -len(kv[0]))
        roles = [(_norm(k), v) for k, v in ROLE_ALIASES.items() if not k.isascii()]
        roles += [(_norm(k), "+".join(v)) for k, v in ROLE_GROUP_ALIASES.items() if not k.isascii()]
        self._roles = sorted(roles, key=lambda kv: -len(kv[0]))
        # 전체 이름과 이름을 이루는 단어("데클런 라이스" → "라이스")로 찾는다. 검색은 get_player_detail이 부분 일치로 처리
        players: dict[str, str] = {}
        for (name,) in self._player_names(toolbox.conn):
            for part in [name, *name.split()]:
                if len(_norm(part)) >= 2:
                    players.setdefault(_norm(part), part)
        self._players = sorted(players.items(), key=lambda kv: -len(kv[0]))

    @staticmethod
    def _player_names(conn: sqlite3.Connection) -> list[tuple[str]]:
        return conn.execute(
            "SELECT DISTINCT sp.name FROM usage_stats u JOIN meta_spid sp ON sp.sp_id = u.sp_id"
        ).fetchall()

    # --- parsing -----------------------------------------------------------

    def parse(self, text: str) -> Query:
        q = Query()
        norm = _norm(text)
        q.team_color = next((name for key, name in self._team_colors if key in norm), None)
        if m := _FORMATION_RE.search(text.replace(" ", "")):
            q.formation = m.group(1)
        q.role = next((code for key, code in self._roles if key in norm), None)
        if q.role is None and (m := _ROLE_CODE_RE.search(text.upper())):
            q.role = resolve_role(m.group(1))
        if m := _COUNT_RE.search(text):
            q.top_n = int(m.group(1))
        if m := _MONEY_RE.search(norm):
            try:
                q.max_price_bp = parse_bp(m.group(0))
            except ValueError:
                pass
        q.strict = any(w in norm for w in _STRICT_WORDS)
        q.player = next((name for key, name in self._players if key in norm), None)
        return q

    # --- answering ---------------------------------------------------------

    def ask(self, text: str) -> Answer:
        self._mode = question_mode(text)  # 감독모드 질문이면 도구를 감독모드 데이터로 부른다
        q = self.parse(text)
        norm = _norm(text)
        if m := re.fullmatch(r"([a-z0-9 -]+?)\s*(?:단일\s*(?:팀)?|팀)\s*(?:짜\s*줘|짜주세요)[.!?]*", text.strip(), re.I):
            tc = self.toolbox._lookup_team_color(m[1].strip())
            if tc and tc.category == "special":
                args = {"team_color": tc.name}
                result = self._call("recommend_squad", args)
                rule = result.get("season_rule", {})
                if result.get("problems") or not rule.get("active"):
                    message = " · ".join(result.get("problems") or [result.get("error") or result.get("note") or "조건을 충족하는 스쿼드가 없습니다"])
                else:
                    rows = [f"{p['role']} {p['player']} ({p['season']})" for p in result["lineup"]]
                    message = "\n".join([f"{tc.name} 단일팀 · 해당 시즌 {rule['players']}명", *rows])
                return Answer(message, "recommend_squad", args)
        if q.role:
            # 팀컬러를 말하지 않으면 매일 수집하는 상위 랭커 전체 기준
            wanted = q.top_n or 5
            tool_input = {
                "team_color": q.team_color, "formation": q.formation, "roles": [q.role],
                "limit": min(wanted + 2, 20), "strict": q.strict, "max_price": q.max_price_bp,
            }  # fmt: skip
            return Answer(self._format_recommend(self._call("recommend_players", tool_input), wanted), "recommend_players", tool_input)
        if q.player:
            tool_input = {"player": q.player}
            return Answer(self._format_detail(self._call("get_player_detail", tool_input)), "get_player_detail", tool_input)
        if (q.team_color or "포메이션" in norm) and not any(w in norm for w in _DATA_WORDS):
            tool_input = {"team_color": q.team_color} if q.team_color else {}
            return Answer(self._format_formations(self._call("list_formations", tool_input)), "list_formations", tool_input)
        if any(w in norm for w in _DATA_WORDS) or q.team_color:
            return Answer(self._available_text(), "list_available_data", {})
        return Answer(HELP_TEXT)

    def _call(self, name: str, tool_input: dict[str, Any]) -> dict[str, Any]:
        if getattr(self, "_mode", None) and name in MODE_TOOLS:
            tool_input = {**tool_input, "mode": self._mode}
        content, _ = self.toolbox.run(name, tool_input)
        return json.loads(content)

    # --- formatting --------------------------------------------------------

    def _format_recommend(self, r: dict[str, Any], wanted: int) -> str:
        if "error" in r:
            return f"{r['error']}"
        role = ROLE_LABELS.get(r["role"], r["role"])
        if not r["players"]:
            if r.get("budget"):
                return f"{r['team_color']} {role}: 예산 {r['budget']['max_price']} 이하로 랭커들이 쓴 카드가 없습니다."
            combo = f"{r['team_color']} {r.get('formation') or ''}".strip()
            return f"{combo} 데이터가 없습니다.\n\n" + self._available_text()
        formation = r["formation_used"] if r["formation_used"] != "전체" else "전체 포메이션"
        scope = f"랭킹 상위 {r['ranking_scope']}명 중 " if r.get("ranking_scope") else ""
        lines = [
            f"{r['team_color']} {formation} {role} 추천 — {scope}랭커 {r['sample_size']}명 스쿼드 기준 ({_as_of(r['data_as_of'])})"
        ]
        if r["fallback_to_all_formations"]:
            lines.append(f"※ {r['requested_formation']} 표본이 적어 {r['team_color']} 전체 포메이션으로 집계했습니다.")
        if r["strict"]:
            lines.append("※ 실제 경기 배치가 포메이션과 일치한 스쿼드만 집계했습니다.")
        if r.get("budget"):
            lines.append(f"※ 예산 {r['budget']['max_price']} 이하 (랭커들이 주로 쓰는 강화가 넘으면 8강까지 낮춘 시세 기준)")
        if r["sample_size"] < 30:
            lines.append(f"※ 표본이 {r['sample_size']}명으로 적어 참고용입니다.")
        lines.append("")
        shown, rest = r["players"][:wanted], r["players"][wanted:]
        for i, p in enumerate(shown, 1):
            lines.append(f"{i}. {p['name']} {_season(p['season'])} — {p['rankers']}명 사용 ({p['usage_rate']:.1%})")  # 시즌 카드 단위
            lines.append(f"   카드: {_card_text(p['cards'][0])}")
            detail = [f"평균 강화 {p['avg_grade']:.1f}"] if p["avg_grade"] is not None else []
            if p["avg_elo_of_users"] is not None:
                detail.append(f"사용 랭커 평균 ELO {p['avg_elo_of_users']:.0f}")
            lines.append("   " + " · ".join(detail))
        if rest:
            lines.append("")
            lines.append("다음 후보: " + ", ".join(f"{p['name']} {_season(p['season'])} ({p['usage_rate']:.1%})" for p in rest))
        if any(c.get("price_at_most_used_grade") for p in r["players"] for c in p["cards"]):
            lines.append("")
            lines.append("시세는 수집 시각 기준이며 변동될 수 있습니다.")
        if r.get("note"):
            lines.append(f"※ {r['note']}")
        return "\n".join(lines)

    def _format_detail(self, r: dict[str, Any]) -> str:
        if not r.get("usage"):
            return r.get("note") or "찾지 못했습니다."
        lines = [f"{', '.join(r['matched_names'])} — 랭커 사용 현황"]
        for u in r["usage"][:10]:
            lines.append(
                f"· {u['team_color']} {u['formation']} {u['role']} · {_season(u['season'])}: "
                f"{u['rankers']}/{u['sample_size']}명 ({u['usage_rate']:.1%}), 평균 강화 {u['avg_grade']:.1f}"
            )
        lines.append(f"({_as_of(r['usage'][0]['data_as_of'])})")
        if r.get("note"):
            lines.append(f"※ {r['note']}")
        return "\n".join(lines)

    def _format_formations(self, r: dict[str, Any]) -> str:
        if "error" in r:
            return r["error"]
        if not r["formations"]:
            return f"{r['team_color']}: {r['note']}"
        who = r["team_color"] if r["team_color"] == "전체 랭커" else f"{r['team_color']} 랭커"
        lines = [f"{who} 포메이션 ({_as_of(r['data_as_of'])})"]
        for f in r["formations"]:
            done = f", 스쿼드 {f['squads_collected']}명 수집" if f["squads_collected"] else ", 스쿼드 미수집"
            lines.append(f"· {f['formation']}: {f['rankers']}명 ({f['share']:.1%}{done})")
        lines.append(f"※ {r['note']}")
        return "\n".join(lines)

    def _available_text(self) -> str:
        data = self._call("list_available_data", {})
        combos = [c for c in data["combos"] if c["formation"] != "전체"][:12]
        if not combos:
            return "아직 집계된 데이터가 없습니다."
        lines = []
        if scope := data.get("daily_scope"):
            lines.append(
                f"매일 수집: 랭킹 상위 {scope['top_rankers']}명, 그중 스쿼드 {scope['squads_collected']}명 ({_as_of(scope['data_as_of'])})"
            )
        lines.append("표본이 많은 조합:")
        lines += [f"· {c['team_color']} {c['formation']}: 랭커 {c['squads_collected']}명" for c in combos]
        return "\n".join(lines)


def _season(class_name: str | None) -> str:
    return (class_name or "?").split(" (")[0]


def _card_text(c: dict[str, Any]) -> str:
    text = f"{_season(c['season'])} {c['rankers']}명"
    extra = []
    if c.get("ranker_grade"):  # 예산에 맞춰 낮춘 강화
        extra.append(f"{c['most_used_grade']}강 (랭커들은 주로 {c['ranker_grade']}강)")
    elif c.get("most_used_grade"):
        extra.append(f"주로 {c['most_used_grade']}강")
    price = c.get("price_at_most_used_grade")
    if price:
        extra.append(f"시세 {format_bp(price['price_bp'])}")
    return text + (f" ({', '.join(extra)})" if extra else "")


HELP_TEXT = """\
이렇게 물어보세요:
· 아스널 4-2-3-1 볼란치 2명 추천해줘
· 아스널 볼란치 5억 이하로 추천
· 아스널 4-2-3-1 공미 추천 (엄격하게)
· 라이스 사용률
· 아스널 포메이션
· 어떤 데이터 있어?"""
