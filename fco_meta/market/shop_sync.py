"""Sync missing cards and fresh prices for every season referenced by active webshop packs."""

from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from ..crawler.client import DatacenterClient
from ..crawler.shop import DEFAULT_SHOP_CATALOG, DEFAULT_SHOP_PROBABILITIES, normalize_season_code
from .collector import fetch_season_cards
from .storage import MarketStorage, ensure_market_schema

log = logging.getLogger(__name__)

NEXON_SEASON_META_URL = "https://open.api.nexon.com/static/fconline/meta/seasonid.json"
NEXON_SPID_META_URL = "https://open.api.nexon.com/static/fconline/meta/spid.json"


@dataclass
class ShopCardSyncResult:
    seasons_due: int = 0
    seasons_synced: int = 0
    cards_saved: int = 0
    requests: int = 0
    truncated_seasons: int = 0
    errors: int = 0


def collect_shop_season_codes(
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
    prob_path: Path = DEFAULT_SHOP_PROBABILITIES,
) -> tuple[list[str], list[str]]:
    """Return `(rank_pack_seasons, player_pack_only_seasons)` normalized to DB `season_code`."""
    rank_seasons: set[str] = set()
    pack_seasons: set[str] = set()
    if prob_path.exists():
        prob_data = json.loads(prob_path.read_text(encoding="utf-8"))
        for spec in (prob_data.get("items") or {}).values():
            if not isinstance(spec, dict):
                continue
            if spec.get("type") == "player_table":
                for entry in spec.get("entries") or []:
                    if isinstance(entry, dict) and entry.get("season"):
                        norm = normalize_season_code(str(entry["season"]))
                        if norm:
                            rank_seasons.add(norm)
                continue
            target = rank_seasons if spec.get("type") == "rank_pack" else (pack_seasons if spec.get("type") == "player_pack" else None)
            if target is not None:
                for raw in spec.get("seasons") or []:
                    norm = normalize_season_code(str(raw))
                    if norm:
                        target.add(norm)
    if catalog_path.exists():
        cat_data = json.loads(catalog_path.read_text(encoding="utf-8"))
        for spec in (cat_data.get("items") or {}).values():
            if isinstance(spec, dict) and spec.get("type") == "player_pack":
                for raw in spec.get("seasons") or []:
                    norm = normalize_season_code(str(raw))
                    if norm:
                        pack_seasons.add(norm)
    return sorted(rank_seasons), sorted(pack_seasons - rank_seasons)


def build_season_id_map(conn: sqlite3.Connection, season_meta: list[dict[str, Any]]) -> dict[str, int]:
    """Map normalized `season_code` (e.g. `26PLA`, `PTG`, `26HR`) → Nexon numeric `season_id`."""
    mapping: dict[str, int] = {}
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'card'").fetchone():
        for sc, sid in conn.execute("SELECT DISTINCT season_code, season_id FROM card WHERE season_code IS NOT NULL"):
            norm = normalize_season_code(str(sc))
            if norm:
                mapping[norm] = int(sid)
    for item in season_meta:
        try:
            sid = int(item["seasonId"])
        except (KeyError, TypeError, ValueError):
            continue
        img = str(item.get("seasonImg") or "")
        if img:
            stem = Path(img.split("?")[0]).stem
            norm_img = normalize_season_code(stem)
            if norm_img:
                mapping.setdefault(norm_img, sid)
        cls_name = str(item.get("className") or "")
        if cls_name:
            head = cls_name.split("(", 1)[0].strip()
            norm_head = normalize_season_code(head)
            if norm_head:
                mapping.setdefault(norm_head, sid)
    return mapping


def sync_shop_season_cards(
    client: DatacenterClient,
    db_path: Path,
    *,
    catalog_path: Path = DEFAULT_SHOP_CATALOG,
    prob_path: Path = DEFAULT_SHOP_PROBABILITIES,
    include_player_packs: bool = True,
    max_requests: int = 180,
    rank_stale_hours: int = 20,
    pack_stale_days: int = 7,
    force: bool = False,
    season_meta: list[dict[str, Any]] | None = None,
    spid_meta: list[dict[str, Any]] | None = None,
    fetch_json: Callable[[str], Any] | None = None,
    now: datetime | None = None,
) -> ShopCardSyncResult:
    """Fetch missing cards and refresh stale prices for active shop pack seasons within `max_requests`."""
    now = now or datetime.now(timezone.utc)
    now_iso = now.isoformat(timespec="seconds")
    result = ShopCardSyncResult()

    rank_codes, pack_codes = collect_shop_season_codes(catalog_path, prob_path)
    if not rank_codes and not (include_player_packs and pack_codes):
        return result

    def _get_json(url: str) -> Any:
        if fetch_json is not None:
            return fetch_json(url)
        with httpx.Client(timeout=20.0, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0"}) as http:
            return http.get(url).raise_for_status().json()

    s_meta = season_meta if season_meta is not None else _get_json(NEXON_SEASON_META_URL)
    sp_meta = spid_meta if spid_meta is not None else _get_json(NEXON_SPID_META_URL)

    meta_cnt_by_sid: dict[int, int] = {}
    for row in sp_meta:
        try:
            sid = int(row["id"]) // 1_000_000
        except (KeyError, TypeError, ValueError):
            continue
        meta_cnt_by_sid[sid] = meta_cnt_by_sid.get(sid, 0) + 1

    storage = MarketStorage(db_path)
    try:
        conn = storage.conn
        ensure_market_schema(conn)
        sc_to_sid = build_season_id_map(conn, s_meta)
        db_cnt_by_sid = {
            int(sid): int(cnt)
            for sid, cnt in conn.execute("SELECT season_id, COUNT(*) FROM card GROUP BY season_id").fetchall()
        }
        sync_info = {
            int(sid): (str(synced_at), int(truncated))
            for sid, synced_at, truncated in conn.execute(
                "SELECT season_id, synced_at, truncated FROM shop_season_sync"
            ).fetchall()
        }

        rank_cutoff = now - timedelta(hours=rank_stale_hours)
        pack_cutoff = now - timedelta(days=pack_stale_days)
        targets: list[tuple[tuple[int, int, str], int, str]] = []
        seen_sids: set[int] = set()

        for tier_is_pack, codes in ((0, rank_codes), (1, pack_codes if include_player_packs else [])):
            for code in codes:
                sid = sc_to_sid.get(code)
                if sid is None or sid in seen_sids:
                    continue
                seen_sids.add(sid)
                meta_cnt = meta_cnt_by_sid.get(sid, 0)
                db_cnt = db_cnt_by_sid.get(sid, 0)
                deficit = max(0, meta_cnt - db_cnt)
                last_sync_raw, _ = sync_info.get(sid, ("", 0))
                last_sync_dt: datetime | None = None
                if last_sync_raw:
                    try:
                        last_sync_dt = datetime.fromisoformat(last_sync_raw)
                        if last_sync_dt.tzinfo is None:
                            last_sync_dt = last_sync_dt.replace(tzinfo=timezone.utc)
                    except ValueError:
                        last_sync_dt = None
                cutoff = rank_cutoff if tier_is_pack == 0 else pack_cutoff
                is_missing = deficit > 0 and (force or last_sync_dt is None or last_sync_dt < cutoff)
                is_stale = force or last_sync_dt is None or last_sync_dt < cutoff
                if not is_missing and not is_stale:
                    continue
                if is_missing and tier_is_pack == 0:
                    prio = 0
                elif is_missing and tier_is_pack == 1:
                    prio = 1
                elif tier_is_pack == 0:
                    prio = 2
                else:
                    prio = 3
                targets.append(((prio, -deficit, last_sync_raw), sid, code))

        targets.sort(key=lambda item: item[0])
        result.seasons_due = len(targets)

        remaining = max(0, int(max_requests))
        for _, sid, code in targets:
            if remaining <= 0:
                break
            budget = min(25, remaining)
            try:
                sr = fetch_season_cards(client, sid, max_requests=budget)
            except Exception as exc:
                log.warning("shop season sync failed for %s (%d): %s", code, sid, exc)
                result.errors += 1
                remaining -= 1
                continue
            remaining -= sr.requests
            result.requests += sr.requests
            if sr.cards:
                storage.save_cards(sr.cards, fetched_at=now_iso)
                result.cards_saved += len(sr.cards)
            if sr.truncated:
                result.truncated_seasons += 1
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO shop_season_sync (season_id, season_code, cards_fetched, truncated, synced_at)"
                    " VALUES (?, ?, ?, ?, ?)",
                    (sid, code, len(sr.cards), int(sr.truncated), now_iso),
                )
            result.seasons_synced += 1
            log.info("shop-cards: %s (%d) → %d cards / %d req (truncated=%s)", code, sid, len(sr.cards), sr.requests, sr.truncated)
        return result
    finally:
        storage.close()
