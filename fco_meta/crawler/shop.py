"""Webshop crawler and probability-table importer for FC Online (shop.fconline.nexon.com)."""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from selectolax.parser import HTMLParser

log = logging.getLogger(__name__)

SHOP_BASE_URL = "https://shop.fconline.nexon.com"
PROBABILITY_PAGE_URL = "https://iteminfo.nexon.com/probability/fco"
TAB_CATEGORIES: dict[int, tuple[str, str]] = {
    1: ("fc", "FC"),
    3: ("mileage", "MP"),
}

_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SHOP_CATALOG = _ROOT / "data" / "shop_products.json"
DEFAULT_SHOP_PROBABILITIES = _ROOT / "data" / "shop_probabilities.json"

_BP_UNITS = {
    "조": 10**12,
    "억": 10**8,
    "천만": 10**7,
    "백만": 10**6,
    "십만": 10**5,
    "만": 10**4,
}
_BP_EXPR_RE = re.compile(
    r"((?:[\d,.]+\s*(?:조|억|천만|백만|십만|만)\s*)+[\d,]*|[\d,]+)\s*BP(?![A-Za-z])",
    re.I,
)
_BP_CARD_EXPR_RE = re.compile(
    r"BP\s*카드\s*((?:[\d,.]+\s*(?:조|억|천만|백만|십만|만)\s*)+)",
    re.I,
)
_BP_RANGE_RE = re.compile(
    r"([\d,.]+)\s*(조|억|천만|백만|십만|만)?\s*~\s*([\d,.]+)\s*(조|억|천만|백만|십만|만)",
    re.I,
)
_BP_PART_RE = re.compile(r"([\d,.]+)\s*(조|억|천만|백만|십만|만)?")
_ITEM_ID_RE = re.compile(r"/(?:usePack|playerPack|product|item|item_temp)/(\d+)\.\w+", re.I)
_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_SLOT_PREFIX_RE = re.compile(r"^(?:\[(?:\d+칸|★+)\]\s*)+")
_TRAILING_QTY_RE = re.compile(r"(?:\s*[xX×]\s*(\d+)|\s*\(\s*(\d+)\s*개\s*\))\s*$")
_GRADE_ROW_RE = re.compile(r"^(\d{1,2})\s*강$")
_PLAYER_GRADE_ITEM_RE = re.compile(r"^(.+?)\s*\((\d{1,2})\s*강\)\s*$")
_NON_PLAYER_ITEM_KEYWORDS = (
    "bp", "top price", "팩", "상자", "뽑기", "하우스", "맛집",
    "카드", "스페셜", "클래스", "포함", "선수", "복주머니", "금고", "구간",
)
_RANK_TOP_RE = re.compile(r"기준가\s*TOP\s*(\d+)", re.I)
_NON_BP_GUARD_KEYWORDS = ("bp", "강", "top price", "클래스", "선수", "팩", "상자", "뽑기", "하우스", "맛집", "카드")


def normalize_season_code(code: str) -> str:
    """Normalize Nexon shop season/class labels to match `card.season_code` in SQLite."""
    s = code.strip().upper().replace(".", "").replace(" ", "").replace("-", "_")
    s = re.sub(r"^(\d{2})HEROES$", r"\1HR", s)
    s = re.sub(r"^(\d{2})TOTY_?N$", r"\1TOTN", s)
    s = re.sub(r"^(\d{2})PL$", r"\1PLA", s)
    return s


def _sum_korean_units(expr: str) -> int | None:
    total = 0.0
    for num_raw, unit in _BP_PART_RE.findall(expr or ""):
        cleaned = num_raw.replace(",", "").strip()
        if not cleaned:
            continue
        try:
            num = float(cleaned)
        except ValueError:
            continue
        total += num * _BP_UNITS.get(unit or "", 1)
    val = int(round(total))
    return val if val > 0 else None


def parse_korean_bp(text: str) -> int | None:
    """Parse a single Korean BP expression like `'6000만 BP'`, `'1조 5000억 BP'`, or `'BP 카드 1.8억'`."""
    for m in _BP_EXPR_RE.finditer(text or ""):
        prefix = text[: m.start()].rstrip()
        if prefix.endswith("~"):
            continue
        val = _sum_korean_units(m.group(1))
        if val is not None:
            return val
    for m in _BP_CARD_EXPR_RE.finditer(text or ""):
        tail = text[m.end() :].lstrip()
        if tail.startswith("~"):
            continue
        val = _sum_korean_units(m.group(1))
        if val is not None:
            return val
    return None


def _parse_bp_range(text: str) -> tuple[int, int] | None:
    """Parse `'행운의 BP 카드 (900만~1500만)'` or `'900만~1500만 BP'` → `(lo_bp, hi_bp)`."""
    if not text or "BP" not in text.upper():
        return None
    m = _BP_RANGE_RE.search(text)
    if not m:
        return None
    hi_unit = m.group(4)
    lo_unit = m.group(2) or hi_unit
    try:
        lo = int(round(float(m.group(1).replace(",", "")) * _BP_UNITS[lo_unit]))
        hi = int(round(float(m.group(3).replace(",", "")) * _BP_UNITS[hi_unit]))
    except (ValueError, KeyError):
        return None
    return (min(lo, hi), max(lo, hi)) if lo > 0 and hi > 0 else None


def _strip_slot_prefix_and_qty(label: str) -> tuple[str, int]:
    s = re.sub(r"\s+", " ", (label or "").strip())
    s = _SLOT_PREFIX_RE.sub("", s).strip()
    qty = 1
    qm = _TRAILING_QTY_RE.search(s)
    if qm:
        qty = max(1, int(qm.group(1) or qm.group(2)))
        s = s[: qm.start()].strip()
    return s, qty


def strip_slot_prefix(label: str) -> str:
    """Strip leading slot/star markers and trailing quantity markers from an item label."""
    return _strip_slot_prefix_and_qty(label)[0]


def _rle_probs(probs: list[float]) -> list[list[int | float]]:
    """Run-length encode probability sequence into `[count, prob]` pairs."""
    runs: list[list[int | float]] = []
    for raw in probs:
        p = round(float(raw), 12)
        if runs and runs[-1][1] == p:
            runs[-1][0] += 1
        else:
            runs.append([1, p])
    return runs


def extract_item_id(image_url: str | None, name: str) -> str:
    """Extract canonical numeric item id from asset URL, or fall back to deterministic name hash."""
    if image_url:
        m = _ITEM_ID_RE.search(image_url)
        if m:
            return m.group(1)
    digest = hashlib.sha1(name.strip().encode("utf-8")).hexdigest()[:12]
    return f"name:{digest}"


def _clean_explain(raw_html: str | None) -> str:
    if not raw_html:
        return ""
    with_breaks = re.sub(r"<br\s*/?>", "\n", raw_html, flags=re.I)
    text = HTMLParser(with_breaks).text()
    lines = [re.sub(r"[ \t\r]+", " ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


def _extract_sub_items(explain: str) -> list[str]:
    if "구성품" not in explain:
        return []
    after = explain.split("구성품", 1)[1]
    out: list[str] = []
    for line in after.splitlines():
        s = line.strip()
        if s.startswith("- "):
            out.append(s[2:].strip())
    return out


def _extract_pack_meta(name: str, explain: str) -> dict[str, Any]:
    meta: dict[str, Any] = {}
    seasons_m = re.search(r"생성\s*가능한\s+(.+?)\s+클래스", explain)
    if seasons_m:
        seen: set[str] = set()
        seasons: list[str] = []
        for raw in seasons_m.group(1).split(","):
            norm = normalize_season_code(raw)
            if norm and norm not in seen:
                seen.add(norm)
                seasons.append(norm)
        if seasons:
            meta["seasons"] = seasons

    top_m = re.search(r"상위\s*(\d+)\s*명", explain) or re.search(r"Top\s*Price\s*(\d+)", name, re.I)
    if top_m and not re.search(r"Top\s*Price\s*ALL\b", name, re.I):
        meta["top_price_n"] = int(top_m.group(1))

    ovr_m = re.search(r"OVR(?:이|가)?\s*(\d+)\s*이상", explain) or re.search(r"(\d+)\+", name)
    if ovr_m:
        meta["ovr_min"] = int(ovr_m.group(1))

    range_m = re.search(r"(\d+)\s*~\s*(\d+)\s*강", explain) or re.search(r"(\d+)\s*~\s*(\d+)\s*강", name)
    if range_m:
        meta["grade_range"] = [int(range_m.group(1)), int(range_m.group(2))]
    else:
        single_m = re.search(r"(\d+)강을\s*(?:동일한|서로 다른)\s*확률", explain) or re.search(r"\((\d+)강", name)
        if single_m:
            meta["grade"] = int(single_m.group(1))
    return meta


def parse_component_spec(item_id: str, name: str, explain: str) -> dict[str, Any]:
    """Classify a shop component into `bp`, `player_pack`, `non_bp`, or `unresolved` without guessing odds."""
    _ = item_id
    clean_name = name.strip()
    clean_exp = explain.strip()

    # 1. Fixed BP cards (only exact single-amount descriptions without random/prob wording)
    if "확률" not in clean_exp and "구성품" not in clean_exp and "BP를 획득" in clean_exp:
        bp = parse_korean_bp(clean_exp)
        if bp is not None:
            return {"type": "bp", "name": clean_name, "amount": bp}

    # 1-1. Equal-probability multi-BP or BP-range cards explicitly stated in description
    if (
        "구성품" not in clean_exp
        and "서로 다른 확률" not in clean_exp
        and ("BP" in clean_exp.upper() or "BP" in clean_name.upper())
        and ("동일한 확률" in clean_exp or "각 50%" in clean_name)
    ):
        multi_m = re.search(
            r"((?:[\d,.]+\s*(?:조|억|천만|백만|십만|만)\s*(?:or|또는|/|·|,)\s*)+[\d,.]+\s*(?:조|억|천만|백만|십만|만))",
            clean_exp,
            re.I,
        )
        if multi_m and "~" not in multi_m.group(1):
            parts = re.split(r"\s*(?:or|또는|/|·|,)\s*", multi_m.group(1), flags=re.I)
            vals = [v for part in parts if (v := _sum_korean_units(part)) is not None]
            if len(vals) >= 2:
                prob = round(1.0 / len(vals), 12)
                return {
                    "type": "fixed_dist",
                    "name": clean_name,
                    "outcomes": [{"bp": v, "prob": prob} for v in vals],
                }
        bp_range = _parse_bp_range(clean_exp)
        if bp_range is not None:
            lo, hi = bp_range
            steps = 11
            prob = round(1.0 / steps, 12)
            return {
                "type": "fixed_dist",
                "name": clean_name,
                "outcomes": [{"bp": int(round(lo + (hi - lo) * i / (steps - 1))), "prob": prob} for i in range(steps)],
            }

    # 2. Uniform single-grade player packs
    is_uniform = "[동일확률]" in clean_name or "[동일 확률]" in clean_name or "동일한 확률로 획득" in clean_exp
    meta = _extract_pack_meta(clean_name, clean_exp)
    has_grade_range = "grade_range" in meta or ("강화 단계는" in clean_exp and "~" in clean_exp)
    if is_uniform and not has_grade_range and meta.get("seasons") and "구성품" not in clean_exp:
        spec: dict[str, Any] = {
            "type": "player_pack",
            "name": clean_name,
            "seasons": meta["seasons"],
            "grades": [meta.get("grade", 1)],
            "equal_prob": True,
        }
        if meta.get("top_price_n") is not None:
            spec["top_price_n"] = meta["top_price_n"]
        if meta.get("ovr_min") is not None:
            spec["ovr_min"] = meta["ovr_min"]
        return spec

    # 3. Utility / non-BP boxes & event tokens
    sub_items = _extract_sub_items(clean_exp)
    bp_keywords = ("BP", "강", "Top Price", "클래스", "선수", "팩")
    if sub_items and not any(k.lower() in clean_name.lower() for k in bp_keywords):
        if not any(any(k.lower() in sub.lower() for k in bp_keywords) for sub in sub_items):
            return {"type": "non_bp", "name": clean_name, "sub_items": sub_items}

    # 4. Random boxes or non-uniform / multi-grade packs needing official probability tables
    if any(tok in clean_exp for tok in ("확률", "구성품", "선수 중", "강화 단계는")):
        out: dict[str, Any] = {"type": "unresolved", "name": clean_name}
        if sub_items:
            out["sub_items"] = sub_items
        for key in ("seasons", "top_price_n", "ovr_min", "grade_range"):
            if key in meta:
                out[key] = meta[key]
        if is_uniform:
            out["uniform_players"] = True
        return out

    return {"type": "non_bp", "name": clean_name}


def _detect_currency(
    text: str,
    classes: list[str] | tuple[str, ...] = (),
    *,
    ptype: str | None = None,
    default: str = "FC",
) -> str:
    cls = {c.lower() for c in classes}
    upper = (text or "").upper()
    if "mp" in cls or ptype == "2" or "MP" in upper:
        return "MP"
    if (
        any(tok in (text or "") for tok in ("원", "₩", "캐시"))
        or any(tok in upper for tok in ("KRW", "WON", "CASH"))
        or bool(cls & {"cash", "won", "krw"})
    ):
        return "KRW"
    if "fc" in cls or ptype == "1" or "FC" in upper:
        return "FC"
    return default


def parse_shop_list_html(html: str, *, category: str, default_currency: str) -> list[dict[str, Any]]:
    """Parse `/Shop/List` HTML fragment into summary product dicts."""
    tree = HTMLParser(html or "")
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for li in tree.css("ul.product > li"):
        pid = ""
        for a in li.css("a[href]"):
            m = re.search(r"strPid=(\d+)", a.attributes.get("href", ""))
            if m:
                pid = m.group(1)
                break
        if not pid:
            like_el = li.css_first("[id^='like-']")
            if like_el and like_el.attributes.get("id"):
                m = re.search(r"like-(\d+)", like_el.attributes["id"])
                if m:
                    pid = m.group(1)
        if not pid or pid in seen_ids:
            continue
        seen_ids.add(pid)

        name_el = li.css_first("p.text")
        img_el = li.css_first(".thumb img")
        name = (name_el.text(strip=True) if name_el else "") or (
            img_el.attributes.get("alt", "").strip() if img_el else ""
        )
        image = img_el.attributes.get("src", "").strip() if img_el and img_el.attributes.get("src") else None

        price_box = li.css_first("p.price")
        price_strong = li.css_first("p.price strong")
        price_text = price_strong.text(strip=True) if price_strong else ""
        price_box_text = price_box.text(strip=True) if price_box else price_text
        digits = re.sub(r"\D", "", price_text or price_box_text)
        price = int(digits) if digits else 0
        price_cls = (price_box.attributes.get("class") or "").split() if price_box is not None else []
        currency = _detect_currency(price_box_text, price_cls, default=default_currency)

        date_el = li.css_first(".date p")
        period = re.sub(r"\s+", " ", date_el.text(strip=True)) if date_el else None
        tags = [re.sub(r"\s+", " ", p.text(strip=True)) for p in li.css(".tag p") if p.text(strip=True)]

        out.append({
            "id": pid,
            "name": name,
            "category": category,
            "price": price,
            "currency": currency,
            "image": image,
            "url": f"{SHOP_BASE_URL}/Shop/View?strPid={pid}",
            "period": period or None,
            "limit": " · ".join(tags) if tags else None,
        })
    return out


def parse_shop_view_html(
    html: str,
    *,
    fallback_price: int = 0,
    fallback_currency: str = "FC",
) -> dict[str, Any]:
    """Parse `/Shop/View?strPid=...` HTML into exact pricing, components, and parsed item specs."""
    tree = HTMLParser(html or "")
    price_el = tree.css_first("#product_price")
    price = fallback_price
    currency = fallback_currency
    if price_el is not None:
        raw_text = price_el.text(strip=True)
        raw_p = price_el.attributes.get("data-price") or re.sub(r"\D", "", raw_text)
        if raw_p and raw_p.isdigit():
            price = int(raw_p)
        cls = (price_el.attributes.get("class") or "").split()
        currency = _detect_currency(
            raw_text,
            cls,
            ptype=price_el.attributes.get("data-ptype"),
            default=fallback_currency,
        )

    thumb_img = tree.css_first(".product-information .thumb img") or tree.css_first(".product-info img")
    image = thumb_img.attributes.get("src", "").strip() if thumb_img and thumb_img.attributes.get("src") else None
    name = thumb_img.attributes.get("alt", "").strip() if thumb_img and thumb_img.attributes.get("alt") else ""

    components: list[dict[str, Any]] = []
    items: dict[str, dict[str, Any]] = {}
    for li in tree.css("li.item"):
        st = li.css_first("p.text strong")
        tx = li.css_first("p.text")
        comp_name = (st.text(strip=True) if st else "") or (tx.text(strip=True) if tx else "")
        if not comp_name:
            continue
        im = li.css_first(".thumb img") or li.css_first("img")
        comp_img = im.attributes.get("src", "").strip() if im and im.attributes.get("src") else None
        plus_el = li.css_first("p.plus strong") or li.css_first("p.plus")
        qty_digits = re.sub(r"\D", "", plus_el.text(strip=True)) if plus_el else ""
        qty = max(1, int(qty_digits)) if qty_digits else 1

        exp_el = li.css_first("p.explain")
        explain = _clean_explain(exp_el.html if exp_el else "")
        item_id = extract_item_id(comp_img, comp_name)
        items[item_id] = parse_component_spec(item_id, comp_name, explain)
        components.append({
            "item_id": item_id,
            "name": comp_name,
            "qty": qty,
            **({"image": comp_img} if comp_img else {}),
        })

    return {
        "name": name,
        "price": price,
        "currency": currency,
        "image": image,
        "components": components,
        "items": items,
    }


def _sync_pack_art(out_path: Path, items: dict[str, Any], products: list[dict[str, Any]], http: httpx.Client) -> dict[str, str | None]:
    """상자 결과 팩의 {이름: 사진 주소}. 사진은 없어도 되는 정보라, 실패하면 지난 결과를 그대로 쓴다."""
    from .pack_art import find_pack_art

    known: dict[str, str | None] = {}
    try:
        if out_path.exists():
            known = json.loads(out_path.read_text(encoding="utf-8")).get("pack_art") or {}
        return find_pack_art(items, products, known, http)
    except Exception:  # noqa: BLE001 — 상품·가격 수집까지 멈추면 안 된다
        log.warning("선수팩 사진 맞추기 실패", exc_info=True)
        return known


def sync_webshop(
    out_path: Path = DEFAULT_SHOP_CATALOG,
    *,
    client: httpx.Client | None = None,
    min_interval: float = 0.4,
    max_pages: int = 5,
) -> dict[str, Any]:
    """Fetch all active FC & Mileage items from `shop.fconline.nexon.com` and write JSON catalog."""
    own_client = client is None
    http = client or httpx.Client(
        base_url=SHOP_BASE_URL,
        follow_redirects=True,
        timeout=20.0,
        headers={"User-Agent": "Mozilla/5.0 (compatible; fco-meta/1.0)"},
    )
    items: dict[str, dict[str, Any]] = {}
    products: list[dict[str, Any]] = []
    seen_pids: set[str] = set()

    def throttle() -> None:
        if min_interval > 0:
            time.sleep(min_interval)

    try:
        for tab, (category, default_currency) in TAB_CATEGORIES.items():
            for page in range(1, max_pages + 1):
                resp = http.get(
                    "/Shop/List",
                    params={"n1TabType": tab, "n1OrderType": 1, "n1PageNo": page, "strSType": "[]"},
                )
                resp.raise_for_status()
                listed = parse_shop_list_html(resp.text, category=category, default_currency=default_currency)
                new_rows = [row for row in listed if row["id"] not in seen_pids]
                if not new_rows:
                    break
                for row in new_rows:
                    seen_pids.add(row["id"])
                    throttle()
                    view_resp = http.get("/Shop/View", params={"strPid": row["id"]})
                    view_resp.raise_for_status()
                    view = parse_shop_view_html(
                        view_resp.text,
                        fallback_price=row["price"],
                        fallback_currency=row["currency"],
                    )
                    items.update(view["items"])
                    products.append({
                        "id": row["id"],
                        "name": row["name"] or view["name"],
                        "category": category,
                        "price": view["price"] or row["price"],
                        "currency": view["currency"] or row["currency"],
                        "image": row["image"] or view["image"],
                        "url": row["url"],
                        "period": row.get("period"),
                        "limit": row.get("limit"),
                        "components": view["components"],
                    })
                throttle()
        pack_art = _sync_pack_art(out_path, items, products, http)
    finally:
        if own_client:
            http.close()

    catalog = {
        "source": SHOP_BASE_URL,
        "probability_url": PROBABILITY_PAGE_URL,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "items": items,
        "products": products,
        "pack_art": pack_art,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)
    return catalog


def _find_table_title(table) -> str:
    parent = table.parent
    for _ in range(4):
        if parent is None:
            break
        prev = table.prev
        while prev is not None:
            tag = (prev.tag or "").lower()
            if tag in ("h1", "h2", "h3", "h4", "h5", "strong", "p", "div"):
                txt = re.sub(r"\s+", " ", prev.text(strip=True))
                if txt and len(txt) <= 120:
                    return txt
            prev = prev.prev
        h = parent.css_first("h1, h2, h3, h4, h5, caption, .title, .tit")
        if h is not None:
            txt = re.sub(r"\s+", " ", h.text(strip=True))
            if txt and len(txt) <= 120:
                return txt
        parent = parent.parent
    cap = table.css_first("caption")
    return re.sub(r"\s+", " ", cap.text(strip=True)) if cap else ""


def _parse_outcome_entry(
    label: str,
    prob: float,
    *,
    known_titles: set[str] | None = None,
) -> dict[str, Any]:
    clean, qty = _strip_slot_prefix_and_qty(label)
    if known_titles and (clean in known_titles or (label or "").strip() in known_titles):
        entry: dict[str, Any] = {"item_name": clean, "prob": prob}
        if qty > 1:
            entry["qty"] = qty
        return entry
    bp_range = _parse_bp_range(clean)
    if bp_range is not None:
        return {"bp_range": [bp_range[0] * qty, bp_range[1] * qty], "prob": prob, "name": clean}
    bp = parse_korean_bp(clean)
    if bp is not None and not any(tok in clean for tok in ("강", "팩", "+", "~")):
        return {"bp": bp * qty, "prob": prob, "name": clean}
    if "+" in clean and "BP" in clean.upper():
        left, right = clean.rsplit("+", 1)
        bonus_bp = parse_korean_bp(right)
        if bonus_bp is not None and left.strip():
            entry = {"item_name": left.strip(), "bonus_bp": bonus_bp * qty, "prob": prob}
            if qty > 1:
                entry["qty"] = qty
            return entry
    if known_titles is not None and not any(k in clean.lower() for k in _NON_BP_GUARD_KEYWORDS):
        entry = {"non_bp": True, "name": clean, "prob": prob}
        if qty > 1:
            entry["qty"] = qty
        return entry
    entry = {"item_name": clean, "prob": prob}
    if qty > 1:
        entry["qty"] = qty
    return entry


def _extract_table_rows(table) -> tuple[list[str], list[list[str]]]:
    """Extract aligned table headers and body rows, skipping tfoot sums and expanding rowspan/colspan."""
    headers: list[str] = []
    thead = table.css_first("thead")
    if thead is not None:
        headers = [re.sub(r"\s+", " ", th.text(strip=True)) for th in thead.css("th")]

    body_trs = [tr for tr in table.css("tbody tr")]
    if not body_trs:
        body_trs = [
            tr
            for tr in table.css("tr")
            if tr.parent is None or (tr.parent.tag or "").lower() not in ("tfoot", "thead")
        ]

    rows: list[list[str]] = []
    spans: dict[int, tuple[int, str]] = {}
    for tr in body_trs:
        if tr.css_first("th") and not tr.css_first("td"):
            if not headers:
                headers = [re.sub(r"\s+", " ", th.text(strip=True)) for th in tr.css("th")]
            continue
        cells_tds = tr.css("td")
        if not cells_tds:
            continue
        row: list[str] = []
        col = 0
        td_idx = 0
        while td_idx < len(cells_tds) or col in spans:
            if col in spans:
                rem, txt = spans.pop(col)
                row.append(txt)
                if rem > 1:
                    spans[col] = (rem - 1, txt)
                col += 1
            else:
                td = cells_tds[td_idx]
                td_idx += 1
                txt = re.sub(r"\s+", " ", td.text(strip=True))
                rspan = int(td.attributes.get("rowspan") or 1) if str(td.attributes.get("rowspan") or "").isdigit() else 1
                cspan = int(td.attributes.get("colspan") or 1) if str(td.attributes.get("colspan") or "").isdigit() else 1
                for _ in range(max(1, cspan)):
                    row.append(txt)
                    if rspan > 1:
                        spans[col] = (rspan - 1, txt)
                    col += 1
        if any(c for c in row):
            rows.append(row)
    return headers, rows


def parse_probability_html(html: str) -> dict[str, dict[str, Any]]:
    """Parse browser-saved HTML from `iteminfo.nexon.com/probability/fco` into item boxes."""
    tree = HTMLParser(html or "")
    parsed: dict[str, dict[str, Any]] = {}
    skip_labels = {"합계", "총합", "구성품", "아이템명", "아이템", "보상", "확률"}

    for idx, table in enumerate(tree.css("table"), 1):
        _, body_rows = _extract_table_rows(table)
        outcomes: list[dict[str, Any]] = []
        for cells in body_rows:
            if len(cells) < 2:
                continue
            pct_val: float | None = None
            pct_idx = -1
            for ci in range(len(cells) - 1, -1, -1):
                pm = _PCT_RE.fullmatch(cells[ci]) or _PCT_RE.search(cells[ci])
                if pm:
                    pct_val = float(pm.group(1))
                    pct_idx = ci
                    break
            if pct_val is None or pct_val <= 0:
                continue
            label = next((cells[ci] for ci in range(len(cells)) if ci != pct_idx and cells[ci]), "")
            if not label or label in skip_labels:
                continue
            outcomes.append(_parse_outcome_entry(label, pct_val / 100.0))

        if not outcomes:
            continue
        title = _find_table_title(table) or f"box_{idx}"
        parsed[title] = {"type": "box", "name": title, "outcomes": outcomes}
    return parsed


def _parse_pct_cell(text: str) -> float | None:
    pm = _PCT_RE.fullmatch(text.strip()) or _PCT_RE.search(text.strip())
    if not pm:
        return None
    val = float(pm.group(1))
    return val / 100.0 if val > 0 else None


def _parse_qty_cell(text: str) -> int | None:
    s = (text or "").strip()
    m = re.fullmatch(r"(?:[xX×]\s*)?(\d+)\s*(?:개)?", s)
    return int(m.group(1)) if m else None


def _merge_outcomes(raw_outcomes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[tuple[Any, ...], dict[str, Any]] = {}
    for o in raw_outcomes:
        if "bp" in o:
            key: tuple[Any, ...] = ("bp", int(o["bp"]), o.get("name"))
        elif "bp_range" in o:
            key = ("bp_range", tuple(o["bp_range"]), o.get("name"))
        elif o.get("non_bp"):
            key = ("non_bp", o.get("name"), int(o.get("qty", 1)))
        else:
            key = ("item", o.get("item_name"), int(o.get("qty", 1)), int(o.get("bonus_bp", 0)))
        if key in merged:
            merged[key]["prob"] = round(merged[key]["prob"] + o["prob"], 12)
        else:
            merged[key] = dict(o)
    return list(merged.values())


def parse_iteminfo_export(
    payload: dict[str, Any],
    catalog: dict[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    """Convert `fco_prob_export.json` extracted from `iteminfo.nexon.com/probability/fco` into shop specs."""
    cat_by_name: dict[str, dict[str, Any]] = {}
    for spec in (catalog or {}).get("items", {}).values():
        if nm := str(spec.get("name") or "").strip():
            cat_by_name[nm] = spec

    known_titles: set[str] = set()
    for page in payload.get("pages") or []:
        t = str(page.get("title") or "").strip()
        if t:
            known_titles.add(t)
            stripped = strip_slot_prefix(t)
            if stripped:
                known_titles.add(stripped)

    skip_labels = {"합계", "총합", "구성품", "아이템명", "아이템", "보상", "확률", "지급 수량", "수량"}
    parsed: dict[str, dict[str, Any]] = {}

    for page in payload.get("pages") or []:
        page_title = str(page.get("title") or "").strip()
        tables = page.get("tables") or []
        if not page_title or not tables:
            continue

        direct_bp_spec: dict[str, Any] | None = None
        rank_pack_spec: dict[str, Any] | None = None
        bundle_spec: dict[str, Any] | None = None
        grade_weights: dict[str, float] | None = None
        player_entries: list[dict[str, Any]] = []
        box_outcomes: list[dict[str, Any]] = []
        box_tables: list[tuple[str, list[dict[str, Any]]]] = []

        for tbl in tables:
            tbl_title = str(tbl.get("title") or "").strip()
            headers = [str(h).strip() for h in (tbl.get("headers") or [])]
            rows = [r for r in (tbl.get("rows") or []) if r]
            if not rows:
                continue

            tier_col = next((i for i, h in enumerate(headers) if h in ("등급", "클래스", "시즌") or "클래스" in h or "시즌" in h), None)
            item_col = next((i for i, h in enumerate(headers) if any(k in h for k in ("아이템", "구성품", "보상"))), None)
            qty_col = next((i for i, h in enumerate(headers) if any(k in h for k in ("수량", "개수", "지급"))), None)
            pct_col = next((i for i, h in enumerate(headers) if "확률" in h), None)

            # Priority 1: Direct BP card table (등급 == 'BP')
            if tier_col is not None and item_col is not None:
                bp_rows: list[tuple[int, float]] = []
                all_bp_tier = True
                for row in rows:
                    if any(str(c).strip() in ("합계", "총합") for c in row):
                        continue
                    tier_val = str(row[tier_col]).strip().upper() if tier_col < len(row) else ""
                    if tier_val != "BP":
                        all_bp_tier = False
                        break
                    raw_amt = str(row[item_col]).strip() if item_col < len(row) else ""
                    amt_digits = re.sub(r"[,\s]", "", raw_amt)
                    amt = int(amt_digits) if amt_digits.isdigit() else parse_korean_bp(raw_amt)
                    pi = pct_col if (pct_col is not None and pct_col < len(row)) else len(row) - 1
                    prob = _parse_pct_cell(str(row[pi])) if 0 <= pi < len(row) else None
                    qval = (_parse_qty_cell(str(row[qty_col])) or 1) if (qty_col is not None and qty_col < len(row) and qty_col != pi) else 1
                    if amt is not None and amt > 0 and prob is not None:
                        bp_rows.append((amt * qval, prob))
                if all_bp_tier and bp_rows:
                    merged_bp: dict[int, float] = {}
                    for amt, pr in bp_rows:
                        merged_bp[amt] = round(merged_bp.get(amt, 0.0) + pr, 12)
                    if len(merged_bp) == 1:
                        amt, pr = next(iter(merged_bp.items()))
                        if pr >= 0.999:
                            direct_bp_spec = {"type": "bp", "name": page_title, "amount": amt}
                            continue
                    direct_bp_spec = {
                        "type": "fixed_dist",
                        "name": page_title,
                        "outcomes": [{"bp": amt, "prob": pr} for amt, pr in sorted(merged_bp.items())],
                    }
                    continue

            # Priority 2: Price-rank weighted player pack ('개봉일 0~1시 사이 기준가 TOP N')
            rank_entries: list[tuple[int, float, int]] = []
            raw_seasons_str = ""
            for row in rows:
                if any(str(c).strip() in ("합계", "총합") for c in row):
                    continue
                pi = pct_col if (pct_col is not None and pct_col < len(row)) else len(row) - 1
                prob = _parse_pct_cell(str(row[pi])) if 0 <= pi < len(row) else None
                if prob is None:
                    continue
                item_str = str(row[item_col]).strip() if (item_col is not None and item_col < len(row)) else ""
                rm = _RANK_TOP_RE.search(item_str) if item_str else next(
                    (m for ci, c in enumerate(row) if ci != pi and (m := _RANK_TOP_RE.search(str(c)))),
                    None,
                )
                if rm is None:
                    continue
                qval = (_parse_qty_cell(str(row[qty_col])) or 1) if (qty_col is not None and qty_col < len(row) and qty_col != pi) else 1
                rank_entries.append((int(rm.group(1)), prob, qval))
                if not raw_seasons_str and tier_col is not None and tier_col < len(row):
                    raw_seasons_str = str(row[tier_col]).strip()

            if rank_entries and len(rank_entries) >= max(1, len(rows) // 2):
                rank_entries.sort(key=lambda x: x[0])
                seasons: list[str] = []
                seen_s: set[str] = set()
                for s_tok in raw_seasons_str.split(","):
                    norm = normalize_season_code(s_tok)
                    if norm and norm not in seen_s:
                        seen_s.add(norm)
                        seasons.append(norm)
                base = dict(cat_by_name.get(page_title) or {})
                meta = _extract_pack_meta(page_title, "")
                if not seasons:
                    seasons = list(base.get("seasons") or meta.get("seasons") or [])
                if "grade_range" in meta:
                    g_lo, g_hi = meta["grade_range"]
                    grades = list(range(int(g_lo), int(g_hi) + 1))
                elif "grade" in meta:
                    grades = [int(meta["grade"])]
                elif "grade_range" in base:
                    g_lo, g_hi = base["grade_range"]
                    grades = list(range(int(g_lo), int(g_hi) + 1))
                else:
                    grades = [1]
                ovr_min = meta.get("ovr_min") if meta.get("ovr_min") is not None else base.get("ovr_min")
                top_qty = max(1, rank_entries[0][2])
                rp_spec: dict[str, Any] = {
                    "type": "rank_pack",
                    "name": page_title,
                    "seasons": seasons,
                    "grades": grades,
                    "rank_count": len(rank_entries),
                    "rank_runs": _rle_probs([p for _, p, _ in rank_entries]),
                }
                if ovr_min is not None:
                    rp_spec["ovr_min"] = int(ovr_min)
                if top_qty > 1:
                    rp_spec["qty"] = top_qty
                rank_pack_spec = rp_spec
                continue

            # Priority 3: Grade table (e.g. "1강 40%, 2강 30% ...")
            grade_hits: dict[str, float] = {}
            for row in rows:
                pct = next((p for c in reversed(row) if (p := _parse_pct_cell(str(c))) is not None), None)
                if pct is None:
                    continue
                gm = next((m for c in row if (m := _GRADE_ROW_RE.fullmatch(str(c).strip()))), None)
                if gm is not None:
                    gkey = str(int(gm.group(1)))
                    grade_hits[gkey] = round(grade_hits.get(gkey, 0.0) + pct, 10)
            if grade_hits and (any("강화" in h or "등급" in h for h in headers) or len(grade_hits) >= max(2, len(rows) // 2)):
                grade_weights = grade_hits
                continue

            # Priority 3b: Per-player card table (e.g. headers ['등급', '아이템', '개수', '확률'], items '<선수명> (11강)')
            if tier_col is not None and item_col is not None:
                card_player_entries: list[dict[str, Any]] = []
                valid_rows = 0
                last_tier = ""
                for row in rows:
                    if any(str(c).strip() in ("합계", "총합") for c in row):
                        continue
                    shifted = tier_col == 0 and len(row) == len(headers) - 1
                    row_item_col = item_col - 1 if shifted else item_col
                    row_pct_col = (pct_col - 1 if shifted else pct_col) if pct_col is not None else len(row) - 1
                    if row_pct_col < 0 or row_pct_col >= len(row):
                        row_pct_col = len(row) - 1
                    prob = _parse_pct_cell(str(row[row_pct_col])) if 0 <= row_pct_col < len(row) else None
                    if prob is None:
                        continue
                    valid_rows += 1
                    if shifted:
                        tier_val = last_tier
                    elif tier_col < len(row):
                        tier_val = str(row[tier_col]).strip()
                        if tier_val:
                            last_tier = tier_val
                    else:
                        tier_val = ""
                    item_val = str(row[row_item_col]).strip() if 0 <= row_item_col < len(row) else ""
                    if (
                        not tier_val
                        or tier_val.upper() == "BP"
                        or "," in tier_val
                        or len(tier_val) > 16
                    ):
                        continue
                    pm = _PLAYER_GRADE_ITEM_RE.fullmatch(item_val)
                    if not pm:
                        continue
                    pname = pm.group(1).strip()
                    pname_l = pname.lower()
                    if not pname or any(kw in pname_l for kw in _NON_PLAYER_ITEM_KEYWORDS):
                        continue
                    card_player_entries.append({
                        "name": pname,
                        "season": normalize_season_code(tier_val),
                        "grade": int(pm.group(2)),
                        "prob": prob,
                    })
                if (
                    card_player_entries
                    and len(card_player_entries) >= max(1, int(valid_rows * 0.7))
                    and (len(card_player_entries) >= 3 or len(card_player_entries) == valid_rows)
                ):
                    player_entries.extend(card_player_entries)
                    continue

            # Priority 4: Explicit player list table
            has_player_header = any(any(k in h for k in ("선수", "클래스", "시즌")) for h in headers)
            has_item_header = any(k in h for h in headers for k in ("아이템", "구성품", "보상"))
            season_col = next((i for i, h in enumerate(headers) if "클래스" in h or "시즌" in h), None)
            name_col = next((i for i, h in enumerate(headers) if "선수" in h), None)
            grade_col = next((i for i, h in enumerate(headers) if "강화" in h), None)
            if has_player_header or (
                not has_item_header
                and not any(k in page_title for k in ("상자", "뽑기", "하우스", "맛집"))
                and rows
                and len(rows[0]) >= 3
                and _parse_pct_cell(str(rows[0][-1])) is not None
                and not any(k in str(rows[0][0]) for k in ("BP", "Top Price", "칸]"))
            ):
                entries: list[dict[str, Any]] = []
                for row in rows:
                    if any(str(c).strip() in ("합계", "총합") for c in row):
                        continue
                    pi = pct_col if (pct_col is not None and pct_col < len(row)) else len(row) - 1
                    prob = _parse_pct_cell(str(row[pi]))
                    if prob is None:
                        continue
                    gval = None
                    if grade_col is not None and grade_col < len(row):
                        gm = _GRADE_ROW_RE.fullmatch(str(row[grade_col]).strip())
                        if gm:
                            gval = int(gm.group(1))
                    sval = str(row[season_col]).strip() if (season_col is not None and season_col < len(row)) else ""
                    if name_col is not None and name_col < len(row):
                        pname = str(row[name_col]).strip()
                    else:
                        non_pct = [str(c).strip() for ci, c in enumerate(row) if ci not in (pi, season_col, grade_col) and str(c).strip()]
                        pname = non_pct[0] if non_pct else ""
                    if not pname or pname in skip_labels:
                        continue
                    e: dict[str, Any] = {"name": pname, "prob": prob}
                    if sval:
                        e["season"] = normalize_season_code(sval)
                    if gval is not None:
                        e["grade"] = gval
                    entries.append(e)
                if entries:
                    player_entries.extend(entries)
                    continue

            # Priority 5: Box or guaranteed bundle table
            outcomes: list[dict[str, Any]] = []
            for row in rows:
                pct_val: float | None = None
                pct_i = -1
                if pct_col is not None and pct_col < len(row):
                    pct_val = _parse_pct_cell(str(row[pct_col]))
                    pct_i = pct_col
                if pct_val is None:
                    for ci in range(len(row) - 1, -1, -1):
                        pct_val = _parse_pct_cell(str(row[ci]))
                        if pct_val is not None:
                            pct_i = ci
                            break
                if pct_val is None:
                    continue
                extra_qty = 1
                if qty_col is not None and qty_col < len(row) and qty_col != pct_i:
                    extra_qty = _parse_qty_cell(str(row[qty_col])) or 1
                label = ""
                for ci, cell in enumerate(row):
                    if ci in (pct_i, qty_col):
                        continue
                    s = str(cell).strip()
                    if not s or s in skip_labels or _PCT_RE.fullmatch(s):
                        continue
                    if _parse_qty_cell(s) is not None and ci > 0:
                        if qty_col is None:
                            extra_qty = _parse_qty_cell(s) or 1
                        continue
                    label = s
                    break
                if not label:
                    continue
                out_entry = _parse_outcome_entry(label, pct_val, known_titles=known_titles)
                if extra_qty > 1:
                    if "bp" in out_entry:
                        out_entry["bp"] *= extra_qty
                    elif "bp_range" in out_entry:
                        out_entry["bp_range"] = [v * extra_qty for v in out_entry["bp_range"]]
                    elif "bonus_bp" in out_entry:
                        out_entry["bonus_bp"] *= extra_qty
                        out_entry["qty"] = out_entry.get("qty", 1) * extra_qty
                    else:
                        out_entry["qty"] = out_entry.get("qty", 1) * extra_qty
                outcomes.append(out_entry)

            if outcomes:
                if len(outcomes) >= 2 and all(float(o.get("prob") or 0) >= 0.999 for o in outcomes):
                    bundle_components = [{k: v for k, v in o.items() if k != "prob"} for o in outcomes]
                    bundle_spec = {"type": "bundle", "name": page_title, "components": bundle_components}
                    continue
                merged_tbl = _merge_outcomes(outcomes)
                if tbl_title and tbl_title not in (page_title, "구성품", "확률") and len(tables) > 1:
                    box_tables.append((tbl_title, merged_tbl))
                box_outcomes.extend(merged_tbl)

        for sub_title, sub_outs in box_tables:
            parsed.setdefault(sub_title, {"type": "box", "name": sub_title, "outcomes": sub_outs})

        if direct_bp_spec is not None:
            parsed[page_title] = direct_bp_spec
        elif rank_pack_spec is not None:
            parsed[page_title] = rank_pack_spec
        elif bundle_spec is not None:
            parsed[page_title] = bundle_spec
        elif player_entries:
            meta = _extract_pack_meta(page_title, "")
            pt_spec: dict[str, Any] = {"type": "player_table", "name": page_title, "entries": player_entries}
            if grade_weights:
                pt_spec["grades"] = grade_weights
            elif meta.get("grade") is not None:
                pt_spec["grade"] = meta["grade"]
            parsed[page_title] = pt_spec
        elif grade_weights:
            base = dict(cat_by_name.get(page_title) or {})
            meta = _extract_pack_meta(page_title, "")
            seasons = base.get("seasons") or meta.get("seasons") or []
            if seasons:
                pp_spec: dict[str, Any] = {
                    "type": "player_pack",
                    "name": page_title,
                    "seasons": seasons,
                    "grades": grade_weights,
                }
                if base.get("top_price_n") or meta.get("top_price_n"):
                    pp_spec["top_price_n"] = base.get("top_price_n") or meta.get("top_price_n")
                if base.get("ovr_min") or meta.get("ovr_min"):
                    pp_spec["ovr_min"] = base.get("ovr_min") or meta.get("ovr_min")
                parsed[page_title] = pp_spec
        elif box_outcomes:
            parsed[page_title] = {"type": "box", "name": page_title, "outcomes": _merge_outcomes(box_outcomes)}

    return parsed


def collect_known_prob_titles(prob_path: Path = DEFAULT_SHOP_PROBABILITIES) -> list[str]:
    """Return sorted unique normalized item titles already recorded in `shop_probabilities.json`."""
    if not prob_path.exists():
        return []
    prob_data = json.loads(prob_path.read_text(encoding="utf-8"))
    known: set[str] = set()
    for k, spec in (prob_data.get("items") or {}).items():
        for raw in (str(k), str(spec.get("name") or "")):
            clean = strip_slot_prefix(raw)
            if clean:
                known.add(clean)
    return sorted(known)


def collect_missing_targets(
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
    prob_path: Path = DEFAULT_SHOP_PROBABILITIES,
) -> list[str]:
    """Return only unresolved item titles / sub-items not yet covered in `shop_probabilities.json`."""
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")) if catalog_path.exists() else {}
    prob_data = json.loads(prob_path.read_text(encoding="utf-8")) if prob_path.exists() else {}

    resolved_names: set[str] = set()
    for k, spec in (prob_data.get("items") or {}).items():
        for raw in (str(k), str(spec.get("name") or "")):
            raw_s = raw.strip()
            clean = strip_slot_prefix(raw_s)
            if raw_s:
                resolved_names.add(raw_s)
            if clean:
                resolved_names.add(clean)

    for spec in (catalog.get("items") or {}).values():
        if spec.get("type") != "unresolved":
            nm = str(spec.get("name") or "").strip()
            clean = strip_slot_prefix(nm)
            if nm:
                resolved_names.add(nm)
            if clean:
                resolved_names.add(clean)

    currencies = prob_data.get("event_currencies") or {}
    resolved_names |= {strip_slot_prefix(str(n)) for n in currencies}

    missing: list[str] = []
    seen: set[str] = set()

    def add_missing(raw: str) -> None:
        clean = strip_slot_prefix(raw)
        if clean and clean not in resolved_names and clean not in seen:
            seen.add(clean)
            missing.append(clean)

    for spec in (catalog.get("items") or {}).values():
        if spec.get("type") != "unresolved":
            continue
        clean = strip_slot_prefix(str(spec.get("name") or ""))
        if not clean or clean in resolved_names:
            continue
        add_missing(clean)
        for sub in spec.get("sub_items") or []:
            clean_sub = strip_slot_prefix(str(sub))
            if not clean_sub or clean_sub in resolved_names:
                continue
            if not any(k in clean_sub.lower() for k in _NON_BP_GUARD_KEYWORDS):
                continue
            if parse_korean_bp(clean_sub) is not None and not any(tok in clean_sub for tok in ("강", "팩", "+", "~")):
                continue
            add_missing(clean_sub)

    for spec in (prob_data.get("items") or {}).values():
        kind = spec.get("type")
        entries = spec.get("outcomes") if kind == "box" else (spec.get("components") if kind == "bundle" else None)
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("non_bp"):
                continue
            if ref := entry.get("item_name"):
                add_missing(str(ref))

    for entry in currencies.values():
        for ex in (entry.get("exchange") or []) if isinstance(entry, dict) else []:
            add_missing(ex["item"])

    for shop in prob_data.get("special_shops") or []:
        if not isinstance(shop, dict):
            continue
        for tier in shop.get("tiers") or []:
            if not isinstance(tier, dict):
                continue
            for opt in tier.get("options") or []:
                if isinstance(opt, dict) and not opt.get("non_bp") and opt.get("item_name"):
                    add_missing(str(opt["item_name"]))
        for ex in shop.get("exchanges") or []:
            if isinstance(ex, dict) and not ex.get("non_bp") and ex.get("item_name"):
                add_missing(str(ex["item_name"]))

    return missing


def _collect_extractor_targets(catalog_path: Path = DEFAULT_SHOP_CATALOG) -> list[str]:
    if not catalog_path.exists():
        return []
    cat = json.loads(catalog_path.read_text(encoding="utf-8"))
    targets: list[str] = []
    seen: set[str] = set()

    def add(raw: str) -> None:
        clean, _ = _strip_slot_prefix_and_qty(raw)
        if clean and clean not in seen:
            seen.add(clean)
            targets.append(clean)

    for spec in (cat.get("items") or {}).values():
        if spec.get("type") != "unresolved":
            continue
        if nm := spec.get("name"):
            add(str(nm))
        for sub in spec.get("sub_items") or []:
            add(str(sub))
    return targets


def build_extractor_js(
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
    *,
    targets: list[str] | None = None,
    known_titles: list[str] | None = None,
    download: bool = True,
    delay_ms: int = 350,
    max_pages: int = 60,
) -> str:
    """Build a polite same-origin browser extractor JS snippet for `iteminfo.nexon.com/probability/fco`."""
    explicit_targets = targets is not None
    resolved_targets = (
        _collect_extractor_targets(catalog_path)
        if targets is None
        else [strip_slot_prefix(str(t)) for t in targets if str(t).strip()]
    )
    resolved_known = [strip_slot_prefix(str(k)) for k in (known_titles or []) if str(k).strip()]
    targets_json = json.dumps(resolved_targets, ensure_ascii=False)
    known_json = json.dumps(resolved_known, ensure_ascii=False)
    empty_handler = (
        'alert("이 페이지에서 확률 상세 링크(sn=)를 찾지 못했습니다. https://iteminfo.nexon.com/probability/fco 에서 실행해 주세요.");\n    return;'
        if download
        else 'return { error: "no_sn_links", stopped_reason: "no_sn_links", skipped_known_count: 0, pages: [] };'
    )
    toast_init = (
        'const toast = document.createElement("div");\n'
        '  toast.style.cssText = "position:fixed;top:16px;right:16px;z-index:999999;padding:12px 16px;border-radius:10px;background:#111827;color:#f9fafb;font:600 13px/1.4 sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);border:1px solid #2dd4bf";\n'
        '  document.body.appendChild(toast);'
        if download
        else ""
    )
    toast_progress = (
        'toast.textContent = `FCLM 확률 추출 중… (${idx + 1}/${queue.length}) ${item.title}`;'
        if download
        else ""
    )
    finish_block = (
        """const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const dl = document.createElement("a");
  dl.href = URL.createObjectURL(blob);
  dl.download = "fco_prob_export.json";
  dl.click();
  toast.textContent = `완료! fco_prob_export.json 저장됨 (${pages.length}개 항목)`;
  setTimeout(() => toast.remove(), 6000);
  return payload;"""
        if download
        else "return payload;"
    )
    return f"""(async () => {{
  const TARGETS = {targets_json};
  const SKIP_KNOWN = new Set({known_json}.map((s) => String(s || "").trim().toLowerCase()));
  const EXPLICIT_TARGETS = {"true" if explicit_targets else "false"};
  const MAX_PAGES = {max(1, int(max_pages))};
  const DELAY_MS = {max(50, int(delay_ms))};
  const norm = (s) => String(s || "")
    .replace(/^(?:\\[(?:\\d+칸|★+)\\]\\s*)+/, "")
    .replace(/(?:\\s*[xX×]\\s*\\d+|\\s*\\(\\s*\\d+\\s*개\\s*\\))\\s*$/, "")
    .replace(/\\s+/g, " ")
    .trim()
    .toLowerCase();

  const indexByNorm = new Map();
  const snLinks = [...document.querySelectorAll('a[href*="sn="]')];
  for (const a of snLinks) {{
    const href = a.getAttribute("href") || "";
    const m = href.match(/sn=(\\d+)/);
    const title = (a.textContent || "").replace(/\\s+/g, " ").trim();
    if (!m || !title) continue;
    const entry = {{ sn: m[1], title, url: new URL(href, location.origin).href }};
    if (!indexByNorm.has(norm(title))) indexByNorm.set(norm(title), entry);
  }}
  if (!indexByNorm.size) {{
    {empty_handler}
  }}

  const findLink = (raw) => {{
    const k = norm(raw);
    if (!k) return null;
    if (indexByNorm.has(k)) return indexByNorm.get(k);
    const matches = [];
    for (const [nk, entry] of indexByNorm.entries()) {{
      if (nk.includes(k) || k.includes(nk)) matches.push(entry);
    }}
    return matches.length === 1 ? matches[0] : null;
  }};

  let skippedKnownCount = 0;
  const queue = [];
  const queuedSn = new Set();
  const enqueue = (entry, depth) => {{
    if (!entry || queuedSn.has(entry.sn) || queuedSn.size >= MAX_PAGES || depth > 3) return;
    if (depth > 0 && SKIP_KNOWN.has(norm(entry.title))) {{
      skippedKnownCount += 1;
      return;
    }}
    queuedSn.add(entry.sn);
    queue.push({{ ...entry, depth }});
  }};

  for (const t of TARGETS) enqueue(findLink(t), 0);
  if (!queue.length && !TARGETS.length && !EXPLICIT_TARGETS) {{
    for (const entry of indexByNorm.values()) enqueue(entry, 0);
  }}

  {toast_init}

  const extractTables = (doc) => {{
    const out = [];
    const seen = new Set();
    const parseTable = (table, wrapper) => {{
      if (seen.has(table)) return;
      seen.add(table);
      const wrapCls = wrapper ? wrapper.className : "";
      const cls = [wrapCls, table.className].filter(Boolean).join(" ");
      let title = "";
      const h = (wrapper && wrapper.querySelector("h3.name, h3, h4, .title")) || table.previousElementSibling;
      if (h) title = (h.textContent || "").replace(/\\s+/g, " ").trim();
      const ths = [...table.querySelectorAll("thead th")];
      const headers = ths.map((th) => (th.textContent || "").replace(/\\s+/g, " ").trim());
      const trs = [...table.querySelectorAll("tbody tr")];
      const fallbackTrs = trs.length ? trs : [...table.querySelectorAll("tr")].filter((tr) => !tr.closest("tfoot, thead"));
      const rows = [];
      const spans = new Map();
      for (const tr of fallbackTrs) {{
        const tds = [...tr.querySelectorAll("td")];
        if (!tds.length) {{
          if (!headers.length) {{
            for (const th of tr.querySelectorAll("th")) headers.push((th.textContent || "").replace(/\\s+/g, " ").trim());
          }}
          continue;
        }}
        const row = [];
        let col = 0;
        let i = 0;
        while (i < tds.length || spans.has(col)) {{
          if (spans.has(col)) {{
            const s = spans.get(col);
            spans.delete(col);
            row.push(s.text);
            if (s.rem > 1) spans.set(col, {{ rem: s.rem - 1, text: s.text }});
            col += 1;
          }} else {{
            const td = tds[i++];
            const txt = (td.textContent || "").replace(/\\s+/g, " ").trim();
            const rspan = Math.max(1, parseInt(td.getAttribute("rowspan") || "1", 10) || 1);
            const cspan = Math.max(1, parseInt(td.getAttribute("colspan") || "1", 10) || 1);
            for (let k = 0; k < cspan; k++) {{
              row.push(txt);
              if (rspan > 1) spans.set(col, {{ rem: rspan - 1, text: txt }});
              col += 1;
            }}
          }}
        }}
        if (row.some(Boolean)) rows.push(row);
      }}
      if (rows.length) out.push({{ title, className: cls, headers, rows }});
    }};
    for (const wrap of doc.querySelectorAll(".table_layout")) {{
      for (const tbl of wrap.querySelectorAll("table")) parseTable(tbl, wrap);
    }}
    for (const tbl of doc.querySelectorAll("table")) parseTable(tbl, tbl.closest(".table_layout"));
    return out;
  }};

  const pages = [];
  let stoppedReason = null;
  for (let idx = 0; idx < queue.length; idx++) {{
    const item = queue[idx];
    {toast_progress}
    const res = await fetch(item.url, {{ credentials: "include" }});
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const tables = extractTables(doc);
    if (
      html.includes("Just a moment") ||
      html.includes("cf-challenge") ||
      (!tables.length && html.toLowerCase().includes("cloudflare"))
    ) {{
      stoppedReason = "cloudflare_challenge";
      break;
    }}
    pages.push({{ sn: item.sn, title: item.title, url: item.url, tables }});
    if (item.depth < 3) {{
      for (const a of doc.querySelectorAll('.package_view a[href*="sn="], table a[href*="sn="]')) {{
        const m = (a.getAttribute("href") || "").match(/sn=(\\d+)/);
        const t = (a.textContent || "").replace(/\\s+/g, " ").trim();
        if (m && t) enqueue({{ sn: m[1], title: t, url: new URL(a.getAttribute("href"), location.origin).href }}, item.depth + 1);
      }}
      for (const tbl of tables) {{
        for (const r of tbl.rows) {{
          for (const c of r) enqueue(findLink(c), item.depth + 1);
        }}
      }}
    }}
    if (idx + 1 < queue.length) await new Promise((r) => setTimeout(r, DELAY_MS));
  }}

  const payload = {{
    source: location.origin + "/probability/fco",
    exported_at: new Date().toISOString(),
    stopped_reason: stoppedReason,
    skipped_known_count: skippedKnownCount,
    pages,
  }};
  {finish_block}
}})();
"""


def _clean_exchange(name: str, raw: Any) -> list[dict[str, Any]]:
    """`[{"item": 확률 페이지 상품명, "cost": 필요한 개수}]`. 빈 목록은 '확인했는데 바꿀 곳이 없음'."""
    if not isinstance(raw, list):
        raise ValueError(f"event_currencies[{name!r}] exchange는 리스트여야 합니다.")
    out = []
    for ex in raw:
        try:
            item, cost = str(ex["item"]).strip(), float(ex["cost"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"event_currencies[{name!r}] exchange에는 item과 cost(개수)가 필요해요: {ex!r}") from exc
        if not item or not 0 < cost < float("inf"):
            raise ValueError(f"event_currencies[{name!r}] exchange 값이 올바르지 않아요: {ex!r}")
        out.append({"item": item, "cost": int(cost) if cost.is_integer() else cost})
    return out


def import_probability_payload(
    incoming: dict[str, Any],
    out_path: Path = DEFAULT_SHOP_PROBABILITIES,
    *,
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
) -> tuple[dict[str, Any], int]:
    """Merge decoded probability payload (`pages`/`items`/`products`/`event_currencies`/`special_shops`) into `shop_probabilities.json`."""
    if not isinstance(incoming, dict) or not any(
        key in incoming for key in ("pages", "items", "products", "event_currencies", "special_shops")
    ):
        raise ValueError("JSON에 pages, items, products, event_currencies 또는 special_shops 필드가 필요합니다.")
    if "pages" in incoming and not isinstance(incoming["pages"], list):
        raise ValueError("pages 필드는 리스트여야 합니다.")
    if "items" in incoming and not isinstance(incoming["items"], dict):
        raise ValueError("items 필드는 객체여야 합니다.")
    if "products" in incoming and not isinstance(incoming["products"], list):
        raise ValueError("products 필드는 리스트여야 합니다.")
    if "event_currencies" in incoming and not isinstance(incoming["event_currencies"], dict):
        raise ValueError("event_currencies 필드는 객체여야 합니다.")
    if "special_shops" in incoming and not isinstance(incoming["special_shops"], list):
        raise ValueError("special_shops 필드는 리스트여야 합니다.")

    existing: dict[str, Any] = {}
    if out_path.exists():
        existing = json.loads(out_path.read_text(encoding="utf-8"))
    items = dict(existing.get("items") or {})
    products = list(existing.get("products") or [])
    event_currencies = dict(existing.get("event_currencies") or {})
    special_shops = list(existing.get("special_shops") or [])
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")) if catalog_path.exists() else None

    updated_keys: set[str] = set()
    if isinstance(incoming.get("pages"), list):
        parsed_pages = parse_iteminfo_export(incoming, catalog=catalog)
        items.update(parsed_pages)
        updated_keys.update(parsed_pages.keys())
    if isinstance(incoming.get("items"), dict):
        items.update(incoming["items"])
        updated_keys.update(str(k) for k in incoming["items"].keys())
    if isinstance(incoming.get("products"), list):
        by_id = {str(p.get("id")): p for p in products if p.get("id") is not None}
        extra = [p for p in products if p.get("id") is None]
        for p in incoming["products"]:
            if p.get("id") is not None:
                by_id[str(p["id"])] = p
            else:
                extra.append(p)
        products = [*by_id.values(), *extra]
    if isinstance(incoming.get("event_currencies"), dict):
        for raw_name, raw_val in incoming["event_currencies"].items():
            name = str(raw_name).strip()
            if not name:
                continue
            if raw_val is None:
                event_currencies.pop(name, None)
                updated_keys.add(f"currency:{name}")
                continue
            note: str | None = None
            exchange: list[dict[str, Any]] | None = None
            if isinstance(raw_val, dict):
                if raw_val.get("exchange") is not None:
                    exchange = _clean_exchange(name, raw_val["exchange"])
                    old = event_currencies.get(name)
                    raw_val = {**(old if isinstance(old, dict) else {"bp": old}), **raw_val}  # 손으로 넣은 값은 계산이 안 될 때 쓰려고 남긴다
                bp_raw = raw_val.get("bp")
                note_raw = raw_val.get("note")
                note = str(note_raw).strip() if note_raw is not None and str(note_raw).strip() else None
            else:
                bp_raw = raw_val
            try:
                bp_val = int(round(float(bp_raw))) if bp_raw is not None else 0
            except (TypeError, ValueError) as exc:
                raise ValueError(f"event_currencies[{name!r}] BP 값이 올바르지 않아요: {bp_raw!r}") from exc
            if bp_val <= 0 and exchange is None:
                event_currencies.pop(name, None)
            else:
                entry: dict[str, Any] = {"bp": bp_val} if bp_val > 0 else {}
                if exchange is not None:
                    entry["exchange"] = exchange
                if note:
                    entry["note"] = note
                event_currencies[name] = entry
            updated_keys.add(f"currency:{name}")
    if isinstance(incoming.get("special_shops"), list):
        special_shops = list(incoming["special_shops"])
        updated_keys.add("special_shops")

    merged: dict[str, Any] = {
        "probability_url": PROBABILITY_PAGE_URL,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "note": existing.get("note") or "비균등 상자·선수팩 및 스페셜 상점 확률 데이터를 등록/병합하는 파일입니다.",
    }
    if event_currencies or "event_currencies" in existing:
        merged["event_currencies"] = event_currencies
    if special_shops or "special_shops" in existing:
        merged["special_shops"] = special_shops
    merged["items"] = items
    merged["products"] = products
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)
    return merged, len(updated_keys)


def import_probability_file(
    src_path: Path,
    out_path: Path = DEFAULT_SHOP_PROBABILITIES,
    *,
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
) -> dict[str, Any]:
    """Import browser-saved probability HTML or JSON (`fco_prob_export.json` supported) into `shop_probabilities.json`."""
    raw = src_path.read_text(encoding="utf-8")
    if src_path.suffix.lower() == ".json":
        merged, _ = import_probability_payload(json.loads(raw), out_path=out_path, catalog_path=catalog_path)
        return merged
    merged, _ = import_probability_payload({"items": parse_probability_html(raw)}, out_path=out_path, catalog_path=catalog_path)
    return merged


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m fco_meta.crawler.shop")
    sub = parser.add_subparsers(dest="command", required=True)
    p_sync = sub.add_parser("sync", help="웹상점(shop.fconline.nexon.com) 상품·구성품 동기화")
    p_sync.add_argument("--out", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_imp = sub.add_parser("import-prob", help="브라우저에서 저장한 확률표 HTML/JSON 병합")
    p_imp.add_argument("file", type=Path)
    p_imp.add_argument("--out", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    p_imp.add_argument("--catalog", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_miss = sub.add_parser("missing", help="확률표가 미반영된 상점 구성품 목록 확인")
    p_miss.add_argument("--catalog", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_miss.add_argument("--prob", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    p_miss.add_argument("--json", action="store_true", help="JSON 형식으로 출력")
    p_miss.add_argument("--exit-nonzero-if-empty", action="store_true", help="미반영 팩이 0개면 종료코드 3 반환")
    p_scr = sub.add_parser("script", help="iteminfo.nexon.com 브라우저 추출 스크립트 출력/복사")
    p_scr.add_argument("--catalog", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_scr.add_argument("--prob", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    p_scr.add_argument("--missing-only", action="store_true", help="현재 미반영 구성품만 추출하도록 JS 생성")
    p_scr.add_argument("--no-download", action="store_true", help="다운로드/alert 없이 payload를 반환하도록 JS 생성")
    p_scr.add_argument("--copy", action="store_true", help="macOS 클립보드(pbcopy)에 복사")
    p_set_cur = sub.add_parser("set-currency", help="이벤트 재화 수동 교환 BP 등록/수정")
    p_set_cur.add_argument("name", help="이벤트 재화 이름 (예: '눈꽃 설탕', '[26.11] 제비가 물어다준 박씨')")
    p_set_cur.add_argument("bp", help="1개당 교환 BP (예: 7630만, 76300000)")
    p_set_cur.add_argument("--note", default="", help="메모/근거 설명")
    p_set_cur.add_argument("--out", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    p_set_cur.add_argument("--catalog", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_rm_cur = sub.add_parser("remove-currency", help="이벤트 재화 수동 교환 BP 삭제")
    p_rm_cur.add_argument("name", help="삭제할 이벤트 재화 이름")
    p_rm_cur.add_argument("--out", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    p_rm_cur.add_argument("--catalog", type=Path, default=DEFAULT_SHOP_CATALOG)
    p_ls_cur = sub.add_parser("list-currencies", help="등록된 이벤트 재화 수동 교환 BP 목록")
    p_ls_cur.add_argument("--out", type=Path, default=DEFAULT_SHOP_PROBABILITIES)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    if args.command == "sync":
        cat = sync_webshop(out_path=args.out)
        print(f"동기화 완료: {len(cat['products'])}개 상품, {len(cat['items'])}개 구성품 → {args.out}")
        return 0
    if args.command == "import-prob":
        res = import_probability_file(args.file, out_path=args.out, catalog_path=args.catalog)
        print(f"확률표 병합 완료: {len(res['items'])}개 아이템, {len(res['products'])}개 상품 → {args.out}")
        return 0
    if args.command == "set-currency":
        from ..market.money import parse_bp

        raw_bp = str(args.bp).strip()
        bp_val = int(raw_bp.replace(",", "")) if raw_bp.replace(",", "").isdigit() else parse_bp(raw_bp)
        if bp_val <= 0:
            raise ValueError("BP 값은 1 이상이어야 합니다.")
        entry: dict[str, Any] = {"bp": bp_val}
        if args.note.strip():
            entry["note"] = args.note.strip()
        res, _ = import_probability_payload(
            {"event_currencies": {args.name.strip(): entry}},
            out_path=args.out,
            catalog_path=args.catalog,
        )
        print(f"이벤트 재화 등록 완료: {args.name.strip()} = {bp_val:,} BP (총 {len(res.get('event_currencies') or {})}종) → {args.out}")
        return 0
    if args.command == "remove-currency":
        res, _ = import_probability_payload(
            {"event_currencies": {args.name.strip(): None}},
            out_path=args.out,
            catalog_path=args.catalog,
        )
        print(f"이벤트 재화 삭제 완료: {args.name.strip()} (남은 {len(res.get('event_currencies') or {})}종) → {args.out}")
        return 0
    if args.command == "list-currencies":
        data = json.loads(args.out.read_text(encoding="utf-8")) if args.out.exists() else {}
        cur = data.get("event_currencies") or {}
        print(f"등록된 이벤트 재화: {len(cur)}종")
        for nm, val in cur.items():
            if isinstance(val, dict):
                note = f" — {val['note']}" if val.get("note") else ""
                print(f"- {nm}: {int(val.get('bp') or 0):,} BP{note}")
            else:
                print(f"- {nm}: {int(val or 0):,} BP")
        return 0
    if args.command == "missing":
        missing = collect_missing_targets(args.catalog, args.prob)
        if args.json:
            print(json.dumps({"count": len(missing), "missing": missing}, ensure_ascii=False))
        else:
            print(f"미반영 팩: {len(missing)}개")
            for name in missing:
                print(f"- {name}")
        return 3 if (args.exit_nonzero_if_empty and not missing) else 0
    if args.command == "script":
        if args.missing_only:
            targets = collect_missing_targets(args.catalog, args.prob)
            known = collect_known_prob_titles(args.prob)
            js = build_extractor_js(
                catalog_path=args.catalog,
                targets=targets,
                known_titles=known,
                download=not args.no_download,
            )
        else:
            js = build_extractor_js(catalog_path=args.catalog, download=not args.no_download)
        if args.copy:
            pbcopy = shutil.which("pbcopy")
            if pbcopy:
                subprocess.run([pbcopy], input=js.encode("utf-8"), check=True)
                print(
                    "추출 스크립트를 클립보드에 복사했습니다.\n"
                    f"1) 브라우저에서 {PROBABILITY_PAGE_URL} 열기\n"
                    "2) 개발자도구 Console(⌘⌥J)에 붙여넣고 Enter\n"
                    "3) 내려받은 fco_prob_export.json 을 `uv run python -m fco_meta.crawler.shop import-prob ~/Downloads/fco_prob_export.json` 으로 병합"
                )
                return 0
        sys.stdout.write(js)
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
