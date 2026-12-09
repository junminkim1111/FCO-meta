"""Datacenter daily chart (데일리 차트): Nexon's own day-by-day aggregates for the ranking TOP 10,000.

One page per mode carries formation usage, team color usage and the keyboard/pad split; two AJAX fragments give each
formation's and team color's record against every other. Updated daily at 12:00 KST with the previous day.

    match_type 50 = 공식경기 1on1, 52 = 감독모드 (the same codes as the Open API)
"""

from __future__ import annotations

import logging
import re
import sqlite3
from dataclasses import dataclass, field
from datetime import date as Date
from datetime import timedelta

from selectolax.parser import HTMLParser, Node

from .client import DatacenterClient

log = logging.getLogger(__name__)

MATCH_TYPES = (50, 52)
RANK_RANGE = ("1", "10000")
PAGE = "/datacenter/dailysquad"

SCHEMA = """
CREATE TABLE IF NOT EXISTS daily_formation (
    date TEXT NOT NULL, match_type INTEGER NOT NULL, formation TEXT NOT NULL,
    users INTEGER NOT NULL, rate REAL NOT NULL,
    PRIMARY KEY (date, match_type, formation)
);
CREATE TABLE IF NOT EXISTS daily_team_color (
    date TEXT NOT NULL, match_type INTEGER NOT NULL, team_color_id INTEGER NOT NULL, name TEXT NOT NULL,
    users INTEGER NOT NULL, rate REAL NOT NULL,
    PRIMARY KEY (date, match_type, team_color_id)
);
CREATE TABLE IF NOT EXISTS daily_controller (
    date TEXT NOT NULL, match_type INTEGER NOT NULL, controller TEXT NOT NULL,
    rate REAL NOT NULL, wins INTEGER NOT NULL, draws INTEGER NOT NULL, losses INTEGER NOT NULL,
    PRIMARY KEY (date, match_type, controller)
);
-- kind = 'formation' | 'team_color'; subject/opponent = 포메이션 이름 또는 팀컬러 이름, 승무패는 subject 기준
CREATE TABLE IF NOT EXISTS daily_vs (
    date TEXT NOT NULL, match_type INTEGER NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, opponent TEXT NOT NULL,
    wins INTEGER NOT NULL, draws INTEGER NOT NULL, losses INTEGER NOT NULL,
    PRIMARY KEY (date, match_type, kind, subject, opponent)
);
"""

_DATE_RE = re.compile(r'value="(\d{4})\.(\d{2})\.(\d{2})"\s+id="strDate"')
_USERS_RE = re.compile(r"([\d,]+)명\s*\(([\d.]+)%\)")
_RECORD_RE = re.compile(r"(\d+)승\s*(\d+)무\s*(\d+)패")
_TEAM_COLOR_ID_RE = re.compile(r"GetTeamColorVsInfo\('(\d+)'\)")


@dataclass
class DailySquad:
    date: str  # YYYY-MM-DD (조회한 날짜, 그날 하루 경기)
    formations: list[tuple[str, int, float]] = field(default_factory=list)  # (포메이션, 인원, 비율)
    team_colors: list[tuple[int, str, int, float]] = field(default_factory=list)  # (id, 이름, 인원, 비율)
    controllers: list[tuple[str, float, int, int, int]] = field(default_factory=list)  # (keyboard|pad, 비율, 승, 무, 패)


def _text(node: Node | None) -> str:
    return " ".join(node.text().split()) if node else ""


def _users(node: Node) -> tuple[int, float] | None:
    m = _USERS_RE.search(_text(node.css_first(".per")))
    return (int(m.group(1).replace(",", "")), float(m.group(2)) / 100) if m else None


def parse_daily_squad(html: str) -> DailySquad:
    m = _DATE_RE.search(html)
    if not m:
        raise ValueError("daily chart page without a date (layout changed?)")
    tree = HTMLParser(html)
    out = DailySquad(date="-".join(m.groups()))
    for item in tree.css("#formationSwiper .formation_list__item"):
        if (u := _users(item)) is not None:
            out.formations.append((_text(item.css_first(".txt")), u[0], round(u[1], 4)))
    for item in tree.css("#teamcolorSwiper .teamcolor_list__item"):
        link = item.css_first(".show_link")
        tc = _TEAM_COLOR_ID_RE.search((link.attributes.get("onclick") or "") if link else "")
        if tc and (u := _users(item)) is not None:
            out.team_colors.append((int(tc.group(1)), _text(item.css_first(".txt")), u[0], round(u[1], 4)))
    for kind, controller in ((".key", "keyboard"), (".pad", "pad")):
        box = tree.css_first(f".rate_play > {kind}")
        if box is None:
            continue
        rate = re.search(r"([\d.]+)\s*%", _text(box.css_first(".per")))
        rec = _RECORD_RE.search(_text(box.css_first(".ratio")))
        if rate and rec:
            out.controllers.append((controller, round(float(rate.group(1)) / 100, 4), *map(int, rec.groups())))
    return out


def parse_vs(html: str) -> list[tuple[str, int, int, int]]:
    """FormationVsInfo / TeamColorVsInfo fragment → (opponent, wins, draws, losses) from the chosen side's view."""
    rows = []
    for item in HTMLParser(html).css(".vs_rank"):
        rec = _RECORD_RE.search(_text(item.css_first(".win")))
        if rec:
            rows.append((_text(item.css_first(".txt")), *map(int, rec.groups())))
    return rows


def _params(date: str | None, match_type: int) -> dict[str, str]:
    params = {"n1Type": str(match_type), "n4StartRanking": RANK_RANGE[0], "n4EndRanking": RANK_RANGE[1]}
    if date:
        params["strDate"] = date.replace("-", ".")
    return params


@dataclass
class ChartResult:
    saved: list[tuple[str, int]] = field(default_factory=list)  # (날짜, match_type)
    skipped: list[tuple[str, int]] = field(default_factory=list)  # 이미 있음
    requests: int = 0


def collect_daily_chart(
    client: DatacenterClient, conn: sqlite3.Connection, date: str | None = None, match_types=MATCH_TYPES
) -> ChartResult:
    """Save one day's chart for each mode (date=None: the latest day the site shows). Days already saved are skipped."""
    conn.executescript(SCHEMA)
    result = ChartResult()
    for match_type in match_types:
        if date and _saved(conn, date, match_type):
            result.skipped.append((date, match_type))
            continue
        page = parse_daily_squad(client.get(PAGE, _params(date, match_type)))
        result.requests += 1
        if _saved(conn, page.date, match_type):
            result.skipped.append((page.date, match_type))
            continue
        base = _params(page.date, match_type)
        vs: list[tuple] = []
        for formation, *_ in page.formations:
            html = client.get("/Datacenter/FormationVsInfo", {**base, "strType": "usage", "strFormation": formation}, referer=PAGE)
            vs += [("formation", formation, *row) for row in parse_vs(html)]
            result.requests += 1
        for tc_id, name, *_ in page.team_colors:
            html = client.get("/Datacenter/TeamColorVsInfo", {**base, "n4TeamColor": str(tc_id)}, referer=PAGE)
            vs += [("team_color", name, *row) for row in parse_vs(html)]  # 특수 팀컬러는 전적이 없어 빈 목록
            result.requests += 1
        with conn:  # 하루치 한 모드를 한 번에 (도중에 실패하면 아무것도 남기지 않아 다음 실행에 다시 받는다)
            key = (page.date, match_type)
            conn.executemany("INSERT OR REPLACE INTO daily_formation VALUES (?, ?, ?, ?, ?)", [(*key, *r) for r in page.formations])
            conn.executemany("INSERT OR REPLACE INTO daily_team_color VALUES (?, ?, ?, ?, ?, ?)", [(*key, *r) for r in page.team_colors])
            conn.executemany("INSERT OR REPLACE INTO daily_controller VALUES (?, ?, ?, ?, ?, ?, ?)", [(*key, *r) for r in page.controllers])
            conn.executemany("INSERT OR REPLACE INTO daily_vs VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [(*key, *r) for r in vs])
        result.saved.append(key)
    return result


def collect_recent(client: DatacenterClient, conn: sqlite3.Connection, days: int = 1) -> ChartResult:
    """The latest day plus the `days - 1` before it, so a missed day is filled in on the next run."""
    result = collect_daily_chart(client, conn)
    latest = Date.fromisoformat((result.saved + result.skipped)[0][0])
    for back in range(1, days):
        more = collect_daily_chart(client, conn, (latest - timedelta(days=back)).isoformat())
        result.saved += more.saved
        result.skipped += more.skipped
        result.requests += more.requests
    return result


def _saved(conn: sqlite3.Connection, date: str, match_type: int) -> bool:
    return conn.execute("SELECT 1 FROM daily_formation WHERE date = ? AND match_type = ? LIMIT 1", (date, match_type)).fetchone() is not None
