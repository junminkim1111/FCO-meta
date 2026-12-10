"""Shop efficiency distribution engine (expected BP, median, top 10%, bottom 10%)."""

from __future__ import annotations

import json
import random
import sqlite3
from pathlib import Path
from typing import Any

from ..crawler.shop import PROBABILITY_PAGE_URL, normalize_season_code, strip_slot_prefix
from ..market.money import format_bp

_DATA_DIR = Path(__file__).resolve().parents[2] / "data"
DEFAULT_SHOP_CATALOG = _DATA_DIR / "shop_products.json"
DEFAULT_SHOP_PROBABILITIES = _DATA_DIR / "shop_probabilities.json"
SHOP_CATEGORIES = ("fc", "mileage", "special")
SHOP_METRICS = ("expected", "median", "top10", "bottom10")
_MONTE_CARLO_SAMPLES = 10_000
_MAX_EXACT_PMF = 2500


def risk_type(expected: float, median: float, bottom10: float, top10: float) -> str | None:
    """평균 대비 분포 모양으로 상품 성격을 나눈다: stable(안정형) / balanced(균형형) / gamble(도박형).

    도박형: 중간값이 평균의 60% 미만 — 대부분은 평균보다 한참 덜 받고, 평균은 드문 대박이 끌어올린 값.
    안정형: p10~p90 폭이 평균의 30% 이하 — 누가 사도 결과가 거의 같다.
    """
    # ponytail: 기준 0.6·0.3은 현재 상품 13+4개 분포를 보고 정한 값. 상품이 늘어 애매한 게 많아지면 다시 본다
    if expected <= 0:
        return None
    if median / expected < 0.6:
        return "gamble"
    if (top10 - bottom10) / expected <= 0.3:
        return "stable"
    return "balanced"


def weighted_quantile(pmf: list[tuple[float, float]], q: float) -> float:
    """Return value at cumulative probability `q` in [0, 1] from `(value, prob)` pairs."""
    if not pmf:
        return 0.0
    ordered = sorted(pmf, key=lambda kv: kv[0])
    total_w = sum(w for _, w in ordered)
    if total_w <= 0:
        return ordered[0][0]
    target = max(0.0, min(1.0, q)) * total_w
    acc = 0.0
    for val, w in ordered:
        acc += w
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


def _sample_from_pmf(rng: random.Random, cdf: list[tuple[float, float]]) -> float:
    u = rng.random() * cdf[-1][1]
    lo, hi = 0, len(cdf) - 1
    while lo < hi:
        mid = (lo + hi) // 2
        if cdf[mid][1] < u:
            lo = mid + 1
        else:
            hi = mid
    return cdf[lo][0]


def _build_cdf(pmf: list[tuple[float, float]]) -> list[tuple[float, float]]:
    ordered = sorted(pmf, key=lambda kv: kv[0])
    cdf: list[tuple[float, float]] = []
    acc = 0.0
    for val, p in ordered:
        if p > 0:
            acc += p
            cdf.append((val, acc))
    return cdf or [(0.0, 1.0)]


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

    if len(prices) >= n:
        pairs = [(prices[i], probs[i]) for i in range(n) if probs[i] > 0]
    else:
        pairs = [(prices[min(len(prices) - 1, int(i * len(prices) / n))], probs[i]) for i in range(n) if probs[i] > 0]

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
        marks = ",".join("?" * len(names))
        params: list[Any] = [*names]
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
    if res is not None:
        return _normalize_pmf([(v + bonus_bp, p) for v, p in res])

    cdf = _build_cdf(sub_pmf)
    rng = random.Random(0)
    samples = [sum(_sample_from_pmf(rng, cdf) for _ in range(qty)) + bonus_bp for _ in range(500)]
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
    cache: dict[str, tuple[list[tuple[float, float]], str]],
    seen: set[str],
    cache_key: str,
) -> tuple[list[tuple[float, float]], str]:
    if cache_key in cache:
        return cache[cache_key]
    if cache_key in seen:
        return [(0.0, 1.0)], "prob_needed"
    seen.add(cache_key)
    kind = spec.get("type")

    if kind == "bp":
        res: tuple[list[tuple[float, float]], str] = ([(float(spec.get("amount") or 0), 1.0)], "exact")
    elif kind == "non_bp":
        res = ([(0.0, 1.0)], "non_bp")
    elif kind == "unresolved":
        res = ([(0.0, 1.0)], "prob_needed")
    elif kind == "fixed_dist":
        raw = [(float(o.get("bp") or 0), float(o.get("prob") or 0)) for o in spec.get("outcomes") or [] if float(o.get("prob") or 0) > 0]
        res = (_normalize_pmf(raw), "exact") if raw else ([(0.0, 1.0)], "prob_needed")
    elif kind == "rank_pack":
        pmf, ok = _resolve_rank_pack_pmf(conn, spec)
        res = (pmf, "exact" if ok else "no_price_data")
    elif kind == "player_pack":
        pmf, ok = _resolve_player_pack_pmf(conn, spec)
        res = (pmf, "exact" if ok else "no_price_data")
    elif kind == "player_table":
        pmf, ok = _resolve_player_table_pmf(conn, spec)
        res = (pmf, "exact" if ok else "no_price_data")
    elif kind == "bundle":
        comp_pmfs: list[tuple[list[tuple[float, float]], int]] = []
        statuses: list[str] = []
        for comp in spec.get("components") or []:
            qty = max(1, int(comp.get("qty") or 1))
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
                comp_pmfs.append(([(0.0, 1.0)], qty))
                statuses.append("non_bp")
            else:
                child_key, child_spec = lookup(comp.get("item_id"), comp.get("item_name"))
                if child_spec is None:
                    statuses.append("prob_needed")
                    if bonus_bp > 0:
                        comp_pmfs.append(([(bonus_bp, 1.0)], qty))
                else:
                    sub_pmf, sub_status = _resolve_spec_pmf(conn, child_spec, lookup, cache, seen, child_key)
                    statuses.append(sub_status)
                    if sub_status != "non_bp":
                        if bonus_bp != 0:
                            sub_pmf = [(v + bonus_bp, p) for v, p in sub_pmf]
                        comp_pmfs.append((sub_pmf, qty))
                    elif bonus_bp > 0:
                        comp_pmfs.append(([(bonus_bp, 1.0)], qty))

        if not statuses:
            res = ([(0.0, 1.0)], "prob_needed")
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
            combined = _combine_bundle_pmfs(comp_pmfs, seed=abs(hash(cache_key)) & 0xFFFFFFFF) if comp_pmfs else [(0.0, 1.0)]
            res = (combined, b_status)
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
                    sub_pmf, sub_status = _resolve_spec_pmf(conn, child_spec, lookup, cache, seen, child_key)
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
            res = ([(0.0, 1.0)], issue or "prob_needed")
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
            res = (norm_out, box_status)
    else:
        res = ([(0.0, 1.0)], "prob_needed")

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

    rng = random.Random(seed)
    cdfs = [_build_cdf(pmf) for pmf in random_pmfs]
    samples = sorted(const_sum + sum(_sample_from_pmf(rng, cdf) for cdf in cdfs) for _ in range(_MONTE_CARLO_SAMPLES))
    n = len(samples)
    return {
        "expected_bp": exact_expected,
        "median_bp": samples[int(round(0.50 * (n - 1)))],
        "top10_bp": samples[int(round(0.90 * (n - 1)))],
        "bottom10_bp": samples[int(round(0.10 * (n - 1)))],
    }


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

    path = catalog_path or DEFAULT_SHOP_CATALOG
    resolved_prob_path = prob_path if prob_path is not None else (DEFAULT_SHOP_PROBABILITIES if catalog_path is None else None)
    prob_data: dict[str, Any] | None = None
    if resolved_prob_path is not None and resolved_prob_path.exists():
        prob_data = json.loads(resolved_prob_path.read_text(encoding="utf-8"))

    if not path.exists() and not (prob_data and prob_data.get("products")):
        return {
            "category": category,
            "metric": metric,
            "per_currency": per_currency,
            "status": "awaiting_sync",
            "updated_at": None,
            "prob_url": PROBABILITY_PAGE_URL,
            "note": "넥슨 웹상점(shop.fconline.nexon.com) 상품·확률 데이터 동기화가 필요합니다.",
            "products": [],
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

    if not raw_products:
        return {
            "category": category,
            "metric": metric,
            "per_currency": per_currency,
            "status": "awaiting_sync",
            "updated_at": updated_at,
            "prob_updated_at": prob_updated_at,
            "prob_url": prob_url,
            "note": "등록된 상점 상품 데이터가 아직 없어요.",
            "products": [],
        }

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
        return f"missing:{sid or sname}", None

    pmf_cache: dict[str, tuple[list[tuple[float, float]], str]] = {}
    search_q = q.strip().lower() if q and q.strip() else None
    rows: list[dict[str, Any]] = []

    for prod in raw_products:
        if prod.get("category") != category:
            continue
        name = str(prod.get("name") or "")
        if search_q and search_q not in name.lower():
            continue
        price = int(prod.get("price") or 0)
        currency = str(prod.get("currency") or ("MP" if category == "mileage" else "FC"))

        comp_pmfs: list[tuple[list[tuple[float, float]], int]] = []
        comp_views: list[dict[str, Any]] = []
        for comp in prod.get("components") or []:
            qty = max(1, int(comp.get("qty") or 1))
            comp_name = comp.get("name") or comp.get("item_id") or "구성품"
            sub_items: list[str] | None = None
            if "bp" in comp:
                pmf, comp_status = [(float(comp["bp"]), 1.0)], "exact"
            else:
                key, spec = lookup_spec(comp.get("item_id"), comp.get("name"))
                if spec is None:
                    pmf, comp_status = [(0.0, 1.0)], "prob_needed"
                else:
                    sub_items = list(spec.get("sub_items") or []) or None
                    pmf, comp_status = _resolve_spec_pmf(conn, spec, lookup_spec, pmf_cache, set(), key)
            comp_pmfs.append((pmf, qty))
            unit_ev = round(sum(v * p for v, p in pmf))
            comp_views.append({
                "item_id": comp.get("item_id"),
                "name": comp_name,
                "qty": qty,
                "status": comp_status,
                "unit_expected_bp": unit_ev,
                "total_expected_bp": unit_ev * qty,
                "unit_expected": format_bp(unit_ev),
                "total_expected": format_bp(unit_ev * qty),
                **({"sub_items": sub_items} if sub_items else {}),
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

        dist = evaluate_bundle_distribution(comp_pmfs, seed=abs(hash(str(prod.get("id") or name))) & 0xFFFFFFFF)
        exp_bp = round(dist["expected_bp"])
        med_bp = round(dist["median_bp"])
        t10_bp = round(dist["top10_bp"])
        b10_bp = round(dist["bottom10_bp"])
        div = price if price > 0 else 1
        rows.append({
            "id": prod.get("id"),
            "name": name,
            "category": category,
            "price": price,
            "currency": currency,
            "image": prod.get("image"),
            "url": prod.get("url"),
            "period": prod.get("period"),
            "limit": prod.get("limit"),
            "coverage": coverage,
            "risk": risk_type(exp_bp, med_bp, b10_bp, t10_bp) if coverage in ("exact", "partial") else None,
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
            "median_eff": round(med_bp / div, 1) if price > 0 else None,
            "top10_eff": round(t10_bp / div, 1) if price > 0 else None,
            "bottom10_eff": round(b10_bp / div, 1) if price > 0 else None,
            "components": comp_views,
        })

    sort_key = f"{metric}_eff" if per_currency else f"{metric}_bp"

    def _sort_row(r: dict[str, Any]) -> tuple[Any, ...]:
        cov = r["coverage"]
        tier = 0 if cov in ("exact", "partial") else (1 if cov == "pending_prob" else 2)
        if tier == 0:
            return (tier, -(r.get(sort_key) or 0), 0 if cov == "exact" else 1, -r["expected_bp"], r["name"])
        return (tier, -r["price"], r["name"])

    rows.sort(key=_sort_row)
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
        "updated_at": updated_at,
        "prob_updated_at": prob_updated_at,
        "prob_url": prob_url,
        "total": len(rows),
        "exact_count": sum(1 for r in rows if r["coverage"] == "exact"),
        "partial_count": sum(1 for r in rows if r["coverage"] == "partial"),
        "pending_count": sum(1 for r in rows if r["coverage"] == "pending_prob"),
        "non_bp_count": sum(1 for r in rows if r["coverage"] == "non_bp"),
        **({"note": note} if note else {}),
        "products": rows,
    }
