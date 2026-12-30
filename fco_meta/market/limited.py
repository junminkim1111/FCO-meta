"""Official Nexon squad/roster update parser & limited-player (`생성 제한`) tracker."""

from __future__ import annotations

import json
import logging
import re
import sqlite3
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
from selectolax.parser import HTMLParser

from ..crawler.client import DatacenterClient
from .storage import MarketStorage, ensure_market_schema

log = logging.getLogger(__name__)

NEXON_SPID_META_URL = "https://open.api.nexon.com/static/fconline/meta/spid.json"
NEXON_SEASON_META_URL = "https://open.api.nexon.com/static/fconline/meta/seasonid.json"
LIVE_SEASON_ID = 300
ICON_SEASON_IDS = frozenset({100, 101})

# Verified 2025-02 .. 2026-11 official Nexon CDN squad/roster update pages so fresh DBs get the full baseline.
HISTORICAL_UPDATE_SOURCES: tuple[tuple[str, str, str], ...] = (
    ("2025-02-20", "https://fco.vod.nexoncdn.co.kr/list/2025/2/update_FCO_250220_vnkg4bkGiyds.html", "2025년 2월 스쿼드 업데이트"),
    ("2025-03-20", "https://fco.vod.nexoncdn.co.kr/list/2025/3/update_FCO_250320_rugoig9bhjV3s.html", "2025년 3월 스쿼드 업데이트"),
    ("2025-04-24", "https://fco.vod.nexoncdn.co.kr/list/2025/4/update_FCO_250424_obioo8ghTjv.html", "2025년 4월 스쿼드 업데이트"),
    ("2025-05-22", "https://fco.vod.nexoncdn.co.kr/list/2025/5/update_FCO_250522_lkgjk5vl1dHcl.html", "2025년 5월 스쿼드 업데이트"),
    ("2025-06-26", "https://fco.vod.nexoncdn.co.kr/list/2025/6/update_FCO_250626_nljv2kNkwovs.html", "2025년 6월 스쿼드 업데이트"),
    ("2025-07-24", "https://fco.vod.nexoncdn.co.kr/list/2025/7/update_FCO_250724_bvloi0bBk3sk.html", "2025년 7월 스쿼드 업데이트"),
    ("2025-08-28", "https://fco.vod.nexoncdn.co.kr/list/2025/8/update_FCO_250828_xck91klbkcNk.html", "2025년 8월 스쿼드 업데이트"),
    ("2025-10-30", "https://fco.vod.nexoncdn.co.kr/list/2025/10/list_FCO_roster_update_20251030_2bHkpocKla.html", "2025년 로스터 업데이트"),
    ("2025-11-20", "https://fco.vod.nexoncdn.co.kr/list/2025/11/update_FCO_251120_1lImmlVl0xb.html", "2025년 11월 스쿼드 업데이트"),
    ("2026-01-08", "https://fco.vod.nexoncdn.co.kr/list/2026/1/update_FCO_260108_njt9NdkebRzxdk.html", "2026년 1월 스쿼드 업데이트"),
    ("2026-02-20", "https://fco.vod.nexoncdn.co.kr/list/2026/2/update_FCO_260220_dbF4N3alga.html", "2026년 2월 스쿼드 업데이트"),
    ("2026-03-26", "https://fco.vod.nexoncdn.co.kr/list/2026/3/update_FCO_260326_apR4phS2n.html", "2026년 3월 스쿼드 업데이트"),
    ("2026-04-23", "https://fco.vod.nexoncdn.co.kr/list/2026/4/update_FCO_260423_tk3ldnDa1b.html", "2026년 4월 스쿼드 업데이트"),
    ("2026-05-28", "https://fco.vod.nexoncdn.co.kr/list/2026/5/update_FCO_260528_sA3p4nF9N.html", "2026년 5월 스쿼드 업데이트"),
    ("2026-07-30", "https://fco.vod.nexoncdn.co.kr/list/2026/7/update_FCO_260730_glSp8e24ng.html", "2026년 7월 스쿼드 업데이트"),
    ("2026-08-20", "https://fco.vod.nexoncdn.co.kr/list/2026/8/update_FCO_260820_b4hL8eb3n.html", "2026년 8월 스쿼드 업데이트"),
    ("2026-10-29", "https://fco.vod.nexoncdn.co.kr/list/2026/10/roster_update_261029_V9n2ls6dk3jw.html", "2026년 로스터 업데이트"),
    ("2026-11-26", "https://fco.vod.nexoncdn.co.kr/list/2026/11/list_FCO_261126_Slkg3n8Aqydn.html", "2026년 11월 스쿼드 업데이트"),
)

_VOD_LIST_RE = re.compile(r"https?://fco\.vod\.nexoncdn\.co\.kr/list/[^\s\"'<>]+\.html", re.I)
_JSON_SHEET_RE = re.compile(
    r"<h[123][^>]*>(.*?)</h[123]>(?:(?!<h[123]\b).){0,900}?(https?://[^\s\"'<>]+\.json)",
    re.S | re.I,
)
_DATE_8_RE = re.compile(r"_(\d{4})(\d{2})(\d{2})(?:[_\-.]|$)")
_DATE_6_RE = re.compile(r"_(\d{2})(\d{2})(\d{2})(?:[_\-.]|$)")
_PATH_YM_RE = re.compile(r"/list/(\d{4})/(\d{1,2})/")
_FALLBACK_DATE_RE = re.compile(r"(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})")
_NOTICE_SN_RE = re.compile(r"n4articlesn=(\d+)", re.I)

_INLINE_LIMIT_RE = re.compile(r"\[([^\]]+)\]\s*선수의?\s*(?:모든\s*클래스가\s*)?생성\s*[‘'\"`]?제한[’'\"`]?\s*(?:됩니다|적용)")
_INLINE_RELEASE_BRACKET_RE = re.compile(r"\[([^\]]+)\]\s*선수가\s*생성\s*(?:가능으로\s*변경|제한이?\s*해제)")
_INLINE_RELEASE_PLAIN_RE = re.compile(r"([가-힣A-Za-z.\s]{2,20}?)\s*선수가\s*생성\s*제한이?\s*해제")
_SKIP_CELL_TOKENS = frozenset({"-", "※", "선수명", "선수 이름", "이름", "클래스", "no", "번호", "비고"})
_HEADER_CELL_TOKENS = frozenset({"선수명", "선수 이름", "이름", "클래스", "no", "번호", "비고"})
_SKIP_INLINE_CONTEXT = ("즉시 구매", "즉시 판매", "등급 보호", "퀵스쿼드", "트레이드")


@dataclass
class LimitedSyncResult:
    sources_fetched: int = 0
    sources_skipped: int = 0
    events_added: int = 0
    events_removed: int = 0
    limited_total: int = 0
    errors: int = 0


def extract_vod_list_urls(html: str) -> list[str]:
    """Extract Nexon CDN squad/roster list HTML URLs from a notice page, ignoring boilerplate notes."""
    out: list[str] = []
    seen: set[str] = set()
    for url in _VOD_LIST_RE.findall(html or ""):
        norm = url.replace("http://", "https://", 1)
        if "note_FCO_202307" in norm or norm in seen:
            continue
        seen.add(norm)
        out.append(norm)
    return out


def infer_source_date(url: str, fallback_date: str | None = None) -> str:
    """Infer ISO `YYYY-MM-DD` date from a Nexon CDN list URL or fallback notice date string."""
    m8 = _DATE_8_RE.search(url or "")
    if m8:
        return f"{m8.group(1)}-{m8.group(2)}-{m8.group(3)}"
    m6 = _DATE_6_RE.search(url or "")
    if m6:
        yy, mm, dd = int(m6.group(1)), int(m6.group(2)), int(m6.group(3))
        if 20 <= yy <= 40 and 1 <= mm <= 12 and 1 <= dd <= 31:
            return f"20{yy:02d}-{mm:02d}-{dd:02d}"
    if fallback_date:
        mf = _FALLBACK_DATE_RE.search(fallback_date)
        if mf:
            return f"{int(mf.group(1)):04d}-{int(mf.group(2)):02d}-{int(mf.group(3)):02d}"
    myp = _PATH_YM_RE.search(url or "")
    if myp:
        return f"{int(myp.group(1)):04d}-{int(myp.group(2)):02d}-01"
    return "2000-01-01"


def _clean_player_name(raw: str) -> str:
    nm = re.sub(r"\s+", " ", (raw or "").strip())
    if not nm or nm.isdigit() or nm.startswith("*") or nm.startswith("※"):
        return ""
    if nm.lower() in _SKIP_CELL_TOKENS:
        return ""
    return nm


def parse_limited_html(
    html: str,
    *,
    fetch_json: Callable[[str], Any] | None = None,
) -> tuple[set[str], set[str], bool]:
    """Parse Nexon squad/roster update HTML into `(added_limited, removed_limited, is_roster_update)`."""
    added: set[str] = set()
    removed: set[str] = set()
    is_roster = bool(re.search(r"로스터\s*업데이트", html or ""))

    # Format A: JSON-backed TUI Grid sheets (e.g. 2026-10 roster_update_261029)
    for m in _JSON_SHEET_RE.finditer(html or ""):
        title = re.sub(r"<[^>]+>", "", m.group(1)).strip()
        jurl = m.group(2)
        if "생성" not in title or "제한" not in title:
            continue
        is_release = "해제" in title or "부활" in title
        if fetch_json is None:
            continue
        try:
            rows = fetch_json(jurl)
        except Exception as exc:
            log.warning("failed fetching roster JSON %s: %s", jurl, exc)
            continue
        if not isinstance(rows, list):
            continue
        target = removed if is_release else added
        for row in rows:
            if isinstance(row, dict):
                raw_nm = row.get("이름") or row.get("선수명") or next(iter(row.values()), "")
                nm = _clean_player_name(str(raw_nm))
                if nm:
                    target.add(nm)

    # Format B: Static HTML tables (monthly squad updates & 2025 roster update)
    tree = HTMLParser(html or "")
    for tbl in tree.css("table"):
        trs = tbl.css("tr")
        if not trs:
            continue
        hdr = " ".join(trs[0].text().split())
        if "생성" not in hdr or "제한" not in hdr:
            continue
        is_release = "해제" in hdr or "부활" in hdr
        start_row = 1
        if len(trs) > 1:
            r1 = [" ".join(c.text().split()).lower() for c in trs[1].css("th, td")]
            if any(tok in _HEADER_CELL_TOKENS for tok in r1):
                start_row = 2
        target = removed if is_release else added
        for tr in trs[start_row:]:
            for td in tr.css("td"):
                nm = _clean_player_name(td.text())
                if nm:
                    target.add(nm)

    return added, removed, is_roster


def parse_notice_inline_limited(text: str) -> tuple[set[str], set[str]]:
    """Extract inline single-player `생성 제한` / `생성 제한 해제` notices from article text."""
    added: set[str] = set()
    removed: set[str] = set()
    for line in (text or "").splitlines():
        if "생성" not in line:
            continue
        if any(skip in line for skip in _SKIP_INLINE_CONTEXT):
            continue
        for m in _INLINE_LIMIT_RE.finditer(line):
            for part in m.group(1).split(","):
                nm = _clean_player_name(part)
                if nm and len(nm) <= 30:
                    added.add(nm)
        for m in _INLINE_RELEASE_BRACKET_RE.finditer(line):
            for part in m.group(1).split(","):
                nm = _clean_player_name(part)
                if nm and len(nm) <= 30:
                    removed.add(nm)
        if not _INLINE_RELEASE_BRACKET_RE.search(line):
            for m in _INLINE_RELEASE_PLAIN_RE.finditer(line):
                nm = _clean_player_name(m.group(1))
                if nm and 2 <= len(nm) <= 20:
                    removed.add(nm)
    return added, removed


_SEASON_YY_RE = re.compile(r"^(\d{2})\s*[A-Za-z]")


def _build_special_season_min_year(season_meta: list[dict[str, Any]] | None) -> dict[int, int]:
    """Build monotone `{season_id: min_release_year}` map for special classes (`800 <= sid < 950`)."""
    if not season_meta:
        return {}
    special: list[tuple[int, str]] = []
    for item in season_meta:
        try:
            sid = int(item["seasonId"])
        except (KeyError, TypeError, ValueError):
            continue
        if 800 <= sid < 950:
            special.append((sid, str(item.get("className") or "")))
    special.sort(key=lambda pair: pair[0])
    out: dict[int, int] = {}
    cur_year = 2023
    for sid, cname in special:
        m = _SEASON_YY_RE.match(cname.strip())
        if m:
            yr = 2000 + int(m.group(1))
            if 2023 <= yr <= 2035 and yr > cur_year:
                cur_year = yr
        out[sid] = cur_year
    return out


def rebuild_limited_players(
    conn: sqlite3.Connection,
    spid_meta: list[dict[str, Any]],
    season_meta: list[dict[str, Any]] | None = None,
) -> int:
    """Replay chronological `limited_player_event` rows and resolve `limited_player` PIDs using fresh `spid.json`."""
    ensure_market_schema(conn)
    name_to_pids: dict[str, set[int]] = defaultdict(set)
    pid_to_seasons: dict[int, set[int]] = defaultdict(set)
    live_300_pids: set[int] = set()
    season_min_year = _build_special_season_min_year(season_meta)
    pid_max_year: dict[int, int] = {}

    for row in spid_meta:
        try:
            spid = int(row["id"])
        except (KeyError, TypeError, ValueError):
            continue
        nm = str(row.get("name") or "").strip()
        if not nm:
            continue
        pid = spid % 1_000_000
        sid = spid // 1_000_000
        name_to_pids[nm].add(pid)
        pid_to_seasons[pid].add(sid)
        if sid == LIVE_SEASON_ID:
            live_300_pids.add(pid)
        min_yr = season_min_year.get(sid)
        if min_yr is not None and min_yr > pid_max_year.get(pid, 0):
            pid_max_year[pid] = min_yr

    # Supplement name lookup with any locally stored cards (but keep live_300_pids strictly from fresh spid_meta!)
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'card'").fetchone():
        for pid, nm, sid in conn.execute("SELECT pid, name, season_id FROM card"):
            nm_s = str(nm or "").strip()
            if nm_s:
                name_to_pids[nm_s].add(int(pid))
                pid_to_seasons[int(pid)].add(int(sid))

    roster_row = conn.execute(
        "SELECT MAX(source_date) FROM limited_player_source"
        " WHERE url NOT LIKE 'notice_scan:%'"
        " AND (LOWER(url) LIKE '%roster_update%' OR COALESCE(title, '') LIKE '%로스터%')"
    ).fetchone()
    latest_roster_date = str(roster_row[0]) if roster_row and roster_row[0] else ""

    events = conn.execute(
        "SELECT player_name, source_date, action, source_url FROM limited_player_event"
        " ORDER BY source_date ASC, CASE action WHEN 'limit' THEN 0 ELSE 1 END ASC, source_url ASC"
    ).fetchall()
    last_event: dict[str, tuple[str, str, str]] = {}
    for nm, sdate, action, surl in events:
        last_event[str(nm)] = (str(sdate), str(action), str(surl))

    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    resolved: dict[int, tuple[str, str, str]] = {}
    for nm, (last_date, action, source_url) in last_event.items():
        if action != "limit":
            continue
        pids = name_to_pids.get(nm)
        if not pids:
            continue
        live_matches = [p for p in pids if p in live_300_pids]
        for pid in pids:
            has_live = pid in live_300_pids
            is_icon = bool(pid_to_seasons.get(pid, set()) & ICON_SEASON_IDS)
            # Rule 1: Active/restored LIVE(300) player at or before latest roster update -> NOT limited.
            if has_live and latest_roster_date and last_date <= latest_roster_date:
                continue
            # Rule 2: ICON homonym guard (e.g. 루이스 에르난데스 ICON vs unrelated non-ICON player).
            if is_icon and len(pids) > 1 and any(not (pid_to_seasons.get(p2, set()) & ICON_SEASON_IDS) for p2 in pids if p2 != pid):
                continue
            # Rule 3: Post-roster homonym guard.
            if latest_roster_date and last_date > latest_roster_date and len(pids) > 1:
                if has_live and len(live_matches) < len(pids):
                    continue
                if len(live_matches) > 1 and has_live:
                    continue
            # Rule 4: Restored-legend guard — player limited in year Y but later issued a newer special class.
            if pid_max_year and len(last_date) >= 7:
                try:
                    lim_year, lim_month = int(last_date[:4]), int(last_date[5:7])
                except ValueError:
                    lim_year, lim_month = 0, 0
                if lim_year:
                    threshold = lim_year + 1 if lim_month <= 9 else lim_year + 2
                    if pid_max_year.get(pid, 0) >= threshold:
                        continue
            prev = resolved.get(pid)
            if prev is None or last_date >= prev[1]:
                resolved[pid] = (nm, last_date, source_url)

    with conn:
        conn.execute("DELETE FROM limited_player")
        conn.executemany(
            "INSERT INTO limited_player (pid, name, last_date, source_url, updated_at) VALUES (?, ?, ?, ?, ?)",
            [(pid, nm, sdate, surl, now_iso) for pid, (nm, sdate, surl) in sorted(resolved.items())],
        )
    return len(resolved)


def _store_source_events(
    conn: sqlite3.Connection,
    *,
    source_url: str,
    source_date: str,
    title: str,
    added: set[str],
    removed: set[str],
    fetched_at: str,
) -> None:
    with conn:
        conn.execute("DELETE FROM limited_player_event WHERE source_url = ?", (source_url,))
        conn.execute(
            "INSERT OR REPLACE INTO limited_player_source"
            " (url, source_date, title, added_count, removed_count, fetched_at) VALUES (?, ?, ?, ?, ?, ?)",
            (source_url, source_date, title, len(added), len(removed), fetched_at),
        )
        rows = [(source_url, source_date, nm, "limit", "all") for nm in sorted(added)]
        rows.extend((source_url, source_date, nm, "release", "all") for nm in sorted(removed))
        if rows:
            conn.executemany(
                "INSERT OR IGNORE INTO limited_player_event"
                " (source_url, source_date, player_name, action, scope) VALUES (?, ?, ?, ?, ?)",
                rows,
            )


def sync_limited_players(
    client: DatacenterClient,
    db_path: Path,
    *,
    force: bool = False,
    http_get: Callable[[str], str] | None = None,
    spid_meta: list[dict[str, Any]] | None = None,
    season_meta: list[dict[str, Any]] | None = None,
    now: datetime | None = None,
) -> LimitedSyncResult:
    """Sync Nexon official squad/roster update limited-player lists and rebuild `limited_player`."""
    now = now or datetime.now(timezone.utc)
    now_iso = now.isoformat(timespec="seconds")
    recent_cutoff = (now - timedelta(days=14)).date().isoformat()
    result = LimitedSyncResult()
    storage = MarketStorage(db_path)
    own_http = http_get is None
    cdn_http = httpx.Client(timeout=20.0, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0"}) if own_http else None

    def get_cdn(url: str) -> str:
        if http_get is not None:
            return http_get(url)
        assert cdn_http is not None
        return cdn_http.get(url).raise_for_status().text

    def get_json(url: str) -> Any:
        return json.loads(get_cdn(url))

    try:
        conn = storage.conn
        ensure_market_schema(conn)
        existing_sources = {
            row[0]: row[1]
            for row in conn.execute("SELECT url, source_date FROM limited_player_source").fetchall()
        }

        # 1. Seed verified historical CDN update pages
        candidates: dict[str, tuple[str, str]] = {
            url: (sdate, title) for sdate, url, title in HISTORICAL_UPDATE_SOURCES
        }

        # 2. Discover additional VOD list URLs & inline statements from official_news
        inline_notices: list[tuple[str, str, str, str]] = []
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'official_news'").fetchone():
            min_posted = "2025.01" if force else (now - timedelta(days=45)).strftime("%Y.%m")
            news_rows = conn.execute(
                "SELECT url, posted, title, body FROM official_news"
                " WHERE (title LIKE '%정기점검%' OR title LIKE '%로스터 업데이트%' OR title LIKE '%생성 제한%' OR body LIKE '%생성%제한%')"
                " AND (posted >= ? OR posted = '')",
                (min_posted,),
            ).fetchall()
            seen_sn: set[str] = set()
            for nurl, posted, title, body in news_rows:
                m_sn = _NOTICE_SN_RE.search(str(nurl or ""))
                sn = m_sn.group(1) if m_sn else str(nurl)
                if sn in seen_sn:
                    continue
                seen_sn.add(sn)
                sdate = infer_source_date(str(nurl or ""), str(posted or ""))
                if body:
                    inline_notices.append((f"notice:{sn}", sdate, str(title or ""), str(body)))
                if any(k in str(title or "") for k in ("정기점검", "로스터 업데이트")):
                    scan_key = f"notice_scan:{sn}"
                    if m_sn and (force or (sdate != "2000-01-01" and sdate >= recent_cutoff) or scan_key not in existing_sources):
                        try:
                            nh = client.get("/news/notice/view", {"n4articlesn": sn})
                            for vurl in extract_vod_list_urls(nh):
                                candidates.setdefault(vurl, (infer_source_date(vurl, sdate), str(title or "")))
                            with conn:
                                conn.execute(
                                    "INSERT OR REPLACE INTO limited_player_source"
                                    " (url, source_date, title, added_count, removed_count, fetched_at)"
                                    " VALUES (?, ?, ?, 0, 0, ?)",
                                    (scan_key, sdate, str(title or ""), now_iso),
                                )
                            existing_sources[scan_key] = sdate
                        except Exception as exc:
                            log.warning("notice %s scan failed: %s", sn, exc)
                            result.errors += 1

        # 3. Fetch & parse uncached (or forced/recent) CDN HTML/JSON pages
        for url, (sdate, title) in sorted(candidates.items(), key=lambda kv: (kv[1][0], kv[0])):
            if not force and url in existing_sources and sdate < recent_cutoff:
                result.sources_skipped += 1
                continue
            try:
                html = get_cdn(url)
                added, removed, _ = parse_limited_html(html, fetch_json=get_json)
                if not added and not removed:
                    result.sources_skipped += 1
                    continue
                _store_source_events(
                    conn,
                    source_url=url,
                    source_date=sdate,
                    title=title,
                    added=added,
                    removed=removed,
                    fetched_at=now_iso,
                )
                result.sources_fetched += 1
                result.events_added += len(added)
                result.events_removed += len(removed)
            except Exception as exc:
                log.warning("limited source %s failed: %s", url, exc)
                result.errors += 1

        # 4. Store inline official_news notices (only when they actually match limited/released statements)
        for src_key, sdate, title, body in inline_notices:
            added, removed = parse_notice_inline_limited(body)
            if not added and not removed:
                continue
            _store_source_events(
                conn,
                source_url=src_key,
                source_date=sdate,
                title=title,
                added=added,
                removed=removed,
                fetched_at=now_iso,
            )
            result.events_added += len(added)
            result.events_removed += len(removed)

        # 5. Rebuild `limited_player` PIDs against fresh Nexon `spid.json` & `seasonid.json`
        fresh_meta = spid_meta if spid_meta is not None else get_json(NEXON_SPID_META_URL)
        fresh_season_meta = season_meta if season_meta is not None else get_json(NEXON_SEASON_META_URL)
        result.limited_total = rebuild_limited_players(conn, fresh_meta, season_meta=fresh_season_meta)
        return result
    finally:
        if cdn_http is not None:
            cdn_http.close()
        storage.close()
