"""Read-only Nexon news collection and compact queries over its SQLite snapshot."""
from __future__ import annotations

import json
import logging
import re
import sqlite3
import time
from datetime import datetime, timedelta
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx
from selectolax.parser import HTMLParser

from .config import KST

log = logging.getLogger(__name__)
BASE = "https://fconline.nexon.com"
BOARDS = {"공지": "notice", "이벤트": "events", "패치": "update"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS official_news (
    board TEXT, url TEXT, title TEXT, tag TEXT, period TEXT, state TEXT,
    list_position INTEGER, listed_at TEXT, body TEXT DEFAULT '', posted TEXT DEFAULT '', checked_at TEXT,
    attempted_at TEXT, PRIMARY KEY(board, url)
);
CREATE TABLE IF NOT EXISTS official_scan (board TEXT PRIMARY KEY, full_at TEXT);
"""


def clean(text):
    return " ".join(text.split())


def field(node, selector):
    item = node.css_first(selector)
    return clean(item.text(separator=" ", strip=True)) if item else ""


def source_url(href):
    url = urlsplit(urljoin(BASE, href))
    if url.scheme not in ("http", "https") or not (url.hostname or "").endswith(".nexon.com"):
        return ""
    args = [(k.lower() if k.lower() == "n4articlesn" else k, v)
            for k, v in parse_qsl(url.query) if not k.lower().startswith("utm_")]
    if url.path.lower().startswith("/news/") and any(k == "n4articlesn" for k, _ in args):
        args = [(k, v) for k, v in args if k == "n4articlesn"]
    return urlunsplit(("https", url.netloc.lower(), url.path, urlencode(args), ""))


def listing(html):
    tree = HTMLParser(html)
    rows = {}
    for a in tree.css(".ns_item a, .list_wrap .tbody .tr a"):
        url = source_url(a.attributes.get("href") or "")
        title = field(a, ".subject, .tit")
        if url and title:
            rows[url] = (title, field(a, ".sort, .etc i"), field(a, ".date"), field(a, ".state"))
    if not rows:
        raise ValueError("공식 목록의 게시물을 읽지 못함")
    pages = [int(n) for a in tree.css(".pagination [onclick]")
             for n in re.findall(r"ArticleList\(this,\s*(\d+)", a.attributes["onclick"])]
    return rows, max(pages, default=1)


def detail(html):
    tree = HTMLParser(html)
    body = tree.css_first(".content_body")
    lines = []
    if body:
        for tag in body.css("style, script"):
            tag.decompose()
        for table in body.css("table"):
            rows = []
            headers = []
            for tr in table.css("tr"):
                cells = [clean(cell.text(separator=" ", strip=True)) for cell in tr.css("th, td")]
                if tr.css_first("th") and not tr.css_first("td"):
                    headers = cells
                elif headers and len(headers) == len(cells):
                    cells = [f"{k}: {v}" for k, v in zip(headers, cells)]
                rows.append(" | ".join(cells))
            table.replace_with("\n" + "\n".join(rows) + "\n")
        for tag in body.css("br"):
            tag.replace_with("\n")
        for tag in body.css("p, li, div, h2, h3"):
            tag.insert_after("\n")
        lines.extend(body.text().splitlines())
    # Campaign microsites publish full event rules in metadata even when the visual page is JS.
    meta = tree.css_first('meta[name="description"]')
    if meta and not body:
        lines.append(meta.attributes.get("content") or "")
    for script in tree.css('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.text())
        except ValueError:
            continue
        for obj in data if isinstance(data, list) else [data]:
            if isinstance(obj, dict) and isinstance(obj.get("description"), str):
                lines.append(obj["description"])
    return "\n".join(dict.fromkeys(clean(line) for line in lines if clean(line))), field(tree, ".view_header .date")


def collect(conn, get, now):
    conn.executescript(SCHEMA)
    stamp = now.isoformat(timespec="seconds")
    for board in BOARDS.values():
        stats = {"listed": 0, "read": 0, "unread": 0}
        try:
            last = conn.execute("SELECT full_at FROM official_scan WHERE board=?", (board,)).fetchone()
            full = not last or datetime.fromisoformat(last[0]) <= now - timedelta(days=7)
            first, pages = listing(get(f"{BASE}/news/{board}/list"))
            with conn:
                for page in range(1, pages + 1):
                    if page == 1:
                        rows = first
                    else:
                        url = (f"{BASE}/news/{board}/ListPart?n4PageNo={page}&emSearchType=Title"
                               f"&n4ArticleCategorySN=0&n4ArticleCategory2SN={int(board == 'events')}")
                        try:
                            rows, _ = listing(get(url))
                        except ValueError:  # 안내된 마지막 페이지보다 게시물이 먼저 끝난다 (공지 253쪽 안내, 실제 244쪽)
                            break
                        if rows.keys() == first.keys():
                            raise ValueError("목록 페이지 반복")
                    new = False
                    for index, (url, values) in enumerate(rows.items()):
                        existing = conn.execute("SELECT 1 FROM official_news WHERE board=? AND url=?", (board, url)).fetchone()
                        new |= existing is None
                        conn.execute("""INSERT INTO official_news(board,url,title,tag,period,state,list_position,listed_at)
                            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(board,url) DO UPDATE SET title=excluded.title,
                            tag=excluded.tag,period=excluded.period,state=excluded.state,
                            list_position=excluded.list_position,listed_at=excluded.listed_at""",
                                     (board, url, *values, page * 100 + index, stamp))
                    stats["listed"] += len(rows)
                    if not full and not new and (board != "events" or all(v[3] != "진행" for v in rows.values())):
                        break
                if full:
                    conn.execute("INSERT OR REPLACE INTO official_scan VALUES(?,?)", (board, stamp))
            # Recheck featured/current entries daily; fill and refresh the archive incrementally.
            targets = conn.execute("""SELECT url FROM official_news WHERE board=? AND
                    (attempted_at IS NULL OR substr(attempted_at,1,10) < ?)
                ORDER BY (list_position < 200 OR state='진행') DESC, attempted_at, list_position LIMIT 100""",
                                   (board, stamp[:10])).fetchall()
            for (url,) in targets:
                try:
                    text, date = detail(get(url))
                except (httpx.HTTPError, ValueError) as exc:
                    log.warning("official detail %s: %s", url, exc)
                    text = ""
                with conn:
                    if text:
                        conn.execute("UPDATE official_news SET body=?, posted=?, checked_at=? WHERE board=? AND url=?",
                                     (text, date, stamp, board, url))
                    conn.execute("UPDATE official_news SET attempted_at=? WHERE board=? AND url=?", (stamp, board, url))
                stats["read" if text else "unread"] += 1
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("official %s: %s", board, exc)
        print(f"공식 자료 {board}: {stats}", flush=True)


def collect_daily(db):
    with httpx.Client(timeout=10, follow_redirects=True) as client:
        def get(url):
            time.sleep(0.2)
            return client.get(url).raise_for_status().text
        conn = sqlite3.connect(db)
        try:
            collect(conn, get, datetime.now(KST))
        finally:
            conn.close()


def lookup(conn, category, query="", limit=5, active_only=False):
    if category not in BOARDS or not isinstance(query, str) or not 1 <= limit <= 10:
        raise ValueError("분류와 검색어, 건수(1~10)를 확인하세요.")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='official_news'").fetchone():
        return {"items": [], "note": "공식 자료 미수집"}
    where = ["board=?"]
    args = [BOARDS[category]]
    if category == "패치":
        where[0] = "(board=? OR (board='notice' AND tag='업데이트'))"
    if active_only:
        where.append("state='진행' AND (substr(period,-10) >= ? OR period NOT LIKE '% ~ %')")
        args.append(datetime.now(KST).date().isoformat())
    terms = query.lower().split()
    for term in terms:
        where.append("instr(lower(title || ' ' || body || ' ' || tag), ?) > 0")
        args.append(term)
    clause = " FROM official_news WHERE " + " AND ".join(where)
    total = conn.execute("SELECT count(*)" + clause, args).fetchone()[0]
    rows = conn.execute("SELECT title,url,period,posted,state,listed_at,checked_at,body" + clause +
                        " ORDER BY list_position,listed_at DESC LIMIT ?", (*args, limit))
    items = []
    for title, url, period, posted, state, listed, checked, body in rows:
        item = dict(title=title, url=url, period=posted or period, state=state, listed_at=listed, checked_at=checked)
        if terms and body:
            # Preserve nearby wording even in single-paragraph campaign descriptions.
            lines = sorted(body.splitlines(), key=lambda s: sum(t in s.lower() for t in terms), reverse=True)
            line = lines[0]
            pos = next((line.lower().find(t) for t in reversed(terms) if t in line.lower()), 0)
            start = max(0, pos - 160)
            item["excerpt"] = line[start:start + 520]
        items.append(item)
    return {"items": items, "total": total}


# 넥슨 데이터센터 '훈련코치/특성 도우미'가 부르는 공개 주소. 비로그인으로 페이지가 준 토큰만 있으면 된다.
COACH_PAGE = f"{BASE}/datacenter/coachhelper"
POSITION_NO = {"GK": 0, "SW": 1, "RWB": 2, "RB": 3, "RCB": 4, "CB": 5, "LCB": 6, "LB": 7, "LWB": 8, "RDM": 9, "CDM": 10,
               "LDM": 11, "RM": 12, "RCM": 13, "CM": 14, "LCM": 15, "LM": 16, "RAM": 17, "CAM": 18, "LAM": 19, "RF": 20,
               "CF": 21, "LF": 22, "RW": 23, "RS": 24, "ST": 25, "LS": 26, "LW": 27}
TRAIT_ICON_BASE = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/traits/trait_icon_"
TRAINING_TRAIT_S_ICON_BASE = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/trainingTrait/training_trait_s_icon_"
TRAINING_TRAIT_ICON_BASE = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/trainingTrait/training_trait_icon_"
_POSITION_FALLBACK = {
    "DM": "CDM", "LS": "ST", "RS": "ST", "LF": "CF", "RF": "CF",
    "LAM": "CAM", "RAM": "CAM", "LCM": "CM", "RCM": "CM",
    "LDM": "CDM", "RDM": "CDM", "LCB": "CB", "RCB": "CB",
}
_coach_cache = {}
_coach_detail_cache = {}


def _ranked(rows, top=5):
    return [f"{r['name']} {r['ratio']:.0%} ({r['count']:,}건)" for r in (rows or [])[:top]]


def _normalize_coach_position(position):
    pos = str(position or "").upper().strip()
    if pos in POSITION_NO:
        return pos
    return _POSITION_FALLBACK.get(pos, "ST")


def _fetch_coach_raw(path, data):
    with httpx.Client(timeout=10, follow_redirects=True) as client:
        client.get(COACH_PAGE).raise_for_status()
        token = client.cookies.get("_dpvmTldhsfkdls_xhfptm") or ""
        r = client.post(
            f"{BASE}/datacenter/{path}",
            data={**data, "__RequestVerificationToken": token},
            headers={"X-Requested-With": "XMLHttpRequest"},
        )
        return r.raise_for_status().json()


def _trait_items(rows, *, kind, top=4):
    out = []
    for r in rows or []:
        ratio = round(float(r.get("ratio") or 0.0), 4)
        if round(ratio * 100) <= 3:
            continue
        id_str = str(r.get("id") if r.get("id") is not None else "").strip()
        is_num = id_str.isdigit()
        item = {
            "id": id_str,
            "name": str(r.get("name") or "").strip(),
            "ratio": ratio,
            "count": int(r.get("count") or 0),
            "desc": str(r.get("desc") or "").strip(),
        }
        if kind == 11:
            item["icon_url"] = f"{TRAINING_TRAIT_S_ICON_BASE}{int(id_str):03d}.png" if is_num else None
            item["fallback_icon_url"] = f"{TRAINING_TRAIT_ICON_BASE}{int(id_str):03d}.png" if is_num else None
        else:
            item["icon_url"] = f"{TRAIT_ICON_BASE}{int(id_str):02d}.png" if is_num else None
        out.append(item)
        if len(out) >= top:
            break
    return out


def coach_traits_detail(position, spid, get=None):
    """Structured popular 8강/11강 traits with official Nexon CDN icon URLs for one card."""
    pos = _normalize_coach_position(position)
    sp_int = int(spid)
    hour = datetime.now(KST).strftime("%Y-%m-%d %H")
    key = (pos, sp_int)
    if key in _coach_detail_cache and _coach_detail_cache[key][0] == hour:
        return _coach_detail_cache[key][1]
    if get is None:
        data = _fetch_coach_raw("CoachHelperRecommendCoachListForPlayer", {"n8SpId": sp_int, "n4PositionNo": POSITION_NO[pos]})
    else:
        data = get("CoachHelperRecommendCoachListForPlayer", {"n8SpId": sp_int, "n4PositionNo": POSITION_NO[pos]})
    if not data.get("PlayerInfo"):
        raise ValueError("데이터센터에 그 카드의 특성 정보가 없음")
    out = {
        "position": pos,
        "updated": data.get("updatedate"),
        "trait_8": _trait_items(data.get("TraitList_8"), kind=8, top=4),
        "trait_11": _trait_items(data.get("TraitList_11"), kind=11, top=4),
    }
    if len(_coach_detail_cache) > 500:
        _coach_detail_cache.clear()
    _coach_detail_cache[key] = (hour, out)
    return out


def coach_traits(position, spid=None, get=None):
    """Popular 5/8/11강 traits (and coach combos for a position) among all Nexon users, refreshed daily ~10:00 KST."""
    position = str(position or "").upper().strip()
    if position not in POSITION_NO:
        raise ValueError("position은 GK, CB, ST, LW 같은 포지션 약칭")
    hour = datetime.now(KST).strftime("%Y-%m-%d %H")
    key = (position, spid)
    if key in _coach_cache and _coach_cache[key][0] == hour:
        return _coach_cache[key][1]
    if get is None:
        with httpx.Client(timeout=10, follow_redirects=True) as client:
            client.get(COACH_PAGE).raise_for_status()
            token = client.cookies.get("_dpvmTldhsfkdls_xhfptm") or ""

            def post(path, data):
                r = client.post(f"{BASE}/datacenter/{path}", data={**data, "__RequestVerificationToken": token},
                                headers={"X-Requested-With": "XMLHttpRequest"})
                return r.raise_for_status().json()
            return coach_traits(position, spid, post)
    if spid:
        data = get("CoachHelperRecommendCoachListForPlayer", {"n8SpId": spid, "n4PositionNo": POSITION_NO[position]})
        if not data.get("PlayerInfo"):
            raise ValueError("데이터센터에 그 카드의 특성 정보가 없음")
    else:
        data = get("CoachHelperRecommendCoachList", {"n4PositionNo": POSITION_NO[position]})
    out = {"scope": "넥슨 전체 이용자 기준 (FCLM 랭커 데이터 아님)", "position": position, "updated": data.get("updatedate"),
           "trait_11": _ranked(data.get("TraitList_11")), "trait_8": _ranked(data.get("TraitList_8")),
           "trait_5": _ranked(data.get("TraitList_5")), "source": COACH_PAGE,
           "definitions": {"trait_N": "N강에서 얻은 특성. 비율은 그 강화에서 특성을 얻은 경우 중 이 특성의 비율 (전체 이용자 중 비율 아님)",
                           "trait_11": "11강 획득 특성 = 훈련코치 특성",
                           "coach_combos": "그 포지션에서 함께 쓴 훈련코치 3개 조합의 비율",
                           "coach_single": "그 포지션에서 훈련코치 특성 하나하나가 쓰인 비율"}}
    if not spid:
        out["coach_combos"] = [f"{' + '.join(i['name'] for i in r['ids'])} {r['ratio']:.0%}" for r in data.get("GroupList") or []]
        out["coach_single"] = _ranked(data.get("SingleList"))
    if len(_coach_cache) > 500:  # ponytail: 통째로 비우는 캐시, 카드별 조회가 많아지면 LRU로
        _coach_cache.clear()
    _coach_cache[key] = (hour, out)
    return out


if __name__ == "__main__":
    collect_daily("data/fco_meta.sqlite")
