"""Keep the DB from growing without bound: drop old raw rows, keep what the web and chatbot read.

- 스쿼드·경기 원본(ranker_squad·ranker_squad_status·match·match_player·match_team): RAW_DAYS일
  (추천·베스트 11·범용 조회는 최신 스냅샷만 쓰고, 상대 포메이션 전적은 남은 경기 전부를 쓴다.
  랭커 10,000명이면 하루 약 1만 경기라 짧게 둔다. 선발 스탯은 범용 조회의 경기 스탯에만 쓰여 최신 스쿼드 스냅샷 경기만 남긴다)
- 랭킹 스냅샷(ranker_snapshot·ranker_team_color): RANKING_DAYS일 (메타 동향이 며칠 전 스냅샷과 비교)
- 시세 기록(card_price): PRICE_DAYS일
- 사용률 집계(usage_stats·usage_sample): USAGE_DAYS일 (메타 동향이 7일 전과 비교, 10,000명이면 스냅샷당 약 55MB)
- 가장 최신 스냅샷(스쿼드·랭킹·집계)과 카드별 최신 시세는 날짜와 상관없이 남긴다.
매일 수집 끝에 실행하고, 지운 만큼 파일이 줄도록 VACUUM 한다.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

from .config import KST

RAW_DAYS = 3
RANKING_DAYS = 30
PRICE_DAYS = 30
USAGE_DAYS = 8


def _cutoff(now: datetime, days: int) -> str:
    """Same text format as data_as_of ('2026-09-30T08:00:00+09:00'), so strings compare as times."""
    return (now - timedelta(days=days)).astimezone(KST).isoformat(timespec="seconds")


def archive_finished_seasons(conn: sqlite3.Connection) -> int:
    """Detect season transitions (average season games dropping sharply) and preserve the final snapshot."""
    from .storage import SCHEMA as STORAGE_SCHEMA

    conn.executescript(STORAGE_SCHEMA)
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ranker_snapshot'").fetchone():
        return 0
    saved = 0
    for (mode,) in conn.execute("SELECT DISTINCT mode FROM ranker_snapshot").fetchall():
        snaps = conn.execute(
            "SELECT data_as_of, AVG(COALESCE(wins, 0) + COALESCE(draws, 0) + COALESCE(losses, 0)) AS avg_games"
            " FROM ranker_snapshot WHERE mode = ? AND wins IS NOT NULL"
            " GROUP BY data_as_of ORDER BY data_as_of ASC",
            (mode,),
        ).fetchall()
        for (prev_as_of, prev_avg), (_, curr_avg) in zip(snaps, snaps[1:]):
            if prev_avg is None or curr_avg is None:
                continue
            if prev_avg >= 20 and curr_avg < prev_avg * 0.4:
                base_label = prev_as_of[:7]
                existing = conn.execute(
                    "SELECT DISTINCT data_as_of FROM season_archive WHERE season_label = ? AND mode = ?",
                    (base_label, mode),
                ).fetchone()
                label = prev_as_of[:10] if (existing and existing[0] != prev_as_of) else base_label
                cur = conn.execute(
                    "INSERT OR IGNORE INTO season_archive"
                    " (season_label, mode, rank, data_as_of, nickname, elo, tier_icon, wins, draws, losses, squad_value, formation, team_color_name)"
                    " SELECT ?, mode, rank, data_as_of, nickname, elo, tier_icon, wins, draws, losses, squad_value, formation, team_color_name"
                    " FROM ranker_snapshot WHERE data_as_of = ? AND mode = ?",
                    (label, prev_as_of, mode),
                )
                saved += max(cur.rowcount, 0)
    if saved:
        conn.commit()
    return saved


def prune(conn: sqlite3.Connection, now: datetime | None = None, vacuum: bool = True) -> dict[str, int]:
    """Deletes old rows; returns rows deleted per table (tables that do not exist yet are skipped)."""
    now = now or datetime.now(timezone.utc)
    archive_finished_seasons(conn)
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")}
    deleted: dict[str, int] = {}

    def run(table: str, sql: str, *args: object, key: str | None = None) -> None:
        if table in tables:
            deleted[key or table] = conn.execute(sql, args).rowcount

    raw, ranking = _cutoff(now, RAW_DAYS), _cutoff(now, RANKING_DAYS)
    if "ranker_squad" in tables:
        # 모드(1vs1·감독모드)마다 최신 스냅샷은 남긴다
        latest = "SELECT mode, MAX(data_as_of) FROM ranker_squad GROUP BY mode"
        for table in ("ranker_squad", "ranker_squad_status"):
            run(table, f"DELETE FROM {table} WHERE data_as_of < ? AND (mode, data_as_of) NOT IN ({latest})", raw)
        run(
            "match_player",
            "UPDATE match_player SET stats = NULL WHERE stats IS NOT NULL AND match_id NOT IN"
            f" (SELECT match_id FROM ranker_squad WHERE (mode, data_as_of) IN ({latest}) AND match_id IS NOT NULL)",
            key="최신 스냅샷 밖 경기 스탯 비움",
        )
        # RAW_DAYS보다 오래됐고 남은 스쿼드도 가리키지 않는 경기 (최근 경기는 상대 포메이션 전적에 쓰여 남긴다)
        old_matches = (
            "SELECT match_id FROM match WHERE match_date < ?"
            " AND match_id NOT IN (SELECT match_id FROM ranker_squad WHERE match_id IS NOT NULL)"
        )
        match_cutoff = (now - timedelta(days=RAW_DAYS)).isoformat(timespec="seconds")  # match_date는 UTC
        for table in ("match_player", "match_team", "match"):
            run(table, f"DELETE FROM {table} WHERE match_id IN ({old_matches})", match_cutoff)
    if "ranker_snapshot" in tables:
        latest = "SELECT mode, MAX(data_as_of) FROM ranker_snapshot GROUP BY mode"  # 모드(1vs1·감독모드)마다 최신 스냅샷은 남긴다
        for table in ("ranker_snapshot", "ranker_team_color"):
            run(table, f"DELETE FROM {table} WHERE data_as_of < ? AND (mode, data_as_of) NOT IN ({latest})", ranking)
    if "usage_stats" in tables:  # 집계 시각은 스쿼드 스냅샷 시각
        latest = "SELECT mode, MAX(data_as_of) FROM usage_stats GROUP BY mode"
        for table in ("usage_stats", "usage_sample"):
            run(table, f"DELETE FROM {table} WHERE data_as_of < ? AND (mode, data_as_of) NOT IN ({latest})", _cutoff(now, USAGE_DAYS))
    if "card_price_latest" in tables:  # 카드별 최신 시세는 오래됐어도 남긴다 (그것뿐일 수 있음)
        run(
            "card_price",
            "DELETE FROM card_price WHERE fetched_at < ? AND rowid NOT IN"
            " (SELECT p.rowid FROM card_price p JOIN card_price_latest l USING (spid, grade, fetched_at))",
            (now - timedelta(days=PRICE_DAYS)).isoformat(timespec="seconds"),
        )
    conn.commit()
    if vacuum and any(deleted.values()):
        conn.execute("VACUUM")
    return {t: n for t, n in deleted.items() if n}
