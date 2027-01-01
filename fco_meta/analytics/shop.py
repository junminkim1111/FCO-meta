"""Shop efficiency distribution engine (expected BP, median, top 10%, bottom 10%)."""

from __future__ import annotations

import json
import math
import random
import re
import sqlite3
from bisect import bisect_left
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zlib import crc32

from ..config import KST
from ..crawler.shop import PROBABILITY_PAGE_URL, normalize_season_code, strip_slot_prefix
from ..market.money import format_bp

_DATA_DIR = Path(__file__).resolve().parents[2] / "data"
DEFAULT_SHOP_CATALOG = _DATA_DIR / "shop_products.json"
DEFAULT_SHOP_PROBABILITIES = _DATA_DIR / "shop_probabilities.json"
SHOP_CATEGORIES = ("fc", "mileage", "special")
SHOP_METRICS = ("expected", "median", "top10", "bottom10")
SHOP_RECOMMEND_STYLES = ("expected", "stable", "gamble")
RISK_LABELS = {"stable": "안정형", "balanced": "균형형", "gamble": "도박형"}
STYLE_LABELS = {"expected": "평균 효율 최고", "stable": "안정형 우선", "gamble": "대박형 우선"}
_LIMIT_RE = re.compile(r"(\d+)\s*회")
_MONTE_CARLO_SAMPLES = 10_000
_MAX_EXACT_PMF = 2500
_MAX_KNAPSACK_CELLS = 5000


def parse_purchase_limit(limit: str | None) -> int | None:
    """Parse purchase cap integer from strings like '구매제한계정3회' or '구매제한월50회'."""
    if not limit:
        return None
    m = _LIMIT_RE.search(str(limit))
    if not m:
        return None
    val = int(m.group(1))
    return val if val > 0 else None


def risk_type(expected: float, median: float, bottom10: float, top10: float) -> str | None:
    """평균 대비 바닥 방어력과 변동폭·쏠림으로 상품 성격을 나눈다: stable(안정형) / balanced(균형형) / gamble(도박형).

    안정형: 하위 10%가 평균의 70% 이상이고, p10~p90 폭이 평균의 75% 이하 — 바닥이 탄탄하고 편차가 작다.
    도박형: 중간값이 평균의 65% 미만이거나, 하위 10%가 평균의 45% 미만이거나, p10~p90 폭이 평균의 130% 초과.
    """
    if expected <= 0:
        return None
    floor = bottom10 / expected
    med_ratio = median / expected
    spread = (top10 - bottom10) / expected
    if med_ratio < 0.65 or floor < 0.45 or spread > 1.30:
        return "gamble"
    if floor >= 0.70 and spread <= 0.75:
        return "stable"
    return "balanced"


def weighted_quantile(pmf: list[tuple[float, float]], q: float) -> float:
    """Return value at cumulative probability `q` in [0, 1] from `(value, prob)` pairs."""
    if not pmf:
        return 0.0
    ordered = [(v, w) for v, w in sorted(pmf, key=lambda kv: kv[0]) if w > 0]
    if not ordered:
        return sorted(pmf, key=lambda kv: kv[0])[0][0]
    total_w = sum(w for _, w in ordered)
    target = max(0.0, min(1.0, q)) * total_w
    acc = 0.0
    for i, (val, w) in enumerate(ordered):
        acc += w
        if abs(q - 0.5) <= 1e-12 and abs(acc - target) <= 1e-12 and i + 1 < len(ordered):
            return (val + ordered[i + 1][0]) / 2.0
        if acc + 1e-12 >= target:
            return val
    return ordered[-1][0]


def _convolve(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> list[tuple[float, float]]:
    merged: dict[float, float] = {}
    for va, pa in a:
        for vb, pb in b:
            v = round(va + vb, 2)
            merged[v] = merged.get(v, 0.0) + pa * pb
    return list(merged.items())


def _convolve_bounded(
    a: list[tuple[float, float]],
    b: list[tuple[float, float]],
    *,
    max_support: int = _MAX_EXACT_PMF,
) -> list[tuple[float, float]] | None:
    if len(a) * len(b) > 250_000:
        return None
    merged: dict[float, float] = {}
    for va, pa in a:
        for vb, pb in b:
            v = round(va + vb, 2)
            merged[v] = merged.get(v, 0.0) + pa * pb
            if len(merged) > max_support:
                return None
    return list(merged.items())


def _sample_from_pmf(rng: random.Random, cdf: tuple[list[float], list[float]]) -> float:
    values, cumulative = cdf
    return values[bisect_left(cumulative, rng.random() * cumulative[-1])]


def _build_cdf(pmf: list[tuple[float, float]]) -> tuple[list[float], list[float]]:
    values = []
    cumulative = []
    acc = 0.0
    for val, p in sorted(pmf, key=lambda kv: kv[0]):
        if p > 0:
            acc += p
            values.append(val)
            cumulative.append(acc)
    return (values, cumulative) if values else ([0.0], [1.0])


def _normalize_pmf(pmf: list[tuple[float, float]]) -> list[tuple[float, float]]:
    if not pmf:
        return [(0.0, 1.0)]
    merged: dict[float, float] = {}
    for v, p in pmf:
        if p > 0:
            key = round(float(v), 2)
            merged[key] = merged.get(key, 0.0) + float(p)
    total = sum(merged.values())
    if total <= 0:
        return [(0.0, 1.0)]
    return [(v, p / total) for v, p in sorted(merged.items())]


_DRILLABLE_KINDS = ("rank_pack", "player_pack", "player_table", "box", "bundle", "fixed_dist")
_PRICE_BUCKET_CANDIDATES = (
    100_000_000_000,
    50_000_000_000,
    20_000_000_000,
    10_000_000_000,
    5_000_000_000,
    2_000_000_000,
    1_000_000_000,
    500_000_000,
    200_000_000,
    100_000_000,
    50_000_000,
    20_000_000,
    10_000_000,
    5_000_000,
    1_000_000,
    100_000,
)
_SEASON_IMG_FALLBACK = "https://ssl.nexon.com/s2/game/fc/online/obt/externalAssets/new/season/{code}.png"


def _has_table(conn: sqlite3.Connection, name: str) -> bool:
    return (
        conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone()
        is not None
    )


def _has_limited_player_table(conn: sqlite3.Connection) -> bool:
    return _has_table(conn, "limited_player")


def _clean_qty(val: float) -> int | float:
    return int(round(val)) if abs(val - round(val)) < 1e-9 else round(val, 4)


def _format_manual_currencies(tags: tuple[tuple[str, int, str | None], ...]) -> list[dict[str, Any]]:
    return [
        {"name": tk, "bp": t_bp, "bp_text": format_bp(t_bp), **({"note": t_note} if t_note else {})}
        for tk, t_bp, t_note in tags
    ]


def _build_price_buckets(players: list[dict[str, Any]]) -> list[dict[str, Any]]:
    valid = [pl for pl in players if pl.get("p", 0) > 0]
    if not valid:
        return []
    min_bp = min(int(pl["bp"]) for pl in valid)
    max_bp = max(int(pl["bp"]) for pl in valid)
    if max_bp <= min_bp:
        return [
            {
                "label": format_bp(min_bp),
                "min_bp": min_bp,
                "max_bp": max_bp,
                "prob": round(sum(float(pl["p"]) for pl in valid), 10),
                "count": len(valid),
            }
        ]

    cands = sorted(b for b in _PRICE_BUCKET_CANDIDATES if min_bp < b < max_bp)
    if not cands:
        return [
            {
                "label": f"{format_bp(min_bp)}~{format_bp(max_bp)}",
                "min_bp": min_bp,
                "max_bp": max_bp,
                "prob": round(sum(float(pl["p"]) for pl in valid), 10),
                "count": len(valid),
            }
        ]
    if len(cands) <= 5:
        cuts = cands
    else:
        step = (len(cands) - 1) / 4.0
        cuts = sorted({cands[round(i * step)] for i in range(5)})

    # Build ranges high-to-low: [cuts[-1], None), [cuts[i], cuts[i+1]), ..., (None, cuts[0])
    ranges: list[tuple[str, int | None, int | None]] = [
        (f"{format_bp(cuts[-1])} 이상", cuts[-1], None),
    ]
    for i in range(len(cuts) - 2, -1, -1):
        ranges.append((f"{format_bp(cuts[i])}~{format_bp(cuts[i + 1])}", cuts[i], cuts[i + 1]))
    ranges.append((f"{format_bp(cuts[0])} 미만", None, cuts[0]))

    buckets: list[dict[str, Any]] = []
    for label, lo, hi in ranges:
        prob = 0.0
        cnt = 0
        for pl in valid:
            bp = int(pl["bp"])
            if (lo is None or bp >= lo) and (hi is None or bp < hi):
                prob += float(pl["p"])
                cnt += 1
        if cnt > 0:
            buckets.append({
                "label": label,
                "min_bp": lo,
                "max_bp": hi,
                "prob": round(prob, 10),
                "count": cnt,
            })
    return buckets


_TRAILING_PAREN_TAG_RE = re.compile(r"\s*\([^)]*(?:~|점검|대박|기간|이벤트)[^)]*\)\s*$")


def _norm_currency_label(label: str) -> str:
    s = strip_slot_prefix(str(label or ""))
    while True:
        trimmed = _TRAILING_PAREN_TAG_RE.sub("", s).strip()
        if trimmed == s:
            break
        s = trimmed
    return re.sub(r"\s+", " ", s).strip().lower()


def _parse_event_currencies(raw: dict[str, Any] | None) -> list[tuple[str, str, float, str | None]]:
    """Return `[(norm_key, display_name, bp_value, note)]` sorted longest-key-first."""
    if not isinstance(raw, dict):
        return []
    out: list[tuple[str, str, float, str | None]] = []
    for k, v in raw.items():
        disp = str(k).strip()
        norm = _norm_currency_label(disp)
        if not norm:
            continue
        note: str | None = None
        if isinstance(v, dict):
            bp_raw = v.get("bp")
            note_raw = v.get("note")
            note = str(note_raw).strip() if note_raw is not None and str(note_raw).strip() else None
        else:
            bp_raw = v
        try:
            bp_val = float(bp_raw or 0)
        except (TypeError, ValueError):
            continue
        if bp_val > 0:
            out.append((norm, disp, bp_val, note))
    out.sort(key=lambda item: (-len(item[0]), item[0]))
    return out


def _lookup_event_currency(
    name: str | None,
    currencies: list[tuple[str, str, float, str | None]],
) -> tuple[str, float, str | None] | None:
    if not name or not currencies:
        return None
    norm_name = _norm_currency_label(name)
    if not norm_name:
        return None
    for norm_key, disp, bp_val, note in currencies:
        if norm_name == norm_key:
            return (disp, bp_val, note)
    for norm_key, disp, bp_val, note in currencies:
        if norm_key in norm_name:
            return (disp, bp_val, note)
    return None


def _eff_score(eff: float | None, currency: str) -> float | None:
    """화면의 효율 점수 (efficiency-view.js effScore와 같은 식): 1FC당 BP ÷ 1,000, 마일리지는 1MP당 BP."""
    return None if eff is None else eff if currency == "MP" else round(eff / 1000, 1)


def _currency_values(conn: sqlite3.Connection, sources: dict[str, Any]) -> list[tuple[str, str, float, str | None]]:
    """재화 1개 값. 교환 정보(`exchange`: 무엇을 몇 개로 바꾸는지)가 있으면 가장 이득인 교환의 (지금 기댓값 ÷ 개수), 계산할 수 없으면 손으로 넣은 `bp`."""
    manual = sources["event_currencies"]
    values = {norm: (disp, bp, note) for norm, disp, bp, note in manual}
    cache: dict[str, Any] = {}
    for name, entry in sources["raw_currencies"].items():
        best: tuple[float, str] | None = None
        for ex in (entry.get("exchange") or []) if isinstance(entry, dict) else []:
            key, spec = sources["lookup_spec"](None, ex["item"])
            if spec is None:
                continue
            pmf, status, _ = _resolve_spec_pmf(conn, spec, sources["lookup_spec"], cache, set(), key, manual)
            rate = sum(v * p for v, p in pmf) / ex["cost"]
            if status == "exact" and rate > 0 and (best is None or rate > best[0]):
                best = (rate, f"{ex['item']} {ex['cost']:g}개 교환 기준 (지금 선수 시세)")
        if best:
            values[_norm_currency_label(name)] = (name, *best)
    return sorted(((norm, *v) for norm, v in values.items()), key=lambda c: (-len(c[0]), c[0]))


def list_unvalued_items(catalog_path: Path | None = None, prob_path: Path | None = None) -> list[dict[str, Any]]:
    """지금 파는 상품에서 나오는데 BP로 얼마인지 모르는 것들. 이름이 아니라 'BP도 선수팩도 아니고 교환 정보도 없음'으로 고른다."""
    sources = _load_shop_sources(catalog_path=catalog_path, prob_path=prob_path)
    known = {_norm_currency_label(n) for n in sources["raw_currencies"]}
    found: dict[str, dict[str, Any]] = {}

    def walk(item_id: Any, name: Any, product: str, seen: set[str]) -> None:
        key, spec = sources["lookup_spec"](item_id, name)
        if spec is None or key in seen:
            return
        seen.add(key)
        if spec.get("type") == "non_bp":
            note(spec.get("name") or name, product)
        for o in [*(spec.get("outcomes") or []), *(spec.get("components") or [])]:
            if o.get("non_bp"):
                note(o.get("name") or o.get("item_name"), product)
            elif "item_id" in o or "item_name" in o:
                walk(o.get("item_id"), o.get("item_name"), product, seen)

    def note(name: Any, product: str) -> None:
        if name and _norm_currency_label(name) not in known:
            row = found.setdefault(str(name), {"name": str(name), "products": []})
            if product not in row["products"]:
                row["products"].append(product)

    for prod in sources["raw_products"]:
        for comp in prod.get("components") or []:
            if "bp" not in comp:
                walk(comp.get("item_id"), comp.get("name"), str(prod.get("name") or ""), set())
    return list(found.values())


def _resolve_player_pack_pmf(conn: sqlite3.Connection, spec: dict[str, Any]) -> tuple[list[tuple[float, float]], bool]:
    seen_seasons: set[str] = set()
    seasons: list[str] = []
    for raw in spec.get("seasons") or []:
        norm = normalize_season_code(str(raw))
        if norm and norm not in seen_seasons:
            seen_seasons.add(norm)
            seasons.append(norm)
    ovr_min = spec.get("ovr_min")
    top_n = spec.get("top_price_n")
    grades_spec = spec.get("grades")
    if isinstance(grades_spec, dict):
        grade_weights = {int(k): float(v) for k, v in grades_spec.items() if float(v) > 0}
    elif isinstance(grades_spec, list) and grades_spec:
        w = 1.0 / len(grades_spec)
        grade_weights = {int(g): w for g in grades_spec}
    else:
        grade_weights = {1: 1.0}

    where = ["p.price IS NOT NULL", "p.price > 0"]
    params: list[Any] = []
    if _has_limited_player_table(conn):
        where.append("c.pid NOT IN (SELECT pid FROM limited_player)")
    if seasons:
        marks = ",".join("?" * len(seasons))
        where.append(f"c.season_code IN ({marks})")
        params.extend(seasons)
    if ovr_min is not None:
        where.append("c.ovr IS NOT NULL AND c.ovr >= ?")
        params.append(int(ovr_min))

    out: list[tuple[float, float]] = []
    try:
        for grade, gw in grade_weights.items():
            q_params = [grade, *params]
            rows = conn.execute(
                f"SELECT p.price FROM card c JOIN card_price_latest p ON p.spid = c.spid AND p.grade = ?"
                f" WHERE {' AND '.join(where)} ORDER BY p.price DESC",
                q_params,
            ).fetchall()
            prices = [float(r[0]) for r in rows]
            if top_n is not None:
                prices = prices[: max(1, int(top_n))]
            if not prices:
                continue
            p_each = gw / len(prices)
            out.extend((pr, p_each) for pr in prices)
    except sqlite3.OperationalError:
        return [(0.0, 1.0)], False
    if not out:
        return [(0.0, 1.0)], False
    return _normalize_pmf(out), True


def _resolve_rank_pack_pmf(conn: sqlite3.Connection, spec: dict[str, Any]) -> tuple[list[tuple[float, float]], bool]:
    probs: list[float] = []
    if isinstance(spec.get("rank_runs"), list):
        for run in spec["rank_runs"]:
            if isinstance(run, (list, tuple)) and len(run) == 2:
                cnt, pr = int(run[0]), float(run[1])
                if cnt > 0:
                    probs.extend([pr] * cnt)
    elif isinstance(spec.get("rank_probs"), list):
        probs = [float(p) for p in spec["rank_probs"]]

    n = len(probs)
    if not n or sum(p for p in probs if p > 0) <= 0:
        return [(0.0, 1.0)], False

    seen_seasons: set[str] = set()
    seasons: list[str] = []
    for raw in spec.get("seasons") or []:
        norm = normalize_season_code(str(raw))
        if norm and norm not in seen_seasons:
            seen_seasons.add(norm)
            seasons.append(norm)

    grades_raw = spec.get("grades") or [1]
    grades = sorted({int(g) for g in grades_raw}) or [1]
    ovr_min = spec.get("ovr_min")

    where = ["p.price IS NOT NULL", "p.price > 0"]
    params: list[Any] = []
    if _has_limited_player_table(conn):
        where.append("c.pid NOT IN (SELECT pid FROM limited_player)")
    if seasons:
        where.append(f"c.season_code IN ({','.join('?' * len(seasons))})")
        params.extend(seasons)
    if grades:
        where.append(f"p.grade IN ({','.join('?' * len(grades))})")
        params.extend(grades)
    if ovr_min is not None:
        where.append("c.ovr IS NOT NULL AND c.ovr >= ?")
        params.append(int(ovr_min))

    try:
        rows = conn.execute(
            f"SELECT p.price FROM card c JOIN card_price_latest p ON p.spid = c.spid"
            f" WHERE {' AND '.join(where)} ORDER BY p.price DESC LIMIT ?",
            [*params, n],
        ).fetchall()
    except sqlite3.OperationalError:
        return [(0.0, 1.0)], False

    prices = [float(r[0]) for r in rows]
    if not prices or (n > 5 and len(prices) < n * 0.5):
        return [(0.0, 1.0)], False

    last_price = prices[-1]
    pairs = [(prices[i] if i < len(prices) else last_price, probs[i]) for i in range(n) if probs[i] > 0]

    pmf = _normalize_pmf(pairs)
    qty = max(1, int(spec.get("qty") or 1))
    if qty > 1:
        pmf = _scale_pmf_qty(pmf, qty, 0.0)
    return pmf, True


def _resolve_player_table_pmf(conn: sqlite3.Connection, spec: dict[str, Any]) -> tuple[list[tuple[float, float]], bool]:
    entries = list(spec.get("entries") or [])
    if not entries:
        return [(0.0, 1.0)], False
    grades_spec = spec.get("grades")
    default_grade = spec.get("grade")
    if isinstance(grades_spec, dict) and grades_spec:
        grade_weights = {int(k): float(v) for k, v in grades_spec.items() if float(v) > 0}
    else:
        grade_weights = None

    seasons = sorted({normalize_season_code(str(e.get("season") or "")) for e in entries if e.get("season")})
    names = sorted({str(e.get("name") or "").strip() for e in entries if str(e.get("name") or "").strip()})
    if not names:
        return [(0.0, 1.0)], False

    price_by_name_season_grade: dict[tuple[str, str, int], float] = {}
    price_by_name_grade: dict[tuple[str, int], float] = {}
    try:
        for i in range(0, len(names), 400):
            chunk = names[i : i + 400]
            marks = ",".join("?" * len(chunk))
            params: list[Any] = [*chunk]
            where = [f"c.name IN ({marks})", "p.price IS NOT NULL", "p.price > 0"]
            if seasons:
                smarks = ",".join("?" * len(seasons))
                where.append(f"c.season_code IN ({smarks})")
                params.extend(seasons)
            rows = conn.execute(
                f"SELECT c.name, c.season_code, p.grade, MAX(p.price) FROM card c"
                f" JOIN card_price_latest p ON p.spid = c.spid WHERE {' AND '.join(where)}"
                f" GROUP BY c.name, c.season_code, p.grade",
                params,
            ).fetchall()
            for nm, sc, gr, pr in rows:
                price_by_name_season_grade[(str(nm).strip(), normalize_season_code(str(sc or "")), int(gr))] = float(pr)
                key2 = (str(nm).strip(), int(gr))
                if key2 not in price_by_name_grade or float(pr) > price_by_name_grade[key2]:
                    price_by_name_grade[key2] = float(pr)
    except sqlite3.OperationalError:
        return [(0.0, 1.0)], False

    total_prob = 0.0
    matched_prob = 0.0
    out: list[tuple[float, float]] = []
    for e in entries:
        prob = float(e.get("prob") or 0)
        nm = str(e.get("name") or "").strip()
        if prob <= 0 or not nm:
            continue
        total_prob += prob
        sc = normalize_season_code(str(e.get("season") or "")) if e.get("season") else ""
        fixed_g = e.get("grade") or default_grade
        if fixed_g is not None:
            g = int(fixed_g)
            pr = price_by_name_season_grade.get((nm, sc, g)) if sc else price_by_name_grade.get((nm, g))
            if pr is None and sc:
                pr = price_by_name_grade.get((nm, g))
            if pr is not None:
                matched_prob += prob
                out.append((pr, prob))
        elif grade_weights:
            gw_sum = 0.0
            hits: list[tuple[float, float]] = []
            for g, gw in grade_weights.items():
                pr = price_by_name_season_grade.get((nm, sc, g)) if sc else price_by_name_grade.get((nm, g))
                if pr is None and sc:
                    pr = price_by_name_grade.get((nm, g))
                if pr is not None:
                    gw_sum += gw
                    hits.append((pr, prob * gw))
            if gw_sum > 0:
                matched_prob += prob * min(1.0, gw_sum)
                out.extend((pr, w / gw_sum if gw_sum > 0 else w) for pr, w in hits)
        else:
            pr = price_by_name_season_grade.get((nm, sc, 1)) if sc else price_by_name_grade.get((nm, 1))
            if pr is not None:
                matched_prob += prob
                out.append((pr, prob))

    if total_prob <= 0 or not out or matched_prob < total_prob * 0.5:
        return [(0.0, 1.0)], False
    return _normalize_pmf(out), True


def _scale_pmf_qty(sub_pmf: list[tuple[float, float]], qty: int, bonus_bp: float) -> list[tuple[float, float]]:
    if qty <= 1 or len(sub_pmf) <= 1:
        return _normalize_pmf([(v * qty + bonus_bp, p) for v, p in sub_pmf])

    # Exact binary exponentiation when convolved support remains small
    res: list[tuple[float, float]] | None = [(0.0, 1.0)]
    base: list[tuple[float, float]] | None = list(sub_pmf)
    exp = qty
    while exp > 0 and res is not None and base is not None:
        if exp & 1:
            res = _convolve_bounded(res, base)
        exp >>= 1
        if exp > 0 and res is not None:
            base = _convolve_bounded(base, base)
    if exp == 0 and res is not None:
        return _normalize_pmf([(v + bonus_bp, p) for v, p in res])

    cdf = _build_cdf(sub_pmf)
    rng = random.Random(0)
    samples = [sum(_sample_from_pmf(rng, cdf) for _ in range(qty)) + bonus_bp for _ in range(2000)]
    exact_ev = sum(v * p for v, p in sub_pmf) * qty + bonus_bp
    shift = exact_ev - (sum(samples) / len(samples))
    if min(samples) + shift >= 0:
        samples = [v + shift for v in samples]
    return _normalize_pmf([(v, 1.0 / len(samples)) for v in samples])


def _combine_bundle_pmfs(
    comp_pmfs: list[tuple[list[tuple[float, float]], int]],
    *,
    seed: int = 0,
) -> list[tuple[float, float]]:
    const_sum = 0.0
    exact_expected = 0.0
    random_pmfs: list[list[tuple[float, float]]] = []
    for pmf, qty in comp_pmfs:
        q = max(1, int(qty))
        if len(pmf) == 1:
            v = pmf[0][0] * q
            const_sum += v
            exact_expected += v
        else:
            exact_expected += sum(v * p for v, p in pmf) * q
            for _ in range(q):
                random_pmfs.append(pmf)

    if not random_pmfs:
        return [(const_sum, 1.0)]

    cur: list[tuple[float, float]] | None = [(const_sum, 1.0)]
    for pmf in random_pmfs:
        if cur is None:
            break
        cur = _convolve_bounded(cur, pmf)
    if cur is not None:
        return _normalize_pmf(cur)

    rng = random.Random(seed)
    cdfs = [_build_cdf(pmf) for pmf in random_pmfs]
    n_samples = 4000
    samples = [const_sum + sum(_sample_from_pmf(rng, cdf) for cdf in cdfs) for _ in range(n_samples)]
    shift = exact_expected - (sum(samples) / len(samples))
    if min(samples) + shift >= 0:
        samples = [v + shift for v in samples]
    return _normalize_pmf([(v, 1.0 / len(samples)) for v in samples])


def _resolve_spec_pmf(
    conn: sqlite3.Connection,
    spec: dict[str, Any],
    lookup: Any,
    cache: dict[str, tuple[list[tuple[float, float]], str, tuple[tuple[str, int, str | None], ...]]],
    seen: set[str],
    cache_key: str,
    event_currencies: list[tuple[str, str, float, str | None]] = (),  # type: ignore[assignment]
) -> tuple[list[tuple[float, float]], str, tuple[tuple[str, int, str | None], ...]]:
    if cache_key in cache:
        return cache[cache_key]
    if cache_key in seen:
        return [(0.0, 1.0)], "prob_needed", ()
    seen.add(cache_key)
    kind = spec.get("type")
    manual_tags: dict[str, tuple[int, str | None]] = {}

    if kind == "bp":
        res_pmf, res_status = [(float(spec.get("amount") or 0), 1.0)], "exact"
    elif kind == "non_bp":
        hit = _lookup_event_currency(spec.get("name"), list(event_currencies))
        if hit is not None:
            disp, bp_val, note = hit
            manual_tags[disp] = (round(bp_val), note)
            res_pmf, res_status = [(bp_val, 1.0)], "exact"
        else:
            res_pmf, res_status = [(0.0, 1.0)], "non_bp"
    elif kind == "unresolved":
        res_pmf, res_status = [(0.0, 1.0)], "prob_needed"
    elif kind == "fixed_dist":
        raw = [(float(o.get("bp") or 0), float(o.get("prob") or 0)) for o in spec.get("outcomes") or [] if float(o.get("prob") or 0) > 0]
        res_pmf, res_status = (_normalize_pmf(raw), "exact") if raw else ([(0.0, 1.0)], "prob_needed")
    elif kind == "rank_pack":
        pmf, ok = _resolve_rank_pack_pmf(conn, spec)
        res_pmf, res_status = (pmf, "exact" if ok else "no_price_data")
    elif kind == "player_pack":
        pmf, ok = _resolve_player_pack_pmf(conn, spec)
        res_pmf, res_status = (pmf, "exact" if ok else "no_price_data")
    elif kind == "player_table":
        pmf, ok = _resolve_player_table_pmf(conn, spec)
        res_pmf, res_status = (pmf, "exact" if ok else "no_price_data")
    elif kind == "bundle":
        comp_pmfs: list[tuple[list[tuple[float, float]], int]] = []
        statuses: list[str] = []
        for comp in spec.get("components") or []:
            qty_raw = comp.get("qty")
            qty_f = float(qty_raw) if qty_raw is not None else 1.0
            qty = max(1, int(qty_f))
            bonus_bp = float(comp.get("bonus_bp") or 0)
            if "bp" in comp:
                comp_pmfs.append(([(float(comp["bp"]), 1.0)], qty))
                statuses.append("exact")
            elif "bp_range" in comp and isinstance(comp["bp_range"], (list, tuple)) and len(comp["bp_range"]) == 2:
                lo, hi = sorted((float(comp["bp_range"][0]), float(comp["bp_range"][1])))
                steps = 11
                comp_pmfs.append(([((lo + (hi - lo) * i / (steps - 1)), 1.0 / steps) for i in range(steps)], qty))
                statuses.append("exact")
            elif comp.get("non_bp"):
                hit = _lookup_event_currency(comp.get("name") or comp.get("item_name"), list(event_currencies))
                if hit is not None:
                    disp, bp_val, note = hit
                    manual_tags[disp] = (round(bp_val), note)
                    if qty_f > 0 and abs(qty_f - round(qty_f)) < 1e-9:
                        comp_pmfs.append(([(bp_val, 1.0)], max(1, int(round(qty_f)))))
                    else:
                        comp_pmfs.append(([(bp_val * max(0.0, qty_f), 1.0)], 1))
                    statuses.append("exact")
                else:
                    comp_pmfs.append(([(0.0, 1.0)], qty))
                    statuses.append("non_bp")
            else:
                child_key, child_spec = lookup(comp.get("item_id"), comp.get("item_name"))
                if child_spec is None:
                    statuses.append("prob_needed")
                    if bonus_bp > 0:
                        comp_pmfs.append(([(bonus_bp, 1.0)], qty))
                else:
                    sub_pmf, sub_status, sub_tags = _resolve_spec_pmf(
                        conn, child_spec, lookup, cache, seen, child_key, event_currencies
                    )
                    for tk, t_bp, t_note in sub_tags:
                        manual_tags[tk] = (t_bp, t_note)
                    statuses.append(sub_status)
                    if sub_status != "non_bp":
                        if bonus_bp != 0:
                            sub_pmf = [(v + bonus_bp, p) for v, p in sub_pmf]
                        comp_pmfs.append((sub_pmf, qty))
                    elif bonus_bp > 0:
                        comp_pmfs.append(([(bonus_bp, 1.0)], qty))

        if not statuses:
            res_pmf, res_status = [(0.0, 1.0)], "prob_needed"
        else:
            if "prob_needed" in statuses:
                b_status = "prob_needed"
            elif "no_price_data" in statuses:
                b_status = "no_price_data"
            elif "partial" in statuses:
                b_status = "partial"
            elif all(s == "non_bp" for s in statuses):
                b_status = "non_bp"
            elif any(s == "non_bp" for s in statuses):
                b_status = "partial"
            else:
                b_status = "exact"
            combined = _combine_bundle_pmfs(comp_pmfs, seed=crc32(cache_key.encode())) if comp_pmfs else [(0.0, 1.0)]
            res_pmf, res_status = combined, b_status
    elif kind == "box":
        raw_out: list[tuple[float, float]] = []
        issue: str | None = None
        has_non_bp_outcome = False
        has_partial_child = False
        for o in spec.get("outcomes") or []:
            sub_prob = float(o.get("prob") or 0)
            if sub_prob <= 0:
                continue
            if o.get("non_bp"):
                hit = _lookup_event_currency(o.get("name") or o.get("item_name"), list(event_currencies))
                if hit is not None:
                    disp, bp_val, note = hit
                    qty_f = float(o.get("qty") if o.get("qty") is not None else 1)
                    manual_tags[disp] = (round(bp_val), note)
                    raw_out.append((bp_val * max(0.0, qty_f), sub_prob))
                else:
                    has_non_bp_outcome = True
                    raw_out.append((0.0, sub_prob))
            elif "bp_range" in o and isinstance(o["bp_range"], (list, tuple)) and len(o["bp_range"]) == 2:
                lo, hi = float(o["bp_range"][0]), float(o["bp_range"][1])
                if hi < lo:
                    lo, hi = hi, lo
                steps = 11
                raw_out.extend(((lo + (hi - lo) * i / (steps - 1)), sub_prob / steps) for i in range(steps))
            elif "bp" in o:
                raw_out.append((float(o["bp"]), sub_prob))
            elif "item_id" in o or "item_name" in o:
                qty = max(1, int(o.get("qty") or 1))
                bonus_bp = float(o.get("bonus_bp") or 0)
                child_key, child_spec = lookup(o.get("item_id"), o.get("item_name"))
                if child_spec is None:
                    issue = "prob_needed"
                    raw_out.append((bonus_bp, sub_prob))
                else:
                    sub_pmf, sub_status, sub_tags = _resolve_spec_pmf(
                        conn, child_spec, lookup, cache, seen, child_key, event_currencies
                    )
                    for tk, t_bp, t_note in sub_tags:
                        manual_tags[tk] = (t_bp, t_note)
                    if sub_status == "exact":
                        scaled = _scale_pmf_qty(sub_pmf, qty, bonus_bp)
                        raw_out.extend((v, p * sub_prob) for v, p in scaled)
                    elif sub_status == "non_bp":
                        if bonus_bp <= 0:
                            has_non_bp_outcome = True
                        raw_out.append((bonus_bp, sub_prob))
                    else:
                        if sub_status == "partial":
                            has_partial_child = True
                        elif issue != "prob_needed":
                            issue = sub_status
                        scaled = _scale_pmf_qty(sub_pmf, qty, bonus_bp)
                        raw_out.extend((v, p * sub_prob) for v, p in scaled)
        if not raw_out:
            res_pmf, res_status = [(0.0, 1.0)], issue or "prob_needed"
        else:
            norm_out = _normalize_pmf(raw_out)
            if issue in ("prob_needed", "no_price_data"):
                box_status = issue
            elif (has_non_bp_outcome or has_partial_child) and any(v > 0 for v, _ in norm_out):
                box_status = "partial"
            elif has_non_bp_outcome and all(v == 0 for v, _ in norm_out):
                box_status = "non_bp"
            else:
                box_status = "exact"
            res_pmf, res_status = norm_out, box_status
    else:
        res_pmf, res_status = [(0.0, 1.0)], "prob_needed"

    tags_tuple = tuple((k, v[0], v[1]) for k, v in sorted(manual_tags.items()))
    res = (res_pmf, res_status, tags_tuple)
    seen.remove(cache_key)
    cache[cache_key] = res
    return res


def evaluate_bundle_distribution(
    components: list[tuple[list[tuple[float, float]], int]],
    *,
    seed: int = 42,
) -> dict[str, float]:
    """Compute expected, median, P90 (top 10%), and P10 (bottom 10%) BP values for a product bundle."""
    const_sum = 0.0
    random_pmfs: list[list[tuple[float, float]]] = []
    exact_expected = 0.0

    for pmf, qty in components:
        q = max(1, int(qty))
        if len(pmf) == 1:
            val = pmf[0][0] * q
            const_sum += val
            exact_expected += val
        else:
            unit_mean = sum(v * p for v, p in pmf)
            exact_expected += unit_mean * q
            for _ in range(q):
                random_pmfs.append(pmf)

    if not random_pmfs:
        return {
            "expected_bp": exact_expected,
            "median_bp": const_sum,
            "top10_bp": const_sum,
            "bottom10_bp": const_sum,
        }

    # Exact discrete convolution when total support stays small
    can_convolve = True
    est = 1
    for pmf in random_pmfs:
        est *= len(pmf)
        if est > _MAX_EXACT_PMF:
            can_convolve = False
            break

    if can_convolve:
        cur = [(const_sum, 1.0)]
        for pmf in random_pmfs:
            cur = _convolve(cur, pmf)
            if len(cur) > _MAX_EXACT_PMF:
                can_convolve = False
                break
        if can_convolve:
            return {
                "expected_bp": exact_expected,
                "median_bp": weighted_quantile(cur, 0.50),
                "top10_bp": weighted_quantile(cur, 0.90),
                "bottom10_bp": weighted_quantile(cur, 0.10),
            }

    # 많이 살 때 하나하나 1만 번씩 뽑으면 몇 분이 걸린다. 합이 종 모양에 가까우면 평균·분산·치우침으로 바로 구한다 (Cornish–Fisher)
    draws = len(random_pmfs)
    if draws > 60:
        var = m3 = 0.0
        for pmf, qty in components:
            if len(pmf) > 1:
                q, mean = max(1, int(qty)), sum(v * p for v, p in pmf)
                var += q * sum(p * (v - mean) ** 2 for v, p in pmf)
                m3 += q * sum(p * (v - mean) ** 3 for v, p in pmf)
        sd = math.sqrt(var)
        skew = m3 / sd**3 if sd > 0 else 0.0
        if abs(skew) < 1:
            at = lambda z: max(const_sum, exact_expected + sd * (z + (z * z - 1) * skew / 6))  # noqa: E731
            return {
                "expected_bp": exact_expected,
                "median_bp": at(0.0),
                "top10_bp": at(1.2816),
                "bottom10_bp": at(-1.2816),
            }

    rng = random.Random(seed)
    cdfs = [_build_cdf(pmf) for pmf in random_pmfs]
    rounds = max(2000, min(_MONTE_CARLO_SAMPLES, 600_000 // draws))
    samples = sorted(const_sum + sum(_sample_from_pmf(rng, cdf) for cdf in cdfs) for _ in range(rounds))
    n = len(samples)
    return {
        "expected_bp": exact_expected,
        "median_bp": samples[int(round(0.50 * (n - 1)))],
        "top10_bp": samples[int(round(0.90 * (n - 1)))],
        "bottom10_bp": samples[int(round(0.10 * (n - 1)))],
    }


def _open_special_shops(shops: list[Any], today: date | None = None) -> list[dict[str, Any]]:
    """판매 마지막 날(`sale_end`)이 지난 상점은 교환소만 남기고, 교환 마지막 날(`exchange_end`)도 지나면 뺀다."""
    day = (today or datetime.now(KST).date()).isoformat()
    out: list[dict[str, Any]] = []
    for sp in shops:
        if not isinstance(sp, dict):
            continue
        if sp.get("sale_end") and day > str(sp["sale_end"]):
            if not sp.get("exchanges") or day > str(sp.get("exchange_end") or sp["sale_end"]):
                continue
            sp = {**sp, "tickets": [], "tiers": []}
        out.append(sp)
    return out


def _load_shop_sources(
    catalog_path: Path | None = None,
    prob_path: Path | None = None,
) -> dict[str, Any]:
    path = catalog_path or DEFAULT_SHOP_CATALOG
    resolved_prob_path = prob_path if prob_path is not None else (DEFAULT_SHOP_PROBABILITIES if catalog_path is None else None)
    prob_data: dict[str, Any] | None = None
    if resolved_prob_path is not None and resolved_prob_path.exists():
        prob_data = json.loads(resolved_prob_path.read_text(encoding="utf-8"))

    if not path.exists() and not (
        prob_data and any(prob_data.get(k) for k in ("products", "items", "special_shops"))
    ):
        return {
            "status": "awaiting_sync",
            "updated_at": None,
            "prob_updated_at": None,
            "prob_url": PROBABILITY_PAGE_URL,
            "has_special": False,
            "raw_products": [],
            "special_shops": [],
            "event_currencies": [],
            "raw_currencies": {},
            "lookup_spec": lambda item_id=None, item_name=None: (f"missing:{item_id or item_name}", None),
            "note": "넥슨 웹상점(shop.fconline.nexon.com) 상품·확률 데이터 동기화가 필요합니다.",
        }

    catalog = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    raw_products = list(catalog.get("products") or [])
    base_items = {str(k): v for k, v in (catalog.get("items") or {}).items()}
    base_by_name: dict[str, dict[str, Any]] = {}
    for k, v in base_items.items():
        nm = str(v.get("name") or k).strip()
        if nm:
            base_by_name[nm] = v
            stripped = strip_slot_prefix(nm)
            if stripped:
                base_by_name.setdefault(stripped, v)

    prob_by_id: dict[str, dict[str, Any]] = {}
    prob_by_name: dict[str, dict[str, Any]] = {}
    if prob_data:
        for k, v in (prob_data.get("items") or {}).items():
            sk = str(k)
            prob_by_id[sk] = v
            for cand in (str(v.get("name") or "").strip(), sk):
                if cand:
                    prob_by_name[cand] = v
                    stripped = strip_slot_prefix(cand)
                    if stripped:
                        prob_by_name.setdefault(stripped, v)
        extra_prods = list(prob_data.get("products") or [])
        if extra_prods:
            by_id = {str(p.get("id")): p for p in raw_products if p.get("id") is not None}
            no_id = [p for p in raw_products if p.get("id") is None]
            for ep in extra_prods:
                if ep.get("id") is not None:
                    by_id[str(ep["id"])] = ep
                else:
                    no_id.append(ep)
            raw_products = [*by_id.values(), *no_id]

    updated_at = catalog.get("updated_at") or (prob_data.get("updated_at") if prob_data else None)
    prob_updated_at = prob_data.get("updated_at") if prob_data else None
    prob_url = str(catalog.get("probability_url") or (prob_data.get("probability_url") if prob_data else "") or PROBABILITY_PAGE_URL)
    special_shops = _open_special_shops(prob_data.get("special_shops") or []) if prob_data else []
    has_special = bool(any(p.get("category") == "special" for p in raw_products) or special_shops)

    def lookup_spec(item_id: Any = None, item_name: Any = None) -> tuple[str, dict[str, Any] | None]:
        sid = str(item_id).strip() if item_id is not None and str(item_id).strip() else ""
        sname = str(item_name).strip() if item_name is not None and str(item_name).strip() else ""
        sstripped = strip_slot_prefix(sname) if sname else ""
        if sid and sid in prob_by_id:
            return f"id:{sid}", prob_by_id[sid]
        if sname and sname in prob_by_name:
            return f"name:{sname}", prob_by_name[sname]
        if sstripped and sstripped in prob_by_name:
            return f"name:{sstripped}", prob_by_name[sstripped]
        if sid and sid in base_items:
            spec = base_items[sid]
            alt = str(spec.get("name") or "").strip()
            alt_stripped = strip_slot_prefix(alt) if alt else ""
            if alt and alt in prob_by_name:
                return f"name:{alt}", prob_by_name[alt]
            if alt_stripped and alt_stripped in prob_by_name:
                return f"name:{alt_stripped}", prob_by_name[alt_stripped]
            return f"id:{sid}", spec
        if sname and sname in base_by_name:
            return f"name:{sname}", base_by_name[sname]
        if sstripped and sstripped in base_by_name:
            return f"name:{sstripped}", base_by_name[sstripped]
        if sname and _norm_currency_label(sname) in currency_names:  # 이름에 '상자·카드'가 들어가 확률표를 찾던 것도, 재화로 알려 주면 재화로 본다
            return f"currency:{sname}", {"type": "non_bp", "name": sname}
        return f"missing:{sid or sname}", None

    raw_currencies = (prob_data.get("event_currencies") if prob_data else None) or {}
    currency_names = {_norm_currency_label(n) for n in raw_currencies}
    event_currencies = _parse_event_currencies(raw_currencies)
    return {
        "status": "ok" if (raw_products or special_shops) else "awaiting_sync",
        "updated_at": updated_at,
        "prob_updated_at": prob_updated_at,
        "prob_url": prob_url,
        "has_special": has_special,
        "raw_products": raw_products,
        "special_shops": special_shops,
        "event_currencies": event_currencies,
        "raw_currencies": raw_currencies,
        "lookup_spec": lookup_spec,
        "pack_art": {**(catalog.get("pack_art") or {}), **{n: u for sp in special_shops for n, u in (sp.get("pack_art") or {}).items()}},
        "note": None if (raw_products or special_shops) else "등록된 상점 상품 데이터가 아직 없어요.",
    }


def _evaluate_special_shops(
    conn: sqlite3.Connection,
    sources: dict[str, Any],
    pmf_cache: dict[str, tuple[list[tuple[float, float]], str, tuple[tuple[str, int, str | None], ...]]],
    event_currencies: list[tuple[str, str, float, str | None]],
) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]]]:
    """Evaluate configured special webshops (board tiers, bonus gauge, tickets, coin exchanges)."""
    lookup_spec = sources["lookup_spec"]
    shop_views: list[dict[str, Any]] = []
    synthesized: list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]] = []

    for sp in sources.get("special_shops") or []:
        if not isinstance(sp, dict):
            continue
        sp_id = str(sp.get("id") or sp.get("event_name") or "special").strip()
        event_name = str(sp.get("event_name") or sp_id).strip()
        tab_label = str(sp.get("tab_label") or event_name).strip()
        sp_url = sp.get("url")
        period = sp.get("period")
        currency_default = str(sp.get("currency") or "FC")
        exchange_label = str(sp.get("exchange_label") or "코인 교환소")
        exchange_unit = str(sp.get("exchange_unit") or "코인")
        raw_tiers = [t for t in (sp.get("tiers") or []) if isinstance(t, dict)]
        board_size = max(1, int(sp.get("board_size") or sum(int(t.get("slots") or 0) for t in raw_tiers) or 1))

        tier_views: list[dict[str, Any]] = []
        tier_pmf_by_grade: dict[str, list[tuple[float, float]]] = {}
        base_raw: list[tuple[float, float]] = []
        unresolved_count = 0
        has_partial = False
        has_exact_positive = False

        for t in raw_tiers:
            grade = str(t.get("grade") or "").strip()
            mode = str(t.get("mode") or "split").strip().lower()
            raw_opts = [o for o in (t.get("options") or []) if isinstance(o, dict)]
            tier_slots = int(t.get("slots") or sum(int(o.get("slots") or 0) for o in raw_opts) or 0)
            tier_prob = float(t["prob"]) if t.get("prob") is not None else (tier_slots / board_size)

            opt_views: list[dict[str, Any]] = []
            opt_pmfs: list[tuple[list[tuple[float, float]], float]] = []
            for opt in raw_opts:
                opt_slots = int(opt.get("slots") or 0)
                item_id = opt.get("item_id")
                item_name = str(opt.get("item_name") or opt.get("name") or "").strip()
                label = str(opt.get("name") or item_name or "보상").strip()
                if opt.get("non_bp"):
                    o_pmf, o_status, o_kind, drillable = [(0.0, 1.0)], "non_bp", "non_bp", False
                else:
                    c_key, c_spec = lookup_spec(item_id, item_name)
                    if c_spec is None:
                        o_pmf, o_status, o_kind, drillable = [(0.0, 1.0)], "prob_needed", "unresolved", False
                        unresolved_count += 1
                    else:
                        o_pmf, o_status, _ = _resolve_spec_pmf(
                            conn, c_spec, lookup_spec, pmf_cache, set(), c_key, event_currencies
                        )
                        o_kind = str(c_spec.get("type") or "unresolved")
                        drillable = o_kind in _DRILLABLE_KINDS
                        if o_status in ("prob_needed", "no_price_data"):
                            unresolved_count += 1
                        elif o_status == "partial":
                            has_partial = True
                o_ev = round(sum(v * p for v, p in o_pmf))
                if o_status in ("exact", "partial") and o_ev > 0:
                    has_exact_positive = True
                opt_pmfs.append((o_pmf, float(opt_slots) if opt_slots > 0 else 1.0))
                opt_views.append({
                    "item_id": item_id,
                    "item_name": item_name or label,
                    "name": label,
                    "image": sources["pack_art"].get(item_name),
                    "slots": opt_slots if opt_slots > 0 else None,
                    "prob": round(tier_prob / max(1, len(raw_opts)), 6) if mode == "split" and opt_slots <= 0 else (
                        round(opt_slots / board_size, 6) if mode == "split" and opt_slots > 0 else None
                    ),
                    "expected_bp": o_ev,
                    "expected": format_bp(o_ev),
                    "status": o_status,
                    "kind": o_kind,
                    "drillable": drillable,
                    "recommended": False,
                })

            if mode == "choice" and opt_views:
                best_idx = max(
                    range(len(opt_views)),
                    key=lambda idx: (
                        opt_views[idx]["expected_bp"],
                        1 if opt_views[idx]["status"] == "exact" else 0,
                    ),
                )
                opt_views[best_idx]["recommended"] = True
                tier_pmf = opt_pmfs[best_idx][0]
            elif opt_pmfs:
                w_sum = sum(w for _, w in opt_pmfs) or 1.0
                combined_tier: list[tuple[float, float]] = []
                for o_pmf, w in opt_pmfs:
                    weight = w / w_sum
                    combined_tier.extend((v, p * weight) for v, p in o_pmf)
                tier_pmf = _normalize_pmf(combined_tier)
            else:
                tier_pmf = [(0.0, 1.0)]

            tier_pmf_by_grade[grade] = tier_pmf
            if tier_prob > 0:
                base_raw.extend((v, p * tier_prob) for v, p in tier_pmf)
            tier_ev = round(sum(v * p for v, p in tier_pmf))
            tier_views.append({
                "grade": grade,
                "mode": mode,
                "slots": tier_slots,
                "prob": round(tier_prob, 6),
                "expected_bp": tier_ev,
                "expected": format_bp(tier_ev),
                "options": opt_views,
            })

        base_pmf = _normalize_pmf(base_raw)
        base_expected_bp = round(sum(v * p for v, p in base_pmf))

        bonus_every = int(sp.get("bonus_every") or 0)
        bonus_tier = str(sp.get("bonus_tier") or "").strip()
        bonus_label = sp.get("bonus_label")
        seed = crc32(sp_id.encode())
        if bonus_every > 0 and bonus_tier in tier_pmf_by_grade:
            b_pmf = tier_pmf_by_grade[bonus_tier]
            bonus_expected_bp = round(sum(v * p for v, p in b_pmf) / bonus_every)
            bonus_trigger_pmf = _normalize_pmf(
                [(0.0, 1.0 - 1.0 / bonus_every), *((v, p / bonus_every) for v, p in b_pmf)]
            )
            unit_pmf = _combine_bundle_pmfs([(base_pmf, 1), (bonus_trigger_pmf, 1)], seed=seed)
            if not bonus_label:
                bonus_label = f"{bonus_every}회마다 {bonus_tier} 보너스 포함"
        else:
            bonus_expected_bp = 0
            unit_pmf = base_pmf

        unit_dist = evaluate_bundle_distribution([(unit_pmf, 1)], seed=seed)
        unit_expected_bp = round(unit_dist["expected_bp"])

        if unresolved_count:
            shop_coverage = "partial" if has_exact_positive else "pending_prob"
        elif has_partial:
            shop_coverage = "partial"
        elif not has_exact_positive:
            shop_coverage = "non_bp"
        else:
            shop_coverage = "exact"

        ticket_views: list[dict[str, Any]] = []
        for tk in sp.get("tickets") or []:
            if not isinstance(tk, dict):
                continue
            qty = max(1, int(tk.get("qty") or 1))
            price = int(tk.get("price") or 0)
            cur = str(tk.get("currency") or currency_default)
            tk_id = str(tk.get("id") or tk.get("name") or f"tk_{qty}_{price}")
            tk_name = str(tk.get("name") or f"참여권 {qty}개")
            tk_limit = tk.get("limit")
            t_dist = evaluate_bundle_distribution(
                [(unit_pmf, qty)],
                seed=crc32(f"{sp_id}:{tk_id}".encode()),
            )
            exp_bp = round(t_dist["expected_bp"])
            med_bp = round(t_dist["median_bp"])
            t10_bp = round(t_dist["top10_bp"])
            b10_bp = round(t_dist["bottom10_bp"])
            div = price if price > 0 else 1
            r_type = risk_type(exp_bp, med_bp, b10_bp, t10_bp) if shop_coverage in ("exact", "partial") else None
            exp_eff = round(exp_bp / div, 1) if price > 0 else None
            tk_view = {
                "id": tk_id,
                "name": tk_name,
                "qty": qty,
                "price": price,
                "currency": cur,
                "limit": tk_limit,
                "max_purchases": parse_purchase_limit(tk_limit),
                "coverage": shop_coverage,
                "risk": r_type,
                "risk_label": RISK_LABELS.get(r_type) if r_type else None,
                "expected_bp": exp_bp,
                "median_bp": med_bp,
                "top10_bp": t10_bp,
                "bottom10_bp": b10_bp,
                "expected": format_bp(exp_bp),
                "median": format_bp(med_bp),
                "top10": format_bp(t10_bp),
                "bottom10": format_bp(b10_bp),
                "expected_eff": exp_eff,
                "eff_score": _eff_score(exp_eff, cur),
                "best_eff": False,
            }
            ticket_views.append(tk_view)

            prod_row = {
                "id": f"sp:{sp_id}:{tk_id}",
                "name": f"[{event_name} · {tab_label}] {tk_name}",
                "category": "special",
                "price": price,
                "currency": cur,
                "image": sp.get("image"),
                "url": sp_url,
                "period": period,
                "limit": tk_limit,
                "max_purchases": tk_view["max_purchases"],
                "coverage": shop_coverage,
                "risk": r_type,
                "risk_label": RISK_LABELS.get(r_type) if r_type else None,
                "floor_ratio": round(b10_bp / exp_bp, 2) if (exp_bp > 0 and shop_coverage in ("exact", "partial")) else None,
                "unresolved_count": unresolved_count,
                "expected_bp": exp_bp,
                "median_bp": med_bp,
                "top10_bp": t10_bp,
                "bottom10_bp": b10_bp,
                "expected": format_bp(exp_bp),
                "median": format_bp(med_bp),
                "top10": format_bp(t10_bp),
                "bottom10": format_bp(b10_bp),
                "expected_eff": exp_eff,
                "score": _eff_score(exp_eff, cur),
                "median_eff": round(med_bp / div, 1) if price > 0 else None,
                "top10_eff": round(t10_bp / div, 1) if price > 0 else None,
                "bottom10_eff": round(b10_bp / div, 1) if price > 0 else None,
                "components": [
                    {
                        "item_id": None,
                        "name": f"{tab_label} 참여권",
                        "qty": qty,
                        "kind": "special_ticket",
                        "drillable": False,
                        "status": shop_coverage,
                        "unit_expected_bp": unit_expected_bp,
                        "total_expected_bp": exp_bp,
                        "unit_expected": format_bp(unit_expected_bp),
                        "total_expected": format_bp(exp_bp),
                    }
                ],
            }
            synthesized.append((prod_row, [(unit_pmf, qty)]))

        eff_cands = [(i, tv["expected_eff"]) for i, tv in enumerate(ticket_views) if tv.get("expected_eff") is not None]
        if eff_cands:
            best_i = max(eff_cands, key=lambda x: x[1])[0]
            ticket_views[best_i]["best_eff"] = True

        exchange_views: list[dict[str, Any]] = []
        for ex in sp.get("exchanges") or []:
            if not isinstance(ex, dict):
                continue
            cost = float(ex.get("cost") or 0)
            item_id = ex.get("item_id")
            item_name = str(ex.get("item_name") or ex.get("name") or "").strip()
            label = str(ex.get("name") or item_name or "교환 아이템").strip()
            if ex.get("non_bp"):
                ev, per_coin, e_status, e_kind, drillable = 0, 0, "non_bp", "non_bp", False
            else:
                c_key, c_spec = lookup_spec(item_id, item_name)
                if c_spec is None:
                    ev, per_coin, e_status, e_kind, drillable = 0, 0, "prob_needed", "unresolved", False
                else:
                    e_pmf, e_status, _ = _resolve_spec_pmf(
                        conn, c_spec, lookup_spec, pmf_cache, set(), c_key, event_currencies
                    )
                    e_kind = str(c_spec.get("type") or "unresolved")
                    drillable = e_kind in _DRILLABLE_KINDS
                    ev = round(sum(v * p for v, p in e_pmf))
                    per_coin = round(ev / cost) if cost > 0 else 0
            exchange_views.append({
                "item_id": item_id,
                "item_name": item_name or label,
                "name": label,
                "image": sources["pack_art"].get(item_name),
                "cost": _clean_qty(cost),
                "limit": ex.get("limit"),
                "expected_bp": ev,
                "expected": format_bp(ev),
                "bp_per_coin": per_coin,
                "bp_per_coin_text": format_bp(per_coin),
                "status": e_status,
                "kind": e_kind,
                "drillable": drillable,
                "best": False,
            })
        exchange_views.sort(key=lambda x: (-x["bp_per_coin"], -x["expected_bp"], x["name"]))
        if exchange_views and exchange_views[0]["bp_per_coin"] > 0:
            exchange_views[0]["best"] = True

        shop_views.append({
            "id": sp_id,
            "event_name": event_name,
            "tab_label": tab_label,
            "url": sp_url,
            "period": period,
            "image": sp.get("image"),
            "currency": currency_default,
            "board_size": board_size,
            "coverage": shop_coverage,
            "base_expected_bp": base_expected_bp,
            "base_expected": format_bp(base_expected_bp),
            "bonus_every": bonus_every if bonus_every > 0 else None,
            "bonus_tier": bonus_tier or None,
            "bonus_label": bonus_label,
            "bonus_expected_bp": bonus_expected_bp,
            "bonus_expected": format_bp(bonus_expected_bp),
            "unit_expected_bp": unit_expected_bp,
            "unit_expected": format_bp(unit_expected_bp),
            "tickets": ticket_views,
            "tiers": tier_views,
            "exchange_label": exchange_label,
            "exchange_unit": exchange_unit,
            "exchange_end": sp.get("exchange_end"),
            "exchanges": exchange_views,
        })

    return shop_views, synthesized


def _evaluate_shop_products(
    conn: sqlite3.Connection,
    *,
    category: str = "fc",
    q: str | None = None,
    catalog_path: Path | None = None,
    prob_path: Path | None = None,
) -> tuple[dict[str, Any], list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]]]:
    """Load catalog/probabilities and compute per-product distribution rows paired with component PMFs."""
    if category not in SHOP_CATEGORIES:
        raise ValueError(f"category must be one of {SHOP_CATEGORIES}")

    sources = _load_shop_sources(catalog_path=catalog_path, prob_path=prob_path)
    if sources["status"] == "awaiting_sync":
        return {
            "status": "awaiting_sync",
            "updated_at": sources["updated_at"],
            "prob_updated_at": sources["prob_updated_at"],
            "prob_url": sources["prob_url"],
            "has_special": False,
            "note": sources["note"],
        }, []

    raw_products = sources["raw_products"]
    updated_at = sources["updated_at"]
    prob_updated_at = sources["prob_updated_at"]
    prob_url = sources["prob_url"]
    has_special = sources["has_special"]
    lookup_spec = sources["lookup_spec"]
    event_currencies = _currency_values(conn, sources)
    pmf_cache: dict[str, tuple[list[tuple[float, float]], str, tuple[tuple[str, int, str | None], ...]]] = {}
    search_q = q.strip().lower() if q and q.strip() else None
    evaluated: list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]] = []

    for prod in raw_products:
        if prod.get("category") != category:
            continue
        name = str(prod.get("name") or "")
        if search_q and search_q not in name.lower():
            continue
        price = int(prod.get("price") or 0)
        currency = str(prod.get("currency") or ("MP" if category == "mileage" else "FC"))
        limit_text = prod.get("limit")

        comp_pmfs: list[tuple[list[tuple[float, float]], int]] = []
        comp_views: list[dict[str, Any]] = []
        prod_manual_currencies: dict[str, tuple[int, str | None]] = {}
        for comp in prod.get("components") or []:
            qty = max(1, int(comp.get("qty") or 1))
            comp_name = comp.get("name") or comp.get("item_id") or "구성품"
            sub_items: list[str] | None = None
            comp_manual_tags: tuple[tuple[str, int, str | None], ...] = ()
            if "bp" in comp:
                pmf, comp_status = [(float(comp["bp"]), 1.0)], "exact"
                comp_kind = "bp"
            else:
                key, spec = lookup_spec(comp.get("item_id"), comp.get("name"))
                if spec is None:
                    pmf, comp_status = [(0.0, 1.0)], "prob_needed"
                    comp_kind = "unresolved"
                else:
                    comp_kind = str(spec.get("type") or "unresolved")
                    sub_items = list(spec.get("sub_items") or []) or None
                    pmf, comp_status, comp_manual_tags = _resolve_spec_pmf(
                        conn, spec, lookup_spec, pmf_cache, set(), key, event_currencies
                    )
            for tk, t_bp, t_note in comp_manual_tags:
                prod_manual_currencies[tk] = (t_bp, t_note)
            comp_pmfs.append((pmf, qty))
            unit_ev = round(sum(v * p for v, p in pmf))
            manual_list = _format_manual_currencies(comp_manual_tags)
            comp_views.append({
                "item_id": comp.get("item_id"),
                "name": comp_name,
                "qty": qty,
                "kind": comp_kind,
                "drillable": comp_kind in _DRILLABLE_KINDS,
                "status": comp_status,
                "unit_expected_bp": unit_ev,
                "total_expected_bp": unit_ev * qty,
                "unit_expected": format_bp(unit_ev),
                "total_expected": format_bp(unit_ev * qty),
                **({"image": comp["image"]} if comp.get("image") else {}),
                **({"sub_items": sub_items} if sub_items else {}),
                **({"manual_currencies": manual_list} if manual_list else {}),
            })

        unresolved_count = sum(1 for cv in comp_views if cv["status"] in ("prob_needed", "no_price_data"))
        partial_comp_count = sum(1 for cv in comp_views if cv["status"] == "partial")
        has_exact_bp = any(cv["status"] in ("exact", "partial") and cv["total_expected_bp"] > 0 for cv in comp_views)
        if not comp_views:
            coverage = "pending_prob"
        elif unresolved_count:
            coverage = "partial" if has_exact_bp else "pending_prob"
        elif partial_comp_count:
            coverage = "partial"
        elif all(cv["status"] == "non_bp" for cv in comp_views):
            coverage = "non_bp"
        else:
            coverage = "exact"

        dist = evaluate_bundle_distribution(comp_pmfs, seed=crc32(str(prod.get("id") or name).encode()))
        exp_bp = round(dist["expected_bp"])
        med_bp = round(dist["median_bp"])
        t10_bp = round(dist["top10_bp"])
        b10_bp = round(dist["bottom10_bp"])
        div = price if price > 0 else 1
        r_type = risk_type(exp_bp, med_bp, b10_bp, t10_bp) if coverage in ("exact", "partial") else None
        row = {
            "id": prod.get("id"),
            "name": name,
            "category": category,
            "price": price,
            "currency": currency,
            "image": prod.get("image"),
            "url": prod.get("url"),
            "period": prod.get("period"),
            "limit": limit_text,
            "max_purchases": parse_purchase_limit(limit_text),
            "coverage": coverage,
            "risk": r_type,
            "risk_label": RISK_LABELS.get(r_type) if r_type else None,
            "floor_ratio": round(b10_bp / exp_bp, 2) if (exp_bp > 0 and coverage in ("exact", "partial")) else None,
            "unresolved_count": unresolved_count,
            "expected_bp": exp_bp,
            "median_bp": med_bp,
            "top10_bp": t10_bp,
            "bottom10_bp": b10_bp,
            "expected": format_bp(exp_bp),
            "median": format_bp(med_bp),
            "top10": format_bp(t10_bp),
            "bottom10": format_bp(b10_bp),
            "expected_eff": round(exp_bp / div, 1) if price > 0 else None,
            "score": _eff_score(round(exp_bp / div, 1) if price > 0 else None, currency),
            "median_eff": round(med_bp / div, 1) if price > 0 else None,
            "top10_eff": round(t10_bp / div, 1) if price > 0 else None,
            "bottom10_eff": round(b10_bp / div, 1) if price > 0 else None,
            "components": comp_views,
            **(
                {
                    "manual_currencies": [
                        {"name": tk, "bp": t_bp, "bp_text": format_bp(t_bp), **({"note": t_note} if t_note else {})}
                        for tk, (t_bp, t_note) in sorted(prod_manual_currencies.items())
                    ]
                }
                if prod_manual_currencies
                else {}
            ),
        }
        evaluated.append((row, comp_pmfs))

    special_shop_views: list[dict[str, Any]] = []
    if category == "special" and sources.get("special_shops"):
        special_shop_views, sp_products = _evaluate_special_shops(conn, sources, pmf_cache, event_currencies)
        for p_row, p_pmfs in sp_products:
            if search_q and search_q not in p_row["name"].lower():
                continue
            evaluated.append((p_row, p_pmfs))

    meta = {
        "status": "ok",
        "updated_at": updated_at,
        "prob_updated_at": prob_updated_at,
        "prob_url": prob_url,
        "has_special": has_special,
        **({"special_shops": special_shop_views} if category == "special" else {}),
    }
    return meta, evaluated


def query_shop_efficiency(
    conn: sqlite3.Connection,
    *,
    category: str = "fc",
    metric: str = "expected",
    per_currency: bool = True,
    q: str | None = None,
    catalog_path: Path | None = None,
    prob_path: Path | None = None,
) -> dict[str, Any]:
    """Evaluate shop products sorted descending by expected / median / top 10% / bottom 10% BP."""
    if category not in SHOP_CATEGORIES:
        raise ValueError(f"category must be one of {SHOP_CATEGORIES}")
    if metric not in SHOP_METRICS:
        raise ValueError(f"metric must be one of {SHOP_METRICS}")

    meta, evaluated = _evaluate_shop_products(
        conn,
        category=category,
        q=q,
        catalog_path=catalog_path,
        prob_path=prob_path,
    )
    if meta["status"] == "awaiting_sync":
        return {
            "category": category,
            "metric": metric,
            "per_currency": per_currency,
            "status": "awaiting_sync",
            "updated_at": meta["updated_at"],
            **({"prob_updated_at": meta["prob_updated_at"]} if meta["prob_updated_at"] is not None else {}),
            "prob_url": meta["prob_url"],
            "has_special": False,
            "note": meta["note"],
            "products": [],
        }

    rows = [row for row, _ in evaluated]
    sort_key = f"{metric}_eff" if per_currency else f"{metric}_bp"

    def _sort_row(r: dict[str, Any]) -> tuple[Any, ...]:
        cov = r["coverage"]
        tier = 0 if cov in ("exact", "partial") else (1 if cov == "pending_prob" else 2)
        if tier == 0:
            return (tier, -(r.get(sort_key) or 0), 0 if cov == "exact" else 1, -r["expected_bp"], r["name"])
        return (tier, -r["price"], r["name"])

    rows.sort(key=_sort_row)
    search_q = q.strip().lower() if q and q.strip() else None
    note = None
    if not rows and category == "special":
        note = "웹상점에는 FC·마일리지 상품만 게시됩니다. 인게임 스페셜 상점 상품은 data/shop_probabilities.json에 추가할 수 있어요."
    elif not rows and search_q:
        note = f"'{q.strip()}'에 해당하는 상품이 없어요."

    return {
        "category": category,
        "metric": metric,
        "per_currency": per_currency,
        "status": "ok",
        "updated_at": meta["updated_at"],
        "prob_updated_at": meta["prob_updated_at"],
        "prob_url": meta["prob_url"],
        "has_special": meta["has_special"],
        "total": len(rows),
        "exact_count": sum(1 for r in rows if r["coverage"] == "exact"),
        "partial_count": sum(1 for r in rows if r["coverage"] == "partial"),
        "pending_count": sum(1 for r in rows if r["coverage"] == "pending_prob"),
        "non_bp_count": sum(1 for r in rows if r["coverage"] == "non_bp"),
        **({"special_shops": meta.get("special_shops") or []} if category == "special" else {}),
        **({"note": note} if note else {}),
        "products": rows,
    }


def _score_product(row: dict[str, Any], style: str) -> float:
    if style == "stable":
        return float(row["bottom10_bp"]) + 0.15 * float(row["median_bp"])
    if style == "gamble":
        return float(row["top10_bp"]) + 0.10 * float(row["expected_bp"])
    return float(row["expected_bp"])


def _solve_bounded_knapsack(
    candidates: list[dict[str, Any]],
    budget: int,
    style: str,
) -> dict[int, int]:
    """Return `{candidate_index: qty}` maximizing style score without exceeding budget or caps."""
    if budget <= 0 or not candidates:
        return {}

    counts: dict[int, int] = {}
    items: list[dict[str, Any]] = []
    for idx, row in enumerate(candidates):
        price = int(row["price"])
        if price <= 0 or price > budget:
            continue
        cap = budget // price
        if row.get("max_purchases") is not None:
            cap = min(cap, int(row["max_purchases"]))
        if cap <= 0:
            continue
        items.append({
            "idx": idx,
            "price": price,
            "cap": cap,
            "unlimited": row.get("max_purchases") is None,
            "score": _score_product(row, style),
            "eff": float(row.get("expected_eff") or 0),
        })
    if not items:
        return {}

    # If total cost of capped items covers the budget or everything fits, handle quickly
    rem_budget = budget
    step = math.gcd(*(it["price"] for it in items)) or 1
    all_capped_cost = sum(it["price"] * it["cap"] for it in items)
    if all(not it["unlimited"] for it in items) and all_capped_cost <= rem_budget:
        return {it["idx"]: it["cap"] for it in items}

    # For very large budgets with unlimited items, bulk-allocate best score/price item leaving a DP window
    unlimited_items = [it for it in items if it["unlimited"]]
    if rem_budget // step > _MAX_KNAPSACK_CELLS and unlimited_items:
        best_ul = max(unlimited_items, key=lambda it: (it["score"] / it["price"], it["eff"], -it["price"]))
        max_price = max(it["price"] for it in items)
        limited_spend = sum(it["price"] * it["cap"] for it in items if not it["unlimited"])
        window = min(rem_budget, max(max_price * 4, limited_spend + max_price * 2))
        excess = rem_budget - window
        if excess >= best_ul["price"]:
            bulk_qty = excess // best_ul["price"]
            counts[best_ul["idx"]] = counts.get(best_ul["idx"], 0) + bulk_qty
            rem_budget -= bulk_qty * best_ul["price"]

    # Binary-split 0/1 knapsack DP
    eff_step = step if (rem_budget // step) <= _MAX_KNAPSACK_CELLS else max(step, math.ceil(rem_budget / 4000))
    W = rem_budget // eff_step
    bundles: list[tuple[int, int, int, float]] = []  # (idx, qty, weight_units, bundle_score)
    for it in items:
        avail = min(it["cap"], rem_budget // it["price"])
        if it["idx"] in counts:
            avail = min(avail, max(0, it["cap"] - counts[it["idx"]]))
        k = 1
        while avail > 0:
            take = min(k, avail)
            w_units = math.ceil((it["price"] * take) / eff_step)
            if w_units <= W:
                bundles.append((it["idx"], take, w_units, it["score"] * take))
            avail -= take
            k <<= 1

    dp = [-1.0] * (W + 1)
    dp[0] = 0.0
    used: list[bytearray] = []
    for _, _, w_units, b_score in bundles:
        row_used = bytearray(W + 1)
        for w in range(W, w_units - 1, -1):
            prev = dp[w - w_units]
            if prev < 0:
                continue
            cand = prev + b_score
            if cand > dp[w] + 1e-9:
                dp[w] = cand
                row_used[w] = 1
        used.append(row_used)

    best_w = 0
    best_score = dp[0]
    for w in range(1, W + 1):
        if dp[w] > best_score + 1e-9:
            best_score = dp[w]
            best_w = w

    cur_w = best_w
    for b_i in range(len(bundles) - 1, -1, -1):
        if used[b_i][cur_w]:
            idx, qty, w_units, _ = bundles[b_i]
            counts[idx] = counts.get(idx, 0) + qty
            cur_w -= w_units

    # Exact leftover check & greedy top-up if coarsened eff_step left enough budget
    if eff_step > step:
        spent = sum(candidates[idx]["price"] * qty for idx, qty in counts.items())
        left = budget - spent
        ranked = sorted(items, key=lambda it: (it["score"] / it["price"], it["eff"], -it["price"]), reverse=True)
        for it in ranked:
            while left >= it["price"] and counts.get(it["idx"], 0) < it["cap"]:
                counts[it["idx"]] = counts.get(it["idx"], 0) + 1
                left -= it["price"]

    return {idx: qty for idx, qty in counts.items() if qty > 0}


def _evaluate_bundle_selection(
    candidates: list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]],
    counts: dict[int, int],
    *,
    budget: int,
    currency: str,
) -> dict[str, Any]:
    total_cost = 0
    combined_pmfs: list[tuple[list[tuple[float, float]], int]] = []
    picks: list[dict[str, Any]] = []

    ordered = sorted(
        counts.items(),
        key=lambda kv: (-candidates[kv[0]][0]["price"] * kv[1], -candidates[kv[0]][0]["expected_bp"], candidates[kv[0]][0]["name"]),
    )
    for idx, qty in ordered:
        row, comp_pmfs = candidates[idx]
        line_cost = int(row["price"]) * qty
        total_cost += line_cost
        for pmf, c_qty in comp_pmfs:
            combined_pmfs.append((pmf, c_qty * qty))
        line_exp = int(row["expected_bp"]) * qty
        picks.append({
            "id": row["id"],
            "name": row["name"],
            "qty": qty,
            "unit_price": int(row["price"]),
            "total_price": line_cost,
            "currency": row["currency"],
            "limit": row["limit"],
            "max_purchases": row["max_purchases"],
            "risk": row["risk"],
            "risk_label": row["risk_label"],
            "coverage": row["coverage"],
            "unit_expected_bp": int(row["expected_bp"]),
            "total_expected_bp": line_exp,
            "total_expected": format_bp(line_exp),
            "expected_eff": row["expected_eff"],
            "score": row["score"],
        })

    dist = evaluate_bundle_distribution(combined_pmfs, seed=42) if combined_pmfs else {
        "expected_bp": 0.0,
        "median_bp": 0.0,
        "top10_bp": 0.0,
        "bottom10_bp": 0.0,
    }
    exp_bp = round(dist["expected_bp"])
    med_bp = round(dist["median_bp"])
    t10_bp = round(dist["top10_bp"])
    b10_bp = round(dist["bottom10_bp"])
    div = total_cost if total_cost > 0 else 1
    r_type = risk_type(exp_bp, med_bp, b10_bp, t10_bp) if exp_bp > 0 else None

    return {
        "total_cost": total_cost,
        "leftover": budget - total_cost,
        "currency": currency,
        "risk": r_type,
        "risk_label": RISK_LABELS.get(r_type) if r_type else None,
        "expected_bp": exp_bp,
        "median_bp": med_bp,
        "top10_bp": t10_bp,
        "bottom10_bp": b10_bp,
        "expected": format_bp(exp_bp),
        "median": format_bp(med_bp),
        "top10": format_bp(t10_bp),
        "bottom10": format_bp(b10_bp),
        "expected_eff": round(exp_bp / div, 1) if total_cost > 0 else 0.0,
        "score": _eff_score(round(exp_bp / div, 1) if total_cost > 0 else 0.0, currency),
        "median_eff": round(med_bp / div, 1) if total_cost > 0 else 0.0,
        "top10_eff": round(t10_bp / div, 1) if total_cost > 0 else 0.0,
        "bottom10_eff": round(b10_bp / div, 1) if total_cost > 0 else 0.0,
        "picks": picks,
    }


def _select_candidates(
    all_calculable: list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]],
    *,
    budget: int,
    style: str,
) -> tuple[list[tuple[dict[str, Any], list[tuple[list[tuple[float, float]], int]]]], bool]:
    best_eff = max((float(row.get("expected_eff") or 0) for row, _ in all_calculable), default=0.0)
    main_cands = [
        item for item in all_calculable
        if float(item[0].get("expected_eff") or 0) >= best_eff * 0.1 and int(item[0]["price"]) <= budget
    ]
    if main_cands:
        pool = main_cands
        used_fallback = False
    else:
        pool = [item for item in all_calculable if int(item[0]["price"]) <= budget]
        used_fallback = bool(pool)
    if style == "stable":
        non_gamble = [item for item in pool if item[0].get("risk") != "gamble"]
        if non_gamble:
            pool = non_gamble
    return pool, used_fallback


def recommend_shop_packages(
    conn: sqlite3.Connection,
    budget: int,
    *,
    category: str = "fc",
    style: str = "expected",
    catalog_path: Path | None = None,
    prob_path: Path | None = None,
) -> dict[str, Any]:
    """Recommend an optimal purchase combination for a given FC/MP budget respecting purchase limits and style."""
    if category not in SHOP_CATEGORIES:
        raise ValueError(f"category must be one of {SHOP_CATEGORIES}")
    if style not in SHOP_RECOMMEND_STYLES:
        raise ValueError(f"style must be one of {SHOP_RECOMMEND_STYLES}")
    budget_i = int(budget)
    if budget_i < 1:
        raise ValueError("budget must be >= 1")

    currency = "MP" if category == "mileage" else "FC"
    meta, evaluated = _evaluate_shop_products(
        conn,
        category=category,
        catalog_path=catalog_path,
        prob_path=prob_path,
    )
    all_calculable = [
        (row, comp_pmfs)
        for row, comp_pmfs in evaluated
        if row["coverage"] in ("exact", "partial")
        and int(row["price"]) > 0
        and int(row["expected_bp"]) > 0
        and str(row.get("currency") or currency).strip().upper() == currency
    ]
    base_res = {
        "category": category,
        "budget": budget_i,
        "currency": currency,
        "style": style,
        "style_label": STYLE_LABELS[style],
        "updated_at": meta["updated_at"],
        "prob_updated_at": meta["prob_updated_at"],
        "has_special": meta["has_special"],
    }
    if not all_calculable:
        return {
            **base_res,
            "status": meta["status"],
            "total_cost": 0,
            "leftover": budget_i,
            "risk": None,
            "risk_label": None,
            "expected_bp": 0,
            "median_bp": 0,
            "top10_bp": 0,
            "bottom10_bp": 0,
            "expected": format_bp(0),
            "median": format_bp(0),
            "top10": format_bp(0),
            "bottom10": format_bp(0),
            "expected_eff": 0.0,
            "median_eff": 0.0,
            "top10_eff": 0.0,
            "bottom10_eff": 0.0,
            "picks": [],
            "alternatives": [],
            "note": meta.get("note") or "확률과 시세가 확인된 계산 가능 상품이 아직 없어요.",
        }

    def _run_style(st: str) -> tuple[dict[str, int], dict[str, Any], bool]:
        pool, used_fallback = _select_candidates(all_calculable, budget=budget_i, style=st)
        if not pool:
            return {}, _evaluate_bundle_selection([], {}, budget=budget_i, currency=currency), used_fallback
        counts = _solve_bounded_knapsack([row for row, _ in pool], budget_i, st)
        sig_map = {str(pool[idx][0]["id"] or pool[idx][0]["name"]): qty for idx, qty in counts.items()}
        bundle = _evaluate_bundle_selection(pool, counts, budget=budget_i, currency=currency)
        return sig_map, bundle, used_fallback

    primary_sig, primary_bundle, used_fallback = _run_style(style)
    note: str | None = None
    if not primary_bundle["picks"]:
        best_eff = max(float(row.get("expected_eff") or 0) for row, _ in all_calculable)
        min_main = min(
            (int(row["price"]) for row, _ in all_calculable if float(row.get("expected_eff") or 0) >= best_eff * 0.1),
            default=min(int(row["price"]) for row, _ in all_calculable),
        )
        note = f"현재 예산({budget_i:,} {currency})으로 살 수 있는 상품이 없어요. 주력 효율 상품은 최소 {min_main:,} {currency}부터예요."
    elif used_fallback:
        best_eff = max(float(row.get("expected_eff") or 0) for row, _ in all_calculable)
        min_main = min(
            (int(row["price"]) for row, _ in all_calculable if float(row.get("expected_eff") or 0) >= best_eff * 0.1),
            default=min(int(row["price"]) for row, _ in all_calculable),
        )
        note = f"주력 효율 상품(최소 {min_main:,} {currency})보다 예산이 작아 소액 상품으로 조합했어요."

    alternatives: list[dict[str, Any]] = []
    if primary_bundle["picks"]:
        for alt_style in SHOP_RECOMMEND_STYLES:
            if alt_style == style:
                continue
            alt_sig, alt_bundle, _ = _run_style(alt_style)
            if not alt_bundle["picks"] or alt_sig == primary_sig:
                continue
            alternatives.append({
                "style": alt_style,
                "style_label": STYLE_LABELS[alt_style],
                "total_cost": alt_bundle["total_cost"],
                "leftover": alt_bundle["leftover"],
                "risk": alt_bundle["risk"],
                "risk_label": alt_bundle["risk_label"],
                "expected_bp": alt_bundle["expected_bp"],
                "expected": alt_bundle["expected"],
                "expected_eff": alt_bundle["expected_eff"],
                "score": alt_bundle["score"],
                "bottom10_bp": alt_bundle["bottom10_bp"],
                "bottom10": alt_bundle["bottom10"],
                "top10_bp": alt_bundle["top10_bp"],
                "top10": alt_bundle["top10"],
                "picks_summary": ", ".join(f"{pk['name']} ×{pk['qty']}" for pk in alt_bundle["picks"]),
            })

    return {
        **base_res,
        "status": "ok",
        **primary_bundle,
        "alternatives": alternatives,
        **({"note": note} if note else {}),
    }


def _load_meta_season_imgs(conn: sqlite3.Connection) -> dict[int, str]:
    if not _has_table(conn, "meta_season"):
        return {}
    try:
        rows = conn.execute(
            "SELECT season_id, season_img FROM meta_season WHERE season_img IS NOT NULL AND season_img != ''"
        ).fetchall()
    except sqlite3.OperationalError:
        return {}
    return {int(sid): str(img) for sid, img in rows if sid is not None and img}


def _register_season_img(
    season_imgs: dict[str, str],
    meta_imgs: dict[int, str],
    season_id: Any,
    season_code: str,
) -> None:
    if not season_code or season_code in season_imgs:
        return
    sid_img = meta_imgs.get(int(season_id)) if season_id is not None else None
    season_imgs[season_code] = sid_img or _SEASON_IMG_FALLBACK.format(code=season_code.lower())


def _resolve_card_pack_detail(
    conn: sqlite3.Connection,
    spec: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, str], list[dict[str, Any]], dict[str, Any]]:
    kind = spec.get("type")
    meta_imgs = _load_meta_season_imgs(conn)
    season_imgs: dict[str, str] = {}
    raw_entries: list[tuple[dict[str, Any], float]] = []
    ovr_min = spec.get("ovr_min")
    spec_qty = max(1, int(spec.get("qty") or 1)) if kind == "rank_pack" else 1
    rank_count: int | None = None
    equal_prob = False

    if kind == "rank_pack":
        probs: list[float] = []
        if isinstance(spec.get("rank_runs"), list):
            for run in spec["rank_runs"]:
                if isinstance(run, (list, tuple)) and len(run) == 2:
                    cnt, pr = int(run[0]), float(run[1])
                    if cnt > 0:
                        probs.extend([pr] * cnt)
        elif isinstance(spec.get("rank_probs"), list):
            probs = [float(p) for p in spec["rank_probs"]]
        n = len(probs)
        rank_count = n
        if n > 0 and sum(p for p in probs if p > 0) > 0:
            seen_seasons: set[str] = set()
            seasons: list[str] = []
            for raw in spec.get("seasons") or []:
                norm = normalize_season_code(str(raw))
                if norm and norm not in seen_seasons:
                    seen_seasons.add(norm)
                    seasons.append(norm)
            grades = sorted({int(g) for g in (spec.get("grades") or [1])}) or [1]
            where = ["p.price IS NOT NULL", "p.price > 0"]
            params: list[Any] = []
            if _has_limited_player_table(conn):
                where.append("c.pid NOT IN (SELECT pid FROM limited_player)")
            if seasons:
                where.append(f"c.season_code IN ({','.join('?' * len(seasons))})")
                params.extend(seasons)
            if grades:
                where.append(f"p.grade IN ({','.join('?' * len(grades))})")
                params.extend(grades)
            if ovr_min is not None:
                where.append("c.ovr IS NOT NULL AND c.ovr >= ?")
                params.append(int(ovr_min))
            try:
                rows = conn.execute(
                    f"SELECT c.spid, c.pid, c.season_id, c.season_code, c.name, c.main_position, c.ovr, p.grade, p.price"
                    f" FROM card c JOIN card_price_latest p ON p.spid = c.spid"
                    f" WHERE {' AND '.join(where)} ORDER BY p.price DESC LIMIT ?",
                    [*params, n],
                ).fetchall()
            except sqlite3.OperationalError:
                rows = []
            if rows and not (n > 5 and len(rows) < n * 0.5):
                tail_extra = sum(p for p in probs[len(rows):] if p > 0) if len(rows) < n else 0.0
                for i, (spid, pid, sid, sc_raw, nm, pos, ovr, gr, pr) in enumerate(rows):
                    sc = normalize_season_code(str(sc_raw or ""))
                    _register_season_img(season_imgs, meta_imgs, sid, sc)
                    raw_p = max(0.0, float(probs[i]))
                    if i == len(rows) - 1:
                        raw_p += tail_extra
                    raw_entries.append((
                        {
                            "r": i + 1,
                            "spid": int(spid),
                            "pid": int(pid),
                            "sc": sc,
                            "name": str(nm),
                            "pos": str(pos or ""),
                            "ovr": int(ovr) if ovr is not None else None,
                            "g": int(gr),
                            "bp": round(float(pr)),
                        },
                        raw_p,
                    ))

    elif kind == "player_pack":
        seen_seasons = set()
        seasons = []
        for raw in spec.get("seasons") or []:
            norm = normalize_season_code(str(raw))
            if norm and norm not in seen_seasons:
                seen_seasons.add(norm)
                seasons.append(norm)
        top_n = spec.get("top_price_n")
        grades_spec = spec.get("grades")
        if isinstance(grades_spec, dict):
            grade_weights = {int(k): float(v) for k, v in grades_spec.items() if float(v) > 0}
        elif isinstance(grades_spec, list) and grades_spec:
            w = 1.0 / len(grades_spec)
            grade_weights = {int(g): w for g in grades_spec}
        else:
            grade_weights = {1: 1.0}
        where = ["p.price IS NOT NULL", "p.price > 0"]
        params = []
        if _has_limited_player_table(conn):
            where.append("c.pid NOT IN (SELECT pid FROM limited_player)")
        if seasons:
            where.append(f"c.season_code IN ({','.join('?' * len(seasons))})")
            params.extend(seasons)
        if ovr_min is not None:
            where.append("c.ovr IS NOT NULL AND c.ovr >= ?")
            params.append(int(ovr_min))
        try:
            for grade, gw in grade_weights.items():
                rows = conn.execute(
                    f"SELECT c.spid, c.pid, c.season_id, c.season_code, c.name, c.main_position, c.ovr, p.grade, p.price"
                    f" FROM card c JOIN card_price_latest p ON p.spid = c.spid AND p.grade = ?"
                    f" WHERE {' AND '.join(where)} ORDER BY p.price DESC",
                    [grade, *params],
                ).fetchall()
                if top_n is not None:
                    rows = rows[: max(1, int(top_n))]
                if not rows:
                    continue
                p_each = gw / len(rows)
                for spid, pid, sid, sc_raw, nm, pos, ovr, gr, pr in rows:
                    sc = normalize_season_code(str(sc_raw or ""))
                    _register_season_img(season_imgs, meta_imgs, sid, sc)
                    raw_entries.append((
                        {
                            "r": 0,
                            "spid": int(spid),
                            "pid": int(pid),
                            "sc": sc,
                            "name": str(nm),
                            "pos": str(pos or ""),
                            "ovr": int(ovr) if ovr is not None else None,
                            "g": int(gr),
                            "bp": round(float(pr)),
                        },
                        p_each,
                    ))
        except sqlite3.OperationalError:
            raw_entries = []
        raw_entries.sort(key=lambda item: (-item[0]["bp"], -item[1], item[0]["name"]))
        equal_prob = len(grade_weights) == 1

    elif kind == "player_table":
        entries = list(spec.get("entries") or [])
        grades_spec = spec.get("grades")
        default_grade = spec.get("grade")
        if isinstance(grades_spec, dict) and grades_spec:
            grade_weights = {int(k): float(v) for k, v in grades_spec.items() if float(v) > 0}
        else:
            grade_weights = None
        seasons = sorted({normalize_season_code(str(e.get("season") or "")) for e in entries if e.get("season")})
        names = sorted({str(e.get("name") or "").strip() for e in entries if str(e.get("name") or "").strip()})
        by_nsg: dict[tuple[str, str, int], tuple[Any, ...]] = {}
        by_ng: dict[tuple[str, int], tuple[Any, ...]] = {}
        if names:
            try:
                for i in range(0, len(names), 400):
                    chunk = names[i : i + 400]
                    marks = ",".join("?" * len(chunk))
                    params = [*chunk]
                    where = [f"c.name IN ({marks})", "p.price IS NOT NULL", "p.price > 0"]
                    if seasons:
                        where.append(f"c.season_code IN ({','.join('?' * len(seasons))})")
                        params.extend(seasons)
                    rows = conn.execute(
                        f"SELECT c.spid, c.pid, c.season_id, c.season_code, c.name, c.main_position, c.ovr, p.grade, p.price"
                        f" FROM card c JOIN card_price_latest p ON p.spid = c.spid"
                        f" WHERE {' AND '.join(where)}",
                        params,
                    ).fetchall()
                    for row in rows:
                        nm = str(row[4]).strip()
                        sc = normalize_season_code(str(row[3] or ""))
                        gr = int(row[7])
                        pr = float(row[8])
                        k1 = (nm, sc, gr)
                        if k1 not in by_nsg or pr > float(by_nsg[k1][8]):
                            by_nsg[k1] = row
                        k2 = (nm, gr)
                        if k2 not in by_ng or pr > float(by_ng[k2][8]):
                            by_ng[k2] = row
            except sqlite3.OperationalError:
                by_nsg = {}
                by_ng = {}

        total_prob = 0.0
        matched_prob = 0.0
        temp_entries: list[tuple[dict[str, Any], float]] = []
        for e in entries:
            prob = float(e.get("prob") or 0)
            nm = str(e.get("name") or "").strip()
            if prob <= 0 or not nm:
                continue
            total_prob += prob
            sc = normalize_season_code(str(e.get("season") or "")) if e.get("season") else ""
            fixed_g = e.get("grade") or default_grade
            if fixed_g is not None:
                g = int(fixed_g)
                row = (by_nsg.get((nm, sc, g)) if sc else by_ng.get((nm, g))) or by_ng.get((nm, g))
                if row is not None:
                    matched_prob += prob
                    rsc = normalize_season_code(str(row[3] or ""))
                    _register_season_img(season_imgs, meta_imgs, row[2], rsc)
                    temp_entries.append((
                        {
                            "r": 0,
                            "spid": int(row[0]),
                            "pid": int(row[1]),
                            "sc": rsc,
                            "name": str(row[4]),
                            "pos": str(row[5] or ""),
                            "ovr": int(row[6]) if row[6] is not None else None,
                            "g": int(row[7]),
                            "bp": round(float(row[8])),
                        },
                        prob,
                    ))
            elif grade_weights:
                gw_sum = 0.0
                hits: list[tuple[tuple[Any, ...], float]] = []
                for g, gw in grade_weights.items():
                    row = (by_nsg.get((nm, sc, g)) if sc else by_ng.get((nm, g))) or by_ng.get((nm, g))
                    if row is not None:
                        gw_sum += gw
                        hits.append((row, prob * gw))
                if gw_sum > 0:
                    matched_prob += prob * min(1.0, gw_sum)
                    for row, w in hits:
                        rsc = normalize_season_code(str(row[3] or ""))
                        _register_season_img(season_imgs, meta_imgs, row[2], rsc)
                        temp_entries.append((
                            {
                                "r": 0,
                                "spid": int(row[0]),
                                "pid": int(row[1]),
                                "sc": rsc,
                                "name": str(row[4]),
                                "pos": str(row[5] or ""),
                                "ovr": int(row[6]) if row[6] is not None else None,
                                "g": int(row[7]),
                                "bp": round(float(row[8])),
                            },
                            w / gw_sum,
                        ))
            else:
                row = (by_nsg.get((nm, sc, 1)) if sc else by_ng.get((nm, 1))) or by_ng.get((nm, 1))
                if row is not None:
                    matched_prob += prob
                    rsc = normalize_season_code(str(row[3] or ""))
                    _register_season_img(season_imgs, meta_imgs, row[2], rsc)
                    temp_entries.append((
                        {
                            "r": 0,
                            "spid": int(row[0]),
                            "pid": int(row[1]),
                            "sc": rsc,
                            "name": str(row[4]),
                            "pos": str(row[5] or ""),
                            "ovr": int(row[6]) if row[6] is not None else None,
                            "g": int(row[7]),
                            "bp": round(float(row[8])),
                        },
                        prob,
                    ))
        if total_prob > 0 and temp_entries and matched_prob >= total_prob * 0.5:
            raw_entries = sorted(temp_entries, key=lambda item: (-item[0]["bp"], -item[1], item[0]["name"]))

    total_p = sum(p for _, p in raw_entries if p > 0)
    players: list[dict[str, Any]] = []
    if total_p > 0:
        from ..chatbot.tools import GRADE_OVR  # 순환 import라 여기서

        salaries = dict(conn.execute(
            "SELECT spid, salary FROM card WHERE spid IN (SELECT value FROM json_each(?))",
            [json.dumps([rec["spid"] for rec, _ in raw_entries])],
        ))
        for idx, (rec, raw_p) in enumerate(raw_entries, start=1):
            p_norm = (raw_p / total_p) if raw_p > 0 else 0.0
            players.append({
                **rec,
                "r": idx if rec["r"] == 0 else rec["r"],
                "p": p_norm,
                # 개봉 화면의 카드 앞면: 강화까지 더한 OVR과 급여
                "fovr": rec["ovr"] + GRADE_OVR[rec["g"]] if rec["ovr"] is not None else None,
                "sal": salaries.get(rec["spid"]),
            })

    nonzero_p = [pl["p"] for pl in players if pl["p"] > 0]
    if len(nonzero_p) > 1 and (max(nonzero_p) - min(nonzero_p)) <= 1e-12:
        equal_prob = True

    meta = {
        "seasons": sorted({pl["sc"] for pl in players if pl["sc"]}),
        "grades": sorted({pl["g"] for pl in players}),
        "ovr_min": int(ovr_min) if ovr_min is not None else None,
        "rank_count": rank_count if rank_count is not None else len(players),
        "equal_prob": equal_prob,
        **({"spec_qty": spec_qty} if spec_qty > 1 else {}),
    }
    price_buckets = _build_price_buckets(players)
    return players, season_imgs, price_buckets, meta


def query_shop_item_detail(
    conn: sqlite3.Connection,
    *,
    item_id: str | None = None,
    item_name: str | None = None,
    catalog_path: Path | None = None,
    prob_path: Path | None = None,
) -> dict[str, Any] | None:
    """Return drill-down detail (player pool, price buckets, box/bp outcomes, bundle components) for one shop item."""
    sources = _load_shop_sources(catalog_path=catalog_path, prob_path=prob_path)
    lookup_spec = sources["lookup_spec"]
    event_currencies = _currency_values(conn, sources)
    key, spec = lookup_spec(item_id, item_name)
    if spec is None:
        return None

    pmf_cache: dict[str, tuple[list[tuple[float, float]], str, tuple[tuple[str, int, str | None], ...]]] = {}
    pmf, status, manual_tags = _resolve_spec_pmf(conn, spec, lookup_spec, pmf_cache, set(), key, event_currencies)
    dist = evaluate_bundle_distribution([(pmf, 1)], seed=crc32(key.encode()))
    exp_bp = round(dist["expected_bp"])
    med_bp = round(dist["median_bp"])
    t10_bp = round(dist["top10_bp"])
    b10_bp = round(dist["bottom10_bp"])
    r_type = risk_type(exp_bp, med_bp, b10_bp, t10_bp) if status in ("exact", "partial") else None

    kind = str(spec.get("type") or "unresolved")
    if kind in ("rank_pack", "player_pack", "player_table"):
        category_kind = "card_pack"
    elif kind in ("fixed_dist", "bp"):
        category_kind = "bp_pack"
    elif kind == "box":
        category_kind = "box"
    elif kind == "bundle":
        category_kind = "bundle"
    elif kind == "non_bp":
        category_kind = "non_bp"
    else:
        category_kind = "unresolved"

    display_name = str(item_name or spec.get("name") or item_id or "").strip()
    manual_list = _format_manual_currencies(manual_tags)
    sid, bare = str(item_id or "").strip(), strip_slot_prefix(display_name)
    pictured = [c for p in sources["raw_products"] for c in p.get("components") or [] if c.get("image")]
    image = (
        next((c["image"] for c in pictured if sid and str(c.get("item_id")) == sid), None)
        or next((c["image"] for c in pictured if strip_slot_prefix(str(c.get("name") or "")) == bare), None)
        or sources["pack_art"].get(bare)
    )
    res: dict[str, Any] = {
        "item_id": item_id.strip() if item_id and item_id.strip() else None,
        "name": display_name,
        "kind": kind,
        "category_kind": category_kind,
        "status": status,
        "expected_bp": exp_bp,
        "median_bp": med_bp,
        "top10_bp": t10_bp,
        "bottom10_bp": b10_bp,
        "expected": format_bp(exp_bp),
        "median": format_bp(med_bp),
        "top10": format_bp(t10_bp),
        "bottom10": format_bp(b10_bp),
        "risk": r_type,
        "risk_label": RISK_LABELS.get(r_type) if r_type else None,
        "simulatable": False,
        "prob_url": sources["prob_url"],
        "updated_at": sources["updated_at"],
        "prob_updated_at": sources["prob_updated_at"],
        **({"image": image} if image else {}),
        **({"manual_currencies": manual_list} if manual_list else {}),
    }

    if category_kind == "card_pack":
        players, season_imgs, price_buckets, meta = _resolve_card_pack_detail(conn, spec)
        res["players"] = players
        res["season_imgs"] = season_imgs
        res["price_buckets"] = price_buckets
        res["meta"] = meta
        res["simulatable"] = sum(1 for pl in players if pl["p"] > 0) >= 2

    elif category_kind == "bp_pack":
        outcomes: list[dict[str, Any]] = []
        if kind == "bp":
            amt = round(float(spec.get("amount") or 0))
            outcomes.append({
                "name": format_bp(amt),
                "bp": amt,
                "prob": 1.0,
                "qty": 1,
                "status": "exact",
                "kind": "bp",
                "drillable": False,
            })
        else:
            raw_o = [
                (float(o.get("bp") or 0), float(o.get("prob") or 0), o.get("name"))
                for o in spec.get("outcomes") or []
                if float(o.get("prob") or 0) > 0
            ]
            total_p = sum(p for _, p, _ in raw_o)
            if total_p > 0:
                for bp_v, p, o_name in raw_o:
                    amt = round(bp_v)
                    outcomes.append({
                        "name": str(o_name).strip() if o_name else format_bp(amt),
                        "bp": amt,
                        "prob": p / total_p,
                        "qty": 1,
                        "status": "exact",
                        "kind": "bp",
                        "drillable": False,
                    })
                outcomes.sort(key=lambda x: (-x["bp"], -x["prob"]))
        res["outcomes"] = outcomes
        res["simulatable"] = len(outcomes) >= 2

    elif category_kind == "box":
        raw_box: list[tuple[dict[str, Any], float]] = []
        for o in spec.get("outcomes") or []:
            sub_prob = float(o.get("prob") or 0)
            if sub_prob <= 0:
                continue
            qty_f = float(o.get("qty") if o.get("qty") is not None else 1)
            qty_clean = _clean_qty(qty_f)
            if o.get("non_bp"):
                hit = _lookup_event_currency(o.get("name") or o.get("item_name"), event_currencies)
                label = str(o.get("name") or o.get("item_name") or (hit[0] if hit else "비BP 아이템")).strip()
                if hit is not None:
                    _, bp_val, note = hit
                    raw_box.append((
                        {
                            "item_id": o.get("item_id"),
                            "name": label,
                            "qty": qty_clean,
                            "bp": round(bp_val * max(0.0, qty_f)),
                            "unit_bp": round(bp_val),
                            "status": "exact",
                            "kind": "event_currency",
                            "drillable": False,
                            **({"note": note} if note else {}),
                        },
                        sub_prob,
                    ))
                else:
                    raw_box.append((
                        {
                            "item_id": o.get("item_id"),
                            "name": label,
                            "qty": qty_clean,
                            "bp": 0,
                            "unit_bp": 0,
                            "status": "non_bp",
                            "kind": "non_bp",
                            "drillable": False,
                        },
                        sub_prob,
                    ))
            elif "bp_range" in o and isinstance(o["bp_range"], (list, tuple)) and len(o["bp_range"]) == 2:
                lo, hi = sorted((float(o["bp_range"][0]), float(o["bp_range"][1])))
                mid = (lo + hi) / 2.0
                label = str(o.get("name") or f"{format_bp(round(lo))}~{format_bp(round(hi))}").strip()
                raw_box.append((
                    {
                        "name": label,
                        "qty": qty_clean,
                        "bp": round(mid),
                        "unit_bp": round(mid),
                        "bp_range": [round(lo), round(hi)],
                        "status": "exact",
                        "kind": "bp_range",
                        "drillable": False,
                    },
                    sub_prob,
                ))
            elif "bp" in o:
                bp_v = round(float(o["bp"]))
                label = str(o.get("name") or format_bp(bp_v)).strip()
                raw_box.append((
                    {
                        "name": label,
                        "qty": qty_clean,
                        "bp": bp_v,
                        "unit_bp": bp_v,
                        "status": "exact",
                        "kind": "bp",
                        "drillable": False,
                    },
                    sub_prob,
                ))
            elif "item_id" in o or "item_name" in o:
                qty_i = max(1, int(qty_f))
                bonus_bp = float(o.get("bonus_bp") or 0)
                c_key, c_spec = lookup_spec(o.get("item_id"), o.get("item_name"))
                label = str(o.get("item_name") or (c_spec.get("name") if c_spec else "") or o.get("item_id") or "구성품").strip()
                if c_spec is None:
                    raw_box.append((
                        {
                            "item_id": o.get("item_id"),
                            "name": label,
                            "qty": qty_i,
                            "bp": round(bonus_bp),
                            "unit_bp": 0,
                            "status": "prob_needed",
                            "kind": "unresolved",
                            "drillable": False,
                        },
                        sub_prob,
                    ))
                else:
                    c_pmf, c_status, c_tags = _resolve_spec_pmf(
                        conn, c_spec, lookup_spec, pmf_cache, set(), c_key, event_currencies
                    )
                    c_kind = str(c_spec.get("type") or "unresolved")
                    unit_ev = round(sum(v * p for v, p in c_pmf))
                    tot_ev = round(unit_ev * qty_i + bonus_bp)
                    c_manual = _format_manual_currencies(c_tags)
                    raw_box.append((
                        {
                            "item_id": o.get("item_id"),
                            "name": label,
                            "qty": qty_i,
                            "bp": tot_ev,
                            "unit_bp": unit_ev,
                            **({"bonus_bp": round(bonus_bp)} if bonus_bp else {}),
                            "status": c_status,
                            "kind": c_kind,
                            "drillable": c_kind in _DRILLABLE_KINDS,
                            **({"manual_currencies": c_manual} if c_manual else {}),
                        },
                        sub_prob,
                    ))
        total_p = sum(p for _, p in raw_box)
        outcomes = [
            {**entry, "prob": (p / total_p) if total_p > 0 else 0.0}
            for entry, p in raw_box
        ]
        for o in outcomes:
            if image := sources.get("pack_art", {}).get(strip_slot_prefix(o["name"])):
                o["image"] = image
        outcomes.sort(key=lambda x: (-x["bp"], -x["prob"], x["name"]))
        res["outcomes"] = outcomes
        res["simulatable"] = len(outcomes) >= 2

    elif category_kind == "bundle":
        components: list[dict[str, Any]] = []
        for comp in spec.get("components") or []:
            qty_f = float(comp.get("qty") if comp.get("qty") is not None else 1)
            qty_clean = _clean_qty(qty_f)
            qty_i = max(1, int(qty_f))
            bonus_bp = float(comp.get("bonus_bp") or 0)
            if "bp" in comp:
                bp_v = round(float(comp["bp"]))
                components.append({
                    "name": str(comp.get("name") or format_bp(bp_v)).strip(),
                    "qty": qty_clean,
                    "prob": 1.0,
                    "unit_bp": bp_v,
                    "bp": bp_v * qty_i,
                    "status": "exact",
                    "kind": "bp",
                    "drillable": False,
                })
            elif "bp_range" in comp and isinstance(comp["bp_range"], (list, tuple)) and len(comp["bp_range"]) == 2:
                lo, hi = sorted((float(comp["bp_range"][0]), float(comp["bp_range"][1])))
                mid = round((lo + hi) / 2.0)
                components.append({
                    "name": str(comp.get("name") or f"{format_bp(round(lo))}~{format_bp(round(hi))}").strip(),
                    "qty": qty_clean,
                    "prob": 1.0,
                    "unit_bp": mid,
                    "bp": mid * qty_i,
                    "bp_range": [round(lo), round(hi)],
                    "status": "exact",
                    "kind": "bp_range",
                    "drillable": False,
                })
            elif comp.get("non_bp"):
                hit = _lookup_event_currency(comp.get("name") or comp.get("item_name"), event_currencies)
                label = str(comp.get("name") or comp.get("item_name") or (hit[0] if hit else "비BP 아이템")).strip()
                if hit is not None:
                    _, bp_val, note = hit
                    tot_bp = round(bp_val * max(0.0, qty_f))
                    components.append({
                        "item_id": comp.get("item_id"),
                        "name": label,
                        "qty": qty_clean,
                        "prob": 1.0,
                        "unit_bp": round(bp_val),
                        "bp": tot_bp,
                        "status": "exact",
                        "kind": "event_currency",
                        "drillable": False,
                        **({"note": note} if note else {}),
                    })
                else:
                    components.append({
                        "item_id": comp.get("item_id"),
                        "name": label,
                        "qty": qty_clean,
                        "prob": 1.0,
                        "unit_bp": 0,
                        "bp": 0,
                        "status": "non_bp",
                        "kind": "non_bp",
                        "drillable": False,
                    })
            else:
                c_key, c_spec = lookup_spec(comp.get("item_id"), comp.get("item_name"))
                label = str(comp.get("item_name") or (c_spec.get("name") if c_spec else "") or comp.get("item_id") or "구성품").strip()
                if c_spec is None:
                    components.append({
                        "item_id": comp.get("item_id"),
                        "name": label,
                        "qty": qty_i,
                        "prob": 1.0,
                        "unit_bp": 0,
                        "bp": round(bonus_bp * qty_i),
                        "status": "prob_needed",
                        "kind": "unresolved",
                        "drillable": False,
                    })
                else:
                    c_pmf, c_status, c_tags = _resolve_spec_pmf(
                        conn, c_spec, lookup_spec, pmf_cache, set(), c_key, event_currencies
                    )
                    c_kind = str(c_spec.get("type") or "unresolved")
                    unit_ev = round(sum(v * p for v, p in c_pmf))
                    tot_ev = round((unit_ev + bonus_bp) * qty_i)
                    c_manual = _format_manual_currencies(c_tags)
                    components.append({
                        "item_id": comp.get("item_id"),
                        "name": label,
                        "qty": qty_i,
                        "prob": 1.0,
                        "unit_bp": unit_ev,
                        "bp": tot_ev,
                        **({"bonus_bp": round(bonus_bp)} if bonus_bp else {}),
                        "status": c_status,
                        "kind": c_kind,
                        "drillable": c_kind in _DRILLABLE_KINDS,
                        **({"manual_currencies": c_manual} if c_manual else {}),
                    })
        res["components"] = components

    return res
